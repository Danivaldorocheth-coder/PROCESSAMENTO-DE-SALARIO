const express = require('express');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const { Parser } = require('json2csv');
const multer = require('multer');
const cron = require('node-cron');
const nodemailer = require('nodemailer');
const twilio = require('twilio');
const fs = require('fs');
const { initDb, DEFAULT_DEFINICOES } = require('./db');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3005;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const EMPRESA = 'O ROXETT CLUB';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const HOLERITE_DIR = path.join(DATA_DIR, 'holerites');

let db;

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(HOLERITE_DIR)) fs.mkdirSync(HOLERITE_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname) || '.png';
      const name = file.fieldname === 'logo' ? 'logo' : 'signature';
      cb(null, `${name}${ext}`);
    }
  }),
  limits: { fileSize: 2 * 1024 * 1024 }
});

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '8h' });
}

function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ ok: false, error: 'Token ausente' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    return next();
  } catch (err) {
    return res.status(401).json({ ok: false, error: 'Token invalido' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ ok: false, error: 'Sem permissao' });
    }
    return next();
  };
}

async function getDefinicoes() {
  const row = await db.get('SELECT value FROM settings WHERE key = ?', 'DEFINICOES');
  return row ? JSON.parse(row.value) : DEFAULT_DEFINICOES;
}

async function setDefinicoes(defs) {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'DEFINICOES', JSON.stringify(defs));
}

