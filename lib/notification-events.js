'use strict';
// @ts-check
// Descritores dos eventos do histórico de notificações: chave estável, tom,
// destino e texto no idioma confirmado. A persistência fica em
// `notification-history.js`; aqui não há I/O, para que a mesma identidade seja
// usada pelo sino, pelo Web Push e pelo e-mail.

const crypto = require('node:crypto');
const { ALERT_TYPES, overdraftAlertAccounts, billOverdraftEpisodeKey } = require('./alert-types.js');
const { countPillarsOnTrack } = require('./format-shared.js');
const { safeHref } = require('./notification-history.js');

/** Tipos acionáveis que o push entrega com tom crítico. */
const CRITICAL_TYPES = new Set(['overdue', 'overdraft', 'revolving', 'negative']);

/** Destino no produto de cada relatório publicado por e-mail. */
const REPORT_HREF = Object.freeze({
  morning: '/', daily: '/', weekly: '/relatorios', monthly: '/relatorios',
  big4: '/plano', spending: '/relatorios', budget: '/forecast', annual: '/relatorios',
});

const REPORT_IDS = Object.freeze(Object.keys(REPORT_HREF));

/** @param {string} type @returns {string} */
const alertKey = type => 'alert:type:' + type;

/** Chave de uma linha ativa. A conta é a identidade: várias dívidas/faturas
 * viram linhas distintas, e o ciclo da fatura não cria uma nova ocorrência.
 * @param {string} id @returns {string} */
function alertRowKey(id) {
  const value = String(id ?? '');
  const separator = value.indexOf(':');
  const prefix = separator < 0 ? value : value.slice(0, separator);
  const account = separator < 0 ? '' : value.slice(separator + 1).split(':')[0];
  if (prefix === 'fatura' && account) return 'alert:row:fatura:' + account;
  return 'alert:row:' + value;
}

/** @param {string[]} ids */
function _idsHash(ids) {
  return crypto.createHash('sha1').update([...ids].sort().join('\0')).digest('hex').slice(0, 12);
}

/** @param {any} meta @returns {string} */
const _path = meta => {
  const href = safeHref(meta?.path);
  return href ?? '/';
};

/** @param {string} type */
function _meta(type) {
  return ALERT_TYPES.find(item => item.type === type);
}

/**
 * Evento de um alerta acionável. `context` é o locale do produto e fornece o
 * rótulo; o chamador pode passar `title` para usar o texto da linha ativa.
 * @param {string} type
 * @param {any} context
 * @param {{title?: string, detail?: string, href?: string, tone?: string}} [overrides]
 */
function alertEvent(type, context, overrides = {}) {
  const meta = _meta(type);
  return {
    key: alertKey(type),
    kind: 'alert',
    tone: overrides.tone ?? (CRITICAL_TYPES.has(type) ? 'bad' : 'warn'),
    title: overrides.title ?? context.t('notifications:alerts.' + type),
    detail: overrides.detail ?? '',
    href: safeHref(overrides.href) ?? _path(meta),
  };
}

/** Tipo equivalente de uma linha do sino; `null` quando a linha agrega vários
 * ou representa uma condição própria (divergência, dívida, fatura por conta). */
function alertTypeForRow(row) {
  const id = typeof row?.id === 'string' ? row.id : '';
  if (id === 'agenda:atrasados') return 'overdue';
  return null;
}

/**
 * Converte uma linha ativa do sino no evento do histórico. A linha agregada de
 * atrasados usa a MESMA chave do push (canais se unem); as demais guardam a
 * identidade da própria conta/condição.
 * @param {any} row
 * @param {any} context
 */
function alertEventForRow(row, context) {
  const title = row?.title ?? row?.text;
  if (!title && !row?.id) return null;
  const type = alertTypeForRow(row);
  const key = type ? alertKey(type) : alertRowKey(row?.id ?? '');
  return {
    key,
    kind: 'alert',
    tone: row?.tone === 'bad' ? 'bad' : 'warn',
    title: title || context.t('notifications:alerts.' + type),
    detail: row?.detail ?? row?.action ?? '',
    href: row?.href,
  };
}

