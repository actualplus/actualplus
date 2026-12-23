'use strict';
// @ts-check

// Catálogo único dos alertas acionáveis. `fpKey` liga o tipo ao conjunto
// persistido em state.json; os demais campos descrevem a notificação.
const ALERT_TYPES = Object.freeze([
  Object.freeze({ type: 'overdue',    fpKey: 'overdueIds',        emoji: '🔴', label: 'Conta atrasada',          path: '/',         ctxKey: 'overdueSchedules' }),
  Object.freeze({ type: 'overdraft',  fpKey: 'overdraftCritical', emoji: '🚨', label: 'Cheque especial crítico', path: '/contas',   ctxKey: 'overdraftAccounts' }),
  Object.freeze({ type: 'revolving',  fpKey: 'revolvingBills',    emoji: '💳', label: 'Fatura atrasada não paga', path: '/contas',   ctxKey: 'revolvingCards' }),
  Object.freeze({ type: 'closed-bill', fpKey: 'closedBills', emoji: '💳', label: 'Fatura fechada', path: '/contas', ctxKey: 'closedBillCards' }),
  Object.freeze({ type: 'bill-overdraft', fpKey: 'billPaidOverdraft', emoji: '⚠️', label: 'Fatura paga com cheque especial', path: '/contas', ctxKey: 'billPaidOverdraft' }),
  Object.freeze({ type: 'bill-installment', fpKey: 'billInstallmentInterest', emoji: '⚠️', label: 'Parcelamento de fatura', path: '/contas', ctxKey: 'billInstallmentInterest' }),
  Object.freeze({ type: 'negative',   fpKey: 'negativeNames',     emoji: '🔴', label: 'Saldo negativo',          path: '/contas',   ctxKey: 'negativeAccounts' }),
  Object.freeze({ type: 'atypical',   fpKey: 'atypicalIds',       emoji: '⚠️', label: 'Compra fora do padrão',   path: '/insights', ctxKey: 'atypicalTxns' }),
  Object.freeze({ type: 'holerite',   fpKey: 'payslipCredits',    emoji: '🧾', label: 'Crédito do holerite',     path: '/holerite', ctxKey: 'payslipCredits' }),
  Object.freeze({ type: 'stale-debt', fpKey: 'staleDebts',        emoji: '⏳', label: 'Dívida desatualizada',     path: '/contas',   ctxKey: 'staleDebts' }),
  Object.freeze({ type: 'mercado',    fpKey: 'macroAlerts',       emoji: '📈', label: 'Indicadores do mercado',  path: '/mercado',  ctxKey: 'macroAlerts' }),
]);

const ALERT_TYPE_KEYS = Object.freeze(Object.fromEntries(
  ALERT_TYPES.map(({ type, fpKey }) => [type, fpKey]),
));

// Regra única de "cheque especial em uso hoje": saldo do livro abaixo de zero.
// O `used` do banco pode estar atrasado e não decide; a lista classificada também
// traz conta positiva com histórico de 30 dias, que não está em uso.
/** @param {{balance?: number|null}|null|undefined} account @returns {boolean} */
function isOverdraftInUse(account) {
  return Number.isFinite(account?.balance) && Number(account?.balance) < 0;
}

/** @param {any[]|null|undefined} accounts @returns {any[]} */
function overdraftInUseAccounts(accounts) {
  return (accounts ?? []).filter(isOverdraftInUse);
}

// Regra única do alerta de cheque especial: faixa crítica E uso hoje (> 0).
// Conta crítica só pelo histórico de 30 dias, positiva hoje, não tem ação.
/** @param {{tier?: string, used?: number|null, balance?: number|null}|null|undefined} account @returns {boolean} */
function isOverdraftAlert(account) {
  if (account?.tier !== 'critico') return false;
  const balance = Number.isFinite(account.balance) ? Number(account.balance) : null;
  const used = Number.isFinite(account.used) ? Number(account.used) : balance !== null ? -balance : null;
  return used !== null && used > 0;
}

/** @param {any[]|null|undefined} accounts @returns {any[]} */
function overdraftAlertAccounts(accounts) {
  return (accounts ?? []).filter(isOverdraftAlert);
}

/** Identidade do pagamento usada pelo fingerprint e pelo histórico. @param {any} payment */
function billOverdraftEpisodeKey(payment) {
  return `${payment.data}:${payment.id || payment.contaId}`;
}

module.exports = { billOverdraftEpisodeKey, ALERT_TYPES, ALERT_TYPE_KEYS, isOverdraftAlert, overdraftAlertAccounts,
  isOverdraftInUse, overdraftInUseAccounts };
