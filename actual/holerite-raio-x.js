'use strict';
// @ts-check
//
// Raio-x do salário: do bruto ao líquido, em blocos por natureza. Lê pela API do holerite
// (`actual/holerite.js`); a natureza vem das rubricas gravadas, então a troca por código muda o raio-x
// sem reimportar. `compensacao` só reapresenta ou anula valor e fica fora do bruto e dos blocos.

const { daysInMonth } = require('../lib/dates.js');
const { payslipsOfMonth, PAYSLIP_TYPES } = require('./holerite.js');
const { fold } = require('../lib/text.js');
/** Alta mínima do salário base para o selo, em milésimos (5 = 0,5%): o salário base é valor de contrato, então
 * qualquer alta é reajuste; o piso só absorve os centavos da normalização de mês parcial. */
const RAISE_MIN_PER_MILLE = 5;

/** Blocos dos descontos, na ordem do gráfico. */
const BLOCKS = ['imposto', 'previdencia', 'consignado', 'outro'];

/** Bloco de uma natureza de desconto: impostos, previdência (= poupança), consignado e o resto
 * (mensalidades, contribuições e outros). @param {string} natureza */
const blockOf = natureza => (['imposto', 'previdencia', 'consignado'].includes(natureza) ? natureza : 'outro');

/** @typedef {{codigo: string, descricao: string, natureza: string, previous: number, current: number, difference: number}} RubricChange */

/** Rubricas que mudaram de valor entre dois holerites do mesmo tipo (nova ou sumida conta como 0),
 * na ordem do holerite atual e, depois, as que sumiram.
 * @param {import('./holerite.js').Payslip} current @param {import('./holerite.js').Payslip} previous
 * @returns {RubricChange[]} */
function rubricChanges(current, previous) {
  const valid = (/** @type {{natureza: string}} */ r) => r.natureza !== 'compensacao';
  const before = new Map(previous.rubricas.filter(valid).map(r => [r.codigo, r]));
  /** @type {RubricChange[]} */ const out = [];
  for (const r of current.rubricas.filter(valid)) {
    const old = before.get(r.codigo);
    before.delete(r.codigo);
    if ((old?.valor ?? 0) === r.valor) continue;
    out.push({ codigo: r.codigo, descricao: r.descricao, natureza: r.natureza, previous: old?.valor ?? 0,
      current: r.valor, difference: r.valor - (old?.valor ?? 0) });
  }
  for (const old of before.values()) {
    out.push({ codigo: old.codigo, descricao: old.descricao, natureza: old.natureza, previous: old.valor, current: 0, difference: -old.valor });
  }
  return out;
}

/** Bloco de cor de uma rubrica no gráfico por item: proventos, os blocos de desconto ou a compensação.
 * @param {{tipo: string, natureza: string}} rubrica */
function rubricBlock(rubrica) {
  if (rubrica.natureza === 'compensacao') return 'compensacao';
  return rubrica.tipo === 'vencimento' ? 'provento' : blockOf(rubrica.natureza);
}

/** Bloco ao qual a mudança pertence; proventos não têm bloco de desconto. @param {RubricChange} change */
const changeBlock = change => (change.natureza === 'provento' || change.natureza === 'isento' ? 'provento' : blockOf(change.natureza));

/** @param {import('./holerite.js').Payslip} payslip @param {import('./holerite.js').Payslip|null} previous */
function section(payslip, previous) {
  const effective = payslip.rubricas.filter(r => r.natureza !== 'compensacao');
  const gross = effective.filter(r => r.tipo === 'vencimento').reduce((s, r) => s + r.valor, 0);
  const changes = previous ? rubricChanges(payslip, previous) : [];
  const blocks = BLOCKS.map(key => {
    const items = effective.filter(r => r.tipo === 'desconto' && blockOf(r.natureza) === key);
    return {
      key, value: items.reduce((s, r) => s + r.valor, 0), pct: 0,
      items: items.map(r => ({ codigo: r.codigo, descricao: r.descricao, valor: r.valor })),
      changes: changes.filter(c => changeBlock(c) === key),
    };
  }).filter(b => b.value > 0 || b.changes.length)
    .map(b => ({ ...b, pct: gross > 0 ? b.value / gross : 0 }));
  return {
    tipo: payslip.tipo, parcela: payslip.parcela, gross, net: payslip.liquido, blocks, changes,
    grossItems: effective.filter(r => r.tipo === 'vencimento').map(r => ({ codigo: r.codigo, descricao: r.descricao, valor: r.valor })),
    rubricas: payslip.rubricas.map(r => ({ codigo: r.codigo, descricao: r.descricao, referencia: r.referencia ?? null,
      tipo: r.tipo, natureza: r.natureza, block: rubricBlock(r), valor: r.valor })),
    grossChanges: changes.filter(c => changeBlock(c) === 'provento'),
  };
}

