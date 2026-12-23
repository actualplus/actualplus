'use strict';
// Agendamentos sintéticos, passados pelo módulo REAL (actual/agendamentos.js) sobre o
// schema real do Actual: a fixture descreve agendamentos com formas variadas
// (maioria mensal, um terço anual, semanais, um a cada seis meses, um único, valor
// aproximado, fim de semana para antes e para depois, término por data, atrasado,
// pago por vínculo, um que termina no mês, uma transferência entre contas do
// orçamento e concluídos) e a saída é o que a página recebe em produção. Nomes e
// valores são de demonstração.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../../config/config.js');
const dates = require('../../lib/dates.js');
const { _occurrencesInWindow } = require('../../actual/cash-events.js');
const { fetchSchedulesPage } = require('../../actual/agendamentos.js');

const SCHEMA = path.join(__dirname, '..', '..', 'tests', 'fixtures', 'actual-schema.sql');

const ACCOUNTS = [
  ['aurora', 'Banco Aurora', 0], ['coral', 'Nubank Roxinho', 0], ['horizonte', 'Cartão Horizonte', 0],
  ['sol', 'Carteira Sol', 0], ['longo', 'Carteira de longo prazo', 1], ['reserva', 'Reserva imediata', 1],
];
const GROUPS = [
  ['g_rec', 'Receitas', 1], ['g_casa', '🏠 Moradia', 0], ['g_contas', '📱 Contas', 0], ['g_saude', '🩺 Saúde', 0],
  ['g_edu', '🎓 Educação', 0], ['g_carro', '🚗 Transporte', 0], ['g_lazer', '🎉 Lazer', 0], ['g_familia', '👪 Família', 0],
  ['g_xfers', '🔄 Xfers', 0],
];
const CATEGORIES = [
  ['salario', '💼 Salário', 'g_rec'], ['beneficio', '🍽️ Benefícios', 'g_rec'],
  ['aluguel', '🏠 Aluguel', 'g_casa'], ['condominio', '🏢 Condomínio', 'g_casa'], ['energia', '💡 Energia', 'g_casa'],
  ['manut', '🔧 Manutenção da casa', 'g_casa'], ['seguro-casa', '🛡️ Seguro residencial', 'g_casa'],
  ['iptu', '🏛️ IPTU', 'g_casa'], ['financ', '🏦 Financiamento', 'g_casa'],
  ['internet', '🌐 Internet', 'g_contas'], ['telefone', '📱 Telefone', 'g_contas'], ['emprest', '💳 Empréstimos', 'g_contas'],
  ['plano', '🩺 Plano de saúde', 'g_saude'], ['faculdade', '🎓 Educação', 'g_edu'],
  ['ipva', '🚗 Impostos do carro', 'g_carro'], ['seguro-carro', '🚗 Seguro do carro', 'g_carro'],
  ['revisao', '🔧 Manutenção do carro', 'g_carro'],
  ['academia', '🏋️ Academia', 'g_lazer'], ['streaming', '📺 Streaming', 'g_lazer'], ['assin', '☁️ Assinaturas', 'g_lazer'],
  ['presentes', '🎁 Presentes', 'g_lazer'], ['mercado', '🥬 Mercado', 'g_casa'],
  ['filhos', '🧒 Filhos', 'g_familia'], ['tarifas', '💳 Tarifas', 'g_familia'], ['eletro', '📺 Eletrônicos', 'g_familia'],
  ['invest', 'Investimentos', 'g_xfers'], ['economias', 'Economias', 'g_xfers'],
];

/** O dia vem de `start`; o primeiro argumento só deixa a tabela legível. */
const monthly = (_day, start, extra = {}) => ({ frequency: 'monthly', interval: 1, start, patterns: [], endMode: 'never', ...extra });
const weekly = start => ({ frequency: 'weekly', interval: 1, start, patterns: [], endMode: 'never' });
const yearly = start => ({ frequency: 'yearly', interval: 1, start, patterns: [], endMode: 'never' });
const AFTER = { skipWeekend: true, weekendSolveMode: 'after' };
const BEFORE = { skipWeekend: true, weekendSolveMode: 'before' };