/** @param {string} label @param {unknown} name @returns {string} */
function _accountTitle(label, name) {
  const value = String(name ?? '').trim();
  return value ? `${label} · ${value}` : label;
}

/**
 * Evento de uma conta/condição: a chave é a mesma da linha do sino, então o
 * push e o retrato ativo atualizam a mesma ocorrência.
 * @param {string} id
 * @param {{context: any, type?: string, title?: string, detail?: string,
 *   tone?: string, href?: string}} opts
 */
function alertRowEvent(id, { context, type, title, detail, tone, href }) {
  const meta = type ? _meta(type) : undefined;
  return {
    key: alertRowKey(id),
    kind: 'alert',
    tone: tone ?? (type && CRITICAL_TYPES.has(type) ? 'bad' : 'warn'),
    title: title ?? (meta ? context.t('notifications:alerts.' + type) : String(id)),
    detail: detail ?? '',
    href: safeHref(href) ?? _path(meta),
  };
}

/** @param {any} payment */
const billOverdraftRow = payment => 'bill-overdraft:' + billOverdraftEpisodeKey(payment);

/**
 * Eventos de histórico de um push entregue. Fatura e dívida são por conta
 * (o push agrega as linhas, mas o histórico preserva cada ocorrência); os
 * demais tipos são uma ocorrência única do tipo.
 * @param {string} type
 * @param {any} ctx fatos do tick (closedBillCards/staleDebts)
 * @param {any} context
 */
function alertDeliveryEvents(type, ctx, context) {
  if (type === 'closed-bill') {
    const label = context.t('notifications:alerts.closed-bill');
    return (ctx?.closedBillCards ?? []).map(card => alertRowEvent('fatura:' + card.id, {
      context, type, title: _accountTitle(label, card.name), href: '/contas',
    }));
  }
  if (type === 'bill-overdraft') {
    return (ctx?.billPaidOverdraft ?? []).map(payment => alertRowEvent(billOverdraftRow(payment), {
      context, type, detail: payment.data,
    }));
  }
  if (type === 'stale-debt') {
    const label = context.t('notifications:alerts.stale-debt');
    return (ctx?.staleDebts ?? []).map(debt => alertRowEvent('divida:' + debt.id, {
      context, type, title: _accountTitle(label, debt.rotulo), href: '/contas',
    }));
  }
  return [alertEvent(type, context)];
}

/**
 * Retrato das condições de origem dos alertas de push. `checked` só inclui o
 * tipo cuja fonte foi lida neste tick; fonte ausente/falha não resolve nada.
 * `active` lista as chaves que continuam verdadeiras.
 * @param {any} ctx
 * @returns {{active: string[], checked: string[]}}
 */
function alertConditionSnapshot(ctx) {
  const checks = ctx?.alertChecks ?? {};
  const active = [];
  const checked = [];
  const sources = {
    overdue: ctx?.overdueSchedules,
    negative: ctx?.negativeAccounts,
    overdraft: ctx?.overdraftAccounts,
    revolving: ctx?.revolvingCards,
    'bill-installment': ctx?.billInstallmentInterest,
    atypical: ctx?.atypicalTxns,
    holerite: ctx?.payslipCredits,
    mercado: ctx?.macroAlerts,
  };
  for (const [type, value] of Object.entries(sources)) {
    if (!checks[type]) continue;
    checked.push(type);
    const on = type === 'overdraft'
      ? overdraftAlertAccounts(Array.isArray(value) ? value : []).length > 0
      : Array.isArray(value) && value.length > 0;
    if (on) active.push(alertKey(type));
  }
  if (checks['bill-overdraft']) {
    checked.push('bill-overdraft');
    for (const payment of ctx?.billPaidOverdraft ?? []) active.push(alertRowKey(billOverdraftRow(payment)));
  }
  if (checks['closed-bill']) {
    checked.push('closed-bill');
    for (const card of ctx?.closedBillCards ?? []) active.push(alertRowKey('fatura:' + card.id));
  }
  if (checks['stale-debt']) {
    checked.push('stale-debt');
    for (const debt of ctx?.staleDebts ?? []) active.push(alertRowKey('divida:' + debt.id));
  }
  return { active: [...new Set(active)], checked: [...new Set(checked)] };
}

