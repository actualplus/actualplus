'use strict';
// @ts-check
//
// Payload da folha para o cenário da Projeção. Lê SÓ a API de leitura do
// holerite (`latestMonthly`) e os contratos de dívida registrados; devolve o
// último `mensal` com os proventos escolhíveis e o consignado com saldo do
// holerite e data prevista de fim. Sem holerite, `null` — e o cenário existente
// continua sem nenhuma operação nova.
//
// A conta da variação de bruto para líquido NÃO mora aqui: o navegador usa a
// mesma função mensal de `lib/irpf-monthly.js` (exportada por `actual/irpf.js`).

const { addMonths, daysInMonth } = require('../lib/dates.js');
const { latestMonthly } = require('./holerite.js');
const { figuresByPayment, pensionOutsideBase } = require('./holerite-figures.js');
const { lastPaidBalance } = require('./contratos-divida.js');

/** Último dia da competência `AAAA-MM`. @param {string} ym */
function monthEnd(ym) {
  const index = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
  const year = Math.floor(index / 12), month = index % 12 + 1;
  return `${year}-${String(month).padStart(2, '0')}-${daysInMonth(`${year}-${month}`)}`;
}

/** "10/12" → {current: 10, total: 12}; null fora do formato. @param {string|null} text */
function parseReference(text) {
  const match = /^(\d{1,3})\s*\/\s*(\d{1,3})$/.exec(String(text || '').trim());
  if (!match) return null;
  const current = Number(match[1]), total = Number(match[2]);
  return current > 0 && total >= current ? { current, total } : null;
}

/**
 * Fim previsto do contrato: as prestações futuras já registradas, quando houver;
 * senão a última prestação paga mais o prazo remanescente. Nada disso ⇒ null.
 * @param {any} record @param {string} today ISO
 */
function contractEndDate(record, today) {
  if (!record) return null;
  const future = (record.prestacoes || [])
    .filter((/** @type {any} */ p) => p.pagamento === null && p.vencimento > today)
    .map((/** @type {any} */ p) => p.vencimento).sort();
  if (future.length) return future[future.length - 1];
  const paid = lastPaidBalance(record);
  const remaining = record.contrato?.prazoRemanescente;
  if (!paid || !Number.isInteger(remaining) || remaining <= 0) return null;
  return addMonths(paid.date, remaining);
}

/**
 * Data prevista de fim pela referência da rubrica ("10/12"), quando não há
 * contrato legível: a competência do holerite mais as parcelas que faltam.
 * @param {{referencia: string|null, competencia: string}} rubrica
 */
function referenceEndDate(rubrica) {
  const ref = parseReference(rubrica.referencia);
  if (!ref) return null;
  return monthEnd(addMonths(monthEnd(rubrica.competencia), ref.total - ref.current).slice(0, 7));
}

/** @param {import('./holerite.js').Payslip} payslip */
function earningsOf(payslip) {
  return payslip.rubricas
    .filter(r => r.tipo === 'vencimento' && r.natureza !== 'compensacao')
    .map(r => ({ codigo: r.codigo, descricao: r.descricao, valor: r.valor }));
}

/** @param {import('./holerite.js').Payslip} payslip */
function pensionOf(payslip) {
  return payslip.rubricas
    .filter(r => r.tipo === 'desconto' && r.natureza === 'previdencia')
    .reduce((sum, r) => sum + r.valor, 0);
}

/**
 * O consignado de cada rubrica do último `mensal`, com o saldo devedor impresso
 * no holerite e o fim previsto pelo contrato registrado (ou pela referência).
 * @param {import('./holerite.js').Payslip} payslip
 * @param {{contas?: Record<string, any>}|null} contractsDoc
 * @param {string} today ISO
 */
function consignadosOf(payslip, contractsDoc, today) {
  return payslip.rubricas
    .filter(r => r.tipo === 'desconto' && r.natureza === 'consignado')
    .map(r => {
      const record = r.conta ? contractsDoc?.contas?.[r.conta] : null;
      return {
        codigo: r.codigo,
        descricao: r.descricao,
        valor: r.valor,
        conta: r.conta ?? null,
        debtId: r.conta ?? null,
        balance: r.saldoDevedor ?? null,
        endDate: contractEndDate(record, today) || referenceEndDate({ ...r, competencia: payslip.competencia }),
      };
    });
}

/**
 * O payload da folha para `web/cenario-model.js`. `salary` é o agendamento do
 * salário (id e categoria) para o cenário ajustar os 60 dias; pode vir null.
 * @param {{doc: import('./holerite.js').PayslipDocument, contractsDoc?: any,
 *   salary?: {id: string, catId: string|null}|null, today?: string}} input
 */
function buildScenarioPayroll({ doc, contractsDoc = null, salary = null, today = new Date().toISOString().slice(0, 10) }) {
  const payslip = latestMonthly(doc);
  if (!payslip) return null;
  const earnings = earningsOf(payslip);
  const f = /** @type {import('./holerite-figures.js').PaymentFigures} */ (figuresByPayment(Object.values(doc.holerites)).get(payslip));
  return {
    month: payslip.competencia,
    // Bruto efetivo: `totalVencimentos` soma também as rubricas de compensação,
    // pares de reapresentação de férias que se anulam e já ficam fora de
    // `earnings` — usá-lo inflaria a faixa e a previdência proporcional. Mesma
    // base de `figures` em `actual/holerite-figures.js`.
    gross: earnings.reduce((sum, item) => sum + item.valor, 0),
    // Base tributável da folha mensal: a impressa manda e deixa de fora o
    // provento isento (auxílio-creche etc.); `figures` a reconstrói somando as
    // deduções de volta. Base consolidada com outro holerite da mesma data: só as rubricas do mensal.
    // Sem base impressa, só os proventos tributáveis: o isento fica fora também.
    taxable: f.printed == null ? f.earnings : f.income,
    net: payslip.liquido,
    pension: pensionOf(payslip),
    // Parte de `pension` que o holerite não abate da base do IRRF (plano família etc.).
    pensionOutside: pensionOutsideBase(payslip),
    // Participação em plano de saúde que o holerite abate da base do IRRF: valor fixo,
    // já somado de volta em `taxable` (rendimento anual).
    healthDeducted: f.healthDeducted,
    dependents: payslip.dependentesIrrf ?? 0,
    payDay: payslip.disponibilidade || monthEnd(payslip.competencia),
    earnings,
    consignados: consignadosOf(payslip, contractsDoc, today),
    salary: salary && salary.id ? { id: salary.id, catId: salary.catId ?? null } : null,
  };
}

module.exports = { buildScenarioPayroll, contractEndDate, parseReference };
