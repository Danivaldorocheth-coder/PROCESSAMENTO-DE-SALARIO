const state = {
  funcionarios: [],
  definicoes: null,
  gestao: null,
  folha: null,
  dashboard: {
    mes: null,
    folha: null,
    prev: null,
    trend: []
  },
  filters: {
    funcSearch: '',
    funcDepto: '',
    funcStatus: '',
    folhaSearch: '',
    folhaDepto: ''
  },
  historico: [],
  users: [],
  user: null,
  token: localStorage.getItem('token')
};

function brl(valor) {
  return new Intl.NumberFormat('pt-AO', { style: 'currency', currency: 'AOA' }).format(valor || 0);
}

function currentMonth() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${m}`;
}

function previousMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  const date = new Date(y, m - 1, 1);
  date.setMonth(date.getMonth() - 1);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${date.getFullYear()}-${mm}`;
}

async function fetchJSON(url, options = {}) {
  const headers = options.headers || {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) throw new Error('unauthorized');
  if (res.status === 403) throw new Error('forbidden');
  if (!res.ok) throw new Error('Erro na requisicao');
  return res.json();
}

function showLogin() {
  document.getElementById('login-modal').classList.remove('hidden');
  document.getElementById('login-modal').classList.add('flex');
}

function hideLogin() {
  document.getElementById('login-modal').classList.add('hidden');
  document.getElementById('login-modal').classList.remove('flex');
}

function setUserPill() {
  const pill = document.getElementById('user-pill');
  const logout = document.getElementById('logout-btn');
  if (!state.user) {
    pill.classList.add('hidden');
    logout.classList.add('hidden');
    return;
  }
  pill.textContent = `${state.user.name} (${state.user.role})`;
  pill.classList.remove('hidden');
  logout.classList.remove('hidden');
}

async function carregarFuncionarios() {
  try {
    state.funcionarios = await fetchJSON('/api/funcionarios');
  } catch (err) {
    if (err.message === 'unauthorized') throw err;
    if (err.message === 'forbidden') {
      const me = await fetchJSON('/api/funcionarios/me');
      state.funcionarios = me ? [me] : [];
    } else {
      throw err;
    }
  }
  updateDeptoFilters();
  renderFuncionarios();
  renderFuncionarioSelect();
}

async function carregarDefinicoes() {
  state.definicoes = await fetchJSON('/api/definicoes');
  renderDefinicoes();
}

async function carregarGestao() {
  state.gestao = await fetchJSON('/api/gestao/resumo');
  renderGestao();
  renderDashboard();
}

async function carregarFolha(mes) {
  state.folha = await fetchJSON(`/api/folha/${mes}`);
  renderFolha();
}

async function carregarDashboard(mes) {
  const target = mes || currentMonth();
  const prev = previousMonth(target);
  state.dashboard.mes = target;
  state.dashboard.folha = await fetchJSON(`/api/folha/${target}`);
  state.dashboard.prev = await fetchJSON(`/api/folha/${prev}`);
  state.dashboard.trend = await fetchJSON('/api/folha/tendencia?months=6');
  renderDashboard();
}

async function carregarUsuarios() {
  try {
    state.users = await fetchJSON('/api/users');
  } catch (err) {
    state.users = [];
  }
  renderUsuarios();
}

async function carregarHistorico() {
  try {
    state.historico = await fetchJSON('/api/folha/historico');
  } catch (err) {
    state.historico = [];
  }
  renderHistorico();
}

