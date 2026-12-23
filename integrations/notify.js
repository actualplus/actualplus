'use strict';
// @ts-check
// Notificações: corpo dos pushes (alerta acionável, transações novas, versão do
// servidor) e envio pelo Pushover (falhas e fallback do alerta).

const config = require('../config/config.js');
const { request, log, warn, errMsg, formatAmount, isUSDAccount, accountCurrency, wantsChannel } = require('../lib/utils.js');
const { ALERT_TYPES, overdraftAlertAccounts } = require('../lib/alert-types.js');
const { OVERDRAFT_CRITICAL_DAYS, OVERDRAFT_CRITICAL_PCT } = require('../lib/credit-tiers.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { fitPushBody } = require('./webpush/index.js');

/** Contexto capturado no início do tick; sem ele, a preferência confirmada.
 * Um cache por idioma evita recriar a instância i18next a cada notificação. */
/** @type {Map<string, ReturnType<typeof createLocaleContext>>} */
const _contexts = new Map();
function _ctx(context) {
  if (context) return context;
  const locale = config.localization?.locale === 'en' ? 'en' : 'pt-BR';
  if (!_contexts.has(locale)) _contexts.set(locale, createLocaleContext(locale));
  return /** @type {ReturnType<typeof createLocaleContext>} */ (_contexts.get(locale));
}
/** @param {string} key @param {Record<string, any>} [values] */
function _t(context, key, values) { return context.t('notifications:' + key, values); }

/** Dinheiro em centavos: pt-BR mantém a saída histórica; inglês troca separadores,
 * mas não o valor. USD continua com `$` e formato en-US nos dois idiomas. */
function _amount(cents, currency, context) {
  if (!context || context.locale !== 'en' || currency === 'USD') return formatAmount(cents, currency);
  return (cents < 0 ? '-' : '') + context.fmt.fmtBRL(Math.abs(cents));
}

const PUSHOVER_MSG_LIMIT   = 1024;
const PUSHOVER_TITLE_LIMIT = 250;

// Som distinto do padrão do Pushover para o fallback do alerta acionável (alta
// prioridade) — diferencia no aparelho de um alerta de falha sem exigir
// emergency/ack (teto de prioridade 1).
const ALERT_SOUND = 'siren';

// Escapa metacaracteres HTML antes de aplicar markdown. Sem isso, payee/resumo com
// & < > quebram as tags no modo HTML do Pushover (ex.: "Tom & Jerry", "a<b").
const escapeHtml = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function mdToHtml(text) {
  return escapeHtml(text)
    // Restaura <b>/<i> após o escape para não exibi-las como texto literal no
    // Pushover. < >
    // soltos (ex.: "5 < 10") não casam e seguem escapados.
    .replace(/&lt;(\/?[bi])&gt;/g, '<$1>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<i>$1</i>')
    .replace(/`([^`]+)`/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
}

// Tags <b>/<i>/<a> ainda abertas ao final de `slice`, na ordem em que foram abertas.
function _openTagsAt(slice) {
  const events = [];
  for (const m of slice.matchAll(/<(b|i|a)(?:\s[^>]*)?>/g))
    events.push({ pos: m.index, type: 'open',  tag: m[1] });
  for (const m of slice.matchAll(/<\/(b|i|a)>/g))
    events.push({ pos: m.index, type: 'close', tag: m[1] });
  events.sort((a, b) => a.pos - b.pos);
  const stack = [];
  for (const ev of events) {
    if (ev.type === 'open') {
      stack.push(ev.tag);
    } else {
      const idx = stack.lastIndexOf(ev.tag);
      if (idx !== -1) stack.splice(idx, 1);
    }
  }
  return stack;
}

// Trunca HTML respeitando tags inline abertas: fecha <b>, <i>, <a> não fechadas.
// Encolhe o corte até o resultado (slice + reticências + tags de fechamento)
// caber em `limit` — o sufixo tem tamanho variável (depende de quantas tags
// ficam abertas), então não dá para reservar espaço fixo de antemão.
function safeTruncateHtml(html, limit) {
  if (html.length <= limit) return html;
  let cut = html.lastIndexOf('<', limit - 1);
  if (cut === -1 || cut < limit - 100) cut = limit - 1;
  let slice, suffix;
  for (;;) {
    slice = html.slice(0, cut);
    const stack = _openTagsAt(slice);
    suffix = '…' + stack.reverse().map(t => `</${t}>`).join('');
    const over = slice.length + suffix.length - limit;
    if (over <= 0 || cut <= 0) break;
    cut -= over;
    const lt = html.lastIndexOf('<', cut - 1); // não partir uma tag no novo corte
    if (lt !== -1 && lt >= cut - 20) cut = lt;
  }
  return slice + suffix;
}

// Um tipo de alerta acionável, na ORDEM de urgência. `ctxKey` liga o tipo ao
// array do ctx que o alimenta; `label` é o título do push e o rótulo do alerta
// único; `path` é onde o alerta é EXPLICADO, não onde o dado aparece.
//
// O destino é onde a pergunta se responde: a compra fora do padrão é uma linha
// comum em /transacoes, e só o card de /insights — a mesma regra de
// `actual/fora-do-padrao.js` que gerou o alerta — diz contra que mediana ela
// destoa. `overdue` é entrada declarada e não fallback: é o alerta mais comum, e
// '/' serve o Dashboard, onde a Agenda abre em Atrasados.
//
// Ordem, metadados e chave do fingerprint vêm do catálogo único em
// `lib/alert-types.js`; formatação e estado não mantêm listas paralelas.

/** @param {string} type @returns {{type:string,emoji:string,label:string,path:string,ctxKey?:string}} */
const _alertMeta = type =>
  ALERT_TYPES.find(t => t.type === type) ?? { type, emoji: '', label: type, path: '/' };

/**
 * O consumo do cheque especial em NÚMEROS: quanto foi usado de quanto.
 * O formato anterior dizia só "cheque especial (87%)" — gastava a linha
 * repetindo a categoria do alerta e escondia os dois valores que decidem se
 * dá para esperar até o salário.
 * @param {{used?: number, balance: number, limit: number|null, pct: number|null}} a
 * @param {ReturnType<typeof createLocaleContext>} context
 * @returns {string}
 */
function _overdraftUsage(a, context) {
  const pctText = a.pct !== null && a.pct !== undefined ? `${Math.round(a.pct * 100)}%` : '';
  const rawUsed = a.used ?? (Number.isFinite(a.balance) ? Math.max(0, -a.balance) : null);
  // Sem valor usado não se inventa número: sobra o percentual, e se nem ele
  // existir a linha fica só com o nome da conta, que o chamador já acrescenta.
  if (!Number.isFinite(rawUsed)) return pctText;

  const used = _amount(/** @type {number} */ (rawUsed), 'BRL', context);
  // Com o limite, o percentual é redundante e empurraria a linha além do teto.
  if (a.limit) return _t(context, 'lines.usedOfLimit', { used, limit: _amount(a.limit, 'BRL', context) });
  return pctText
    ? _t(context, 'lines.usedWithPct', { used, pct: pctText })
    : _t(context, 'lines.usedOnly', { used });
}

// Largura útil de uma linha do corpo de TODO push (alertas e transações novas),
// medida no aparelho
// (`scripts/webpush-probe.js`): linha que passa disso quebra, e numa notificação
// com vários itens a linha quebrada come a seguinte — por isso cada linha tem
// que caber em UMA. Em 26/09/2026 a tela de bloqueio quebrou quatro linhas de
// "Conta atrasada" com 42 caracteres; a mais longa que ficou inteira tinha 38.
// O NÚMERO nunca encolhe; só o rótulo (nome da conta ou categoria), que é texto,
// trunca com reticências.
const PUSH_LINE_MAX = 38;

/**
 * Monta a linha já cortada para `PUSH_LINE_MAX`, truncando só o rótulo.
 * @param {string} label  nome da conta ou categoria
 * @param {string} rest   o resto da linha, do separador em diante (com os números)
 * @param {number} [head] largura do que antecede o rótulo (emoji + espaço na lista)
 * @returns {string}
 */
function _fitLine(label, rest, head = 0) {
  const lineLimit = Math.max(1, PUSH_LINE_MAX - head);
  const restChars = [...String(rest)];
  const budget = lineLimit - restChars.length;
  const chars  = [...String(label)];
  if (chars.length <= budget) return `${label}${rest}`;
  if (budget > 1) return `${chars.slice(0, budget - 1).join('').trimEnd()}…${rest}`;

  // Valores fora da escala normal podem fazer o próprio sufixo exceder a
  // largura física. Nesse caso não existe forma de preservar todos os números:
  // corta a linha completa, mantendo o começo que identifica o item.
  const full = [...`${label}${rest}`];
  return full.length <= lineLimit
    ? full.join('')
    : `${full.slice(0, lineLimit - 1).join('')}…`;
}

// Linha da lista AGREGADA (fallback Pushover): a cabeça é o emoji mais um espaço.
// ⚠️ tem 2 code points (U+26A0 + U+FE0F), então a cabeça é calculada, não fixada.
const _listLine = (emoji, label, rest) => _fitLine(label, rest, [...emoji].length + 1);

// Linhas imperativas curtas (conta + valor, sem narrativa) para o push acionável,
// em ordem de urgência: atrasados → cheque especial estourando → rotativo →
// saldo negativo real → transação atípica → dívida desatualizada → indicador macro.
//
// Cada linha tem DUAS formas, porque os dois lugares onde ela aparece têm
// contextos diferentes:
//
// - `detail` vai ao push POR TIPO (título já diz a categoria) e ao alerta único
//   do fallback agregado — a linha carrega o caso concreto, sem repetir o rótulo;
// - `text` é autoexplicativa e vai à lista do fallback agregado, onde não há
//   título de categoria e a linha precisa se apresentar.
//
// `text` também não carrega o emoji: quem o adiciona é `_alertLineText`, para o
// marcador aparecer uma vez só.
function _overdueLine(s, context) {
  const amount = _amount(Math.abs(s.amount), 'BRL', context);
  // `12d`, não `12 dias`: são cinco caracteres a mais para o nome, que é o que
  // identifica a conta quando a lista tem várias.
  const textRest   = _t(context, 'lines.overdueText', { days: s.daysLate, amount });
  const detailRest = _t(context, 'lines.overdueDetail', { amount, days: s.daysLate });
  return {
    type: 'overdue', emoji: '🔴',
    text:   _listLine('🔴', s.name, textRest),
    detail: _fitLine(s.name, detailRest),
  };
}

function _overdraftLine(a, context) {
  const usage = _overdraftUsage(a, context);
  const pct   = a.pct !== null && a.pct !== undefined
    ? _t(context, 'lines.overdraftPercent', { pct: Math.round(a.pct * 100) })
    : '';
  return {
    type: 'overdraft', emoji: '🚨',
    // Na lista agregada cada linha tem que caber em UMA: medido no aparelho,
    // "Banco: cheque especial R$ 8.700,00 de R$ 10.000,00 (87%)" quebrava em
    // duas e comia a linha de outro alerta. Ali basta o percentual; os valores
    // inteiros ficam no `detail`.
    text:   _listLine('🚨', a.name, _t(context, 'lines.overdraftList', { percent: pct })),
    detail: _fitLine(a.name, _overdraftDetail(a, usage, context)),
  };
}

/**
 * Uso de hoje + o motivo da faixa crítica: dias no negativo (> 10 de 30) ou
 * pico do período (≥ 70% do limite). Sem motivo conhecido, só o uso.
 * @param {any} a
 * @param {string} usage
 * @param {ReturnType<typeof createLocaleContext>} context
 * @returns {string}
 */
function _overdraftDetail(a, usage, context) {
  const days = a.usageLast30d?.daysNegative;
  if (Number.isFinite(days) && days > OVERDRAFT_CRITICAL_DAYS) {
    const shortUsage = a.pct !== null && a.pct !== undefined ? `${Math.round(a.pct * 100)}%` : usage;
    return _t(context, 'lines.overdraftDays', { usage: shortUsage, days });
  }
  const peak = a.usageLast30d?.maxPct;
  if (Number.isFinite(peak) && peak >= OVERDRAFT_CRITICAL_PCT) {
    const shortUsage = a.pct !== null && a.pct !== undefined ? `${Math.round(a.pct * 100)}%` : usage;
    return _t(context, 'lines.overdraftPeak', { usage: shortUsage, peak: Math.round(peak * 100) });
  }
  return _t(context, 'lines.overdraftUsage', { usage });
}

function _revolvingLine(r, context) {
  const amount = _amount(r.amount, 'BRL', context);
  const due    = context.fmt.fmtDayMonth(r.dueDate);
  return {
    type: 'revolving', emoji: '💳',
    // A data fica no `detail`; na lista ela não cabe ao lado do valor sem
    // cortar o nome da conta.
    text:   _listLine('💳', r.name, _t(context, 'lines.revolvingText', { amount })),
    detail: _fitLine(r.name, _t(context, 'lines.revolvingDetail', { amount, date: due })),
  };
}

function _closedBillLine(r, context) {
  const rest = _t(context, 'lines.closedBill', {
    estimate: r.estimated ? '~' : '',
    amount: _amount(r.amount, 'BRL', context),
    date: context.fmt.fmtDayMonth(r.payBy),
  });
  return { type: 'closed-bill', emoji: '💳',
    text: _listLine('💳', r.name, rest), detail: _fitLine(r.name, rest) };
}

function _negativeLine(a, context) {
  const rest = _t(context, 'lines.negative', { amount: _amount(a.balance, accountCurrency(a.name), context) });
  return {
    type: 'negative', emoji: '🔴',
    text:   _listLine('🔴', a.name, rest),
    detail: _fitLine(a.name, rest),
  };
}

function _atypicalLine(t, context) {
  // Sem o valor da mediana: com ele o sufixo sozinho estoura o teto e o nome da
  // categoria sumia. A mediana continua no card de /insights, que é o destino.
  const rest = _t(context, 'lines.atypical', {
    amount: _amount(t.amount, 'BRL', context),
    multiple: context.fmt.fmtMultiple(t.ratio),
  });
  return {
    type: 'atypical', emoji: '⚠️',
    text:   _listLine('⚠️', t.category, rest),
    detail: _fitLine(t.category, rest),
  };
}

function _staleDebtLine(d, context) {
  const since = d.lastEntryDate ? context.fmt.fmtDayMonth(d.lastEntryDate) : null;
  const textRest   = since
    ? _t(context, 'lines.staleSince', { date: since })
    : _t(context, 'lines.staleNone');
  const detailRest = since
    ? _t(context, 'lines.staleDetailSince', { days: d.daysSince })
    : _t(context, 'lines.staleDetailNone');
  return {
    type: 'stale-debt', emoji: '⏳',
    text:   _listLine('⏳', d.rotulo, textRest),
    detail: _fitLine(d.rotulo, detailRest),
  };
}

function _payslipCreditLine(a, context) {
  const rest = a.status === 'divergent'
    ? _t(context, 'lines.payslipDiverges', { amount: _amount(a.difference, 'BRL', context) })
    : _t(context, 'lines.payslipMissing');
  const label = _t(context, 'lines.payslipLabel', { month: context.fmt.monthLabel(a.month, 'short') });
  return {
    type: 'holerite', emoji: '🧾',
    text:   _listLine('🧾', label, rest),
    detail: _fitLine(label, rest),
  };
}

function _macroLine(a, context) {
  const text = _macroText(a, context);
  return {
    type: 'mercado', emoji: '📈',
    text:   _listLine('📈', text, ''),
    detail: _fitLine(text, ''),
  };
}

function _alertLines(ctx, context) {
  const lines = [];
  for (const s of (ctx.overdueSchedules ?? [])) lines.push(_overdueLine(s, context));
  for (const a of overdraftAlertAccounts(ctx.overdraftAccounts)) lines.push(_overdraftLine(a, context));
  for (const r of (ctx.revolvingCards ?? [])) lines.push(_revolvingLine(r, context));
  for (const r of (ctx.closedBillCards ?? [])) lines.push(_closedBillLine(r, context));
  for (const payment of (ctx.billPaidOverdraft ?? [])) {
    const label = _t(context, 'alerts.bill-overdraft');
    const detail = ` · ${payment.data}`;
    lines.push({ type: 'bill-overdraft', emoji: '⚠️',
      text: _listLine('⚠️', label, detail), detail: _fitLine(label, detail) });
  }
  for (const r of (ctx.billInstallmentInterest ?? [])) lines.push({ type: 'bill-installment', emoji: '⚠️',
    text: _listLine('⚠️', r.descricao || r.name || _t(context, 'alerts.bill-installment'), ''),
    detail: _fitLine(r.descricao || r.name || _t(context, 'alerts.bill-installment'), '') });
  for (const a of (ctx.negativeAccounts ?? [])) lines.push(_negativeLine(a, context));
  for (const t of (ctx.atypicalTxns ?? [])) lines.push(_atypicalLine(t, context));
  // Por último: o razão velho de uma dívida sem Pluggy não custa dinheiro hoje,
  // só esconde quanto se deve (`actual/dividas-desatualizadas.js`).
  for (const d of (ctx.staleDebts ?? [])) lines.push(_staleDebtLine(d, context));
  for (const a of (ctx.payslipCredits ?? [])) lines.push(_payslipCreditLine(a, context));
  // Menos urgente: um indicador macro não custa dinheiro hoje, só avisa que a
  // régua do mês mudou. Por último na lista e no catálogo.
  for (const a of (ctx.macroAlerts ?? [])) lines.push(_macroLine(a, context));
  return lines;
}

/** Fatos estruturados de `actual/indicadores.js`; `text` fica só para payloads antigos. */
function _macroText(a, context) {
  if (!a.kind) return a.text;
  // pt-BR mantém a semântica de `_n` (toFixed + vírgula), que é a saída histórica;
  // Intl arredondaria 4,555 para 4,56, diferente do texto que o app já publicava.
  const number = (/** @type {number} */ value, digits) => context.locale === 'pt-BR'
    ? value.toFixed(digits).replace('.', ',')
    : context.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = (/** @type {number} */ value) => value > 0 ? '+' : '−';
  if (a.kind === 'selic') return _t(context, 'macro.selic', {
    value: number(a.value, 2), points: number(Math.abs(a.pp), 2), sign: sign(a.pp),
  });
  if (a.kind === 'ipca12' || a.kind === 'inpc12') return _t(context, 'macro.inflation', {
    name: a.kind === 'ipca12' ? 'IPCA' : 'INPC',
    value: number(a.value, 2), ceiling: number(a.ceiling, 1),
  });
  if (a.kind === 'dolar') return _t(context, 'macro.dolar', {
    value: number(a.value, 2), pct: number(Math.abs(a.pct), 1), sign: sign(a.pct),
  });
  return a.text;
}

const _alertLineText = line => `${line.emoji} ${line.text}`;

/**
 * Push acionável ("agora"): determinístico a partir do `ctx` — roteamento e
 * prioridade não dependem do LLM (fatos já certos no ctx).
 *
 * **Um push por TIPO**, cada um listando seus itens — é o que o usuário pediu, e
 * é o que deixa o iOS empilhar separado em vez de colapsar tudo numa notificação.
 * O corpo usa o `detail`: o título já diz o tipo, então a linha não repete emoji
 * nem rótulo. Um tipo com vários itens vira uma linha por item.
 *
 * @param {object} ctx
 * @param {Array<object>} [ctx.overdueSchedules]
 * @param {Array<object>} [ctx.overdraftAccounts]
 * @param {Array<object>} [ctx.revolvingCards]
 * @param {Array<object>} [ctx.closedBillCards]
 * @param {Array<object>} [ctx.negativeAccounts]
 * @param {Array<object>} [ctx.atypicalTxns]
 * @param {Array<object>} [ctx.staleDebts]
 * @param {Array<object>} [ctx.payslipCredits]
 * @param {Array<object>} [ctx.macroAlerts]
 * @param {ReturnType<typeof createLocaleContext>} [context] capturado no início do tick
 * @returns {Array<{type:string, title:string, body:string, path:string}>} na ordem de urgência
 */
function buildAlertNotifications(ctx, context) {
  const c = _ctx(context);
  const byType = new Map();
  for (const line of _alertLines(ctx, c)) {
    if (!byType.has(line.type)) byType.set(line.type, []);
    byType.get(line.type).push(line);
  }
  const out = [];
  for (const t of ALERT_TYPES) {
    const lines = byType.get(t.type);
    if (!lines || lines.length === 0) continue;
    out.push({
      type:  t.type,
      title: `${t.emoji} ${_t(c, 'alerts.' + t.type)}`,
      body:  lines.map(l => l.detail).join('\n'),
      path:  t.path,
    });
  }
  return out;
}

/**
 * Alerta agregado, **só para o fallback Pushover**: uma mensagem com todos os
 * alertas presentes, porque quem não tem o PWA precisa receber tudo num canal só.
 * No Web Push o caminho é `buildAlertNotifications`.
 *
 * **Título e corpo nunca repetem a mesma frase.** Com um alerta só, o título é o
 * RÓTULO do tipo (`🔴 Conta atrasada`) e o corpo é o caso concreto; antes os dois
 * eram a mesma string, e o iOS imprimia a linha duas vezes. Com vários, o título
 * é a contagem e o corpo lista uma linha por alerta, cada uma com seu marcador.
 *
 * @param {object} ctx
 * @param {ReturnType<typeof createLocaleContext>} [context] capturado no início do tick
 * @returns {{title:string, body:string, path:string}}
 */
function buildAlertNotification(ctx, context) {
  const c = _ctx(context);
  const lines = _alertLines(ctx, c);
  if (lines.length === 0) return { title: _t(c, 'alertCount', { count: 0 }), body: '', path: '/' };

  const meta = _alertMeta(lines[0].type);
  if (lines.length === 1)
    return { title: `${meta.emoji} ${_t(c, 'alerts.' + meta.type)}`, body: lines[0].detail, path: meta.path };

  return {
    title: _t(c, 'alertCount', { count: lines.length }),
    // O Pushover não passa pelo `buildPushPayload`, então aplica o teto aqui.
    body:  fitPushBody(lines.map(_alertLineText).join('\n'),
      count => _t(c, 'newTxns.more', { count })),
    path:  meta.path,
  };
}

// ─── WEB PUSH: TRANSAÇÕES NOVAS ──────────────────────────────────────────────

// Quantas transações cabem no corpo antes de virar "e mais N". O teto real do
// payload cifrado é ~4KB, mas a notificação do iOS trunca muito antes.
//
// TRÊS, não cinco: medido no aparelho, o iOS mostra QUATRO linhas de corpo e
// corta o resto com reticências. Com cinco transações mais o sufixo, o corpo
// tinha seis linhas — e a que sumia era justamente o "e mais N", ou seja, a
// única que existe para avisar que há mais. Três linhas mais o sufixo dão
// exatamente as quatro que cabem.
const NEW_TXNS_MAX_LINES = 3;

// Rótulo com plural correto. Aparece no título e no fallback do modo discreto.
function _txnCountLabel(n, context) {
  return _t(context, 'newTxns.count', { count: n });
}

/**
 * Total líquido em BRL das transações novas. Contas USD ficam de fora: somar
 * moedas diferentes não tem significado (mesma regra de `totalNetWorthBRL`).
 * Retorna null quando não sobra nenhuma transação em BRL.
 * @param {Array<{account: string, amount: number}>} txns
 * @returns {number|null}
 */
function _newTxnsNetBRL(txns) {
  const brl = txns.filter(t => !isUSDAccount(t.account));
  return brl.length > 0 ? brl.reduce((sum, t) => sum + t.amount, 0) : null;
}

/**
 * Valor com sinal explícito, na moeda da conta.
 * O sinal é obrigatório e não decorativo — sem cor disponível numa notificação,
 * ele é a única coisa que distingue um salário recebido de um gasto do mesmo
 * tamanho. Por isso nada de Math.abs aqui.
 * @param {{account: string, amount: number}} txn
 * @returns {string}
 */
function _signedAmount(txn, context) {
  const amount = _amount(txn.amount, accountCurrency(txn.account), context);
  return txn.amount >= 0 ? `+${amount}` : amount;
}

/**
 * Uma linha por transação: descrição, valor sinalizado e conta.
 * @param {{account: string, amount: number, notes: string}} txn
 * @returns {string}
 */
function _newTxnLine(txn, context) {
  const signed = _signedAmount(txn, context);
  const desc   = (txn.notes || '').trim();
  // Mesma largura dos alertas: linha que quebra come a seguinte. Quem trunca é a
  // descrição; valor e conta ficam.
  return desc ? _fitLine(desc, ` ${signed} · ${txn.account}`) : _fitLine('', `${signed} · ${txn.account}`);
}

/** Data ISO no formato do idioma (dd/mm/aaaa ou mm/dd/yyyy). */
function _isoDateLabel(iso, context) {
  const [y, m, d] = iso.split('-');
  return context.locale === 'en' ? `${m}/${d}/${y}` : `${d}/${m}/${y}`;
}

/**
 * Push de correção de empréstimo lançada (juros + índice no razão da dívida). Uma por conta:
 * a tag da conta substitui o aviso anterior ainda não lido da mesma dívida.
 * @param {{accountId: string, account: string, amount: number, date: string, detail?: string, context?: any}} opts
 */
function buildDebtCorrectionNotification({ accountId, account, amount, date, detail = 'full', context }) {
  const c = _ctx(context);
  const tag = `actualplus-debt-correction-${accountId}`;
  const path = '/contas';
  if (detail === 'discreet') {
    return { title: _t(c, 'debtCorrection.discreetTitle'), body: _t(c, 'debtCorrection.discreet'), path, tag };
  }
  return {
    title: _t(c, 'debtCorrection.title', { account }),
    body: _t(c, 'debtCorrection.body', { amount: _amount(amount, 'BRL', c), date: _isoDateLabel(date, c) }),
    path, tag,
  };
}

/**
 * Notificação de Web Push das transações novas importadas num sync.
 *
 * **Com UMA transação, a contagem não é notícia — o lançamento é.** O título
 * carrega estabelecimento e valor (`Amazon.com −$22,08`) e o corpo a conta;
 * dizer "1 transação nova" no título e o lançamento no corpo gasta a linha mais
 * visível da notificação para contar até um. Com várias, aí sim a contagem e o
 * líquido são o resumo, e o corpo lista uma por linha.
 *
 * Sem emoji decorativo no título: o `🆕` virava um badge "NEW" no iOS, ocupando
 * o começo do título para afirmar o que a notificação já é. Nos alertas o emoji
 * fica, porque lá ele codifica severidade.
 *
 * `detail: 'discreet'` omite valores, estabelecimentos e contas — o corpo do
 * push aparece na tela bloqueada sem desbloquear o aparelho, e nem todo mundo
 * quer o extrato legível para quem estiver por perto.
 *
 * @param {Array<{account: string, date: string, amount: number, notes: string}>} txns
 * @param {{detail?: 'full'|'discreet', context?: ReturnType<typeof createLocaleContext>}} [opts]
 * @returns {{title: string, body: string, path: string, tag: string}|null} null se não há o que notificar
 */
function buildNewTxnsNotification(txns, { detail = 'full', context } = {}) {
  if (!txns || txns.length === 0) return null;
  const c = _ctx(context);

  // Tag fixa: um sync novo SUBSTITUI a notificação anterior ainda não lida em
  // vez de empilhar quatro por dia na tela de bloqueio.
  const tag  = 'actualplus-new-txns';
  const path = '/transacoes';

  if (detail === 'discreet') {
    return { title: _txnCountLabel(txns.length, c), body: _t(c, 'newTxns.discreet'), path, tag };
  }

  if (txns.length === 1) {
    const [txn] = txns;
    const signed = _signedAmount(txn, c);
    const desc   = (txn.notes || '').trim();
    return { title: desc ? `${desc} ${signed}` : signed, body: txn.account, path, tag };
  }

  // O TOTAL VEM PRIMEIRO, e a contagem perde o "novas". Medido no aparelho: o
  // iOS corta o título por volta de 31 caracteres, e
  // "3 transações novas · +R$ 12.350,67" saía como "…+R$ 12.35…" — a única coisa
  // que a contagem não diz era justamente o que sumia. Com o dinheiro na frente,
  // quem trunca é a contagem, que o corpo repete linha a linha.
  const net   = _newTxnsNetBRL(txns);
  const title = net === null
    ? _txnCountLabel(txns.length, c)
    : `${net >= 0 ? '+' : ''}${_amount(net, 'BRL', c)} · ${_t(c, 'newTxns.summary', { count: txns.length })}`;

  // Maiores primeiro: se só cinco linhas cabem, que sejam as que importam.
  const ordered = [...txns].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const lines   = ordered.slice(0, NEW_TXNS_MAX_LINES).map(txn => _newTxnLine(txn, c));
  const hidden  = txns.length - lines.length;
  if (hidden > 0) lines.push(_t(c, 'newTxns.more', { count: hidden }));

  return { title, body: lines.join('\n'), path, tag };
}

/**
 * Notificação de Web Push disparada no boot do daemon quando a versão do
 * servidor mudou (deploy ou rollback). Sem `badge` — informação não é
 * pendência, então o número do ícone não é tocado.
 *
 * **O título não repete o nome do app.** O iOS já desenha "Actual+" no ícone e
 * na linha "from Actual+" logo abaixo do título; começar o título com "Actual+"
 * imprimia a marca três vezes na mesma notificação. O título carrega o único
 * fato novo — a versão —, e o corpo carrega a única coisa acionável: o cliente
 * PWA continua com os assets antigos até recarregar, porque o `CACHE_NAME` do
 * service worker é pinado ao identificador com versão e hash dos assets.
 *
 * @param {string} version  ex.: "2.151.0"
 * @param {{versionChanged?: boolean, context?: ReturnType<typeof createLocaleContext>}} [options]
 * @returns {{title: string, body: string, path: string, tag: string}}
 */
function buildServerVersionNotification(version, { versionChanged = true, context } = {}) {
  const c = _ctx(context);
  return {
    title: versionChanged
      ? _t(c, 'version.title', { version })
      : _t(c, 'version.titleAvailable'),
    // Cabe em uma linha: a redação anterior tinha 45 caracteres e quebrava em
    // duas no aparelho, para dizer a mesma coisa.
    body:  _t(c, 'version.body'),
    path:  '/sobre',
    // Tag distinta de -new-txns e -alert: um aviso de versão não pode
    // substituir uma notificação de transação ainda não lida.
    tag:   'actualplus-version',
  };
}

/**
 * Monta o payload de POST do Pushover — separado de sendPushover para poder
 * testar título/mensagem/url/sound sem bater na rede.
 * @param {string} title
 * @param {string} message
 * @param {{priority?: number, url?: string, urlTitle?: string, sound?: string}} [opts]
 */
function _buildPushoverParams(title, message, opts = {}) {
  const { priority = 0, url, urlTitle, sound } = opts;
  const params = {
    token:    config.pushover.token,
    user:     config.pushover.user,
    title:    safeTruncateHtml(mdToHtml(title),   PUSHOVER_TITLE_LIMIT),
    message:  safeTruncateHtml(mdToHtml(message), PUSHOVER_MSG_LIMIT),
    html:     1,
    priority,
  };
  if (url) {
    params.url = url;
    if (urlTitle) params.url_title = urlTitle;
  }
  if (sound) params.sound = sound;
  return params;
}

/**
 * Resultado do envio. `accepted` só é true quando o Pushover confirma o
 * recebimento (HTTP 200 e `status: 1`) — é o que autoriza registrar a entrega
 * no histórico. `reason` separa a rejeição do serviço da falha de rede.
 * @typedef {{accepted: boolean, status: number|null, reason: 'ok'|'http'|'api'|'transport'}} PushoverResult
 */

/**
 * @param {string} title
 * @param {string} message
 * @param {{priority?: number, url?: string, urlTitle?: string, sound?: string}} [opts]
 * @returns {Promise<PushoverResult>}
 */
async function sendPushover(title, message, opts = {}) {
  const params = _buildPushoverParams(title, message, opts);
  /** @type {{status: number, body: any}} */
  let res;
  try {
    res = await request('https://api.pushover.net/1/messages.json', { method: 'POST' }, params);
  } catch (e) {
    // `request` já esgotou a política de novas tentativas para falhas de rede
    // transitórias. Devolver o resultado mantém o tick vivo e deixa o chamador
    // decidir se reenvia no próximo.
    warn(`❌ Pushover indisponível: ${errMsg(e)}`);
    return { accepted: false, status: null, reason: 'transport' };
  }
  if (res.status === 200 && res.body?.status === 1) {
    log('📨 Notificação Pushover enviada');
    return { accepted: true, status: res.status, reason: 'ok' };
  }
  warn(`❌ Pushover erro: HTTP ${res.status} — ${JSON.stringify(res.body)}`);
  return { accepted: false, status: res.status, reason: res.status === 200 ? 'api' : 'http' };
}

/** Aceita texto já localizado ou uma chave `notifications:*` (com contexto opcional).
 * O gate, o fingerprint e o destino continuam no chamador. */
function _alertValue(value, context, values) {
  if (typeof value !== 'string' || !value.startsWith('notifications:')) return value;
  const c = _ctx(context);
  return c.t(value, values);
}

/**
 * @param {string} title
 * @param {string} message
 * @param {{ context?: ReturnType<typeof createLocaleContext>, values?: Record<string, any> }} [options]
 */
async function sendErrorAlert(title, message, { context, values } = {}) {
  const resolvedTitle = _alertValue(title, context, values);
  const resolvedMessage = _alertValue(message, context, values);
  const emailSent    = await _sendErrorEmailIfEnabled(resolvedTitle, resolvedMessage);
  const pushoverSent = await _sendErrorPushoverIfEnabled(resolvedTitle, resolvedMessage);
  return emailSent || pushoverSent;
}

async function _sendErrorPushoverIfEnabled(title, message) {
  if (!wantsChannel('errors', 'pushover')) return false;
  if (!config.pushover.user || !config.pushover.token) return false;
  try {
    const result = await sendPushover(title, message);
    return result.accepted;
  }
  catch (e) { warn(`⚠️  Pushover alert falhou: ${errMsg(e)}`); return false; }
}

async function _sendErrorEmailIfEnabled(title, message) {
  if (!wantsChannel('errors', 'email')) return false;
  if (!config.email.smtpHost) return false;
  const { sendPlainEmail } = require('../email');
  try {
    await sendPlainEmail(config.email, { subject: title, body: message });
    return true;
  } catch (e) { warn(`⚠️  Email de alerta falhou: ${errMsg(e)}`); return false; }
}

module.exports = {
  buildAlertNotification, buildAlertNotifications,
  buildNewTxnsNotification, buildDebtCorrectionNotification, buildServerVersionNotification,
  sendPushover, sendErrorAlert, mdToHtml, safeTruncateHtml,
  ALERT_SOUND, ALERT_TYPES, NEW_TXNS_MAX_LINES,
  _buildPushoverParams,
};