/** [id, nome, categoria, conta, valor (centavos), regra | data única, extras] */
const SCHEDULES = [
  ['aluguel', 'Aluguel', 'aluguel', 'aurora', -240000, monthly(5, '2026-01-05'), { paid: [20260605] }],
  ['condominio', 'Condomínio Residencial', 'condominio', 'aurora', -68000, monthly(15, '2026-01-15', AFTER),
    { approx: true, paid: [20260515, 20260415, 20260316, 20260216], paidAmounts: [-71400, -71600, -71500, -68000] }],
  ['energia', 'Energia Local', 'energia', 'aurora', -24000, monthly(10, '2026-01-10'), { approx: true, overdue: true }],
  ['internet', 'Internet residencial 600 MB', 'internet', 'horizonte', -12990, monthly(12, '2026-01-12'), { paid: [20260512] }],
  ['plano', 'Plano de saúde familiar', 'plano', 'aurora', -118000, monthly(18, '2026-01-18')],
  ['faculdade', 'Faculdade — mensalidade', 'faculdade', 'coral', -134000,
    monthly(12, '2026-02-12', { endMode: 'on_date', endDate: '2027-06-30' })],
  ['celular', 'Celular', 'telefone', 'horizonte', -6990, monthly(22, '2026-01-22')],
  ['financ', 'Financiamento habitacional', 'financ', 'aurora', -192000,
    monthly(20, '2026-01-20', { ...AFTER, endMode: 'on_date', endDate: '2041-03-20' }), { approx: true }],
  ['credito', 'Crédito parcelado', 'emprest', 'coral', -41237,
    monthly(25, '2025-06-25', { endMode: 'after_n_occurrences', endOccurrences: 24 })],
  ['geladeira', 'Parcelas da geladeira', 'eletro', 'horizonte', -38990,
    monthly(25, '2025-07-25', { endMode: 'on_date', endDate: '2026-06-25' })],
  ['academia', 'Academia Movimento', 'academia', 'horizonte', -13990, monthly(3, '2026-01-03'), { paid: [20260603] }],
  ['video', 'Vídeo Online', 'streaming', 'horizonte', -4490, monthly(9, '2026-01-09'), { paid: [20260609] }],
  ['musica', 'Música Online', 'streaming', 'horizonte', -2190, monthly(14, '2026-01-14')],
  ['nuvem', 'Nuvem Pessoal', 'assin', 'horizonte', -1490, monthly(2, '2026-01-02'), { paid: [20260602] }],
  ['assistente', 'Assistente digital', 'assin', 'horizonte', -11000, monthly(27, '2026-01-27'), { approx: true }],
  ['ap-reserva', 'Aporte da Reserva', 'economias', 'aurora', -50000, monthly(6, '2026-01-06'), { payee: 'p_reserva', paid: [20260606] }],
  ['ap-invest', 'Aporte de Investimentos', 'invest', 'aurora', -100000, monthly(6, '2026-01-06'), { payee: 'p_longo', paid: [20260606] }],
  ['fatura', 'Fatura Cartão Horizonte', null, 'aurora', -320000, monthly(20, '2026-01-20'), { payee: 'p_horizonte' }],
  ['diarista', 'Diarista', 'aluguel', 'aurora', -18000, weekly('2025-01-03'), { paid: [20260605] }],
  ['feira', 'Feira', 'mercado', 'coral', -15000, weekly('2025-01-04'), { approx: true, paid: [20260606] }],
  ['mesada', 'Mesada', 'filhos', 'coral', -5000, weekly('2025-01-06'), { paid: [20260608] }],
  ['revisao', 'Revisão do carro', 'revisao', 'horizonte', -90000,
    { frequency: 'monthly', interval: 6, start: '2025-10-20', patterns: [], endMode: 'never' }, { approx: true }],
  // Valor zero: a base real tem agendamento sem valor preenchido.
  ['aporte-extra', 'Aporte extra', 'invest', 'aurora', 0,
    { frequency: 'monthly', interval: 6, start: '2026-01-25', patterns: [], endMode: 'never' }, { payee: 'p_longo' }],
  ['ipva', 'IPVA', 'ipva', 'aurora', -214000, yearly('2026-01-20')],
  ['matricula', 'Matrícula da faculdade', 'faculdade', 'coral', -134000, yearly('2026-01-15')],
  ['material', 'Material escolar', 'faculdade', 'horizonte', -90000, yearly('2026-01-25'), { approx: true }],
  ['iptu', 'IPTU', 'iptu', 'aurora', -186000, yearly('2026-02-10')],
  ['anuidade', 'Anuidade Cartão Horizonte', 'tarifas', 'horizonte', -48000, yearly('2026-03-15')],
  ['seguro-casa', 'Seguro residencial', 'seguro-casa', 'aurora', -42000, yearly('2026-05-12')],
  ['licenc', 'Licenciamento do carro', 'ipva', 'aurora', -16022, yearly('2026-05-28')],
  ['video-anual', 'Assinatura de vídeo anual', 'streaming', 'horizonte', -16680, yearly('2025-07-04')],
  ['seguro-carro', 'Seguro do carro', 'seguro-carro', 'aurora', -276000, yearly('2025-08-15')],
  ['ar', 'Revisão do ar-condicionado', 'manut', 'coral', -32000, yearly('2025-10-26')],
  ['dominio', 'Domínio e hospedagem', 'assin', 'horizonte', -38900, yearly('2025-11-09')],
  ['natal', 'Presentes de Natal', 'presentes', 'horizonte', -150000, yearly('2025-12-15'), { approx: true }],
  ['notebook', 'Conserto do notebook', 'manut', 'horizonte', -85000, '2026-06-23'],
  ['salario', 'Salário', 'salario', 'aurora', 1185000, monthly(30, '2026-01-30', BEFORE)],
  ['va', 'Vale-alimentação', 'beneficio', 'sol', 110000, monthly(1, '2026-01-01'), { paid: [20260601] }],
  ['13a', '13º salário — 1ª parcela', 'salario', 'aurora', 592500, yearly('2025-11-30'), { approx: true }],
  ['13b', '13º salário — 2ª parcela', 'salario', 'aurora', 592500, yearly('2025-12-18'), { approx: true }],
  ['ferias', 'Férias — 1/3', 'salario', 'aurora', 395000, yearly('2025-07-05'), { approx: true }],
  ['tv', 'Parcelas da TV', 'eletro', 'horizonte', -29900,
    monthly(10, '2025-04-10', { endMode: 'after_n_occurrences', endOccurrences: 12 }), { completed: 20260310, paid: [20260310] }],
  ['ingles', 'Curso de inglês', 'faculdade', 'coral', -38000,
    monthly(8, '2025-05-08', { endMode: 'on_date', endDate: '2026-04-30' }), { completed: 20260408, paid: [20260408] }],
  ['seguro-viagem', 'Seguro viagem', 'tarifas', 'horizonte', -21000, '2026-02-14', { completed: 20260214, paid: [20260214] }],
];