async function getSetting(key, fallback = null) {
  const row = await db.get('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : fallback;
}

async function setSetting(key, value) {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

function calcularProventos(f, DEFINICOES) {
  const proventos = [];
  proventos.push({ item: 'Salario Base', tipo: 'provento', valor: f.salarioBase, descricao: 'Salario base' });

  const valorHora = f.salarioBase / 160;
  const horas = f.horasExtra || 0;
  const fator = horas > DEFINICOES.limitesHorasExtras ? 1.5 : 1.25;
  const valorHoraExtra = horas * valorHora * fator;
  if (horas > 0) proventos.push({ item: 'Hora(s) Extra(s)', tipo: 'provento', valor: valorHoraExtra, descricao: 'Horas extras' });

  if (f.comissao) {
    const comissaoValor = f.salarioBase * f.comissao;
    proventos.push({ item: 'Comissao', tipo: 'provento', valor: comissaoValor, descricao: 'Comissao sobre vendas' });
  }

  const descontos = [];
  const inssBase = f.salarioBase + (horas > 0 ? valorHoraExtra : 0);
  const inss = Math.min(inssBase * 0.11, DEFINICOES.regrasInss.teto);
  descontos.push({ item: 'INSS', tipo: 'desconto', valor: inss, descricao: 'Contribuicao previdenciaria' });

  let irrf = 0;
  const baseIRRF = inssBase - inss;
  for (const r of DEFINICOES.regrasIRRF) {
    if (baseIRRF <= r.faixa) {
      irrf = (baseIRRF * r.aliquota) - r.parcela;
      break;
    }
  }
  if (irrf < 0) irrf = 0;
  descontos.push({ item: 'IRRF', tipo: 'desconto', valor: irrf, descricao: 'Imposto de renda retido na fonte' });

  const totalProventos = proventos.reduce((a, b) => a + (b.valor || 0), 0);
  const totalDescontos = descontos.reduce((a, b) => a + (b.valor || 0), 0);
  const salarioLiquido = totalProventos - totalDescontos;

  return { proventos, descontos, totalProventos, totalDescontos, salarioLiquido };
}

function mapFuncionarioRow(row) {
  return {
    id: row.id,
    nome: row.nome,
    cargo: row.cargo,
    departamento: row.departamento,
    salarioBase: row.salario_base,
    horasExtra: row.horas_extra,
    comissao: row.comissao,
    email: row.email,
    telefone: row.telefone,
    iban: row.iban,
    tipoContrato: row.tipo_contrato,
    dataAdmissao: row.data_admissao,
    status: row.status
  };
}

async function listFuncionarios() {
  const rows = await db.all('SELECT * FROM employees ORDER BY nome');
  return rows.map(mapFuncionarioRow);
}

async function getPayrollFromDb(mes) {
  const run = await db.get('SELECT mes FROM payroll_runs WHERE mes = ?', mes);
  if (!run) return null;
  const items = await db.all('SELECT * FROM payroll_items WHERE mes = ?', mes);
  const folha = items.map(i => {
    const data = JSON.parse(i.data);
    return {
      funcionarioId: i.funcionario_id,
      mes,
      ...data,
      totalProventos: i.total_proventos,
      totalDescontos: i.total_descontos,
      salarioLiquido: i.salario_liquido
    };
  });
  return { mes, folha };
}

async function savePayroll(mes, folha, force = false) {
  if (force) {
    await db.run('DELETE FROM payroll_items WHERE mes = ?', mes);
    await db.run('DELETE FROM payroll_runs WHERE mes = ?', mes);
  }
  await db.run('INSERT INTO payroll_runs (mes, created_at) VALUES (?, ?)', mes, new Date().toISOString());
  const stmt = await db.prepare(`
    INSERT INTO payroll_items (mes, funcionario_id, data, total_proventos, total_descontos, salario_liquido)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const item of folha) {
    const data = {
      proventos: item.proventos,
      descontos: item.descontos
    };
    await stmt.run(
      mes,
      item.funcionarioId,
      JSON.stringify(data),
      item.totalProventos,
      item.totalDescontos,
      item.salarioLiquido
    );
  }
  await stmt.finalize();
}

async function generatePayroll(mes, force = false) {
  const funcionarios = await listFuncionarios();
  const defs = await getDefinicoes();
  const folha = funcionarios.map(f => {
    const cal = calcularProventos(f, defs);
    return { funcionarioId: f.id, mes, ...cal };
  });
  await savePayroll(mes, folha, force);
  await saveHolerites(mes, funcionarios, folha);
  return { mes, folha };
}

async function saveHolerites(mes, funcionarios, folha) {
  const mesDir = path.join(HOLERITE_DIR, mes);
  if (!fs.existsSync(mesDir)) fs.mkdirSync(mesDir, { recursive: true });

  const logoPath = await getSetting('BRAND_LOGO', null);
  const signPath = await getSetting('BRAND_SIGNATURE', null);

  for (const item of folha) {
    const f = funcionarios.find(x => x.id === item.funcionarioId);
    if (!f) continue;
    const filePath = path.join(mesDir, `${f.id}.pdf`);
    await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40 });
      const stream = fs.createWriteStream(filePath);
      doc.pipe(stream);

      doc.rect(40, 30, 520, 60).stroke();
      if (logoPath && fs.existsSync(logoPath)) {
        doc.image(logoPath, 50, 38, { height: 40 });
      }
      doc.fontSize(18).text(EMPRESA, 120, 40, { align: 'left' });
      doc.fontSize(12).text(`Holerite - ${mes}`, 50, 64, { align: 'left' });
      doc.fontSize(10).text(`Emitido em: ${new Date().toISOString().slice(0, 10)}`, 400, 64, { align: 'right' });

      doc.moveDown(3);
      doc.rect(40, 110, 520, 90).stroke();
      doc.fontSize(11).text(`Funcionario: ${f.nome}`, 50, 120);
      doc.text(`Cargo: ${f.cargo}`, 50, 138);
      doc.text(`Departamento: ${f.departamento}`, 50, 156);
      doc.text(`Data Admissao: ${f.dataAdmissao}`, 320, 120);
      doc.text(`Tipo: ${f.tipoContrato}`, 320, 138);
      doc.text(`Status: ${f.status}`, 320, 156);

      doc.rect(40, 220, 520, 140).stroke();
      doc.fontSize(12).text('Proventos', 50, 230);
      let y = 250;
      item.proventos.forEach(p => {
        doc.fontSize(10).text(`${p.item}`, 50, y);
        doc.text(`${p.valor.toFixed(2)}`, 480, y, { align: 'right' });
        y += 16;
      });

      doc.rect(40, 380, 520, 120).stroke();
      doc.fontSize(12).text('Descontos', 50, 390);
      y = 410;
      item.descontos.forEach(d => {
        doc.fontSize(10).text(`${d.item}`, 50, y);
        doc.text(`${d.valor.toFixed(2)}`, 480, y, { align: 'right' });
        y += 16;
      });

      doc.rect(40, 520, 520, 70).stroke();
      doc.fontSize(11).text(`Total Proventos: ${item.totalProventos.toFixed(2)}`, 50, 535);
      doc.text(`Total Descontos: ${item.totalDescontos.toFixed(2)}`, 50, 553);
      doc.fontSize(12).text(`Salario Liquido: ${item.salarioLiquido.toFixed(2)}`, 320, 545);

      if (signPath && fs.existsSync(signPath)) {
        doc.image(signPath, 420, 600, { height: 40 });
        doc.fontSize(9).text('Assinatura', 430, 645);
      }

      doc.end();
      stream.on('finish', resolve);
      stream.on('error', reject);
    });
  }
}

async function seedAdmin() {
  const existing = await db.get('SELECT id FROM users WHERE email = ?', 'admin@empresa.com');
  if (!existing) {
    const hash = await bcrypt.hash('admin123', 10);
    await db.run(
      'INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
      'Admin', 'admin@empresa.com', hash, 'admin', new Date().toISOString()
    );
  }
}

function buildMailer() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) return null;
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass }
  });
}

function buildTwilio() {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  return twilio(sid, token);
}

async function sendNotificationsForMes(mes) {
  const users = await db.all(`
    SELECT u.email as user_email, u.name, u.funcionario_id, e.nome as funcionario_nome, e.telefone
    FROM users u
    LEFT JOIN employees e ON e.id = u.funcionario_id
    WHERE u.role = 'funcionario'
  `);

  const mailer = buildMailer();
  const twilioClient = buildTwilio();
  const whatsappFrom = process.env.TWILIO_WHATSAPP_FROM;
  const fromEmail = process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@local';

  for (const u of users) {
    if (u.user_email) {
      if (mailer) {
        try {
          await mailer.sendMail({
            from: fromEmail,
            to: u.user_email,
            subject: `Holerite ${mes} - ${EMPRESA}`,
            text: `Ola ${u.name}, seu holerite de ${mes} ja esta disponivel no sistema.`
          });
          await db.run(
            'INSERT INTO notifications (mes, channel, target, status, created_at) VALUES (?, ?, ?, ?, ?)',
            mes, 'email', u.user_email, 'sent', new Date().toISOString()
          );
        } catch (err) {
          await db.run(
            'INSERT INTO notifications (mes, channel, target, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            mes, 'email', u.user_email, 'failed', String(err.message || err), new Date().toISOString()
          );
        }
      } else {
        await db.run(
          'INSERT INTO notifications (mes, channel, target, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          mes, 'email', u.user_email, 'pending', 'SMTP nao configurado', new Date().toISOString()
        );
      }
    }

    if (u.telefone) {
      if (twilioClient && whatsappFrom) {
        try {
          await twilioClient.messages.create({
            from: `whatsapp:${whatsappFrom}`,
            to: `whatsapp:${u.telefone}`,
            body: `Ola ${u.name}, seu holerite de ${mes} ja esta disponivel no sistema ${EMPRESA}.`
          });
          await db.run(
            'INSERT INTO notifications (mes, channel, target, status, created_at) VALUES (?, ?, ?, ?, ?)',
            mes, 'whatsapp', u.telefone, 'sent', new Date().toISOString()
          );
        } catch (err) {
          await db.run(
            'INSERT INTO notifications (mes, channel, target, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            mes, 'whatsapp', u.telefone, 'failed', String(err.message || err), new Date().toISOString()
          );
        }
      } else {
        await db.run(
          'INSERT INTO notifications (mes, channel, target, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          mes, 'whatsapp', u.telefone, 'pending', 'Twilio nao configurado', new Date().toISOString()
        );
      }
    }
  }
}

async function ensureCurrentMonthPayroll() {
  const now = new Date();
  const mes = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const existing = await getPayrollFromDb(mes);
  if (!existing) {
    await generatePayroll(mes, false);
    await sendNotificationsForMes(mes);
  }
}

app.post('/api/auth/login', async (req, res) => {
  const { email, senha } = req.body || {};
  if (!email || !senha) return res.status(400).json({ ok: false, error: 'Credenciais invalidas' });
  const user = await db.get('SELECT * FROM users WHERE email = ?', email);
  if (!user) return res.status(401).json({ ok: false, error: 'Usuario ou senha incorretos' });
  const ok = await bcrypt.compare(senha, user.password_hash);
  if (!ok) return res.status(401).json({ ok: false, error: 'Usuario ou senha incorretos' });
  const token = signToken(user);
  res.json({ ok: true, token, user: { id: user.id, name: user.name, role: user.role, email: user.email } });
});

app.get('/api/auth/me', authRequired, async (req, res) => {
  const user = await db.get('SELECT id, name, email, role, funcionario_id FROM users WHERE id = ?', req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'Usuario nao encontrado' });
  res.json({ ok: true, user });
});

app.get('/api/users', authRequired, requireRole('admin'), async (req, res) => {
  const rows = await db.all('SELECT id, name, email, role, funcionario_id, created_at FROM users ORDER BY id DESC');
  res.json(rows);
});

app.post('/api/users', authRequired, requireRole('admin'), async (req, res) => {
  const { name, email, senha, role, funcionarioId } = req.body || {};
  if (!name || !email || !senha || !role) return res.status(400).json({ ok: false, error: 'Dados incompletos' });
  if (role === 'funcionario') {
    if (!funcionarioId) return res.status(400).json({ ok: false, error: 'Funcionario obrigatorio' });
    const exists = await db.get('SELECT id FROM employees WHERE id = ?', funcionarioId);
    if (!exists) return res.status(400).json({ ok: false, error: 'Funcionario invalido' });
  }
  const hash = await bcrypt.hash(senha, 10);
  try {
    await db.run(
      'INSERT INTO users (name, email, password_hash, role, funcionario_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      name, email, hash, role, funcionarioId || null, new Date().toISOString()
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: 'Email ja existe' });
  }
});

app.get('/api/funcionarios', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  const funcionarios = await listFuncionarios();
  res.json(funcionarios);
});

app.get('/api/funcionarios/me', authRequired, requireRole('funcionario'), async (req, res) => {
  const user = await db.get('SELECT funcionario_id FROM users WHERE id = ?', req.user.id);
  if (!user || !user.funcionario_id) return res.status(404).json({ ok: false, error: 'Funcionario nao vinculado' });
  const row = await db.get('SELECT * FROM employees WHERE id = ?', user.funcionario_id);
  if (!row) return res.status(404).json({ ok: false, error: 'Funcionario nao encontrado' });
  res.json(mapFuncionarioRow(row));
});

app.post('/api/funcionarios', authRequired, requireRole('admin', 'rh'), async (req, res) => {
  const f = req.body;
  const id = 'f' + String(Math.floor(Math.random() * 9999)).padStart(3, '0');
  await db.run(
    `INSERT INTO employees (id, nome, cargo, departamento, salario_base, horas_extra, comissao, email, telefone, iban, tipo_contrato, data_admissao, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    , id, f.nome, f.cargo, f.departamento, f.salarioBase, f.horasExtra || 0, f.comissao || 0, f.email || null, f.telefone || null, f.iban || null, f.tipoContrato || 'CLT', f.dataAdmissao, f.status || 'ativo'
  );
  res.json({ ok: true, id });
});

app.put('/api/funcionarios/:id', authRequired, requireRole('admin', 'rh'), async (req, res) => {
  const { id } = req.params;
  const f = req.body;
  const exists = await db.get('SELECT id FROM employees WHERE id = ?', id);
  if (!exists) return res.status(404).json({ ok: false, error: 'Funcionario nao encontrado' });
  await db.run(
    `UPDATE employees SET nome=?, cargo=?, departamento=?, salario_base=?, horas_extra=?, comissao=?, email=?, telefone=?, iban=?, tipo_contrato=?, data_admissao=?, status=? WHERE id=?`,
    f.nome, f.cargo, f.departamento, f.salarioBase, f.horasExtra || 0, f.comissao || 0, f.email || null, f.telefone || null, f.iban || null, f.tipoContrato || 'CLT', f.dataAdmissao, f.status || 'ativo', id
  );
  res.json({ ok: true });
});

app.delete('/api/funcionarios/:id', authRequired, requireRole('admin', 'rh'), async (req, res) => {
  const { id } = req.params;
  const result = await db.run('DELETE FROM employees WHERE id = ?', id);
  res.json({ ok: true, removed: result.changes });
});

app.post('/api/funcionarios/:id/whatsapp', authRequired, requireRole('admin', 'rh'), async (req, res) => {
  const { id } = req.params;
  const mes = req.query.mes || currentMonth();
  const row = await db.get('SELECT * FROM employees WHERE id = ?', id);
  if (!row) return res.status(404).json({ ok: false, error: 'Funcionario nao encontrado' });
  const f = mapFuncionarioRow(row);
  if (!f.telefone) return res.status(400).json({ ok: false, error: 'Telefone nao informado' });

  let payroll = await getPayrollFromDb(mes);
  if (!payroll) payroll = await generatePayroll(mes, false);
  const item = payroll.folha.find(i => i.funcionarioId === id);
  if (!item) return res.status(404).json({ ok: false, error: 'Folha nao encontrada' });

  const twilioClient = buildTwilio();
  const whatsappFrom = process.env.TWILIO_WHATSAPP_FROM;
  if (!twilioClient || !whatsappFrom) {
    return res.status(400).json({ ok: false, error: 'Twilio nao configurado' });
  }

  const valor = item.salarioLiquido.toFixed(2);
  const body = `Foi processado na sua conta o valor de ${valor} AOA.`;
  try {
    await twilioClient.messages.create({
      from: `whatsapp:${whatsappFrom}`,
      to: `whatsapp:${f.telefone}`,
      body
    });
    await db.run(
      'INSERT INTO notifications (mes, channel, target, status, created_at) VALUES (?, ?, ?, ?, ?)',
      mes, 'whatsapp', f.telefone, 'sent', new Date().toISOString()
    );
    res.json({ ok: true });
  } catch (err) {
    await db.run(
      'INSERT INTO notifications (mes, channel, target, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      mes, 'whatsapp', f.telefone, 'failed', String(err.message || err), new Date().toISOString()
    );
    res.status(500).json({ ok: false, error: 'Falha ao enviar WhatsApp' });
  }
});

app.get('/api/definicoes', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  res.json(await getDefinicoes());
});

app.put('/api/definicoes', authRequired, requireRole('admin', 'rh'), async (req, res) => {
  const defs = await getDefinicoes();
  const next = { ...defs, ...req.body };
  await setDefinicoes(next);
  res.json({ ok: true });
});

app.get('/api/assets', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  const logo = await getSetting('BRAND_LOGO', null);
  const signature = await getSetting('BRAND_SIGNATURE', null);
  res.json({ logo, signature });
});