function renderFuncionarios() {
  const tbody = document.getElementById('funcionarios-list');
  const count = document.getElementById('funcionarios-count');
  tbody.innerHTML = '';
  const canEdit = ['admin', 'rh'].includes(state.user?.role);
  const trunc = (text, n) => {
    if (!text) return '';
    return text.length > n ? text.slice(0, n - 1) + '…' : text;
  };
  const maskIban = (iban) => {
    if (!iban) return '-';
    if (iban.length <= 10) return iban;
    return `${iban.slice(0, 4)}...${iban.slice(-4)}`;
  };
  const list = state.funcionarios.filter(f => {
    const s = state.filters.funcSearch.toLowerCase();
    const matchSearch = !s || [f.nome, f.cargo, f.departamento].some(v => (v || '').toLowerCase().includes(s));
    const matchDepto = !state.filters.funcDepto || f.departamento === state.filters.funcDepto;
    const matchStatus = !state.filters.funcStatus || f.status === state.filters.funcStatus;
    return matchSearch && matchDepto && matchStatus;
  });
  list.forEach(f => {
    const tr = document.createElement('tr');
    tr.className = 'transition hover:bg-slate-50';
    tr.innerHTML = `
      <td><span class="cell-trunc" title="${f.nome || ''}">${trunc(f.nome, 24)}</span></td>
      <td>${f.dataAdmissao || '-'}</td>
      <td><span class="cell-trunc" title="${f.departamento || ''}">${trunc(f.departamento, 18)}</span></td>
      <td><span class="cell-trunc" title="${f.cargo || ''}">${trunc(f.cargo, 22)}</span></td>
      <td><span class="cell-trunc" title="${f.iban || ''}">${maskIban(f.iban)}</span></td>
      <td>${brl(f.salarioBase)}</td>
      <td><span class="inline-flex rounded-full px-2 py-1 text-xs ${f.status === 'ativo' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}">${f.status}</span></td>
      <td class="space-x-2">
        ${canEdit ? `<button class="edit-funcionario text-xs text-ocean hover:underline" data-id="${f.id}">Editar</button>` : '-'}
        ${canEdit ? `<button class="whatsapp-funcionario text-xs text-emerald-600 hover:underline" data-id="${f.id}">WhatsApp</button>` : ''}
      </td>
    `;
    tbody.appendChild(tr);
  });
  count.textContent = `${list.length} registros`;
  if (canEdit) {
    document.querySelectorAll('.edit-funcionario').forEach(btn => {
      btn.addEventListener('click', () => startEditFuncionario(btn.dataset.id));
    });
    document.querySelectorAll('.whatsapp-funcionario').forEach(btn => {
      btn.addEventListener('click', () => sendWhatsapp(btn.dataset.id));
    });
  }
}

function renderFolha() {
  const tbody = document.getElementById('folha-list');
  const mes = document.getElementById('folha-mes').value || currentMonth();
  tbody.innerHTML = '';
  if (!state.folha) return;
  const list = state.folha.folha.filter(item => {
    const f = state.funcionarios.find(x => x.id === item.funcionarioId);
    const nome = f ? f.nome : item.funcionarioId;
    const depto = f ? f.departamento : '';
    const s = state.filters.folhaSearch.toLowerCase();
    const matchSearch = !s || nome.toLowerCase().includes(s);
    const matchDepto = !state.filters.folhaDepto || depto === state.filters.folhaDepto;
    return matchSearch && matchDepto;
  });
  list.forEach(item => {
    const f = state.funcionarios.find(x => x.id === item.funcionarioId);
    const tr = document.createElement('tr');
    tr.className = 'transition hover:bg-slate-50';
    tr.innerHTML = `
      <td class="py-2">${f ? f.nome : item.funcionarioId}</td>
      <td>${brl(item.totalProventos)}</td>
      <td>${brl(item.totalDescontos)}</td>
      <td>${brl(item.salarioLiquido)}</td>
      <td><button class="holerite-btn text-sm text-ocean hover:underline" data-id="${item.funcionarioId}">Emitir</button></td>
    `;
    tbody.appendChild(tr);
  });
  document.querySelectorAll('.holerite-btn').forEach(btn => {
    btn.addEventListener('click', () => downloadHolerite(mes, btn.dataset.id));
  });
}

function updateDeptoFilters() {
  const deptos = Array.from(new Set(state.funcionarios.map(f => f.departamento))).filter(Boolean);
  const funcSelect = document.getElementById('funcionarios-depto');
  const folhaSelect = document.getElementById('folha-depto');
  if (funcSelect) {
    funcSelect.innerHTML = '<option value="">Todos departamentos</option>';
    deptos.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d;
      opt.textContent = d;
      funcSelect.appendChild(opt);
    });
  }
  if (folhaSelect) {
    folhaSelect.innerHTML = '<option value="">Todos departamentos</option>';
    deptos.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d;
      opt.textContent = d;
      folhaSelect.appendChild(opt);
    });
  }
}

