'use strict';
// @ts-check
// Servidor real sobre o orçamento fictício do demo, com os holerites do demo importados e o
// relógio parado no dia das capturas. Requerer este módulo prepara o processo inteiro.

const { FIXED_NOW } = require('../tools/screenshots/demo/build.js');
const { payslipDocument } = require('../tools/screenshots/demo/payroll.js');
const { startTestServer, login } = require('./_http-helpers.js');

// Descontos fictícios que o holerite do demo não tem. Entram junto de um vencimento do mesmo valor:
// o líquido, que casa com o crédito do extrato, não muda.
const DEDUCTIONS = [
  ['2001', 'PLANO DE SAUDE', 'saude', 420000], ['2002', 'CONTRIBUICAO ASSOCIATIVA', 'contribuicao', 6000],
  ['2003', 'EMPRESTIMO CONSIGNADO', 'consignado', 65000], ['2004', 'PREVIDENCIA COMPLEMENTAR',
    'previdencia', 30000],
];

function payslipsWithDeductions() {
  const doc = payslipDocument(() => 0);
  for (const slip of Object.values(doc.holerites).filter(p => p.tipo === 'mensal')) {
    const rub = (codigo, descricao, tipo, valor, natureza) =>
      ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });
    const total = DEDUCTIONS.reduce((sum, [, , , valor]) => sum + Number(valor), 0);
    slip.rubricas = [...slip.rubricas, rub('0009', 'ADICIONAL', 'vencimento', total, 'provento'),
      ...DEDUCTIONS.map(([c, d, n, v]) => rub(String(c), String(d), 'desconto', Number(v), String(n)))];
    slip.totalVencimentos += total;
    slip.totalDescontos += total;
  }
  return doc;
}

/** @param {{payslips?: boolean}} [opts] */
async function startPayslipServer({ payslips = true } = {}) {
  if (payslips) require('../actual/holerite.js').payslipStore.write(payslipsWithDeductions());
  const server = await startTestServer();
  const cookie = await login(server.port);
  return { base: `http://127.0.0.1:${server.port}`, cookie, stop: server.stop };
}

module.exports = { startPayslipServer, FIXED_NOW };