/**
 * Publicação de um relatório por e-mail. A data entra na chave: reenvio no
 * mesmo dia atualiza a linha; o relatório do dia seguinte é outro evento.
 * @param {string} id
 * @param {{context: any, date: string, href?: string, pillars?: any}} opts
 */
function reportEvent(id, { context, date, href, pillars }) {
  const known = REPORT_IDS.includes(id);
  const title = known
    ? context.t('notifications:history.report.' + id)
    : String(id);
  const { ok, total } = countPillarsOnTrack(pillars);
  return {
    key: `report:${known ? id : 'other'}:${date}`,
    kind: 'report',
    tone: 'ok',
    title,
    detail: total > 0 ? context.t('notifications:history.pillarsOnTrack', { ok, total }) : '',
    href: safeHref(href) ?? (known ? REPORT_HREF[id] : '/relatorios'),
  };
}

/**
 * Push de transações novas. O conjunto de ids define a identidade: a mesma
 * leva, reenviada, não duplica; uma leva diferente é outro evento.
 * @param {{context: any, date: string, ids?: string[], count?: number}} opts
 */
function newTransactionsEvent({ context, date, ids = [], count }) {
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && id))];
  const total = Number.isSafeInteger(count) ? /** @type {number} */ (count) : unique.length;
  return {
    key: `push:new-txns:${date}:${_idsHash(unique)}`,
    kind: 'push',
    tone: 'info',
    title: context.t('notifications:newTxns.count', { count: total }),
    detail: '',
    href: '/transacoes',
  };
}

/**
 * Push de correção de empréstimo lançada. A chave é a conta e a data-base: reenviar o mesmo
 * período não duplica a linha do sino.
 * @param {{context: any, accountId: string, account: string, date: string}} opts
 */
function debtCorrectionEvent({ context, accountId, account, date }) {
  return {
    key: `push:debt-correction:${accountId}:${date}`,
    kind: 'push',
    tone: 'info',
    title: context.t('notifications:debtCorrection.title', { account }),
    detail: '',
    href: '/contas',
  };
}

/**
 * Aviso de versão publicado no boot. `build` separa dois deploys com a mesma
 * versão; o gate de estado já impede repetir o mesmo build.
 * @param {{context: any, version: string, build?: string}} opts
 */
function versionEvent({ context, version, build = '' }) {
  return {
    key: `push:version:${version}:${build}`,
    kind: 'push',
    tone: 'info',
    title: context.t('notifications:version.title', { version }),
    detail: '',
    href: '/sobre',
  };
}

const UPDATE_KEY_PREFIX = 'update:available:';

/**
 * Versão publicada mais nova que a instalada. A tag é a identidade: um aviso por
 * versão. Informativo, só no sino.
 * @param {{context: any, version: string}} opts
 */
function updateAvailableEvent({ context, version }) {
  return {
    key: UPDATE_KEY_PREFIX + version,
    kind: 'push',
    tone: 'info',
    title: context.t('notifications:update.title', { version }),
    detail: '',
    href: '/sobre',
  };
}

module.exports = {
  UPDATE_KEY_PREFIX,
  updateAvailableEvent,
  alertKey,
  alertRowKey,
  alertTypeForRow,
  alertEvent,
  alertEventForRow,
  alertRowEvent,
  alertDeliveryEvents,
  alertConditionSnapshot,
  reportEvent,
  newTransactionsEvent,
  debtCorrectionEvent,
  versionEvent,
  REPORT_IDS,
};