function renderGestao() {
  if (!state.gestao) return;
  document.getElementById('gestao-ativos').textContent = state.gestao.totalAtivos;
  document.getElementById('gestao-total').textContent = state.gestao.totalFuncionarios;
  document.getElementById('gestao-horas').textContent = state.gestao.totalHorasExtra;
  document.getElementById('gestao-proventos').textContent = brl(state.gestao.totalProventos);
  document.getElementById('gestao-descontos').textContent = brl(state.gestao.totalDescontos);
  document.getElementById('gestao-liquida').textContent = brl(state.gestao.totalLiquido);
}

function renderUsuarios() {
  const tbody = document.getElementById('usuarios-list');
  tbody.innerHTML = '';
  if (!state.users.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td class="py-2 text-slate-400" colspan="3">Sem acesso</td>';
    tbody.appendChild(tr);
    return;
  }
  state.users.forEach(u => {
    const tr = document.createElement('tr');
    tr.className = 'transition hover:bg-slate-50';
    tr.innerHTML = `
      <td class="py-2">${u.name}</td>
      <td>${u.email}</td>
      <td>${u.role}</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderHistorico() {
  const list = document.getElementById('historico-list');
  if (!list) return;
  list.innerHTML = '';
  if (!state.historico || !state.historico.length) {
    const li = document.createElement('li');
    li.className = 'text-slate-400';
    li.textContent = 'Sem histórico';
    list.appendChild(li);
    return;
  }
  state.historico.slice(0, 6).forEach(h => {
    const li = document.createElement('li');
    li.textContent = `${h.mes} (gerado em ${h.created_at.slice(0, 10)})`;
    list.appendChild(li);
  });
}

function renderDefinicoes() {
  if (!state.definicoes) return;
  const view = document.getElementById('definicoes-view');
  const inss = state.definicoes.regrasInss;
  const irrf = state.definicoes.regrasIRRF;
  view.innerHTML = `
    <div><strong>Teto INSS:</strong> ${brl(inss.teto)}</div>
    <div><strong>Faixas INSS:</strong> ${inss.faixa.join(', ')}</div>
    <div><strong>Limite Horas Extras:</strong> ${state.definicoes.limitesHorasExtras}</div>
    <div><strong>IRRF:</strong> ${irrf.map(r => `ate ${r.faixa} (${r.aliquota * 100}%)`).join(' | ')}</div>
  `;
}

function setupTabs() {
  const buttons = document.querySelectorAll('.tab-btn');
  const sections = document.querySelectorAll('.tab-section');
  function activate(tab) {
    sections.forEach(s => {
      const active = s.id === tab;
      s.classList.toggle('hidden', !active);
      if (active) s.classList.add('fade-in');
    });
    buttons.forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  }
  buttons.forEach(btn => {
    btn.addEventListener('click', () => activate(btn.dataset.tab));
  });
  activate('dashboard');
}

function setupForms() {
  const form = document.getElementById('funcionario-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.salarioBase = Number(data.salarioBase);
    data.horasExtra = Number(data.horasExtra || 0);
    data.comissao = Number(data.comissao || 0);
    data.iban = data.iban || null;
    data.email = data.email || null;
    data.telefone = data.telefone || null;
    data.tipoContrato = 'CLT';
    data.dataAdmissao = data.dataAdmissao || new Date().toISOString().slice(0, 10);
    if (data.id) {
      await fetchJSON(`/api/funcionarios/${data.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
    } else {
      await fetchJSON('/api/funcionarios', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
    }
    form.reset();
    resetFuncionarioForm();
    await carregarFuncionarios();
    await carregarGestao();
  });

  const defForm = document.getElementById('definicoes-form');
  defForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(defForm));
    const payload = {};
    if (data.teto) payload.regrasInss = { ...state.definicoes.regrasInss, teto: Number(data.teto) };
    if (data.limitesHorasExtras) payload.limitesHorasExtras = Number(data.limitesHorasExtras);
    await fetchJSON('/api/definicoes', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    defForm.reset();
    await carregarDefinicoes();
    await carregarGestao();
  });

  const mesInput = document.getElementById('folha-mes');
  const mesBtn = document.getElementById('folha-btn');
  mesInput.value = currentMonth();
  mesBtn.addEventListener('click', async () => {
    await carregarFolha(mesInput.value || currentMonth());
  });

  const dashMes = document.getElementById('dash-mes');
  const dashBtn = document.getElementById('dash-mes-btn');
  if (dashMes && dashBtn) {
    dashMes.value = currentMonth();
    dashBtn.addEventListener('click', async () => {
      await carregarDashboard(dashMes.value || currentMonth());
    });
  }

  document.getElementById('export-csv').addEventListener('click', () => {
    const mes = mesInput.value || currentMonth();
    downloadFile(`/api/export/folha/${mes}.csv`);
  });

  document.getElementById('export-xlsx').addEventListener('click', () => {
    const mes = mesInput.value || currentMonth();
    downloadFile(`/api/export/folha/${mes}.xlsx`);
  });

  const userForm = document.getElementById('usuario-form');
  userForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(userForm));
    await fetchJSON('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    userForm.reset();
    await carregarUsuarios();
  });

  const roleSelect = userForm.querySelector('select[name="role"]');
  const funcSelect = document.getElementById('usuario-funcionario');
  roleSelect.addEventListener('change', () => {
    const isFuncionario = roleSelect.value === 'funcionario';
    funcSelect.required = isFuncionario;
  });

  const loginForm = document.getElementById('login-form');
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(loginForm));
    try {
      const result = await fetchJSON('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      state.token = result.token;
      state.user = result.user;
      localStorage.setItem('token', state.token);
      hideLogin();
      setUserPill();
      await initData();
      applyRoleVisibility();
    } catch (err) {
      document.getElementById('login-error').textContent = 'Falha no login';
    }
  });

  document.getElementById('logout-btn').addEventListener('click', () => {
    localStorage.removeItem('token');
    state.token = null;
    state.user = null;
    showLogin();
    setUserPill();
  });

  document.getElementById('funcionario-cancel').addEventListener('click', () => {
    resetFuncionarioForm();
  });

  const brandingForm = document.getElementById('branding-form');
  const signatureForm = document.getElementById('signature-form');
  const dashLogoForm = document.getElementById('dash-logo-form');
  if (brandingForm) {
    brandingForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(brandingForm);
      await fetchJSON('/api/assets/logo', { method: 'POST', body: fd });
      brandingForm.reset();
    });
  }
  if (signatureForm) {
    signatureForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(signatureForm);
      await fetchJSON('/api/assets/signature', { method: 'POST', body: fd });
      signatureForm.reset();
    });
  }
  if (dashLogoForm) {
    dashLogoForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(dashLogoForm);
      await fetchJSON('/api/assets/logo', { method: 'POST', body: fd });
      dashLogoForm.reset();
    });
  }

  const autoMes = document.getElementById('auto-mes');
  const autoGerar = document.getElementById('auto-gerar');
  const autoNotify = document.getElementById('auto-notify');
  if (autoMes) autoMes.value = currentMonth();
  if (autoGerar) {
    autoGerar.addEventListener('click', async () => {
      const mes = autoMes.value || currentMonth();
      await fetchJSON(`/api/folha/generate/${mes}`, { method: 'POST' });
      await carregarDashboard(mes);
      await carregarFolha(mes);
      await carregarHistorico();
    });
  }
  if (autoNotify) {
    autoNotify.addEventListener('click', async () => {
      const mes = autoMes.value || currentMonth();
      await fetchJSON(`/api/folha/notify/${mes}`, { method: 'POST' });
    });
  }
}