app.post('/api/assets/logo', authRequired, requireRole('admin', 'rh'), upload.single('logo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'Arquivo nao enviado' });
  await setSetting('BRAND_LOGO', req.file.path);
  res.json({ ok: true });
});

app.post('/api/assets/signature', authRequired, requireRole('admin', 'rh'), upload.single('signature'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'Arquivo nao enviado' });
  await setSetting('BRAND_SIGNATURE', req.file.path);
  res.json({ ok: true });
});

app.get('/api/gestao/resumo', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  const rows = await db.all('SELECT * FROM employees');
  const defs = await getDefinicoes();
  const funcionarios = rows.map(mapFuncionarioRow);
  const ativos = funcionarios.filter(f => f.status === 'ativo');
  const folha = ativos.map(f => calcularProventos(f, defs));
  const totalProventos = folha.reduce((a, b) => a + b.totalProventos, 0);
  const totalDescontos = folha.reduce((a, b) => a + b.totalDescontos, 0);
  const totalLiquido = folha.reduce((a, b) => a + b.salarioLiquido, 0);
  const totalHorasExtra = ativos.reduce((a, b) => a + (b.horasExtra || 0), 0);

  res.json({
    totalFuncionarios: funcionarios.length,
    totalAtivos: ativos.length,
    totalInativos: funcionarios.length - ativos.length,
    totalHorasExtra,
    totalProventos,
    totalDescontos,
    totalLiquido
  });
});

