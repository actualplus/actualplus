'use strict';
// @ts-check
// Extrato fictício de empréstimo Price: 12 parcelas fixas, 8% a.m., as 4 primeiras pagas.

const RATE = 0.08;
const PRINCIPAL = 1000000;
const COUNT = 12;
const PAID = 4;
const INSTALLMENT = Math.round(PRINCIPAL * RATE / (1 - (1 + RATE) ** -COUNT));

const blank = {
  pagamento: null, saldoAnterior: null, juros: null, correcao: null, iof: null, seguro: null,
  taxas: null, mora: null, amortizacao: null, amortizacaoJuros: null, fgts: null, saldoApos: null,
};

/** Vencimento no dia 10 de cada mês de 2026. */
const due = index => `2026-${String(index + 1).padStart(2, '0')}-10`;

function installments() {
  let balance = PRINCIPAL;
  return Array.from({ length: COUNT }, (_, index) => {
    const amortization = index === COUNT - 1 ? balance : INSTALLMENT - Math.round(balance * RATE);
    const row = {
      ...blank, vencimento: due(index), pagamento: index < PAID ? due(index) : null, prestacao: INSTALLMENT,
      amortizacao: amortization, juros: INSTALLMENT - amortization,
      saldoAnterior: balance, saldoApos: balance - amortization,
    };
    balance -= amortization;
    return row;
  });
}

/** @returns {import('../actual/contratos-divida.js').DebtContract} */
function priceStatement() {
  return {
    contrato: {
      instituicao: 'Financeira Exemplo', numero: 'CONTRATO-PRICE-TESTE', amortizacao: 'PRICE', indexador: null,
      juros: { taxa: RATE, periodo: 'mensal' }, prestacao: INSTALLMENT, prazoRemanescente: COUNT - PAID,
      desconto: 'conta', extratoEm: '2026-04-15',
    },
    prestacoes: installments(),
  };
}

module.exports = { priceStatement, INSTALLMENT };