function setupFilters() {
  const funcSearch = document.getElementById('funcionarios-search');
  const funcDepto = document.getElementById('funcionarios-depto');
  const funcStatus = document.getElementById('funcionarios-status');
  const folhaSearch = document.getElementById('folha-search');
  const folhaDepto = document.getElementById('folha-depto');

  if (funcSearch) funcSearch.addEventListener('input', (e) => {
    state.filters.funcSearch = e.target.value || '';
    renderFuncionarios();
  });
  if (funcDepto) funcDepto.addEventListener('change', (e) => {
    state.filters.funcDepto = e.target.value || '';
    renderFuncionarios();
  });
  if (funcStatus) funcStatus.addEventListener('change', (e) => {
    state.filters.funcStatus = e.target.value || '';
    renderFuncionarios();
  });
  if (folhaSearch) folhaSearch.addEventListener('input', (e) => {
    state.filters.folhaSearch = e.target.value || '';
    renderFolha();
  });
  if (folhaDepto) folhaDepto.addEventListener('change', (e) => {
    state.filters.folhaDepto = e.target.value || '';
    renderFolha();
  });
}

async function downloadFile(url) {
  const headers = state.token ? { Authorization: `Bearer ${state.token}` } : {};
  const res = await fetch(url, { headers });
  if (!res.ok) return;
  const blob = await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  const filename = res.headers.get('Content-Disposition')?.split('filename=')[1]?.replaceAll('"', '') || 'download';
  link.download = filename;
  link.click();
}