/**
 * Próxima data (YYYYMMDD) pela mesma expansão da timeline: a primeira ocorrência a
 * partir de hoje, depois das pagas; a atrasada fica na data em que venceu.
 * @param {any} rule @param {any} extra @param {number} todayInt
 */
function _nextDate(rule, extra, todayInt) {
  if (typeof rule === 'string') return Number(rule.replace(/-/g, ''));
  if (extra.completed) return extra.completed;
  const row = { _date: JSON.stringify(rule), next_date: Number(rule.start.replace(/-/g, '')) };
  const from = extra.overdue ? todayInt - 5 : todayInt;
  const paid = new Set(extra.paid || []);
  return _occurrencesInWindow(row, from, 20991231)
    .map(occurrence => occurrence.originalDueDateInt)
    .find(dateInt => !paid.has(dateInt)) ?? 20991231;
}

/** @param {any} db */
function _seedCatalog(db) {
  const account = db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, 0, 0)');
  for (const row of ACCOUNTS) account.run(...row);
  const group = db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, 0)');
  for (const row of GROUPS) group.run(...row);
  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, 0)');
  const mapping = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)');
  for (const [id, name, grp] of CATEGORIES) {
    category.run(id, name, grp, grp === 'g_rec' ? 1 : 0);
    mapping.run(id, id);
  }
  const payee = db.prepare('INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)');
  const payeeMapping = db.prepare('INSERT INTO payee_mapping (id, targetId) VALUES (?, ?)');
  for (const [id, acct] of [['p_loja', null], ['p_horizonte', 'horizonte'], ['p_longo', 'longo'], ['p_reserva', 'reserva']]) {
    payee.run(id, acct ? null : 'Loja Exemplo', acct);
    payeeMapping.run(id, id);
  }
}

