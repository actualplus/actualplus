'use strict';
// @ts-check
// Catálogo do dataset das capturas públicas: contas, grupos, categorias e o
// calendário. A persona e o livro de lançamentos estão em `ledger.js`.

const TODAY = '2026-06-12';
const FIRST_MONTH = '2025-06';
const OPENING_DATE = '2025-05-31';

/** [id, nome, offbudget, papel, saldo inicial em 31/05/2025, limite do cheque especial] */
const ACCOUNTS = [
  ['aurora', 'Banco Aurora', 0, 'corrente', 1692000, 300000],
  ['coral', 'Banco Coral', 0, 'corrente', 187000, null],
  ['cartao', 'Cartão Coral', 0, 'cartao', -298000, null],
  ['longo', 'Carteira de longo prazo', 1, 'investimento', 3010000, null],
  ['reserva', 'Reserva imediata', 1, 'reserva', 2480000, null],
  ['fgts', 'FGTS', 1, 'fgts', 3420000, null],
  ['apto', 'Apartamento', 1, 'patrimonio', 52000000, null],
  ['financ', 'Financiamento habitacional', 1, 'emprestimo', -22800000, null],
  ['credito', 'Crédito pessoal', 1, 'emprestimo', -770300, null],
];

/** [id, nome, receita] */
const GROUPS = [
  ['g_receitas', 'Receitas', 1],
  ['g_moradia', '🏠 Moradia', 0],
  ['g_contas', '📱 Contas da casa', 0],
  ['g_mercado', '🛒 Mercado', 0],
  ['g_comer', '🍽️ Comer fora', 0],
  ['g_saude', '🩺 Saúde', 0],
  ['g_educacao', '🎓 Educação', 0],
  ['g_transporte', '🚗 Transporte', 0],
  ['g_dividas', '💳 Dívidas', 0],
  ['g_lazer', '🎉 Lazer', 0],
  ['g_compras', '🛍️ Compras', 0],
  ['g_pessoal', '✂️ Cuidados pessoais', 0],
  ['g_xfers', '🔄 Xfers', 0],
];

/** [id, nome, grupo] */
const CATEGORIES = [
  ['c_salario', '💼 Salário', 'g_receitas'],
  ['c_extra', '🎁 13º e férias', 'g_receitas'],
  ['c_aluguel', '🏘️ Aluguel recebido', 'g_receitas'],
  ['c_rendimentos', '📈 Rendimentos', 'g_receitas'],
  ['c_financ', '🏦 Financiamento', 'g_moradia'],
  ['c_condominio', '🏢 Condomínio', 'g_moradia'],
  ['c_iptu', '🏛️ IPTU', 'g_moradia'],
  ['c_energia', '💡 Energia', 'g_contas'],
  ['c_agua', '🚿 Água', 'g_contas'],
  ['c_gas', '🔥 Gás', 'g_contas'],
  ['c_internet', '🌐 Internet', 'g_contas'],
  ['c_celular', '📱 Celular', 'g_contas'],
  ['c_mercado', '🥬 Supermercado', 'g_mercado'],
  ['c_plano', '🩺 Plano de saúde', 'g_saude'],
  ['c_farmacia', '💊 Farmácia', 'g_saude'],
  ['c_dentista', '🦷 Dentista', 'g_saude'],
  ['c_escola', '🏫 Escola', 'g_educacao'],
  ['c_material', '📚 Material escolar', 'g_educacao'],
  ['c_natacao', '🏊 Natação', 'g_educacao'],
  ['c_combustivel', '⛽ Combustível', 'g_transporte'],
  ['c_seguro', '🛡️ Seguro do carro', 'g_transporte'],
  ['c_ipva', '🚗 IPVA e licenciamento', 'g_transporte'],
  ['c_manut', '🔧 Manutenção do carro', 'g_transporte'],
  ['c_emprestimo', '💳 Crédito pessoal', 'g_dividas'],
  ['c_padaria', '🥖 Padaria e lanches', 'g_comer'],
  ['c_restaurantes', '🍽️ Restaurantes', 'g_comer'],
  ['c_delivery', '🛵 Delivery', 'g_comer'],
  ['c_streaming', '📺 Streaming', 'g_lazer'],
  ['c_passeios', '🎬 Passeios', 'g_lazer'],
  ['c_viagens', '✈️ Viagens', 'g_lazer'],
  ['c_roupas', '👕 Roupas', 'g_compras'],
  ['c_presentes', '🎁 Presentes', 'g_compras'],
  ['c_casa', '🧺 Casa e utilidades', 'g_compras'],
  ['c_cabelo', '💇 Salão e barbearia', 'g_pessoal'],
  ['c_invest', 'Investimentos', 'g_xfers'],
  ['c_reserva', 'Economias', 'g_xfers'],
];

/** Grupos de cada pilar do Plano (nomes do orçamento), como uma família separa: o
 * que é obrigação do mês (casa, mercado, escola, saúde, carro, dívidas) é Fixo; comer
 * fora, lazer, compras e cuidados pessoais são Gasto livre. */
const PILLARS = {
  fixos: ['🏠 Moradia', '📱 Contas da casa', '🛒 Mercado', '🩺 Saúde', '🎓 Educação', '🚗 Transporte', '💳 Dívidas'],
  gastoLivre: ['🍽️ Comer fora', '🎉 Lazer', '🛍️ Compras', '✂️ Cuidados pessoais'],
};

const EMPLOYER_A = 'Vértice Engenharia';
const EMPLOYER_B = 'Hospital Jardim das Flores';

// ─── Calendário ──────────────────────────────────────────────────────────────

/** @param {string} month AAAA-MM @param {number} delta */
function addMonths(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** @param {string} month @param {number} day */
function dateOf(month, day) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

/** Recua sábado e domingo para a sexta (crédito de salário, boleto). @param {string} iso */
function businessDay(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** @param {string} from @param {string} to inclusivo */
function monthRange(from, to) {
  const out = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** Meses do livro realizado: jun/25 até o corrente. */
const MONTHS = monthRange(FIRST_MONTH, TODAY.slice(0, 7));

/** Variação determinística (±spread) para valores que oscilam mês a mês. */
function jitter(seed, base, spread) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const unit = ((h >>> 0) % 10001) / 10000;
  return Math.round((base + (unit * 2 - 1) * spread) / 10) * 10;
}

module.exports = {
  TODAY, FIRST_MONTH, OPENING_DATE, MONTHS, ACCOUNTS, GROUPS, CATEGORIES, PILLARS,
  EMPLOYER_A, EMPLOYER_B, addMonths, dateOf, businessDay, monthRange, jitter,
};