async function downloadHolerite(mes, funcionarioId) {
  await downloadFile(`/api/holerite/${mes}/${funcionarioId}.pdf`);
}

async function initData() {
  const role = state.user?.role;
  await carregarFuncionarios();
  await carregarFolha(currentMonth());
  await carregarDashboard(currentMonth());

  if (['admin', 'gestor', 'rh'].includes(role)) {
    await carregarDefinicoes();
    await carregarGestao();
    await carregarHistorico();
  }
  if (role === 'admin') {
    await carregarUsuarios();
  }
}

async function init() {
  setupTabs();
  setupForms();
  setupFilters();
  if (!state.token) {
    showLogin();
    return;
  }
  try {
    const me = await fetchJSON('/api/auth/me');
    state.user = me.user;
    await initData();
    setUserPill();
    applyRoleVisibility();
    setInterval(() => {
      if (state.user) {
        carregarDashboard(state.dashboard.mes || currentMonth());
      }
    }, 120000);
  } catch (err) {
    showLogin();
  }
}

init();

async function sendWhatsapp(id) {
  const mes = document.getElementById('folha-mes')?.value || currentMonth();
  try {
    await fetchJSON(`/api/funcionarios/${id}/whatsapp?mes=${mes}`, { method: 'POST' });
    alert('Mensagem enviada no WhatsApp.');
  } catch (err) {
    alert('Falha ao enviar WhatsApp. Verifique telefone e configuracao do Twilio.');
  }
}

function startEditFuncionario(id) {
  const f = state.funcionarios.find(x => x.id === id);
  if (!f) return;
  const form = document.getElementById('funcionario-form');
  form.nome.value = f.nome;
  form.cargo.value = f.cargo;
  form.departamento.value = f.departamento;
  form.salarioBase.value = f.salarioBase;
  form.horasExtra.value = f.horasExtra || 0;
  form.comissao.value = f.comissao || 0;
  form.iban.value = f.iban || '';
  form.dataAdmissao.value = f.dataAdmissao || '';
  form.email.value = f.email || '';
  form.telefone.value = f.telefone || '';
  form.status.value = f.status || 'ativo';
  form.id.value = f.id;
  document.getElementById('funcionario-form-title').textContent = 'Editar Funcionario';
  document.getElementById('funcionario-cancel').classList.remove('hidden');
}

function resetFuncionarioForm() {
  const form = document.getElementById('funcionario-form');
  form.reset();
  form.id.value = '';
  document.getElementById('funcionario-form-title').textContent = 'Adicionar Funcionario';
  document.getElementById('funcionario-cancel').classList.add('hidden');
}

function renderFuncionarioSelect() {
  const select = document.getElementById('usuario-funcionario');
  if (!select) return;
  select.innerHTML = '<option value="">Vincular funcionario (opcional)</option>';
  state.funcionarios.forEach(f => {
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.textContent = `${f.nome} (${f.id})`;
    select.appendChild(opt);
  });
}