/** @param {any} db @param {number} todayInt */
function _seedSchedules(db, todayInt) {
  const rule = db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, NULL, ?, ?)');
  const schedule = db.prepare('INSERT INTO schedules (id, rule, active, completed, name) VALUES (?, ?, 1, ?, ?)');
  const next = db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`);
  const paths = db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)');
  const txn = db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, 0)`);
  for (const [id, name, category, acct, amount, date, extra = {}] of SCHEDULES) {
    const conditions = [
      { field: 'payee', op: 'is', value: extra.payee ?? 'p_loja' },
      { field: 'account', op: 'is', value: acct },
      { field: 'amount', op: extra.approx ? 'isapprox' : 'is', value: amount },
      { field: 'date', op: 'isapprox', value: date },
    ];
    const actions = category ? [{ field: 'category', op: 'set', value: category }] : [];
    rule.run(`r_${id}`, JSON.stringify(conditions), JSON.stringify(actions));
    schedule.run(id, `r_${id}`, extra.completed ? 1 : 0, name);
    const nextInt = _nextDate(date, extra, todayInt);
    next.run(`nd_${id}`, id, nextInt, nextInt);
    paths.run(id, '$[0]', '$[1]', '$[2]', '$[3]');
    (extra.paid || []).forEach((/** @type {number} */ day, /** @type {number} */ i) =>
      txn.run(`t_${id}_${day}`, acct, category, extra.paidAmounts?.[i] ?? amount, day, id));
  }
}

/** Fixos e Gasto livre por nome de grupo, só enquanto o módulo lê a configuração. */
const PILLAR_CONFIG = {
  fixedCategories: ['🏠 Moradia', '📱 Contas', '🩺 Saúde', '🎓 Educação', '🚗 Transporte'],
  guiltFreeCategories: ['🎉 Lazer'],
};

/** @param {Date} [now] */
function buildAgendamentosFixture(now = new Date('2026-06-12T14:00:00')) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-agendamentos-fixture-'));
  const db = new Database(path.join(tmpDir, 'db.sqlite'));
  const ab = /** @type {any} */ (config.actualBudget);
  const saved = { fixedCategories: ab.fixedCategories, guiltFreeCategories: ab.guiltFreeCategories };
  try {
    db.exec(fs.readFileSync(SCHEMA, 'utf8'));
    _seedCatalog(db);
    _seedSchedules(db, dates.abDateInt(now));
    Object.assign(ab, PILLAR_CONFIG);
    const page = fetchSchedulesPage(db, now);
    /** @param {{id: string, name: string}|null} account */
    const withType = account => (account
      ? { ...account, type: account.name.startsWith('Cartão') ? 'creditCard' : 'checking' } : null);
    return {
      ok: true,
      ...page,
      items: page.items.map(item => ({ ...item, account: withType(item.account) })),
      completed: page.completed.map(item => ({ ...item, account: withType(item.account) })),
    };
  } finally {
    Object.assign(ab, saved);
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { buildAgendamentosFixture };
