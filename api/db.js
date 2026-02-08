const path = require('path');
const fs = require('fs');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');

const DB_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');
const DB_PATH = path.join(DB_DIR, 'app.db');

const DEFAULT_DEFINICOES = {
  regrasInss: { teto: 7503.47, faixa: [0.08, 0.09, 0.11] },
  regrasIRRF: [
    { faixa: 1903.98, aliquota: 0, parcela: 0 },
    { faixa: 2826.65, aliquota: 0.075, parcela: 142.8 },
    { faixa: 3751.05, aliquota: 0.15, parcela: 354.8 },
    { faixa: 4664.68, aliquota: 0.225, parcela: 636.13 },
    { faixa: 999999, aliquota: 0.275, parcela: 869.36 }
  ],
  limitesHorasExtras: 2
};

const NOMES = [
  'Ana Sousa', 'Eduardo Lima', 'Maria Antunes', 'Rafael Costa', 'Camila Rocha',
  'Marcos Silva', 'Fernanda Alves', 'Lucas Pereira', 'Juliana Gomes', 'Bruno Castro'
];

const CARGOS = [
  { cargo: 'Analista de Dados', departamento: 'Operacoes', salarioBase: 4200 },
  { cargo: 'Desenvolvedor', departamento: 'TI', salarioBase: 7500 },
  { cargo: 'Vendedor', departamento: 'Comercial', salarioBase: 2500, comissao: 0.05 },
  { cargo: 'RH Generalista', departamento: 'RH', salarioBase: 3800 },
  { cargo: 'Designer', departamento: 'Marketing', salarioBase: 5200 },
  { cargo: 'Gerente de Projetos', departamento: 'Gestao', salarioBase: 9800 }
];

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function gerarFuncionario(i) {
  const base = CARGOS[i % CARGOS.length];
  const nome = NOMES[i % NOMES.length];
  const horasExtra = randomInt(0, 8);
  const status = i % 7 === 0 ? 'inativo' : 'ativo';
  return {
    id: 'f' + String(i + 1).padStart(3, '0'),
    nome,
    cargo: base.cargo,
    departamento: base.departamento,
    salarioBase: base.salarioBase,
    horasExtra,
    comissao: base.comissao || 0,
    tipoContrato: 'CLT',
    dataAdmissao: `202${randomInt(1, 4)}-${String(randomInt(1, 12)).padStart(2, '0')}-${String(randomInt(1, 28)).padStart(2, '0')}`,
    status
  };
}

async function initDb() {
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
  const db = await open({ filename: DB_PATH, driver: sqlite3.Database });

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      funcionario_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      cargo TEXT NOT NULL,
      departamento TEXT NOT NULL,
      salario_base REAL NOT NULL,
      horas_extra INTEGER DEFAULT 0,
      comissao REAL DEFAULT 0,
      email TEXT,
      telefone TEXT,
      iban TEXT,
      tipo_contrato TEXT NOT NULL,
      data_admissao TEXT NOT NULL,
      status TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_runs (
      mes TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_items (
      mes TEXT NOT NULL,
      funcionario_id TEXT NOT NULL,
      data TEXT NOT NULL,
      total_proventos REAL NOT NULL,
      total_descontos REAL NOT NULL,
      salario_liquido REAL NOT NULL,
      PRIMARY KEY (mes, funcionario_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mes TEXT NOT NULL,
      channel TEXT NOT NULL,
      target TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL
    );
  `);

  const def = await db.get('SELECT value FROM settings WHERE key = ?', 'DEFINICOES');
  if (!def) {
    await db.run('INSERT INTO settings (key, value) VALUES (?, ?)', 'DEFINICOES', JSON.stringify(DEFAULT_DEFINICOES));
  }

  const countEmp = await db.get('SELECT COUNT(*) as c FROM employees');
  if (countEmp.c === 0) {
    const seed = Array.from({ length: 12 }, (_, i) => gerarFuncionario(i));
    const stmt = await db.prepare(`
      INSERT INTO employees (id, nome, cargo, departamento, salario_base, horas_extra, comissao, email, telefone, iban, tipo_contrato, data_admissao, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const f of seed) {
      await stmt.run(
        f.id, f.nome, f.cargo, f.departamento, f.salarioBase, f.horasExtra,
        f.comissao, null, null, null, f.tipoContrato, f.dataAdmissao, f.status
      );
    }
    await stmt.finalize();
  }

  const cols = await db.all(`PRAGMA table_info(employees)`);
  const hasIban = cols.some(c => c.name === 'iban');
  const hasEmail = cols.some(c => c.name === 'email');
  const hasTelefone = cols.some(c => c.name === 'telefone');
  if (!hasIban) await db.exec('ALTER TABLE employees ADD COLUMN iban TEXT');
  if (!hasEmail) await db.exec('ALTER TABLE employees ADD COLUMN email TEXT');
  if (!hasTelefone) await db.exec('ALTER TABLE employees ADD COLUMN telefone TEXT');

  return db;
}

module.exports = {
  initDb,
  DEFAULT_DEFINICOES
};