function applyRoleVisibility() {
  const role = state.user?.role;
  if (!role) return;
  if (role === 'funcionario') {
    document.querySelectorAll('[data-tab="gestao"]').forEach(el => el.classList.add('hidden'));
    document.querySelectorAll('[data-tab="definicoes"]').forEach(el => el.classList.add('hidden'));
  }
  if (role !== 'admin') {
    document.getElementById('usuarios-list').closest('.rounded-2xl').classList.add('hidden');
    document.getElementById('usuario-form').closest('.rounded-2xl').classList.add('hidden');
  }
  if (!['admin', 'rh'].includes(role)) {
    document.getElementById('funcionario-form').closest('.rounded-2xl').classList.add('hidden');
  }
  if (role === 'funcionario') {
    document.getElementById('export-csv').classList.add('hidden');
    document.getElementById('export-xlsx').classList.add('hidden');
  }
  if (!['admin', 'rh'].includes(role)) {
    const dashLogo = document.getElementById('dash-logo-form');
    if (dashLogo) dashLogo.closest('.card').classList.add('hidden');
  }
}

function renderDashboard() {
  const mes = state.dashboard.mes || currentMonth();
  const folha = state.dashboard.folha?.folha || [];
  const prev = state.dashboard.prev?.folha || [];
  const totalProventos = folha.reduce((a, b) => a + (b.totalProventos || 0), 0);
  const totalDescontos = folha.reduce((a, b) => a + (b.totalDescontos || 0), 0);
  const totalLiquido = folha.reduce((a, b) => a + (b.salarioLiquido || 0), 0);
  const prevProventos = prev.reduce((a, b) => a + (b.totalProventos || 0), 0);
  const prevDescontos = prev.reduce((a, b) => a + (b.totalDescontos || 0), 0);
  const prevLiquido = prev.reduce((a, b) => a + (b.salarioLiquido || 0), 0);

  const dashMesInput = document.getElementById('dash-mes');
  if (dashMesInput && dashMesInput.value !== mes) dashMesInput.value = mes;
  document.getElementById('dash-proventos').textContent = brl(totalProventos);
  document.getElementById('dash-descontos').textContent = brl(totalDescontos);
  document.getElementById('dash-liquida').textContent = brl(totalLiquido);

  const delta = (curr, prevVal) => {
    const diff = curr - prevVal;
    const sign = diff >= 0 ? '+' : '-';
    return `${sign}${brl(Math.abs(diff))} vs mês anterior`;
  };
  document.getElementById('dash-proventos-delta').textContent = delta(totalProventos, prevProventos);
  document.getElementById('dash-descontos-delta').textContent = delta(totalDescontos, prevDescontos);
  document.getElementById('dash-liquida-delta').textContent = delta(totalLiquido, prevLiquido);

  if (state.gestao) {
    document.getElementById('dash-ativos').textContent = state.gestao.totalAtivos;
    document.getElementById('dash-total').textContent = state.gestao.totalFuncionarios;
    document.getElementById('dash-inativos').textContent = state.gestao.totalInativos;
    document.getElementById('dash-horas').textContent = state.gestao.totalHorasExtra;
    const pct = state.gestao.totalFuncionarios ? (state.gestao.totalAtivos / state.gestao.totalFuncionarios) : 0;
    document.getElementById('dash-bar-ativos').style.width = `${Math.round(pct * 100)}%`;
  } else {
    document.getElementById('dash-ativos').textContent = folha.length;
    document.getElementById('dash-total').textContent = folha.length;
    document.getElementById('dash-inativos').textContent = 0;
    document.getElementById('dash-horas').textContent = '-';
    document.getElementById('dash-bar-ativos').style.width = '100%';
  }

  renderDashboardCharts({ mes, folha, prev });
}