/** Descrição sem caixa e sem acento, para reconhecer a rubrica do salário base (o código varia por empregador).
 * @param {string} text */
const plain = text => fold(text);

/** Dias pagos numa referência de rubrica no formato "8,00"; `null` quando não é número de dias.
 * @param {string|null|undefined} referencia */
function paidDays(referencia) {
  const text = (referencia ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const days = Number(text);
  return days > 0 ? days : null;
}

/** Salário base (centavos) do holerite, no mês cheio: vencimento cuja descrição é "salario base"; `null`
 * sem a rubrica. Quando a referência é um número de dias menor que os dias do mês da competência (férias,
 * admissão, afastamento), normaliza para `round(valor × dias do mês ÷ dias pagos)`; sem referência numérica,
 * ou com o mês inteiro pago, o valor fica como está.
 * @param {import('./holerite.js').Payslip} payslip */
function baseSalary(payslip) {
  const found = payslip.rubricas.find(r => r.tipo === 'vencimento' && plain(r.descricao) === 'salario base');
  if (!found) return null;
  const days = paidDays(found.referencia);
  const full = daysInMonth(payslip.competencia);
  return days == null || days >= full ? found.valor : Math.round(found.valor * full / days);
}

/** @typedef {{from: number, to: number, ratio: number, diff: number, previousMonth: string}} SalaryRaise */

/** Aumento do salário base do holerite `mensal` da competência contra o `mensal` anterior (o mais recente
 * que existir), comparado pelo salário de mês cheio (mês parcial é normalizado pela referência de dias).
 * Só vale alta ≥ 0,5% (`RAISE_MIN_PER_MILLE`), comparada em centavos inteiros (nunca pelo percentual arredondado); queda,
 * primeiro holerite ou ausência da rubrica dão `null`. Abono, PLR, férias e 13º ficam de fora: só o salário
 * base do `mensal` conta.
 * @param {import('./holerite.js').PayslipDocument} doc @param {string} month AAAA-MM
 * @returns {SalaryRaise|null} */
function salaryRaise(doc, month) {
  const all = Object.values(doc.holerites).filter(p => p.tipo === 'mensal');
  const current = all.find(p => p.competencia === month);
  const earlier = all.filter(p => p.competencia < month).sort((a, b) => a.competencia.localeCompare(b.competencia)).at(-1);
  if (!current || !earlier) return null;
  const to = baseSalary(current);
  const from = baseSalary(earlier);
  if (to == null || from == null || from <= 0) return null;
  const diff = to - from;
  if (diff * 1000 < from * RAISE_MIN_PER_MILLE) return null;
  return { from, to, ratio: diff / from, diff, previousMonth: earlier.competencia };
}

/** Raio-x de uma competência: uma seção por holerite (mensal primeiro; férias, 13º e PLR separados).
 * A variação por rubrica compara o `mensal` com o `mensal` anterior (2+ meses). `null` sem holerite.
 * @param {import('./holerite.js').PayslipDocument} doc @param {string} month AAAA-MM */
function salaryXray(doc, month) {
  const list = payslipsOfMonth(doc, month);
  if (!list.length) return null;
  const earlier = Object.values(doc.holerites).filter(p => p.tipo === 'mensal' && p.competencia < month)
    .sort((a, b) => a.competencia.localeCompare(b.competencia)).at(-1) ?? null;
  const sections = list.map(p => section(p, p.tipo === 'mensal' ? earlier : null));
  return { month, previousMonth: earlier && list.some(p => p.tipo === 'mensal') ? earlier.competencia : null,
    types: PAYSLIP_TYPES.filter(t => list.some(p => p.tipo === t)), sections, raise: salaryRaise(doc, month) };
}

module.exports = { salaryXray, salaryRaise, baseSalary };
