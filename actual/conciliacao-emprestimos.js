'use strict';
// @ts-check
//
// Conciliação de empréstimos (AUD-02), somente leitura: confronta o saldo devedor
// do extrato contratual com o razão na MESMA data efetiva do saldo. O extrato
// guarda o saldo após a última prestação PAGA; a data desse saldo é a do
// pagamento, não o vencimento. Vencimento, pagamento, data do saldo e data do
// extrato são evidências distintas: antecipação e atraso deslocam a data do
// saldo, e o extrato só pode ser usado em cortes a partir da sua emissão.
//
// A conta de dívida guarda o passivo NEGATIVO no razão. O saldo do extrato é
// positivo (saldo devedor); a diferença publicada é `razão − saldo externo`,
// isto é, `razão + saldoApos`. Nada aqui sincroniza, grava ou projeta liquidação.

const MOTIVO_FONTE = 'fonte_emprestimos_indisponivel';

/**
 * Última prestação PAGA cuja data de pagamento não passa do corte. O saldo após
 * ela vale a partir do PAGAMENTO (antecipado ou atrasado), nunca do vencimento.
 * `saldo_ausente` quando a última prestação paga não trouxe saldo: uma prestação
 * posterior sem saldo não pode ser ignorada em favor de uma anterior.
 * @param {import('./contratos-divida.js').DebtContract} contract
 * @param {string} asOf YYYY-MM-DD
 * @returns {{status: 'ok', dueDate: string, paidDate: string, balanceDate: string,
 *   balanceAfter: number, extractDate: string}
 *   | {status: 'sem_prestacao_paga'|'saldo_ausente'}}
 */
function saldoPagoAte(contract, asOf) {
  const prestacoes = Array.isArray(contract?.prestacoes) ? contract.prestacoes : [];
  const pagas = prestacoes
    .filter(p => typeof p.pagamento === 'string' && p.pagamento !== '' && p.pagamento <= asOf)
    .sort((a, b) => a.pagamento.localeCompare(b.pagamento)
      || a.vencimento.localeCompare(b.vencimento));
  const ultima = pagas.at(-1);
  if (!ultima) return { status: 'sem_prestacao_paga' };
  if (typeof ultima.saldoApos !== 'number') return { status: 'saldo_ausente' };
  return {
    status: 'ok', dueDate: ultima.vencimento, paidDate: ultima.pagamento,
    balanceDate: ultima.pagamento, balanceAfter: ultima.saldoApos,
    extractDate: contract.contrato?.extratoEm ?? '',
  };
}

/**
 * Um empréstimo da fonte, sem confiar em data de vencimento como data do saldo.
 * Só devolve valores quando vínculo, natureza, moeda, corte e razão permitem a
 * comparação; nos demais casos a diferença fica indisponível (`null`).
 * @param {{accountId: string, accountType: string|null, currency: string|null,
 *   contractFound: boolean, balance: ReturnType<typeof saldoPagoAte>|null,
 *   ledgerCoverage: 'ok'|'sem_cobertura'|'sem_conta'|null,
 *   ledgerBalance: number|null, ledgerEntries: number|null,
 *   pluggyOutstanding: number|null}} item
 * @param {string} asOf
 */
function avaliarEmprestimo(item, asOf) {
  const saldo = item.balance?.status === 'ok' ? item.balance : null;
  const resumo = {
    accountId: item.accountId, currency: item.currency ?? null,
    extractDate: saldo?.extractDate ?? null,
    dueDate: saldo?.dueDate ?? null, paidDate: saldo?.paidDate ?? null,
    balanceDate: saldo?.balanceDate ?? null,
    statementBalance: null, ledgerBalance: null, expectedLedger: null, difference: null,
    pluggyOutstanding: null,
  };
  const parcial = (/** @type {string} */ reason) => ({ ...resumo, status: 'partial', reason });
  const indisponivel = (/** @type {string} */ reason) => ({ ...resumo, status: 'unavailable', reason });
  if (!item.contractFound) return indisponivel('sem_extrato_do_contrato');
  if (item.accountType === null || item.accountType === undefined) return indisponivel('vinculo_incompleto');
  if (item.accountType !== 'loan') return parcial('natureza_divergente');
  if ((item.currency ?? 'BRL') !== 'BRL') return parcial('moeda_incomparavel');
  if (!saldo) {
    return item.balance?.status === 'saldo_ausente'
      ? parcial('saldo_ausente') : indisponivel('sem_saldo_no_extrato');
  }
  if (!saldo.extractDate) return parcial('data_do_extrato_ausente');
  if (saldo.extractDate > asOf) return parcial('evidencia_posterior_ao_corte');
  if (saldo.extractDate < saldo.balanceDate) return parcial('extrato_anterior_ao_saldo');
  if (item.ledgerCoverage !== 'ok' || item.ledgerBalance === null) {
    return indisponivel('sem_cobertura_do_razao');
  }
  // Sem nenhum lançamento até a data do saldo, o razão não sustenta sequer o
  // pagamento que o extrato afirma; zero só é comparável quando os dois lados
  // são zero de fato.
  if (item.ledgerEntries === 0 && saldo.balanceAfter > 0) {
    return indisponivel('sem_cobertura_do_razao');
  }
  if (item.ledgerBalance > 0) return parcial('sinal_incompativel');
  const expectedLedger = -saldo.balanceAfter;
  return {
    ...resumo, status: 'ok', reason: null,
    statementBalance: saldo.balanceAfter, ledgerBalance: item.ledgerBalance,
    expectedLedger, difference: item.ledgerBalance - expectedLedger,
    pluggyOutstanding: item.pluggyOutstanding ?? null,
  };
}

module.exports = { MOTIVO_FONTE, saldoPagoAte, avaliarEmprestimo };