function renderDashboardCharts({ mes, folha, prev }) {
  const canvasComp = document.getElementById('dash-chart-comparativo');
  const canvasDist = document.getElementById('dash-chart-distribuicao');
  const canvasTrend = document.getElementById('dash-chart-tendencia');
  if (!canvasComp || !canvasDist) return;

  const totals = (list) => ({
    proventos: list.reduce((a, b) => a + (b.totalProventos || 0), 0),
    descontos: list.reduce((a, b) => a + (b.totalDescontos || 0), 0),
    liquido: list.reduce((a, b) => a + (b.salarioLiquido || 0), 0)
  });
  const curr = totals(folha);
  const prevTot = totals(prev);
  const prevMes = previousMonth(mes);

  animateChart(600, (p) => {
    drawBarChart(canvasComp, {
      labels: [prevMes, mes],
      series: [
      { name: 'Líquido', values: [prevTot.liquido, curr.liquido], color: '#2563eb' },
      { name: 'Salários', values: [prevTot.proventos, curr.proventos], color: '#64748b' },
      { name: 'Descontos', values: [prevTot.descontos, curr.descontos], color: '#94a3b8' }
    ],
    progress: p
  });
  });

  animateChart(600, (p) => {
    drawDonut(canvasDist, [
      { label: 'Salários', value: curr.proventos, color: '#64748b' },
      { label: 'Descontos', value: curr.descontos, color: '#94a3b8' }
    ], p);
  });

  if (canvasTrend) {
    const trend = state.dashboard.trend || [];
    animateChart(600, (p) => {
      drawLineChart(canvasTrend, trend, p);
    });
  }
}

function animateChart(duration, draw) {
  const start = performance.now();
  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    draw(eased);
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function drawBarChart(canvas, { labels, series, progress = 1 }) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width = canvas.clientWidth;
  const h = canvas.height = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);

  const padding = 30;
  const chartW = w - padding * 2;
  const chartH = h - padding * 2;
  const max = Math.max(...series.flatMap(s => s.values), 1);
  const groupCount = labels.length;
  const barWidth = chartW / (groupCount * series.length + (groupCount - 1)) * 0.9;

  ctx.strokeStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.moveTo(padding, h - padding);
  ctx.lineTo(w - padding, h - padding);
  ctx.stroke();

  labels.forEach((label, i) => {
    const groupX = padding + i * (series.length * barWidth + barWidth);
    series.forEach((s, j) => {
      const val = s.values[i];
      const barH = (val / max) * (chartH - 10) * progress;
      const x = groupX + j * barWidth;
      const y = h - padding - barH;
      ctx.fillStyle = s.color;
      ctx.fillRect(x, y, barWidth * 0.8, barH);
    });
    ctx.fillStyle = '#64748b';
    ctx.font = '10px IBM Plex Sans';
    ctx.fillText(label, groupX, h - 10);
  });
}

function drawDonut(canvas, items, progress = 1) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width = canvas.clientWidth;
  const h = canvas.height = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);
  const total = items.reduce((a, b) => a + b.value, 0) || 1;
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 3;
  let start = -Math.PI / 2;
  items.forEach(it => {
    const angle = (it.value / total) * Math.PI * 2 * progress;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.fillStyle = it.color;
    ctx.arc(cx, cy, r, start, start + angle);
    ctx.closePath();
    ctx.fill();
    start += angle;
  });
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';

  ctx.fillStyle = '#334155';
  ctx.font = '10px IBM Plex Sans';
  let y = 12;
  items.forEach(it => {
    ctx.fillStyle = it.color;
    ctx.fillRect(10, y, 10, 10);
    ctx.fillStyle = '#334155';
    ctx.fillText(it.label, 26, y + 9);
    y += 16;
  });
}

function drawLineChart(canvas, data, progress = 1) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width = canvas.clientWidth;
  const h = canvas.height = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);

  if (!data.length) return;
  const padding = 30;
  const chartW = w - padding * 2;
  const chartH = h - padding * 2;
  const max = Math.max(...data.map(d => d.liquido || 0), 1);

  ctx.strokeStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.moveTo(padding, h - padding);
  ctx.lineTo(w - padding, h - padding);
  ctx.stroke();

  ctx.strokeStyle = '#2563eb';
  ctx.lineWidth = 2;
  ctx.beginPath();
  data.forEach((d, i) => {
    const x = padding + (i / (data.length - 1)) * chartW;
    const y = h - padding - ((d.liquido / max) * chartH * progress);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = '#2563eb';
  data.forEach((d, i) => {
    const x = padding + (i / (data.length - 1)) * chartW;
    const y = h - padding - ((d.liquido / max) * chartH * progress);
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '10px IBM Plex Sans';
    ctx.fillStyle = '#64748b';
    ctx.fillText(d.mes, x - 12, h - 10);
    ctx.fillStyle = '#2563eb';
  });
}