app.get('/api/folha/:mes', authRequired, requireRole('admin', 'gestor', 'rh', 'funcionario'), async (req, res) => {
  const mes = req.params.mes;
  let payroll = await getPayrollFromDb(mes);
  if (!payroll) {
    payroll = await generatePayroll(mes, false);
  }

  if (req.user.role === 'funcionario') {
    const user = await db.get('SELECT funcionario_id FROM users WHERE id = ?', req.user.id);
    if (!user || !user.funcionario_id) return res.status(404).json({ ok: false, error: 'Funcionario nao vinculado' });
    const folha = payroll.folha.filter(i => i.funcionarioId === user.funcionario_id);
    return res.json({ mes, folha });
  }

  res.json(payroll);
});

app.post('/api/folha/generate/:mes', authRequired, requireRole('admin', 'rh'), async (req, res) => {
  const mes = req.params.mes;
  const force = String(req.query.force || '') === '1';
  const existing = await getPayrollFromDb(mes);
  if (existing && !force) return res.status(400).json({ ok: false, error: 'Folha ja existe' });
  const payroll = await generatePayroll(mes, force);
  await sendNotificationsForMes(mes);
  res.json({ ok: true, mes, total: payroll.folha.length });
});

app.post('/api/folha/notify/:mes', authRequired, requireRole('admin', 'rh'), async (req, res) => {
  const mes = req.params.mes;
  await sendNotificationsForMes(mes);
  res.json({ ok: true, mes });
});

