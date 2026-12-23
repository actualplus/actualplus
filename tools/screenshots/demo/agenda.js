'use strict';
// @ts-check
// Agendamentos e orçamento do dataset das capturas (persona em `ledger.js`). Os
// agendamentos são os mesmos compromissos que o livro já pagou — cada lançamento
// pago carrega o id do agendamento —, e é deles que a Projeção tira os 12 meses à
// frente: salários, contas fixas, IPVA/IPTU/matrícula em janeiro, material em
// fevereiro, seguro em outubro, 13º em novembro e dezembro, férias.

const { monthRange } = require('./catalog.js');
const { monthlySlip, payslips } = require('./payroll.js');

const monthly = (start, extra = {}) => ({ frequency: 'monthly', interval: 1, start, patterns: [], endMode: 'never', ...extra });
const yearly = start => ({ frequency: 'yearly', interval: 1, start, patterns: [], endMode: 'never' });
const BEFORE = { skipWeekend: true, weekendSolveMode: 'before' };

const thirteenth = payslips().filter(s => s.tipo === 'decimoTerceiro');
const vacation = payslips().find(s => s.tipo === 'ferias');

/**
 * [id, nome, categoria, conta, valor, regra, extras]. `transfer` é a conta de
 * destino (aporte, repasse, fatura); `approx` marca valor que varia.
 * @type {Array<[string, string, string|null, string, number, any, Record<string, any>?]>}
 */
const SCHEDULES = [
  ['sal-a', 'Salário — Vértice Engenharia', 'c_salario', 'aurora', monthlySlip('2026-05').liquido,
    monthly('2025-06-05', BEFORE), { payee: 'Vértice Engenharia', approx: true }],
  ['sal-b', 'Salário — Hospital Jardim das Flores', 'c_salario', 'coral', 551000, monthly('2025-06-05', BEFORE),
    { payee: 'Hospital Jardim das Flores' }],
  ['aluguel', 'Aluguel da sala comercial', 'c_aluguel', 'coral', 85000, monthly('2025-06-08', BEFORE), { payee: 'Imobiliária Central' }],
  ['rendimento', 'Rendimento da conta', 'c_rendimentos', 'aurora', 22000, monthly('2025-06-01'), { payee: 'Banco Aurora', approx: true }],
  ['financ', 'Financiamento habitacional', 'c_financ', 'aurora', -222000,
    monthly('2025-06-10', { ...BEFORE, endMode: 'on_date', endDate: '2057-07-10' }), { payee: 'Banco Aurora', approx: true }],
  ['condominio', 'Condomínio', 'c_condominio', 'aurora', -72000, monthly('2025-06-10', BEFORE), { payee: 'Condomínio Residencial' }],
  ['escola', 'Mensalidade escolar', 'c_escola', 'coral', -136000, monthly('2025-06-10', BEFORE), { payee: 'Colégio Horizonte' }],
  ['natacao', 'Natação', 'c_natacao', 'coral', -18000, monthly('2025-06-05', BEFORE), { payee: 'Clube Aquático' }],
  ['plano', 'Plano de saúde familiar', 'c_plano', 'aurora', -132000, monthly('2025-06-10', BEFORE), { payee: 'Saúde Integral' }],
  ['energia', 'Energia', 'c_energia', 'aurora', -26000, monthly('2025-06-18', BEFORE), { payee: 'Energia Local', approx: true }],
  ['agua', 'Água e esgoto', 'c_agua', 'aurora', -10800, monthly('2025-06-20', BEFORE), { payee: 'Saneamento Municipal', approx: true }],
  ['gas', 'Gás encanado', 'c_gas', 'aurora', -7200, monthly('2025-06-22', BEFORE), { payee: 'Gás Encanado', approx: true }],
  ['credito', 'Crédito pessoal', 'c_emprestimo', 'coral', -48630,
    monthly('2025-06-05', { ...BEFORE, endMode: 'on_date', endDate: '2026-12-31' }), { payee: 'Banco Horizonte' }],
  ['nuvem', 'Nuvem Pessoal', 'c_streaming', 'cartao', -990, monthly('2025-06-02'), { payee: 'Nuvem Pessoal' }],
  ['video', 'Vídeo Online', 'c_streaming', 'cartao', -4490, monthly('2025-06-08'), { payee: 'Vídeo Online' }],
  ['musica', 'Música Online', 'c_streaming', 'cartao', -2190, monthly('2025-06-14'), { payee: 'Música Online' }],
  ['celular', 'Celulares', 'c_celular', 'cartao', -10980, monthly('2025-06-12'), { payee: 'Operadora Conecta' }],
  ['internet', 'Internet residencial', 'c_internet', 'cartao', -11990, monthly('2025-06-15'), { payee: 'Internet residencial' }],
  ['aporte-invest', 'Aporte — Tesouro e CDB', 'c_invest', 'aurora', -70000, monthly('2025-06-06', BEFORE), { transfer: 'longo' }],
  ['aporte-reserva', 'Aporte da reserva', 'c_reserva', 'aurora', -50000, monthly('2025-06-06', BEFORE), { transfer: 'reserva' }],
  ['repasse', 'Repasse para a conta da casa', null, 'coral', -300000, monthly('2025-06-06', BEFORE), { transfer: 'aurora' }],
  ['fatura', 'Fatura do Cartão Coral', null, 'aurora', -380000, monthly('2025-06-05', BEFORE), { transfer: 'cartao', approx: true }],
  ['ipva', 'IPVA — cota única', 'c_ipva', 'aurora', -238000, yearly('2026-01-12'), { payee: 'Secretaria da Fazenda', approx: true }],
  ['licenciamento', 'Licenciamento do carro', 'c_ipva', 'aurora', -16000, yearly('2026-01-12'), { payee: 'Secretaria da Fazenda' }],
  ['iptu', 'IPTU — cota única', 'c_iptu', 'aurora', -195000, yearly('2026-01-15'), { payee: 'Prefeitura Municipal', approx: true }],
  ['matricula', 'Matrícula escolar', 'c_escola', 'coral', -136000, yearly('2026-01-08'), { payee: 'Colégio Horizonte' }],
  ['material', 'Material escolar', 'c_material', 'cartao', -135000, yearly('2026-02-03'), { payee: 'Papelaria Escolar', approx: true }],
  ['seguro', 'Seguro do carro', 'c_seguro', 'aurora', -318000, yearly('2025-10-15'), { payee: 'Seguradora Horizonte', approx: true }],
  ['13-a-1', '13º salário dela — 1ª parcela', 'c_extra', 'aurora', thirteenth[0].liquido, yearly('2025-11-28'),
    { payee: 'Vértice Engenharia', approx: true }],
  ['13-a-2', '13º salário dela — 2ª parcela', 'c_extra', 'aurora', thirteenth[1].liquido, yearly('2025-12-19'),
    { payee: 'Vértice Engenharia', approx: true }],
  ['13-b-1', '13º salário dele — 1ª parcela', 'c_extra', 'coral', 266000, yearly('2025-11-28'),
    { payee: 'Hospital Jardim das Flores', approx: true }],
  ['13-b-2', '13º salário dele — 2ª parcela', 'c_extra', 'coral', 214000, yearly('2025-12-19'),
    { payee: 'Hospital Jardim das Flores', approx: true }],
  ['ferias-b', 'Férias dele — 1/3', 'c_extra', 'coral', 178000, yearly('2025-07-01'), { payee: 'Hospital Jardim das Flores', approx: true }],
  ['ferias-a', 'Férias dela — 1/3', 'c_extra', 'aurora', vacation.liquido, yearly('2026-04-01'), { payee: 'Vértice Engenharia', approx: true }],
];

/** Orçado típico por categoria (centavos/mês) e os meses que pedem mais. O orçado
 * fica perto da média do que o livro gasta: há meses abaixo e meses acima dele. Nas
 * dívidas, o orçado é a parte que é despesa (juros e seguro); a amortização é
 * transferência para a conta do empréstimo e não entra no realizado. */
const BUDGET_BASE = {
  c_salario: 1320000, c_financ: 164000, c_condominio: 72000, c_energia: 27000, c_agua: 11000, c_gas: 7500,
  c_internet: 12000, c_celular: 11000, c_mercado: 190000, c_padaria: 23000, c_plano: 132000, c_farmacia: 23000,
  c_escola: 136000, c_natacao: 18000, c_combustivel: 45000, c_emprestimo: 9000, c_restaurantes: 62000,
  c_delivery: 29000, c_streaming: 7700, c_passeios: 50000, c_roupas: 10000, c_presentes: 5000, c_casa: 15000,
  c_cabelo: 12500, c_invest: 70000, c_reserva: 50000,
};
/** @type {Record<string, Record<string, number>>} */
const BUDGET_SEASON = {
  '01': { c_ipva: 254000, c_iptu: 195000, c_escola: 272000, c_viagens: 60000, c_energia: 31000, c_invest: 0, c_reserva: 0 },
  '02': { c_material: 180000, c_roupas: 40000, c_passeios: 95000, c_energia: 31000, c_dentista: 120000, c_reserva: 0 },
  '03': { c_energia: 31000 },
  '04': { c_extra: vacation.liquido, c_presentes: 15000 },
  '05': { c_presentes: 25000 },
  '06': { c_presentes: 20000, c_passeios: 65000 },
  '07': { c_extra: 178000, c_viagens: 100000, c_roupas: 26000 },
  '08': { c_presentes: 18000 },
  '10': { c_seguro: 320000, c_presentes: 25000, c_manut: 50000 },
  '11': { c_extra: thirteenth[0].liquido + 266000, c_roupas: 40000 },
  '12': { c_extra: thirteenth[1].liquido + 214000, c_presentes: 120000, c_mercado: 230000, c_viagens: 60000,
    c_energia: 31000 },
};

/** Orçamento (Tracking) de jun/25 a dez/26: a Projeção usa o orçado enquanto ele existe.
 * @returns {Record<string, Record<string, number>>} mês → categoria → centavos */
function budgets() {
  /** @type {Record<string, Record<string, number>>} */
  const out = {};
  for (const month of monthRange('2025-06', '2026-12')) {
    /** @type {Record<string, number>} */
    const cells = { ...BUDGET_BASE, ...BUDGET_SEASON[month.slice(5)] };
    if (month < '2026-01') {
      Object.assign(cells, { c_salario: 1270000, c_condominio: 69000, c_escola: 129000, c_financ: 167000, c_emprestimo: 13000 });
    }
    if (month >= '2026-06') cells.c_emprestimo = 6000;
    if (month >= '2025-11' && month <= '2026-08') cells.c_casa += 32900;
    if (month >= '2026-03' && month <= '2026-07') cells.c_material = 45000;
    if (month >= '2026-03') cells.c_dentista = 18000;
    out[month] = cells;
  }
  return out;
}

module.exports = { SCHEDULES, budgets };