app.get('/api/folha/historico', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  const rows = await db.all('SELECT mes, created_at FROM payroll_runs ORDER BY mes DESC');
  res.json(rows);
});

app.get('/api/folha/tendencia', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  const months = Math.min(12, Math.max(3, Number(req.query.months || 6)));
  const now = new Date();
  const list = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const mes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    let payroll = await getPayrollFromDb(mes);
    if (!payroll) payroll = await generatePayroll(mes, false);
    const totals = payroll.folha.reduce((acc, item) => {
      acc.proventos += item.totalProventos || 0;
      acc.descontos += item.totalDescontos || 0;
      acc.liquido += item.salarioLiquido || 0;
      return acc;
    }, { proventos: 0, descontos: 0, liquido: 0 });
    list.push({ mes, ...totals });
  }
  res.json(list);
});

app.get('/api/export/folha/:mes.csv', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  const mes = req.params.mes;
  const payroll = (await getPayrollFromDb(mes)) || (await generatePayroll(mes, false));
  const funcionarios = await listFuncionarios();
  const data = payroll.folha.map(item => {
    const f = funcionarios.find(x => x.id === item.funcionarioId);
    return {
      mes,
      funcionarioId: item.funcionarioId,
      nome: f ? f.nome : '-',
      departamento: f ? f.departamento : '-',
      iban: f ? f.iban : '',
      email: f ? f.email : '',
      telefone: f ? f.telefone : '',
      salarioBase: f ? f.salarioBase : 0,
      totalProventos: item.totalProventos,
      totalDescontos: item.totalDescontos,
      salarioLiquido: item.salarioLiquido
    };
  });
  const parser = new Parser();
  const csv = parser.parse(data);
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="folha-${mes}.csv"`);
  res.send(csv);
});

app.get('/api/export/folha/:mes.xlsx', authRequired, requireRole('admin', 'gestor', 'rh'), async (req, res) => {
  const mes = req.params.mes;
  const payroll = (await getPayrollFromDb(mes)) || (await generatePayroll(mes, false));
  const funcionarios = await listFuncionarios();

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Folha');
  sheet.columns = [
    { header: 'Mes', key: 'mes', width: 12 },
    { header: 'ID', key: 'id', width: 10 },
    { header: 'Nome', key: 'nome', width: 24 },
    { header: 'Departamento', key: 'departamento', width: 18 },
    { header: 'IBAN', key: 'iban', width: 26 },
    { header: 'Email', key: 'email', width: 26 },
    { header: 'Telefone', key: 'telefone', width: 16 },
    { header: 'Salario Base', key: 'salarioBase', width: 14 },
    { header: 'Proventos', key: 'proventos', width: 14 },
    { header: 'Descontos', key: 'descontos', width: 14 },
    { header: 'Liquido', key: 'liquido', width: 14 }
  ];

  payroll.folha.forEach(item => {
    const f = funcionarios.find(x => x.id === item.funcionarioId);
    sheet.addRow({
      mes,
      id: item.funcionarioId,
      nome: f ? f.nome : '-',
      departamento: f ? f.departamento : '-',
      iban: f ? f.iban : '',
      email: f ? f.email : '',
      telefone: f ? f.telefone : '',
      salarioBase: f ? f.salarioBase : 0,
      proventos: item.totalProventos,
      descontos: item.totalDescontos,
      liquido: item.salarioLiquido
    });
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="folha-${mes}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
});

app.get('/api/holerite/:mes/:funcionarioId.pdf', authRequired, requireRole('admin', 'gestor', 'rh', 'funcionario'), async (req, res) => {
  const { mes, funcionarioId } = req.params;

  if (req.user.role === 'funcionario') {
    const user = await db.get('SELECT funcionario_id FROM users WHERE id = ?', req.user.id);
    if (!user || !user.funcionario_id || user.funcionario_id !== funcionarioId) {
      return res.status(403).json({ ok: false, error: 'Sem permissao' });
    }
  }

  const filePath = path.join(HOLERITE_DIR, mes, `${funcionarioId}.pdf`);
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="holerite-${funcionarioId}-${mes}.pdf"`);
    return fs.createReadStream(filePath).pipe(res);
  }

  const row = await db.get('SELECT * FROM employees WHERE id = ?', funcionarioId);
  if (!row) return res.status(404).json({ ok: false, error: 'Funcionario nao encontrado' });
  const f = mapFuncionarioRow(row);
  const stored = await getPayrollFromDb(mes);
  const storedItem = stored?.folha?.find(i => i.funcionarioId === funcionarioId);
  const cal = storedItem ? storedItem : calcularProventos(f, await getDefinicoes());

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="holerite-${f.id}-${mes}.pdf"`);

  const doc = new PDFDocument({ margin: 40 });
  doc.pipe(res);

  const logoPath = await getSetting('BRAND_LOGO', null);
  const signPath = await getSetting('BRAND_SIGNATURE', null);

  doc.rect(40, 30, 520, 60).stroke();
  if (logoPath && fs.existsSync(logoPath)) {
    doc.image(logoPath, 50, 38, { height: 40 });
  }
  doc.fontSize(18).text(EMPRESA, 120, 40, { align: 'left' });
  doc.fontSize(12).text(`Holerite - ${mes}`, 50, 64, { align: 'left' });
  doc.fontSize(10).text(`Emitido em: ${new Date().toISOString().slice(0, 10)}`, 400, 64, { align: 'right' });

  doc.moveDown(3);
  doc.rect(40, 110, 520, 90).stroke();
  doc.fontSize(11).text(`Funcionario: ${f.nome}`, 50, 120);
  doc.text(`Cargo: ${f.cargo}`, 50, 138);
  doc.text(`Departamento: ${f.departamento}`, 50, 156);
  doc.text(`Data Admissao: ${f.dataAdmissao}`, 320, 120);
  doc.text(`Tipo: ${f.tipoContrato}`, 320, 138);
  doc.text(`Status: ${f.status}`, 320, 156);

  doc.rect(40, 220, 520, 140).stroke();
  doc.fontSize(12).text('Proventos', 50, 230);
  let y = 250;
  cal.proventos.forEach(p => {
    doc.fontSize(10).text(`${p.item}`, 50, y);
    doc.text(`${p.valor.toFixed(2)}`, 480, y, { align: 'right' });
    y += 16;
  });

  doc.rect(40, 380, 520, 120).stroke();
  doc.fontSize(12).text('Descontos', 50, 390);
  y = 410;
  cal.descontos.forEach(d => {
    doc.fontSize(10).text(`${d.item}`, 50, y);
    doc.text(`${d.valor.toFixed(2)}`, 480, y, { align: 'right' });
    y += 16;
  });

  doc.rect(40, 520, 520, 70).stroke();
  doc.fontSize(11).text(`Total Proventos: ${cal.totalProventos.toFixed(2)}`, 50, 535);
  doc.text(`Total Descontos: ${cal.totalDescontos.toFixed(2)}`, 50, 553);
  doc.fontSize(12).text(`Salario Liquido: ${cal.salarioLiquido.toFixed(2)}`, 320, 545);

  if (signPath && fs.existsSync(signPath)) {
    doc.image(signPath, 420, 600, { height: 40 });
    doc.fontSize(9).text('Assinatura', 430, 645);
  }

  doc.end();
});

app.use('/frontend', express.static(path.join(__dirname, '../frontend')));

async function start() {
  db = await initDb();
  await seedAdmin();
  await ensureCurrentMonthPayroll();
  cron.schedule('0 2 * * *', async () => {
    try {
      await ensureCurrentMonthPayroll();
    } catch (err) {
      console.error('Erro ao gerar folha automatica', err);
    }
  });
  app.listen(PORT, '127.0.0.1', () => {
    console.log('API rodando em http://localhost:' + PORT);
  });
}

start();
