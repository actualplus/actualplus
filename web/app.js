/* app.js — helpers globais do frontend (toast, sync, cabeçalho, widgets). Carrega antes das páginas. */
'use strict';
// @ts-check

/** Texto do contexto confirmado; exportações/harnesses legados mantêm pt-BR. */
function _uiText(key, legacy, values) {
  return window.Locale ? window.Locale.t(key, values) : legacy;
}

// ─── DOM REFS ─────────────────────────────────────────────────────────────────

const toast         = document.getElementById('toast');
const syncBar       = document.getElementById('sync-bar');
let   _isDownloading = false;

// ─── FETCH ────────────────────────────────────────────────────────────────────

async function fetchWithTimeout(url, opts, timeoutMs) {
  const ctrl  = new AbortController();
  // O prazo não é desarmado quando chegam os cabeçalhos: vale até o corpo terminar.
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  /** @type {{unref?: () => void}} */ (/** @type {unknown} */ (timer))?.unref?.();
  try {
    // ap-lint-disable-next-line leitura-direta -- fetchWithTimeout aplica o prazo, corpo incluído
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

// ─── STATUS FORMATTING ───────────────────────────────────────────────────────

/** @param {string|null} isoStr @returns {{text: string, title?: string}|null} */
function _formatNextWakeShort(isoStr) {
  if (!isoStr) return null;
  const context = window.Locale;
  const tr = (key, legacy, values = {}) => context ? context.t('sobre:' + key, values) : legacy;
  const when   = new Date(isoStr);
  const diffMs = when - Date.now();
  if (diffMs <= 0) return { text: tr('nextWake.waking', 'acordando…') };
  const mins  = Math.round(diffMs / 60000);
  const h     = Math.floor(mins / 60);
  const m     = mins % 60;
  const rel   = h > 0
    ? (m > 0 ? tr('nextWake.hours', `em ${h}h ${m}min`, { hours: h, minutes: m })
      : tr('nextWake.hoursExact', `em ${h}h`, { hours: h }))
    : tr('nextWake.minutes', `em ${m}min`, { minutes: m });
  const clock = new Intl.DateTimeFormat(context ? context.formatLocale : 'pt-BR', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Sao_Paulo',
  }).format(when);
  return { text: rel, title: clock };
}

// ─── AÇÕES GLOBAIS ────────────────────────────────────────────────────────────
// Acionadas pelos botões diretos da topbar (data-action) e pelos botões de
// página. Cada handler recebe o botão que o disparou para feedback visual. `_isDownloading` serializa as ações entre
// si (só uma por vez).

/**
 * Runs `fn` while showing a pending state (disabled + `.waiting` pulse) on
 * `btn`. Generalizes the hand-rolled lock/unlock pattern that used to be
 * duplicated across `_do*` and page-local action buttons. `btn` may be
 * `null`, in which case this is a no-op wrapper.
 * @param {HTMLElement|null} btn
 * @param {() => Promise<void>} fn
 * @returns {Promise<void>}
 */
// eslint-disable-next-line no-unused-vars -- used in transacoes.js
async function withPending(btn, fn) {
  if (btn) { btn.disabled = true; btn.classList.add('waiting'); }
  try {
    await fn();
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('waiting'); }
  }
}

/**
 * Ação que enfileira um gatilho no daemon e acompanha /api/trigger-status até
 * ele concluir: uma ação por vez (`_isDownloading`), barra de sync, POST e poll.
 * @param {HTMLElement|null} btn
 * @param {{url: string, body?: object, queuedMsg: string, errorPrefix?: string, errorText?: (detail: string) => string, responseError?: (data: any, status: number) => string, busyMsg?: string,
 *   poll?: Parameters<typeof _pollTriggerStatus>[1]}} action
 */
async function _runQueuedAction(btn, { url, body, queuedMsg, errorPrefix, errorText, responseError, busyMsg, poll }) {
  if (_isDownloading) { showToast(busyMsg || _uiText('sync.busy', 'Já há uma ação em andamento…'), 'error'); return; }
  _isDownloading = true;
  _showSyncBar();
  await withPending(btn, async () => {
    try {
      const init = body === undefined
        ? { method: 'POST' }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
      const r = await fetchWithTimeout(url, init, 10000);
      if (r.status === 401) { await sessionExpired(); return; }
      const data = await r.json();
      if (!data.ok) throw new Error(responseError ? responseError(data, r.status) : data.error || _uiText('sync.unknownError', 'erro desconhecido'));
      showToast(queuedMsg, 'ok');
      if (typeof data.id === 'string') await _pollTriggerStatus(data.id, poll);
    } catch (e) {
      showToast(errorText ? errorText(e.message) : errorPrefix + e.message, 'error');
    } finally {
      _hideSyncBar();
      _isDownloading = false;
    }
  });
}

/** @param {string} id */
async function _pollTriggerStatus(id, { doneMsg, timeoutMsg, failMsg = '', failText = null }) {
  const MAX_POLL_MS = 40 * 60 * 1000;
  const INTERVAL_MS = 2000;
  const started = Date.now();
  while (Date.now() - started < MAX_POLL_MS) {
    await sleep(INTERVAL_MS);
    try {
      const r = await fetchWithTimeout('/api/trigger-status?id=' + encodeURIComponent(id), { cache: 'no-store' }, 5000);
      if (r.status === 401) { await sessionExpired(); return; }
      if (!r.ok) continue;
      const s = await r.json();
      if (s.id !== id) continue;
      if (!s.active) {
        if (s.lastResult) {
          if (s.lastResult.status === 'ok') {
            showToast(doneMsg, 'ok');
            await sleep(1200);
            await refreshCurrentPage();
            window.dispatchEvent(new CustomEvent('app:sync-complete'));
          } else {
            const detail = s.lastResult.error
              || _uiText('sync.exitCode', 'código de saída ' + (s.lastResult.exitCode ?? '?'), { code: s.lastResult.exitCode ?? '?' });
            showToast(failMsg || (failText ? failText(s.lastResult) : detail), 'error');
            // A falha entra no retrato do sino: a recarga não pode esperar o
            // próximo sync bem-sucedido (até 5 minutos de estado anterior).
            window.dispatchEvent(new CustomEvent('app:alerts-refresh'));
          }
        }
        return;
      }
    } catch {
      // polling falhou (rede), continua tentando
    }
  }
  showToast(timeoutMsg, 'error');
}

/** Resposta de POST /api/refresh-budget → mensagem e se a tela deve ser relida.
 * @param {number} status @param {any} data
 * @returns {{message: string, kind: 'ok'|'error', reload: boolean}} */
function _budgetRefreshOutcome(status, data) {
  if (data.ok) {
    return { message: _uiText('sync.budgetDone', 'Dados do orçamento atualizados.'), kind: 'ok', reload: true };
  }
  if (data.code === 'partial') {
    const accounts = (data.failedAccounts || []).join(', ');
    return {
      message: _uiText('sync.budgetPartial', 'Orçamento atualizado, mas falhou a importação de: ' + accounts,
        { accounts }),
      kind: 'error', reload: true,
    };
  }
  if (data.code === 'syncPending') {
    return {
      message: _uiText('sync.budgetSyncPending',
        'Alterações ainda não gravadas no servidor; o orçamento não foi baixado. Tente de novo.'),
      kind: 'error', reload: false,
    };
  }
  const detail = status === 409
    ? _uiText('sync.busy', 'Já há uma ação em andamento…')
    : data.error || _uiText('sync.unknownError', 'erro desconhecido');
  return {
    message: status === 409 ? detail : _uiText('sync.budgetError', 'Erro ao atualizar dados do orçamento: ' + detail, { detail }),
    kind: 'error', reload: false,
  };
}

/** Botão único "Dados do orçamento": bank sync das contas Pluggy, gravação no
 * servidor e download protegido, tudo numa chamada serializada no daemon.
 * @param {HTMLElement|null} btn */
async function _doBudgetRefresh(btn) {
  if (_isDownloading) { showToast(_uiText('sync.busy', 'Já há uma ação em andamento…'), 'error'); return; }
  _isDownloading = true;
  _showSyncBar();
  showToast(_uiText('sync.budgetQueued', 'Atualizando dados do orçamento…'), 'ok');
  await withPending(btn, async () => {
    try {
      const r = await fetchWithTimeout('/api/refresh-budget', { method: 'POST' }, 15 * 60 * 1000);
      if (r.status === 401) { await sessionExpired(); return; }
      const outcome = _budgetRefreshOutcome(r.status, await r.json());
      showToast(outcome.message, outcome.kind);
      if (outcome.reload) {
        await sleep(1200);
        await refreshCurrentPage();
        window.dispatchEvent(new CustomEvent('app:sync-complete'));
      }
      if (outcome.kind === 'error') window.dispatchEvent(new CustomEvent('app:alerts-refresh'));
    } catch (e) {
      showToast(_uiText('sync.budgetError', 'Erro ao atualizar dados do orçamento: ' + e.message, { detail: e.message }), 'error');
      window.dispatchEvent(new CustomEvent('app:alerts-refresh'));
    } finally {
      _hideSyncBar();
      _isDownloading = false;
    }
  });
}

/**
 * Sync seletivo de UMA conta (botão por linha na página Contas). Enfileira o
 * trigger 'account-import' e faz poll do mesmo /api/trigger-status que o sync
 * global usa. Reusa o lock `_isDownloading` — não roda junto com o sync global
 * nem com outro sync por conta.
 * @param {string} accountId
 * @param {string} accountName  para as mensagens de toast
 * @param {HTMLElement|null} btn
 */
function _doAccountSync(accountId, accountName, btn) {
  const context = window.Locale;
  const model = context ? /** @type {any} */ (window).ContasModel?.createForLocale(context) : null;
  const t = (key, legacy, values = {}) => context ? context.t('contas:syncMessages.' + key, { name: accountName, ...values }) : legacy;
  return _runQueuedAction(btn, {
    url: '/api/import-account', body: { id: accountId },
    busyMsg: t('busy', 'Já há uma ação em andamento…'),
    queuedMsg: t('queued', 'Importando extrato de ' + accountName + '…'),
    responseError: model ? (data, status) => model.responseError(data, status) : undefined,
    errorText: detail => t('error', 'Erro ao importar extrato de ' + accountName + ': ' + detail, { detail }),
    poll: {
      doneMsg: t('done', 'Extrato de ' + accountName + ' importado do que já foi coletado.'),
      failText: result => {
        const detail = result.error
          ? t('technical', result.error, { detail: result.error })
          : t('exitCode', 'código de saída ' + (result.exitCode ?? '?'), { code: result.exitCode ?? '?' });
        return t('failed', 'Falha ao importar extrato de ' + accountName + ': ' + detail, { detail });
      },
      timeoutMsg: t('timeout', 'A importação do extrato de ' + accountName + ' excedeu o tempo de espera.'),
    },
  });
}

/**
 * Reenvio de um e-mail (página Sobre). O daemon gera o e-mail de novo com os
 * dados de agora; o horário do último envio agendado não muda. O resultado do
 * gatilho só traz o código de saída, então a falha aponta para os Registros.
 * @param {string} emailId  chave de `notify.*` (id de SobreModel.EMAILS)
 * @param {string} emailName  nome do e-mail, para as mensagens
 * @param {HTMLElement|null} btn
 */
function _doEmailResend(emailId, emailName, btn) {
  const context = window.Locale;
  const t = (key, legacy, values = {}) => context
    ? context.t('sobre:resendMessages.' + key, { name: emailName, ...values }) : legacy;
  return _runQueuedAction(btn, {
    url: '/api/email-resend',
    body: { email: emailId },
    busyMsg: t('busy', 'Já há uma ação em andamento…'),
    queuedMsg: t('queued', 'Reenviando ' + emailName + '…'),
    responseError: data => (context && data.errorKey ? context.t(data.errorKey)
      : data.error || _uiText('sync.unknownError', 'erro desconhecido')),
    errorPrefix: t('errorPrefix', 'Não foi possível reenviar ' + emailName + ': '),
    poll: {
      doneMsg:    t('done', 'Reenvio concluído: ' + emailName + '.'),
      failMsg:    t('failed', 'Reenvio falhou: ' + emailName + '. O detalhe está nos Registros do sistema.'),
      timeoutMsg: t('timeout', 'Reenvio de ' + emailName + ' excedeu o tempo de espera.'),
    },
  });
}

// Exposto para os scripts de página (contas.js, sobre.js, mais.js, import-rules.js).
window.AppActions = {
  accountSync: _doAccountSync,
  emailResend: _doEmailResend,
};

// Select compacto (`compactSelect`, web/components.js): o texto à vista é um
// `span` ao lado do select invisível, e acompanha a opção escolhida.
document.addEventListener('change', function (e) {
  const select = e.target;
  if (!(select instanceof HTMLSelectElement)) return;
  const text = select.parentElement && select.parentElement.querySelector(':scope > .sel-text');
  if (text) text.textContent = select.selectedOptions[0] ? select.selectedOptions[0].textContent : '';
});

// Delegação: botões [data-action] (topbar e páginas) disparam as ações.
document.addEventListener('click', function (e) {
  const btn = e.target.closest && e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-action');
  if (action === 'refresh-budget') _doBudgetRefresh(btn);
});

// ─── UTILS ───────────────────────────────────────────────────────────────────

// esc/linhas/badges/legenda vêm de web/components.js (módulo UMD, testável em
// node:test sem browser). Aqui só reexpomos ao escopo global das páginas.
// Nome do global é ActualUI, não Components — o Firefox trata "Components"
// como reservado e loga aviso de deprecated em toda página que o define.
const ActualUI = /** @type {any} */ (globalThis).ActualUI;

/* eslint-disable no-unused-vars -- reexportados ao escopo global das páginas */
const esc              = ActualUI.esc;
const bankAvatar       = ActualUI.bankAvatar;
const bankLogoHtml     = ActualUI.bankLogoHtml;
const txnAccountHtml   = ActualUI.txnAccountHtml;
const txnCategoryBadge = ActualUI.txnCategoryBadge;
const txnRowHtml       = ActualUI.txnRowHtml;
const dateCellHtml     = ActualUI.dateCellHtml;
const installmentChipHtml = ActualUI.installmentChipHtml;
const categoryIconHtml = ActualUI.categoryIconHtml;
const categoryInitialHtml = ActualUI.categoryInitialHtml;
const txnDescription   = ActualUI.txnDescription;
const txnLineBadge     = ActualUI.txnLineBadge;
const txnScopeHtml     = ActualUI.txnScopeHtml;
const lateSeverity     = ActualUI.lateSeverity;
const schedStatusBadge = ActualUI.schedStatusBadge;
const legendHtml       = ActualUI.legendHtml;
const compactSelect    = ActualUI.compactSelect;
const emptyState       = ActualUI.emptyState;
const offlineEmptyState = ActualUI.offlineEmptyState;
const infoIcon         = ActualUI.infoIcon;
const chartSummary     = ActualUI.chartSummary;
const chartCard        = ActualUI.chartCard;
const cardHeading      = ActualUI.cardHeading;
const chartCardEmpty   = ActualUI.chartCardEmpty;
const listMoreHtml     = ActualUI.listMoreHtml;
const noteFactsHtml    = ActualUI.noteFactsHtml;
const gradeTable       = ActualUI.gradeTable;
const payslipBadge     = ActualUI.payslipBadge;
const gradeAllocHtml   = ActualUI.gradeAllocHtml;
const gradeShareTip    = ActualUI.gradeShareTip;
const gradeFreeTip     = ActualUI.gradeFreeTip;
const gradeReservaTip  = ActualUI.gradeReservaTip;
const gradeCellHtml    = ActualUI.gradeCellHtml;
const gradeVal         = ActualUI.gradeVal;
const gradeHasValue    = ActualUI.gradeHasValue;
const paginationWindow = ActualUI.paginationWindow;
const paginationControls = ActualUI.paginationControls;
const tooltipText    = ActualUI.tooltipText;
/* eslint-enable no-unused-vars */

/**
 * Renders an error message with a "Tentar novamente" retry button into
 * `el`. Single implementation for the error-state pattern that used to be
 * hand-duplicated (with a re-fetched `#btn-retry` id) across every page's
 * load function.
 * @param {HTMLElement|null} el
 * @param {string} msg
 * @param {() => void} onRetry
 */
// eslint-disable-next-line no-unused-vars -- used in lib/page.js, relatorios.js
function mountErrorState(el, msg, onRetry) {
  if (!el) return;
  el.innerHTML = esc(msg) +
    ' <button type="button" class="btn btn--ghost" style="margin-left:8px" data-retry>' + esc(_uiText('actions.retry', 'Tentar novamente')) + '</button>';
  const btn = el.querySelector('[data-retry]');
  if (btn) btn.addEventListener('click', onRetry, { once: true });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function _showSyncBar() { if (syncBar) syncBar.hidden = false; }
function _hideSyncBar() { if (syncBar) syncBar.hidden = true; }

// ─── SHARED HELPERS (global for page scripts) ────────────────────────────────

// Dinheiro, moeda, m\u00eas e patrim\u00f4nio v\u00eam de lib/format-shared.js (`window.Fmt`),
// a fonte \u00fanica compartilhada com o Node \u2014 o backend usa as MESMAS fun\u00e7\u00f5es via
// lib/utils.js. Aqui s\u00f3 as reexpomos ao escopo global, porque os scripts de
// p\u00e1gina s\u00e3o scripts cl\u00e1ssicos. **Nenhuma p\u00e1gina reimplementa nenhuma delas**:
// a lei "um assunto, um n\u00famero" (CLAUDE.md) existe porque este app j\u00e1 mostrou
// dois patrim\u00f4nios diferentes para o mesmo m\u00eas, por duas c\u00f3pias de liveNetWorth.
const Fmt = /** @type {any} */ (globalThis).Locale?.fmt || /** @type {any} */ (globalThis).Fmt;

/* eslint-disable no-unused-vars -- reexportados ao escopo global das p\u00e1ginas */
const MONTH_PT     = Fmt.MONTH_PT;
const todayMonth   = Fmt.todayMonth;
const todayISO     = Fmt.todayISO;
const isFutureDate = Fmt.isFutureDate;
const monthRegime  = Fmt.monthRegime;
const monthNavCeiling = Fmt.monthNavCeiling;
const prevMonth    = Fmt.prevMonth;
const nextMonth    = Fmt.nextMonth;
const monthLabel   = Fmt.monthLabel;
const fmtDayMonth  = Fmt.fmtDayMonth;
const fmtDateRange = Fmt.fmtDateRange;
const fmtDayHeader = Fmt.fmtDayHeader;
const fmtDateFull  = Fmt.fmtDateFull;
const fmtDateTime  = Fmt.fmtDateTime;
const fmtMonths    = Fmt.fmtMonths;
const fmtBRL       = Fmt.fmtBRL;
const NET_WORTH_SCOPE = Fmt.NET_WORTH_SCOPE;
const fmtUSD       = Fmt.fmtUSD;
const fmtSigned    = Fmt.fmtSigned;
// Escala compacta (mil/mi/bi) — a MESMA dos ticks de eixo dos gráficos, para
// "11,9 mil" significar o mesmo número em toda a página. Usada onde a coluna é
// estreita demais para o valor cheio (grade mês a mês da Projeção).
const formatBRLCompact = Fmt.formatBRLCompact;
const liveNetWorth = Fmt.liveNetWorth;
const netWorthParts = Fmt.netWorthParts;
const validPtax    = Fmt.validPtax;
const fmtSignedUSD = Fmt.fmtSignedUSD;
const fmtPtax      = Fmt.fmtPtax;
const isUSDAccount = Fmt.isUSDAccount;
const pct          = Fmt.pct;
const fmtPercent   = Fmt.fmtPercent;
const fmtMultiple  = Fmt.fmtMultiple;
// Nome do pilar do Plano Consciente: catálogo único em format-shared, para o
// mesmo pilar não virar "G. livre" numa tela e "Gasto livre" noutra.
const pillarLabel  = Fmt.pillarLabel;
/* eslint-enable no-unused-vars */

/** Formatador da moeda de um valor \u2014 substitui o tern\u00e1rio
 * `currency === 'USD' ? fmtUSD : fmtBRL` que cada p\u00e1gina repetia.
 * @param {string} [currency] @returns {(cents: number) => string} */
// eslint-disable-next-line no-unused-vars -- used in contas.js, transacoes.js
function fmtForCurrency(currency) {
  return currency === 'USD' ? fmtUSD : fmtBRL;
}

// Mês lembrado entre navegações SPA (não sobrevive a reload completo — só em
// memória). Cada página lê no init() em vez de resetar para todayMonth(), e
// grava a cada render, para que trocar de página preserve a seleção do picker.
let _rememberedMonth = todayMonth();

/**
 * Mês com que a página abre. Mês futuro só chega a quem declara `future`: as
 * outras páginas não têm o que mostrar nele e abrem no mês em andamento.
 * @param {{future?: boolean}} [opts]
 * @returns {string}
 */
// eslint-disable-next-line no-unused-vars -- used in dashboard.js, transacoes.js, relatorios.js, plano.js, contas.js
function getViewMonth(opts) {
  if (opts && opts.future) return _rememberedMonth;
  return monthRegime(_rememberedMonth) === 'future' ? todayMonth() : _rememberedMonth;
}

// eslint-disable-next-line no-unused-vars -- used in lib/page.js
function setViewMonth(m) {
  _rememberedMonth = m;
}

/** Converte de volta a valor numérico (com sinal, moeda e prefixo textual) uma
 * string já formatada por fmtBRL/fmtUSD/fmtSigned, com ou sem um rótulo antes
 * (ex.: "−R$ 1.234,56", "$1,234.56", "meta R$ 2.000,00"). Só entende nossa
 * própria saída — usado para reformatar em escala compacta (fitMoney) sem
 * guardar o valor cru à parte. `prefix` é preservado literalmente na saída.
 * @param {string} str
 * @returns {{value: number, currency: 'BRL'|'USD', prefix: string, plus?: boolean}|null} */
// eslint-disable-next-line no-unused-vars -- used below in fitMoney
function parseMoney(str) {
  const formatters = window.Locale?.fmt || window.Fmt;
  return formatters?.parseFormattedMoney(str) || null;
}

/** Compacta (mil/mi/bi) os valores BRL/USD sob `root` que estourariam a
 * largura do elemento — mede overflow real (scrollWidth vs clientWidth) e só
 * troca o texto quando necessário; caso contrário mantém o valor completo.
 * Bidirecional: um valor já compactado (reconhecido pelo `title`, onde o cheio
 * mora) volta a ser completo se agora cabe, e o `title` sai junto — a forma
 * compacta só sobrevive enquanto o overflow durar. Preserva qualquer rótulo
 * textual antes do valor (ex.: "meta "). Só processa leafs (sem filhos
 * elemento) — elementos com markup aninhado (ex.: badges dentro do valor) não
 * são strings simples e ficam de fora por segurança. Chame após montar o
 * cabeçalho e a alocação, e em document.fonts.ready / resize / navegação SPA,
 * já que a largura muda com o carregamento da fonte, o viewport e o swap de
 * página do router.
 * @param {ParentNode} root */
// eslint-disable-next-line no-unused-vars -- used in mountPageHead, dashboard.js, router.js
function fitMoney(root) {
  // Enquanto o modo privacidade está ligado, o texto é máscara (•) e o title
  // guarda o valor mascarado: medir overflow/compactar aqui destruiria o title
  // sem conseguir recompactar. O modo OFF re-executa fitMoney (web/privacy.js).
  if (typeof document !== 'undefined' && document.body
    && document.body.classList.contains('privacy-mode')) return;
  const formatters = window.Locale?.fmt || window.Fmt;
  if (!formatters || !formatters.formatBRLCompact) return;
  root.querySelectorAll('.phead-val, .alloc-item-val, .alloc-item-bgt').forEach(el => {
    if (!(el instanceof HTMLElement) || el.children.length > 0) return;
    const full = el.title || el.textContent || '';
    if (el.title) {
      el.textContent = full;
      el.removeAttribute('title');
    }
    if (el.scrollWidth <= el.clientWidth + 1) return;
    const parsed = parseMoney(full);
    if (parsed == null) return;
    const opts = parsed.currency === 'USD' ? { symbol: 'US$', sep: '\u00A0' } : undefined;
    el.title = full;
    el.textContent = parsed.prefix + (parsed.plus ? '+' : '') + formatters.formatBRLCompact(parsed.value, opts);
  });
}

// fitMoney mede largura real do texto — reexecuta quando a fonte termina de
// carregar (Plus Jakarta Sans muda a largura renderizada) e no resize (viewport
// mais estreito pode passar a estourar um valor que antes cabia).
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => fitMoney(document));
}
let _fitMoneyResizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(_fitMoneyResizeTimer);
  _fitMoneyResizeTimer = setTimeout(() => fitMoney(document), 150);
});

/** Escreve o número no ícone do PWA (Badging API, iOS 16.4+ em web app na tela
 * de início). O service worker já escreve durante o push de alerta, com o app
 * fechado; esta é a RECONCILIAÇÃO a cada abertura — sem ela o badge ficaria
 * preso depois de a conta ser paga por fora, porque nenhum push novo viria
 * dizer que o atrasado sumiu.
 *
 * Conta atrasados e só eles: o badge significa uma coisa (ver PLAN/CLAUDE.md).
 * No iOS o número só aparece com permissão de notificação concedida — a mesma
 * do Web Push. Sem suporte (aba do Safari, browser sem a API), no-op.
 * @param {number} count */
// eslint-disable-next-line no-unused-vars -- used in page scripts
function setAppBadgeCount(count) {
  if (!('setAppBadge' in navigator)) return;
  var n = Number(count);
  if (!Number.isFinite(n) || n < 0) return;
  // clearAppBadge em vez de setAppBadge(0): zero é ausência de pendência, e não
  // dependemos de como cada plataforma trata o zero.
  var p = n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge();
  // Badge é acessório: nunca pode derrubar o render da página.
  if (p && typeof p.catch === 'function') p.catch(function () {});
}

/** Miolo do `.phead-r`: rótulo + manchete. O valor veste --text sempre; o
 * divisor do `.phead` também é neutro.
 * `unit` é o sufixo de unidade ("/dia"), um degrau tipográfico abaixo — campo
 * próprio em vez de HTML no `value`, para o valor continuar passando por esc().
 * @param {{label: string, value: string, valueTone?: 'neg', unit?: string, tooltip?: string}} o
 * @returns {string} */
// eslint-disable-next-line no-unused-vars -- used in all page scripts
function renderHeadline(o) {
  const attrs = o.tooltip ? ' data-tooltip="' + esc(o.tooltip) + '"' : '';
  // Só dinheiro veste `.prv` (anti-flash); percentual/contagem fica visível e o
  // motor de privacidade já cobre dinheiro automaticamente pelo símbolo.
  const privacy = typeof window !== 'undefined' && /** @type {any} */ (window).Privacy;
  const isMoneyHead = !!(privacy && privacy.isMoney(o.value));
  // Cabeçalho sem rótulo é uma forma legítima (Mercado: o título da página já
  // está no slot esquerdo), e omitir a div evita uma linha vazia acima do valor.
  const lbl = o.label ? '<div class="phead-lbl">' + esc(o.label) + '</div>' : '';
  // Sem manchete também é forma legítima (Mercado): uma palavra-título no lugar
  // do valor lia como um segundo título no mesmo cabeçalho.
  if (!o.value) return lbl;
  return lbl +
    '<div class="phead-val' + (o.valueTone ? ' ' + o.valueTone : '') + (isMoneyHead ? ' prv' : '') + '"' + attrs + '>' + esc(o.value) +
      (o.unit ? '<small>' + esc(o.unit) + '</small>' : '') + '</div>';
}

/** Monta o cabeçalho canônico da página. NÃO toca no `.phead-month`: lá mora o
 * month-nav, que mountMonthChrome remonta por conta própria — reescrever o
 * bloco inteiro mataria os listeners de navegação de mês.
 * `ctxHtml` deve caber em UMA linha: o que não couber tem seção dona.
 * @param {Element} el
 * @param {{label: string, value: string, unit?: string, tooltip?: string, ctxHtml?: string,
 *          valueTone?: 'neg', judgment?: 'pos'|'neg'|null}} o */
// eslint-disable-next-line no-unused-vars -- used in all page scripts
function mountPageHead(el, o) {
  el.className = 'phead' + (o.judgment ? ' phead--' + o.judgment : '');
  const r = el.querySelector('.phead-r');
  const c = el.querySelector('.phead-ctx');
  if (r) r.innerHTML = renderHeadline(o);
  if (c) {
    c.innerHTML = o.ctxHtml || '';
    c.hidden = !o.ctxHtml;
  }
  fitMoney(el);
}

// ─── FLOATING TOOLTIP (single instance) ──────────────────────────────────────

/**
 * Torna os alvos de tooltip acessíveis por teclado e associa a descrição ARIA.
 * Também limpa atributos adicionados quando um alvo dinâmico perde data-tooltip.
 * @param {Document|Element} [root]
 */
// eslint-disable-next-line no-unused-vars -- used by dashboard.js after dynamic renders
function prepareTooltipTargets(root = document) {
  const tip = document.getElementById('js-tooltip');
  if (!tip) return;
  const scope = root || document;
  const removeTooltipDescription = function(target) {
    const ids = (target.getAttribute('aria-describedby') || '')
      .split(/\s+/).filter(function(id) { return id && id !== tip.id; });
    if (ids.length) target.setAttribute('aria-describedby', ids.join(' '));
    else target.removeAttribute('aria-describedby');
  };
  const clearAddedTooltipFocus = function(target) {
    if (target.getAttribute('data-tooltip-tabindex-added') !== 'true') return;
    target.removeAttribute('tabindex');
    target.removeAttribute('data-tooltip-tabindex-added');
    removeTooltipDescription(target);
  };
  const describedTargets = Array.from(scope.querySelectorAll('[aria-describedby~="js-tooltip"]'));
  if (scope.matches?.('[aria-describedby~="js-tooltip"]')) describedTargets.unshift(scope);

  describedTargets.forEach(function(target) {
    if (target.hasAttribute('data-tooltip')) return;
    removeTooltipDescription(target);
    if (target.dataset.tooltipTabindexAdded === 'true') {
      target.removeAttribute('tabindex');
      delete target.dataset.tooltipTabindexAdded;
    }
  });

  const tooltipTargets = Array.from(scope.querySelectorAll('[data-tooltip]'));
  if (scope.matches?.('[data-tooltip]')) tooltipTargets.unshift(scope);
  tooltipTargets.forEach(function(target) {
    // Ponto de gráfico dentro de camada `aria-hidden`: foco nele seria uma
    // parada de Tab por leitura (130 no Mercado) e foco em nó escondido do
    // leitor de tela. O nome acessível do gráfico já diz o período.
    if (target.closest('[data-tooltip-scrub]')) return;
    // Conteúdo dentro de `aria-hidden="true"` não existe para o leitor de tela:
    // focá-lo cria parada de Tab anônima (rótulos decorativos do Sankey, régua
    // do pilar, gráficos). Se o alvo veio de um prepare anterior, o `tabindex`
    // que nós mesmos adicionamos sai agora; painéis recolhíveis refazem os
    // alvos ao abrir, então nada que fica visível depois perde o foco.
    if (target.closest('[aria-hidden="true"]')) {
      clearAddedTooltipFocus(target);
      return;
    }
    // Alvo sem caixa visível (aviso compacto cujo texto some no celular,
    // painel display:none): foco nele criaria parada de Tab anônima. O nome
    // acessível (role/aria-label) continua; o foco só entra quando há área.
    const rect = target.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) {
      clearAddedTooltipFocus(target);
      return;
    }
    const naturallyFocusable = target.matches(
      'a[href],button,input,select,textarea,summary,[contenteditable="true"],[tabindex]'
    );
    if (!naturallyFocusable) {
      target.tabIndex = 0;
      target.dataset.tooltipTabindexAdded = 'true';
    }
    const ids = new Set((target.getAttribute('aria-describedby') || '')
      .split(/\s+/).filter(Boolean));
    ids.add(tip.id);
    target.setAttribute('aria-describedby', Array.from(ids).join(' '));
  });
}

/** Posiciona o tooltip acima e à direita do ponteiro, sem sair da janela.
 * @param {HTMLElement} tip @param {number} x @param {number} y */
function positionTooltip(tip, x, y) {
  const pad = 12;
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let left = x + pad;
  let top  = y - th - pad;
  if (left + tw > window.innerWidth - 8)  left = x - tw - pad;
  if (top < 8) top = y + pad;
  const maxLeft = Math.max(8, window.innerWidth - tw - 8);
  const maxTop = Math.max(8, window.innerHeight - th - 8);
  left = Math.max(8, Math.min(maxLeft, left));
  top = Math.max(8, Math.min(maxTop, top));
  tip.style.left = left + 'px';
  tip.style.top  = top  + 'px';
}

/** Tooltip que repete o texto já visível no alvo é ruído: o ícone de
  * categoria e o badge de transferência do Dashboard só precisam do nome
  * completo quando o .ico-txt está oculto (emoji/SVG sozinho, card
  * estreito). A visibilidade sai do CSS (@container em app.css) — fonte
  * única; aqui só lemos o estado computado. Texto visível porém cortado
  * (reticências) não é redundante: o tooltip revela o nome completo.
  * @param {Element} target
  * @returns {boolean} */
function tooltipRedundant(target) {
  const txt = target.querySelector?.('.ico-txt');
  if (!txt || getComputedStyle(txt).display === 'none') return false;
  return txt.scrollWidth <= txt.clientWidth;
}

/** Alvo de tooltip sob o dedo, só se estiver no mesmo `[data-tooltip-scrub]`
  * em que o toque começou.
  * @param {Element|null} scrubRoot @param {number} x @param {number} y
  * @returns {HTMLElement|null} */
function scrubTargetAt(scrubRoot, x, y) {
  if (!scrubRoot) return null;
  const target = document.elementFromPoint(x, y)?.closest?.('[data-tooltip]');
  return target && scrubRoot.contains(target) ? /** @type {HTMLElement} */ (target) : null;
}

function createTooltip() {
  const tip = document.createElement('div');
  tip.id = 'js-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  (document.querySelector('main') || document.body).appendChild(tip);
  return tip;
}

function initFlowPopoverDismissal() {
  function closeInstallments(target) {
    document.querySelectorAll('details.txn-installment[open]').forEach(function (details) {
      if (!(target instanceof Node) || !details.contains(target)) details.removeAttribute('open');
    });
  }
  function closeFlowPopovers(target) {
    document.querySelectorAll('.popover-anchor.is-open').forEach(function (anchor) {
      if (target instanceof Node && anchor.contains(target)) return;
      anchor.classList.remove('is-open');
      anchor.querySelector('.popover')?.setAttribute('hidden', '');
      anchor.querySelector('[aria-expanded]')?.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('pointerdown', function (event) {
    closeFlowPopovers(event.target);
    closeInstallments(event.target);
  }, { passive: true });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    closeFlowPopovers(null);
    closeInstallments(null);
  });
}

/** O conteúdo passou da altura disponível? Só aí ele precisa de ponteiro
 * próprio para rolar: tooltip curto continua atravessável e o scrub dos
 * gráficos segue enxergando o alvo embaixo do dedo. */
function syncTooltipScrollable(tip, target) {
  const overflows = tip.scrollHeight > tip.clientHeight + 1;
  const scrub = !!target?.closest?.('[data-tooltip-scrub]');
  tip.classList.toggle('tip--scroll', overflows && !scrub);
}

/** Ponteiro sobre o próprio tooltip que rola: não é "saiu do alvo". */
function isOverScrollableTooltip(tip, event) {
  return tip.classList.contains('tip--scroll') && tip.contains(/** @type {Node} */ (event.target));
}

/** Teclado no alvo focado alcança as notas que rolaram para fora: setas,
 * PageUp/PageDown, Home/End rolam o tooltip em vez da página. */
function scrollTooltipByKey(tip, target, key) {
  if (!tip.classList.contains('tip--scroll') || !target) return false;
  const focused = document.activeElement;
  if (focused !== target) return false;
  if (focused.matches('input, textarea, select, [contenteditable="true"]')) return false;
  const line = parseFloat(getComputedStyle(tip).lineHeight) || 18;
  const page = Math.max(line, tip.clientHeight * 0.8);
  const steps = { ArrowDown: line * 2, ArrowUp: -line * 2, PageDown: page, PageUp: -page };
  if (key === 'Home') { tip.scrollTop = 0; return true; }
  if (key === 'End') { tip.scrollTop = tip.scrollHeight; return true; }
  if (!(key in steps)) return false;
  tip.scrollTop += steps[key];
  return true;
}

/** Estado e operações do tooltip único. `initTooltip` fica só com os eventos. */
function createTooltipController(tip) {
  let hideTimer = null;
  /** @type {Element|null} */ let activeTarget = null;
  /** @type {DOMRect|null} */ let activeRect = null;
  /** @type {{x: number, y: number}|null} */ let lastAnchor = null;
  let touchInTooltip = false;

  /** O alvo do tooltip veste `.tip-active` (o ponto da sparkline cresce). */
  function setActive(target) {
    if (activeTarget === target) return;
    activeTarget?.classList.remove('tip-active');
    activeTarget = target;
    activeTarget?.classList.add('tip-active');
  }

  function show(text, x, y, target) {
    clearTimeout(hideTimer);
    _syncTopLayerOverlays();
    if (tip.textContent !== text) {
      tip.textContent = text;
      tip.scrollTop = 0;
    }
    tip.hidden = false;
    tip.classList.add('visible');
    setActive(target || null);
    activeRect = activeTarget?.getBoundingClientRect() || null;
    lastAnchor = { x: x, y: y };
    positionTooltip(tip, x, y);
    syncTooltipScrollable(tip, activeTarget);
  }

  /** Reposiciona na mesma âncora quando a janela muda de tamanho (rotação do
   * telefone, barra do navegador): o teto de altura novo não pode deixar o
   * tooltip preso fora da tela. */
  function reposition() {
    if (!lastAnchor || !activeTarget) return;
    if (!document.documentElement.contains(activeTarget)) { hideNow(); return; }
    positionTooltip(tip, lastAnchor.x, lastAnchor.y);
    activeRect = activeTarget.getBoundingClientRect();
    syncTooltipScrollable(tip, activeTarget);
  }

  function hide() {
    // O tooltip que rola precisa de tempo para o ponteiro atravessar o vão de
    // 12px até ele; os pequenos mantêm a saída rápida de sempre.
    hideTimer = setTimeout(hideNow, tip.classList.contains('tip--scroll') ? 250 : 80);
  }

  function hideNow() {
    clearTimeout(hideTimer);
    touchInTooltip = false;
    tip.classList.remove('visible', 'tip--scroll');
    tip.hidden = true;
    tip.textContent = '';
    tip.scrollTop = 0;
    lastAnchor = null;
    setActive(null);
  }

  function hideTouch() {
    tip.style.transition = 'none';
    hideNow();
    requestAnimationFrame(function() { tip.style.removeProperty('transition'); });
  }

  function beginTouch(event) {
    touchInTooltip = isOverScrollableTooltip(tip, event);
    if (touchInTooltip) clearTimeout(hideTimer);
    return touchInTooltip;
  }

  return {
    show, hide, hideNow, hideTouch, reposition, beginTouch,
    keepOpen: function() { clearTimeout(hideTimer); },
    isOver: function(event) { return isOverScrollableTooltip(tip, event); },
    isTouching: function() { return touchInTooltip; },
    endTouch: function() { touchInTooltip = false; },
    scrollByKey: function(key) { return scrollTooltipByKey(tip, activeTarget, key); },
    get activeTarget() { return activeTarget; },
    get activeRect() { return activeRect; },
  };
}

// eslint-disable-next-line no-unused-vars -- used in dashboard.js, relatorios.js
function initTooltip() {
  if (document.getElementById('js-tooltip')) {
    prepareTooltipTargets();
    return;
  }
  const tip = createTooltip();
  initFlowPopoverDismissal();
  const ctl = createTooltipController(tip);
  /** @type {Element|null} */ let scrubRoot = null;

  function onPointer(e) {
    if (ctl.isOver(e)) { ctl.keepOpen(); return; }
    const x = e.clientX ?? e.touches?.[0]?.clientX;
    const y = e.clientY ?? e.touches?.[0]?.clientY;
    const target = e.target.closest?.('[data-tooltip]');
    if (!target) { ctl.hide(); return; }
    if (tooltipRedundant(target)) { ctl.hide(); return; }
    prepareTooltipTargets(target.parentElement || document);
    ctl.show(target.dataset.tooltip, x, y, target);
  }

  function onTouchStart(e) {
    if (ctl.beginTouch(e)) return;
    scrubRoot = e.target.closest?.('[data-tooltip-scrub]') || null;
    onPointer(e);
  }

  /** @param {TouchEvent} e */
  function onTouchMove(e) {
    // O gesto começou dentro do tooltip: deixa o overflow nativo rolar.
    if (ctl.isTouching()) return;
    if (!scrubRoot) { ctl.hideTouch(); return; }
    const touch = e.touches[0];
    const target = touch && scrubTargetAt(scrubRoot, touch.clientX, touch.clientY);
    if (target) ctl.show(target.dataset.tooltip, touch.clientX, touch.clientY, target);
  }

  function onMouseMove(e) {
    if (window.matchMedia('(hover: none)').matches) return;
    onPointer(e);
  }
  prepareTooltipTargets();
  document.addEventListener('mousemove', onMouseMove, { passive: true });
  document.addEventListener('mouseleave', ctl.hide, { passive: true });
  document.addEventListener('touchstart', onTouchStart, { passive: true });
  document.addEventListener('touchmove', onTouchMove, { passive: true });
  document.addEventListener('touchend', function () {
    if (scrubRoot) ctl.hideTouch();
    scrubRoot = null;
    ctl.endTouch();
  }, { passive: true });
  document.addEventListener('touchcancel', function () {
    scrubRoot = null;
    ctl.hideTouch();
  }, { passive: true });
  tip.addEventListener('mouseenter', ctl.keepOpen);
  // `pointerleave` distingue o dedo do mouse: o toque no tooltip que rola
  // termina com um leave sintético e não pode fechar o que o dedo abriu.
  tip.addEventListener('pointerleave', function(event) {
    if (event.pointerType !== 'touch') ctl.hide();
  });
  window.addEventListener('resize', ctl.reposition, { passive: true });
  window.visualViewport?.addEventListener('resize', ctl.reposition, { passive: true });
  document.addEventListener('scroll', function (event) {
    // Rolar o próprio tooltip também gera `scroll` em captura; o alvo não
    // saiu do lugar, então este evento não fecha a caixa.
    if (tip.contains(/** @type {Node} */ (event.target))) return;
    const rect = ctl.activeTarget?.getBoundingClientRect();
    if (rect && ctl.activeRect && (rect.top !== ctl.activeRect.top || rect.left !== ctl.activeRect.left)) {
      scrubRoot = null;
      ctl.hideTouch();
    }
  }, { passive: true, capture: true });
  document.addEventListener('focusin', function(e) {
    const target = e.target.closest?.('[data-tooltip]');
    if (!target || !target.matches(':focus-visible')) return;
    if (tooltipRedundant(target)) return;
    prepareTooltipTargets(target.parentElement || document);
    const rect = target.getBoundingClientRect();
    ctl.show(target.dataset.tooltip, rect.left + rect.width / 2, rect.top, target);
  });
  document.addEventListener('focusout', function(e) {
    if (e.target !== ctl.activeTarget) return;
    // Clicar na barra de rolagem ou tocar dentro do tooltip não é abandonar o
    // alvo: o conteúdo continua ali para ser lido.
    if (ctl.isTouching() || tip.matches(':hover')) return;
    ctl.hide();
  });
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') { scrubRoot = null; ctl.hideNow(); return; }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (ctl.scrollByKey(e.key)) e.preventDefault();
  });
}

// ─── TOP LAYER: tooltip e toast dentro do <dialog> modal ────────────────────
// `showModal()` joga o diálogo para a camada superior do navegador, acima de
// qualquer z-index do documento. Enquanto houver modal aberto, os flutuantes
// compartilhados (tooltip e toast) passam para dentro do diálogo aberto por
// último; ao fechar, voltam ao pai original.

/** Diálogos modais abertos, do mais antigo ao mais recente. @type {HTMLDialogElement[]} */
let _modalDialogs = [];
/** Diálogos em fechamento: `beforetoggle` chega antes de `open` virar false. */
/** @type {WeakSet<HTMLDialogElement>} */
const _closingDialogs = new WeakSet();
/** Pai original de cada flutuante movido para um diálogo. */
/** @type {WeakMap<Element, { parent: Node, next: Node|null }>} */
const _floatingHomes = new WeakMap();
/** Flutuantes já movidos: um diálogo removido no mesmo tick do `close()` leva o
 * tooltip junto, e o `getElementById` não o acha mais para devolvê-lo. */
/** @type {Set<Element>} */
const _floatingElements = new Set();

/** @param {Element} element @param {HTMLElement|null} host */
function _hostFloating(element, host) {
  if (host) {
    if (element.parentElement === host) return;
    if (!_floatingHomes.has(element)) {
      _floatingHomes.set(element, { parent: /** @type {Node} */ (element.parentNode), next: element.nextSibling });
    }
    _floatingElements.add(element);
    host.appendChild(element);
    return;
  }
  const home = _floatingHomes.get(element);
  if (!home) return;
  _floatingHomes.delete(element);
  _floatingElements.delete(element);
  if (home.next && home.next.parentNode === home.parent) home.parent.insertBefore(element, home.next);
  else home.parent.appendChild(element);
}

/** @param {HTMLDialogElement} dialog */
function _isOpenModal(dialog) {
  return dialog.open && !_closingDialogs.has(dialog) && dialog.matches(':modal');
}

/** Põe tooltip e toast dentro do modal aberto mais recente (ou de volta ao pai). */
function _syncTopLayerOverlays() {
  // O `toggle` é assíncrono: um diálogo aberto agora pode ainda não estar na
  // pilha. Reavaliar o DOM cobre esse caso.
  for (const dialog of document.querySelectorAll('dialog')) {
    const modal = /** @type {HTMLDialogElement} */ (dialog);
    if (_isOpenModal(modal) && !_modalDialogs.includes(modal)) _modalDialogs.push(modal);
  }
  _modalDialogs = _modalDialogs.filter(dialog => dialog.isConnected && _isOpenModal(dialog));
  const host = _modalDialogs.length ? _modalDialogs[_modalDialogs.length - 1] : null;
  const elements = new Set(_floatingElements);
  if (toast) elements.add(toast);
  const tip = document.getElementById('js-tooltip');
  if (tip) elements.add(tip);
  for (const element of elements) _hostFloating(element, host);
}

/** @param {Event} event */
function _trackModalDialog(event) {
  const dialog = event.target;
  if (!(dialog instanceof HTMLDialogElement)) return;
  const state = /** @type {{ newState?: string }} */ (event).newState;
  if (event.type === 'beforetoggle') {
    if (state === 'closed') {
      // Síncrono: `close()` costuma ser seguido de `remove()` no mesmo tick,
      // antes do `toggle` assíncrono. Devolve os flutuantes já aqui.
      _closingDialogs.add(dialog);
      _modalDialogs = _modalDialogs.filter(other => other !== dialog);
      _syncTopLayerOverlays();
    } else {
      _closingDialogs.delete(dialog);
    }
    return;
  }
  if (state === 'closed') _closingDialogs.delete(dialog);
  _modalDialogs = _modalDialogs.filter(other => other !== dialog);
  if (dialog.open && dialog.matches(':modal')) _modalDialogs.push(dialog);
  _syncTopLayerOverlays();
}

document.addEventListener('beforetoggle', _trackModalDialog, true);
document.addEventListener('toggle', _trackModalDialog, true);

// Navegador sem `beforetoggle` para <dialog>: remover o diálogo no mesmo tick
// do `close()` impede o `toggle` de chegar, e o tooltip iria embora com ele.
// O painel lateral é filho direto de <body>; a remoção ainda avisa daqui.
new MutationObserver(records => {
  const removedDialog = records.some(record => Array.from(record.removedNodes)
    .some(node => node instanceof HTMLDialogElement));
  if (removedDialog) _syncTopLayerOverlays();
}).observe(document.body, { childList: true });

// ─── COLAPSÁVEIS ─────────────────────────────────────────────────────────────

/** Abre/fecha um colapsável e sincroniza a ARIA: `.open` no container,
 * `aria-expanded` no header e `aria-hidden` no painel que ele controla.
 * `panelHidden` também dirige o atributo `hidden` — os banners de alerta do
 * Plano escondem o corpo por atributo, não por CSS de `.open`.
 * @param {Element} header @param {Element} container @param {boolean} open
 * @param {{panelHidden?: boolean}} [opts] */
function setCollapsibleOpen(header, container, open, opts) {
  container.classList.toggle('open', open);
  header.setAttribute('aria-expanded', String(open));
  // O controle visual é um botão dentro da célula; o estado precisa chegar a
  // ele para a navegação por botões do leitor de tela anunciar aberto/fechado.
  const mirror = header.querySelector('[data-expanded-mirror]');
  if (mirror) mirror.setAttribute('aria-expanded', String(open));
  // "Expandir tudo" muda vários headers sem clique neles: grava cada um na hora.
  // O widget também é extraído em testes sem web/dobras.js, daí a guarda.
  if (/** @type {any} */ (globalThis).Dobras) /** @type {any} */ (globalThis).Dobras.record(header);
  const panelId = header.getAttribute('aria-controls');
  const panel = panelId ? document.getElementById(panelId) : null;
  if (!panel) return;
  panel.setAttribute('aria-hidden', String(!open));
  if (opts && opts.panelHidden) /** @type {HTMLElement} */ (panel).hidden = !open;
  // `prepareTooltipTargets` ignora conteúdo `aria-hidden`: ao abrir, os alvos
  // do painel precisam ser preparados; ao fechar, os que nós tornamos focáveis
  // perdem o `tabindex`. A guarda cobre o trecho extraído nos testes sem app.js.
  if (typeof prepareTooltipTargets === 'function') prepareTooltipTargets(panel);
}

/** Rótulo do "Expandir tudo" conforme o estado real do conjunto: "Recolher tudo" só com todos abertos.
 * @param {Element} button @param {Element[]} groups */
// eslint-disable-next-line no-unused-vars -- used in contas.js, plano.js
function syncExpandAllLabel(button, groups) {
  button.textContent = groups.length && groups.every(g => g.classList.contains('open'))
    ? _uiText('actions.collapseAll', 'Recolher tudo') : _uiText('actions.expandAll', 'Expandir tudo');
}

/**
 * Delegação única de expandir/recolher. Existia em três versões — Contas,
 * Plano e Projeção —, cada uma reimplementando o mesmo trio (toggle de `.open`,
 * `aria-expanded`, botão "Expandir tudo"), e só uma delas sincronizava o rótulo
 * do botão quando um grupo era aberto na mão.
 *
 * Delegação no `root`, não listener por linha: o conteúdo é reconstruído a cada
 * render e listeners por elemento morreriam junto. `once` guarda contra bind
 * duplo quando a mesma raiz sobrevive a um teardown+init de SPA.
 *
 * @param {Element|null} root
 * @param {{toggles: Array<{header: string, container?: string, panelHidden?: boolean}>,
 *          expandAll?: {button: string, container: string,
 *                       scope?: (btn: Element) => Element|null},
 *          once?: string}} opts
 */
// eslint-disable-next-line no-unused-vars -- used in configuracao.js, contas.js, forecast.js, plano.js, relatorios.js
function initCollapsibles(root, opts) {
  if (!root) return;
  const flag = opts.once || 'collapsiblesBound';
  if (/** @type {HTMLElement} */ (root).dataset[flag] === 'true') return;
  /** @type {HTMLElement} */ (root).dataset[flag] = 'true';

  const scopeOf = btn => (opts.expandAll?.scope ? opts.expandAll.scope(btn) : root);

  /** Rótulo do "Expandir tudo" reflete o estado real do conjunto. */
  function syncExpandAll(scope) {
    if (!opts.expandAll || !scope) return;
    const btn = scope.querySelector(opts.expandAll.button)
      || (scope.previousElementSibling && scope.previousElementSibling.querySelector(opts.expandAll.button));
    if (!btn) return;
    syncExpandAllLabel(btn, Array.from(scope.querySelectorAll(opts.expandAll.container)));
  }

  /** @param {Event} e @returns {boolean} true quando tratou o evento */
  function handle(e) {
    const target = /** @type {Element} */ (e.target);
    if (!target || !target.closest) return false;

    // Controle próprio dentro de um header colapsável (a estrela de favorita,
    // em Contas). Sem esta guarda o clique nele também abriria o painel: as
    // duas delegações vivem na MESMA raiz, então `stopPropagation` no listener
    // do controle não alcançaria este aqui.
    if (target.closest('[data-nocollapse]')) return false;

    if (opts.expandAll) {
      const btn = target.closest(opts.expandAll.button);
      if (btn) {
        e.stopPropagation();
        const scope = scopeOf(btn);
        if (!scope) return true;
        const groups = Array.from(scope.querySelectorAll(opts.expandAll.container));
        const open = !groups.every(g => g.classList.contains('open'));
        groups.forEach(g => {
          const header = g.querySelector(opts.toggles[opts.toggles.length - 1].header);
          setCollapsibleOpen(header || g, g, open);
        });
        syncExpandAllLabel(btn, groups);
        return true;
      }
    }

    for (const def of opts.toggles) {
      const header = target.closest(def.header);
      if (!header) continue;
      const container = def.container ? header.closest(def.container) : header;
      if (!container) continue;
      setCollapsibleOpen(header, container, !container.classList.contains('open'), def);
      if (def.container) syncExpandAll(container.parentElement);
      return true;
    }
    return false;
  }

  root.addEventListener('click', handle);
  root.addEventListener('keydown', function (e) {
    const key = /** @type {KeyboardEvent} */ (e).key;
    if (key !== 'Enter' && key !== ' ') return;
    // preventDefault só quando o alvo é de fato um toggle — senão bloquearia o
    // scroll por barra de espaço no resto do conteúdo.
    if (handle(e)) e.preventDefault();
  });
}

/**
 * Marca todo `.tscroll` com conteúdo escondido: `--more` (à direita, esmaece a
 * borda) e `--back` (à esquerda, sombra na coluna fixa).
 *
 * No iOS a scrollbar só aparece durante o gesto, então uma tabela cortada
 * parece uma tabela inteira — foi assim que `−R$ 88` passou por valor completo
 * no lugar de `−R$ 1.234,56`.
 *
 * Delegação no `root` porque o conteúdo é reconstruído a cada render e um
 * listener por elemento morreria junto. `scroll` não borbulha, daí a captura.
 * O MutationObserver cobre o re-render, que muda o scrollWidth sem disparar
 * scroll nenhum.
 *
 * @param {Element|null} root
 */
// eslint-disable-next-line no-unused-vars -- used in forecast.js, relatorios.js, plano.js
function initScrollShadow(root) {
  if (!root) return;
  const host = /** @type {HTMLElement} */ (root);
  if (host.dataset.scrollShadowBound === 'true') return;
  host.dataset.scrollShadowBound = 'true';

  function sync() {
    root.querySelectorAll('.tscroll').forEach(function (sc) {
      // 1px de tolerância: scrollWidth/clientWidth arredondam diferente e a
      // sombra ficaria presa acesa no fim do scroll.
      const mais = sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 1;
      sc.classList.toggle('tscroll--more', mais);
      // Conteúdo escondido à esquerda: a coluna fixa ganha sombra na borda.
      sc.classList.toggle('tscroll--back', sc.scrollLeft > 1);
    });
  }

  let agendado = false;
  function schedule() {
    if (agendado) return;
    agendado = true;
    requestAnimationFrame(function () { agendado = false; sync(); });
  }

  root.addEventListener('scroll', schedule, true);
  new MutationObserver(schedule).observe(root, { childList: true, subtree: true });
  schedule();
}

/**
 * Atalho de página para uma seção mais abaixo (revisão visual de 26/09/2026,
 * D2): a grade da Projeção e a de Relatórios fecham páginas com quatro a nove
 * gráficos antes delas. Rola o scroller da página até o alvo e leva o foco
 * junto, para o teclado e o leitor de tela continuarem de lá.
 *
 * Não muda a URL de propósito: um `#hash` novo empilharia histórico, e o
 * "voltar" passaria pelo router e recarregaria a página inteira em vez de
 * devolver a rolagem. Voltar ao topo é o toque na barra, como em toda página.
 *
 * @param {HTMLElement|null} target
 */
function jumpToSection(target) {
  if (!target) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  target.focus({ preventScroll: true });
}

// Delegação única: a página só emite `<a href="#alvo" data-jump="alvo">`. O
// `href` mantém o atalho como link (sem JS, o navegador ainda rola até lá).
document.addEventListener('click', function (e) {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const origin = /** @type {Element|null} */ (e.target);
  const link = origin && origin.closest ? origin.closest('a[data-jump]') : null;
  if (!link) return;
  const target = document.getElementById(link.getAttribute('data-jump') || '');
  if (!target) return;
  e.preventDefault();
  jumpToSection(target);
});

// ─── MONTH NAVIGATION ────────────────────────────────────────────────────────

/** Último dia do mês YYYY-MM, como data ISO. */
function _lastDayOfMonthStr(month) {
  const [year, mo] = month.split('-').map(Number);
  return month + '-' + String(new Date(year, mo, 0).getDate()).padStart(2, '0');
}

/**
 * Lê `/api/month-range`. A cópia guardada serve na hora e a resposta nova a
 * substitui (`onData` roda nas duas): o teto muda quando entra um lançamento
 * futuro, e a página aberta precisa saber. Falha não chama `onData`.
 * @param {(data: any) => void} onData
 * @returns {Promise<void>}
 */
function fetchMonthRange(onData) {
  if (typeof cachedFetch !== 'function') return Promise.resolve();
  return cachedFetch('/api/month-range', { onUpdate: onData })
    .then(function (result) { onData(result && result.data); })
    .catch(function () {});
}

// Rodapé de intervalo do seletor de mês: OPT-IN via `opts.range`. Sem ele o
// picker é o de sempre — cinco das seis páginas que montam o componente são de
// mês inteiro, e intervalo de dias não quer dizer nada nelas.
//
// Campos NATIVOS de propósito: trazem o calendário do sistema (a roda do iOS
// inclusive) sem componente novo, e o `min`/`max` sai do mesmo
// `/api/month-range` que limita a grade — não se oferece data onde não há dado.
/**
 * @param {MonthNavRange|undefined} range
 * @param {{de: string, ate: string}|null} draft o que está digitado e ainda não foi aplicado
 * @param {{min: string|null, max: string}} bounds
 * @returns {string}
 */
function monthRangeFooterHtml(range, draft, bounds) {
  if (!range) return '';
  const vigente = range.value ? range.value() : null;
  const active = draft || vigente;
  const min = bounds.min ? bounds.min + '-01' : '';
  const max = bounds.max ? _lastDayOfMonthStr(bounds.max) : '';
  const attrs = (min ? ' min="' + min + '"' : '') + (max ? ' max="' + max + '"' : '');
  return '<div class="mp-range">' +
      '<p class="mp-range-title">' + esc(_uiText('monthPicker.range', 'Intervalo')) + '</p>' +
      '<label class="mp-range-row"><span class="mp-range-lbl">' + esc(_uiText('monthPicker.from', 'de')) + '</span>' +
        '<input type="date" class="mp-range-input" id="mp-range-de"' + attrs +
          ' value="' + (active ? active.de : '') + '"></label>' +
      '<label class="mp-range-row"><span class="mp-range-lbl">' + esc(_uiText('monthPicker.to', 'até')) + '</span>' +
        '<input type="date" class="mp-range-input" id="mp-range-ate"' + attrs +
          ' value="' + (active ? active.ate : '') + '"></label>' +
      '<p class="mp-range-err" id="mp-range-err" role="alert"></p>' +
      '<div class="mp-range-actions">' +
        (vigente ? '<button type="button" class="btn mp-range-clear">' + esc(_uiText('actions.clear', 'Limpar')) + '</button>' : '') +
        '<button type="button" class="btn btn--primary mp-range-apply">' + esc(_uiText('actions.apply', 'Aplicar')) + '</button>' +
      '</div>' +
    '</div>';
}

/** Ponto verde ao lado do mês em andamento, com a legenda do que ele significa. */
function _currentMonthDot() {
  const tip = esc(_uiText('monthPicker.currentMonth', 'Mês em andamento'));
  return '<span class="month-live" role="img" data-tooltip="' + tip + '" aria-label="' + tip + '">●</span>';
}

/** Seletor do controle de `mountEl` que tem o foco, para achá-lo de novo depois do redesenho. */
function _focusedMonthNavSelector(mountEl) {
  const el = document.activeElement;
  if (!el || el === document.body || !mountEl.contains(el)) return null;
  if (el.id) return '#' + el.id;
  if (el.classList.contains('month-label')) return '.month-label';
  if (el.classList.contains('mp-year-btn')) return '.mp-year-btn[data-dir="' + el.getAttribute('data-dir') + '"]';
  if (el.classList.contains('mp-cell')) return '.mp-cell[data-month="' + el.getAttribute('data-month') + '"]';
  return null;
}

/**
 * Redesenha o seletor de mês por innerHTML (que recria os botões) e devolve o
 * foco ao equivalente do controle que o tinha. `focusSelected` (abertura) leva
 * o foco ao mês selecionado da grade; sem ele, ou com o controle agora
 * desabilitado (botão de ano ou seta no extremo), o foco vai ao mês selecionado
 * se o seletor segue aberto e, fechado, ao rótulo do mês.
 * Páginas com carregamento escondem o conteúdo (e tiram o foco do `<body>`)
 * entre o clique e o redesenho; `lostFocusSelector` é o controle que tinha o
 * foco no clique e vale se o foco está no `<body>`.
 * @param {HTMLElement} mountEl @param {boolean|undefined} focusSelected @param {boolean} open @param {string} html
 * @param {string|null} [lostFocusSelector]
 */
function setMonthNavHtml(mountEl, focusSelected, open, html, lostFocusSelector) {
  const onBody = !document.activeElement || document.activeElement === document.body;
  const selector = _focusedMonthNavSelector(mountEl) || (onBody ? lostFocusSelector || null : null);
  mountEl.innerHTML = html;
  if (!selector) return;
  const same = /** @type {HTMLButtonElement|null} */ (focusSelected ? null : mountEl.querySelector(selector));
  if (same && !same.disabled) { _focusAfterReveal(same); return; }
  const selected = open ? mountEl.querySelector('.mp-cell.active:not([disabled])') : null;
  const target = /** @type {HTMLElement|null} */ (selected || mountEl.querySelector('.month-label'));
  if (target) _focusAfterReveal(target);
}

/** @type {MutationObserver|null} */
let _revealObserver = null;

/**
 * Foca `el`; se o conteúdo da página ainda está escondido (o redesenho vem
 * antes da revelação, que pode tardar: espera o `/api/mes` ou o teto do timer)
 * o foco não pega, então espera o `hidden` do ancestral cair e foca então,
 * só se o foco continua no `<body>`.
 * @param {HTMLElement} el
 */
function _focusAfterReveal(el) {
  if (_revealObserver) _revealObserver.disconnect();
  _revealObserver = null;
  el.focus();
  if (document.activeElement === el) return;
  const hiddenAncestor = /** @type {HTMLElement|null} */ (el.closest('[hidden]'));
  if (!hiddenAncestor) return;
  const observer = new MutationObserver(function () {
    if (hiddenAncestor.hidden) return;
    observer.disconnect();
    if (_revealObserver === observer) _revealObserver = null;
    const active = document.activeElement;
    if ((!active || active === document.body) && el.isConnected) el.focus();
  });
  observer.observe(hiddenAncestor, { attributes: true, attributeFilter: ['hidden'] });
  _revealObserver = observer;
}

/**
 * Destino de `‹`/`›` e do gesto a partir de `month`, ou null no extremo. Com
 * `opts.available` anda entre os meses da lista; sem ela, `‹` é livre e `›`
 * para no teto da página.
 * @param {{available?: () => string[], page?: string, currentMonth?: () => string}} opts
 * @param {{min: string, max: string, maxByPage?: Record<string, string>}|null} range
 * @param {string} month
 * @param {'prev'|'next'} dir
 * @returns {string|null}
 */
function monthNavTarget(opts, range, month, dir) {
  if (!opts.available) {
    if (dir === 'prev') return prevMonth(month);
    const current = opts.currentMonth && opts.currentMonth();
    return month < monthNavCeiling(range, opts.page, current) ? nextMonth(month) : null;
  }
  const list = opts.available().slice().sort();
  if (dir === 'next') return list.find(function (m) { return m > month; }) || null;
  const older = list.filter(function (m) { return m < month; });
  return older.length ? older[older.length - 1] : null;
}

/**
 * Limites da grade do seletor: a lista de `opts.available`, quando há, ou a
 * faixa de `/api/month-range` (mês atual até a faixa chegar, por segurança).
 * @param {{available?: () => string[], page?: string, currentMonth?: () => string}} opts
 * @param {{min: string, max: string, maxByPage?: Record<string, string>}|null} range
 */
function monthNavBounds(opts, range) {
  const list = opts.available ? opts.available().slice().sort() : [];
  if (list.length) {
    const min = list[0];
    const max = list[list.length - 1];
    return { min, max, minYear: Number(min.slice(0, 4)), maxYear: Number(max.slice(0, 4)) };
  }
  const current = opts.currentMonth && opts.currentMonth();
  const max = monthNavCeiling(range, opts.page, current);
  const minYear = range ? Number(range.min.split('-')[0]) : Number(todayMonth().split('-')[0]);
  return { min: range ? range.min : null, max, minYear, maxYear: Number(max.split('-')[0]) };
}

/**
 * Cabeçalho de ano e grade de meses do seletor. Com `available`, só os meses da
 * lista ficam habilitados.
 * @param {number} year @param {string} current mês selecionado
 * @param {{min: string|null, max: string, minYear: number, maxYear: number}} bounds
 * @param {(() => string[])|undefined} available
 * @returns {string}
 */
function monthPickerGridHtml(year, current, bounds, available) {
  const list = available ? available() : null;
  const cells = MONTH_PT.map(function (name, idx) {
    const monthStr = year + '-' + String(idx + 1).padStart(2, '0');
    const disabled = list ? !list.includes(monthStr)
      : monthStr > bounds.max || (bounds.min !== null && monthStr < bounds.min);
    const active = monthStr === current;
    return '<button class="btn mp-cell' + (active ? ' active' : '') + '" data-month="' + monthStr + '"' +
      (disabled ? ' disabled' : '') + ' aria-current="' + (active ? 'true' : 'false') + '">' +
      esc(name.slice(0, 3)) + '</button>';
  }).join('');
  const yearBtn = function (dir, disabled, label, glyph) {
    return '<button class="btn mp-year-btn" data-dir="' + dir + '"' + (disabled ? ' disabled' : '') +
      ' aria-label="' + esc(label) + '">' + glyph + '</button>';
  };
  return '<div class="mp-head">' +
      yearBtn('prev', year <= bounds.minYear, _uiText('monthPicker.previousYear', 'Ano anterior'), '‹') +
      '<span class="mp-year">' + year + '</span>' +
      yearBtn('next', year >= bounds.maxYear, _uiText('monthPicker.nextYear', 'Próximo ano'), '›') +
    '</div>' +
    '<div class="mp-grid">' + cells + '</div>';
}

/**
 * Mounts a month navigation component into the given element.
 * Renders `‹ Month Year › [Hoje]` with event delegation. Clicking the
 * month label opens an iOS-style year/month grid popover to jump directly to
 * any month, bounded to [earliest month with data, the page's ceiling].
 *
 * O teto é da PÁGINA: `page` nomeia a chave de `maxByPage` em
 * `/api/month-range` (o último mês em que essa página tem dado). Sem `page`, ou
 * enquanto a rota não responde, o teto é o mês em andamento. O `›`, a grade e o
 * gesto (`canNext`) leem o mesmo teto.
 *
 * `onMonth` recebe o mês JÁ RESOLVIDO (YYYY-MM), não a direção: resolver
 * prev/next/today aqui dentro apagou a mesma cadeia de `if` que existia
 * copiada em cinco páginas. `month` inicializa o estado interno — sem ele, um
 * clique antes do primeiro render partiria do mês corrente em vez do mês que a
 * página está mostrando.
 *
 * `available` (opt-in, só Holerite) troca a faixa contínua por uma lista de
 * meses: devolve os YYYY-MM navegáveis. A grade desabilita os demais, `‹` e `›`
 * pulam para o disponível anterior/seguinte (e desabilitam no extremo), o
 * gesto segue o mesmo caminho (`neighbor`) e o `Hoje` some, pois o mês atual
 * pode não estar na lista. Sem ele nada muda.
 * @param {HTMLElement} mountEl - The container element (e.g. #dash-nav-mount)
 * @param {{ onMonth: (month: string) => void, month?: string, range?: MonthNavRange, page?: string,
 *           available?: () => string[], currentMonth?: () => string }} opts
 *   `currentMonth` informa o mês em andamento do servidor (padrão: `range.max`
 *   ou o relógio do aparelho); `range` liga o rodapé de intervalo (só Transações)
 */
// eslint-disable-next-line no-unused-vars -- used in lib/page.js
function mountMonthNav(mountEl, opts) {
  if (!mountEl) return;
  const prefix   = mountEl.id.replace('-nav-mount', '');
  const btnPrev  = prefix + '-btn-prev';
  const btnNext  = prefix + '-btn-next';
  const btnToday = prefix + '-btn-today';

  let _month      = opts.month || todayMonth();
  /** Mês em andamento de referência: o do servidor quando conhecido. */
  function _currentMonthRef() {
    var fromPage = opts.currentMonth && opts.currentMonth();
    if (fromPage) return fromPage;
    if (_range && typeof _range.max === 'string') return _range.max;
    return todayMonth();
  }
  let _open       = false;
  let _pickerYear = null;
  /** @type {{min: string, max: string, maxByPage?: Record<string, string>} | null} */
  let _range        = null;
  let _rangeLoading = false;
  let _rendered     = false;
  let _destroyed    = false;
  // O que está DIGITADO no rodapé de intervalo. `_renderAll` reescreve o
  // `innerHTML` inteiro do seletor, e `/api/month-range` chega depois da
  // abertura: sem guardar o rascunho, a data que o usuário acabou de escolher
  // some no meio da digitação, quando a resposta da rota volta e redesenha.
  /** @type {{de: string, ate: string} | null} */
  let _rangeDraft = null;
  /** @type {string|null} */
  let _lostFocusSelector = null;

  // Document-level listeners for "click outside"/"Escape" — added only while
  // the picker is open and removed on close (paired lifecycle), so they never
  // accumulate across repeated mountMonthNav() calls on SPA page navigation.
  let _outsideClickHandler = null;
  let _escHandler           = null;

  mountEl.addEventListener('click', function (e) {
    const labelBtn = e.target.closest('.month-label');
    if (labelBtn) { if (_open) _closePicker(); else _openPicker(); return; }
    const cell = e.target.closest('.mp-cell');
    if (cell) {
      if (!cell.disabled) { opts.onMonth(cell.dataset.month); _closePicker(); }
      return;
    }
    const yearBtn = e.target.closest('.mp-year-btn');
    if (yearBtn) {
      if (!yearBtn.disabled) { _pickerYear += yearBtn.dataset.dir === 'prev' ? -1 : 1; _renderAll(); }
      return;
    }
    if (e.target.closest('.mp-range-apply')) { _applyRange(); return; }
    if (e.target.closest('.mp-range-clear')) {
      _closePicker();
      opts.range.onClear();
      return;
    }
    const btn = e.target.closest('button.month-btn');
    if (!btn) return;
    _lostFocusSelector = btn === document.activeElement ? '#' + btn.id : null;
    if (btn.id === btnPrev) {
      const month = btn.disabled ? null : neighbor('prev');
      if (month) opts.onMonth(month);
    } else if (btn.id === btnNext && !btn.disabled) {
      const month = neighbor('next');
      if (month) opts.onMonth(month);
    } else if (btn.id === btnToday) {
      opts.onMonth(_currentMonthRef());
    }
  });

  mountEl.addEventListener('input', function (e) {
    if (!opts.range || !e.target.closest('.mp-range-input')) return;
    const de = /** @type {HTMLInputElement|null} */ (mountEl.querySelector('#mp-range-de'));
    const ate = /** @type {HTMLInputElement|null} */ (mountEl.querySelector('#mp-range-ate'));
    _rangeDraft = { de: (de && de.value) || '', ate: (ate && ate.value) || '' };
  });

  // Enter no campo de data aplica — quem digitou a data espera que Enter valha,
  // e o campo nativo não submete nada sozinho (não há form aqui).
  mountEl.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || !opts.range) return;
    if (!e.target.closest('.mp-range-input')) return;
    e.preventDefault();
    _applyRange();
  });

  function _openPicker() {
    _open = true;
    _rangeDraft = null;
    _pickerYear = Number(_month.split('-')[0]);
    _ensureRange();
    _renderAll(true);
    _outsideClickHandler = function (e) { if (!mountEl.contains(e.target)) _closePicker(); };
    _escHandler = function (e) { if (e.key === 'Escape') _closePicker(); };
    // Capture phase: the outside-click check must run before any other
    // handler on the clicked element could stop propagation.
    document.addEventListener('click', _outsideClickHandler, true);
    document.addEventListener('keydown', _escHandler);
  }

  function _closePicker() {
    _open = false;
    _rangeDraft = null;
    _renderAll();
    if (_outsideClickHandler) { document.removeEventListener('click', _outsideClickHandler, true); _outsideClickHandler = null; }
    if (_escHandler)           { document.removeEventListener('keydown', _escHandler); _escHandler = null; }
    const labelEl = mountEl.querySelector('.month-label');
    if (labelEl) labelEl.focus();
  }

  function _ensureRange() {
    if (opts.available || _range || _rangeLoading) return;
    _rangeLoading = true;
    fetchMonthRange(_applyRangeData).then(function () { _rangeLoading = false; });
  }

  function _applyRangeData(data) {
    if (_destroyed || !data || !data.ok) return;
    const couldNext = canNext();
    const previousRef = _currentMonthRef();
    _range = { min: data.min, max: data.max, maxByPage: data.maxByPage };
    // Redesenhar troca o `innerHTML` e tira o foco do seletor: só com a grade
    // aberta ou quando o `›` ou o mês de referência mudam de estado.
    if (_rendered && (_open || couldNext !== canNext() || previousRef !== _currentMonthRef())) _renderAll();
  }

  function canNext() { return monthNavTarget(opts, _range, _month, 'next') !== null; }
  function canPrev() { return monthNavTarget(opts, _range, _month, 'prev') !== null; }
  function neighbor(dir) { return monthNavTarget(opts, _range, _month, dir); }

  function _pickerHtml() {
    const bounds = monthNavBounds(opts, _range);
    const label = _uiText(opts.range ? 'monthPicker.selectRange' : 'monthPicker.select',
      opts.range ? 'Selecionar mês ou intervalo' : 'Selecionar mês');
    return '<div class="month-picker" role="dialog" aria-label="' + esc(label) + '">' +
        monthPickerGridHtml(_pickerYear, _month, bounds, opts.available) +
        monthRangeFooterHtml(opts.range, _rangeDraft, bounds) +
      '</div>';
  }

  function _applyRange() {
    const de = /** @type {HTMLInputElement|null} */ (mountEl.querySelector('#mp-range-de'));
    const ate = /** @type {HTMLInputElement|null} */ (mountEl.querySelector('#mp-range-ate'));
    const err = mountEl.querySelector('#mp-range-err');
    const Model = /** @type {any} */ (window).TransacoesModel;
    // A MESMA regra da URL do e-mail: sem isto o picker aceitaria o que o link
    // recusa, e o intervalo teria dois donos.
    const result = Model.normalizeRange(de && de.value, ate && ate.value);
    if (!result.ok) {
      if (err) err.textContent = Model.rangeRejection(result.reason, window.Locale);
      if (de) de.focus();
      return;
    }
    _closePicker();
    opts.range.onApply(result.range);
  }

  function _renderAll(focusSelected) {
    const isToday = _month === _currentMonthRef();
    const label   = monthLabel(_month, 'title');
    const todayDot = isToday ? _currentMonthDot() : '';
    setMonthNavHtml(mountEl, focusSelected, _open,
      '<button class="btn month-btn" id="' + btnPrev  + '"' + (canPrev() ? '' : ' disabled') + ' aria-label="' + esc(_uiText('monthPicker.previousMonth', 'Mês anterior')) + '">‹</button>' +
      '<button class="month-label" data-view-month="' + esc(_month) + '" aria-haspopup="dialog" aria-expanded="' + (_open ? 'true' : 'false') + '">' +
        esc(label) + todayDot + '</button>' +
      '<button class="btn month-btn" id="' + btnNext  + '"' + (canNext() ? '' : ' disabled') + ' aria-label="' + esc(_uiText('monthPicker.nextMonth', 'Próximo mês')) + '">›</button>' +
      (isToday || opts.available ? '' : '<button class="btn month-btn month-today" id="' + btnToday + '" style="font-size:var(--type-control-sm);padding:0 8px">' + esc(_uiText('period.today', 'Hoje')) + '</button>') +
      (_open ? _pickerHtml() : ''), _lostFocusSelector);
    _lostFocusSelector = null;
  }

  function render(month) {
    _month = month;
    _rendered = true;
    _renderAll();
  }

  // Closes the picker and detaches its document-level listeners — call from
  // the page's teardown so a picker left open doesn't leak listeners across
  // SPA navigations.
  function destroy() {
    if (_open) _closePicker();
    _destroyed = true;
  }

  // Página com teto próprio precisa dele antes de a grade abrir: o `›` e o
  // gesto dependem do mesmo número.
  if (opts.page) _ensureRange();

  function reloadRange() {
    if (!opts.available && (opts.page || _range)) fetchMonthRange(_applyRangeData);
  }

  return { render, destroy, canNext, neighbor, reloadRange };
}

/** @type {{ msg: string, type: string, ms: number }[]} */
let _toastQueue   = [];
let _toastShowing = false;

function showToast(msg, type = 'ok', duration) {
  const ms = duration ?? (type === 'error' ? 5000 : 2500);
  // O sino guarda o aviso rotineiro no histórico (uma vez por mensagem), sem
  // atrasar o feedback: a fila desenha o toast imediatamente.
  try { /** @type {any} */ (globalThis).NotificationHistory?.captureLocal?.({ tone: type, text: msg }); } catch {}
  _toastQueue.push({ msg, type, ms });
  _drainToastQueue();
}

// Shows one queued toast at a time — a second showToast() no longer
// overwrites/races the first via a stray setTimeout.
function _drainToastQueue() {
  if (_toastShowing || _toastQueue.length === 0) return;
  _toastShowing = true;
  const { msg, type, ms } = _toastQueue.shift();
  _syncTopLayerOverlays();
  toast.textContent = msg;
  toast.className   = `toast ${type}`;
  toast.hidden       = false;
  setTimeout(() => {
    toast.hidden      = true;
    _toastShowing = false;
    _drainToastQueue();
  }, ms);
}

// ─── iOS KEYBOARD FIXES ──────────────────────────────────────────────────────

// Scroll focused inputs into view on iOS (touch devices only)
if (window.matchMedia('(hover: none)').matches) {
  document.addEventListener('focusin', function(e) {
    if (e.target.matches('input, select, textarea')) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      e.target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    }
  });
}

// ─── SHELL SEM ROLAGEM DO DOCUMENTO ─────────────────────────────────────────
// O documento nunca deve rolar: `html`/`body` têm a altura da viewport e
// `overflow: hidden`; quem rola é a `.db-scroll`. No iOS, porém, abrir o
// teclado de um campo (ou o `scrollIntoView` acima) pode deslocar o documento
// mesmo assim — e o WebKit não devolve o deslocamento quando o teclado fecha.
// A topbar fica no fluxo, logo acima do conteúdo, e sobe junto: some até
// reabrir o app. Como o documento é estático por definição, qualquer rolagem
// que apareça é zerada aqui. A `.db-scroll` NÃO entra na lista: é a posição de
// leitura do usuário e precisa ser preservada.
(function initShellScrollGuard() {
  if (!document.querySelector('.db-topbar')) return;  // página sem o shell

  function resetShellScroll() {
    // Incondicional: no iOS o deslocamento pode estar na visual viewport, sem
    // aparecer em `scrollY`, e `scrollTo(0, 0)` é o que devolve o documento.
    window.scrollTo(0, 0);
    const containers = [document.scrollingElement, document.body, document.querySelector('.db-main')];
    for (const container of containers) {
      if (container && container.scrollTop !== 0) container.scrollTop = 0;
    }
  }

  /** @param {EventTarget|null} target */
  function isEditable(target) {
    return target instanceof Element
      && target.matches('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
  }

  // Sair de um campo editável fecha o teclado: é o momento de devolver o
  // documento ao topo, mesmo que o painel do campo continue aberto.
  document.addEventListener('focusout', event => {
    if (isEditable(event.target)) resetShellScroll();
  }, true);

  // Fechar um <dialog> devolve a rolagem que o teclado do campo levou junto.
  document.addEventListener('close', event => {
    if (event.target instanceof HTMLDialogElement) resetShellScroll();
  }, true);

  const viewport = window.visualViewport;
  if (viewport) {
    let fullHeight = viewport.height;
    const onViewportChange = () => {
      if (viewport.height > fullHeight) fullHeight = viewport.height;
      // Teclado aberto encolhe a viewport visual e mantém o campo em foco; ao
      // fechar, ela volta à altura cheia sem campo editável ativo.
      if (!isEditable(document.activeElement) && viewport.height >= fullHeight - 1) resetShellScroll();
    };
    viewport.addEventListener('resize', onViewportChange, { passive: true });
    viewport.addEventListener('scroll', onViewportChange, { passive: true });
  }
}());

// ─── SIDEBAR COLLAPSE ─────────────────────────────────────────────────────────

(function _initSidebarCollapse() {
  const btn = document.getElementById('btn-sidebar-toggle');
  const sidebar = /** @type {any} */ (window).ActualSidebar;
  if (!btn || !sidebar) return;

  function _apply(collapsed) {
    document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
    btn.title = typeof Locale !== 'undefined'
      ? Locale.t('navigation:' + (collapsed ? 'expandSidebar' : 'collapseSidebar'))
      : (collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral');
    btn.setAttribute('aria-label', btn.title);
  }

  _apply(sidebar.startsCollapsed());

  // Sem escolha gravada, o padrão segue a largura: alargar a janela (ou girar o
  // iPad) abre a sidebar, estreitar recolhe.
  window.matchMedia(sidebar.NARROW).addEventListener('change', () => {
    if (sidebar.stored() === null) _apply(sidebar.startsCollapsed());
  });

  // O botão só aparece sobre a borda desenhada da sidebar. Depois de visível,
  // o ponteiro pode percorrer o próprio botão para acioná-lo. No toque, a
  // mesma linha o mostra por TOUCH_MS. O CSS lê `sidebar-near` no <html>.
  const REARM_PX = 32;
  const TOUCH_MS = 3000;
  const aside = document.querySelector('.db-sidebar');
  /** Onde foi o último clique: o botão some e só volta depois de o ponteiro andar.
   * @type {{x: number, y: number}|null} */
  let clickedAt = null;
  let touchTimer = 0;
  /** O toque que mostra o botão não pode acioná-lo: o clique desse mesmo toque
   * cai no botão, que acabou de aparecer debaixo do dedo. */
  let revealedByThisTouch = false;

  const _setNear = (/** @type {boolean} */ near) => document.documentElement.classList.toggle('sidebar-near', near);
  /** @param {number} x */
  function _isNear(x) {
    if (!aside) return false;
    const divider = aside.getBoundingClientRect().right;
    const border = parseFloat(getComputedStyle(aside).borderRightWidth);
    return border > 0 && x >= divider - border && x <= divider;
  }

  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    if (clickedAt) {
      if (Math.hypot(e.clientX - clickedAt.x, e.clientY - clickedAt.y) < REARM_PX) return;
      clickedAt = null;
    }
    _setNear(_isNear(e.clientX) || btn.contains(/** @type {Node} */ (e.target)));
  }, { passive: true });
  // Ponteiro saiu da janela. O dedo que levanta também "sai": esse não conta,
  // senão o toque que mostrou o botão o esconderia em seguida.
  document.documentElement.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'touch') _setNear(false);
  });

  document.addEventListener('pointerdown', (e) => {
    revealedByThisTouch = false;
    if (e.pointerType !== 'touch' || btn.contains(/** @type {Node} */ (e.target))) return;
    clearTimeout(touchTimer);
    const near = _isNear(e.clientX);
    revealedByThisTouch = near;
    _setNear(near);
    if (near) touchTimer = window.setTimeout(() => _setNear(false), TOUCH_MS);
  }, { passive: true });

  btn.addEventListener('click', (e) => {
    // `detail` 0 é clique do teclado, que não vem de toque nenhum.
    if (revealedByThisTouch && e.detail > 0) return;
    const next = !document.documentElement.classList.contains('sidebar-collapsed');
    // A escolha explícita vale nos dois sentidos ('0' = aberta): sem o '0', abrir
    // a sidebar no iPad em retrato voltaria a recolher na próxima página.
    try { localStorage.setItem(sidebar.KEY, next ? '1' : '0'); } catch { /* sem storage, só a sessão */ }
    _apply(next);
    clearTimeout(touchTimer);
    clickedAt = { x: e.clientX, y: e.clientY };
    _setNear(false);
  });
}());

// ─── PRIVACY TOGGLE ───────────────────────────────────────────────────────────
// O modo privacidade vive em web/privacy.js (dono único: estado, máscara,
// observer e botão). Não reimplemente máscara aqui.

// ─── PULL-TO-REFRESH ─────────────────────────────────────────────────────────

/**
 * Twitter/X-style pull-to-refresh para qualquer container .db-scroll + .db-inner.
 * Injeta o indicador se ausente, conecta os handlers de toque e chama onRefresh()
 * ao ultrapassar o threshold. O indicador aparece onde há toque, não por largura
 * (eventos touch, sem media query no CSS: o iPad passa de 768px e nem sempre
 * declara `any-pointer: coarse`). Leve bounce de mola no
 * retorno + haptic ao cruzar o limite (Android).
 * @param {HTMLElement|null} scrollEl
 * @param {() => Promise<any>} onRefresh
 * @param {() => Promise<any>} [onReturn] o que `refreshVisiblePage` roda na volta
 *   ao app, para a página em que a volta não é o mesmo que o gesto
 */
// eslint-disable-next-line no-unused-vars -- called from per-page classic scripts (dashboard.js, contas.js, etc.)
function initPullToRefresh(scrollEl, onRefresh, onReturn = onRefresh) {
  const inner = scrollEl && scrollEl.querySelector('.db-inner');
  if (!scrollEl || !inner || typeof onRefresh !== 'function') return;
  _visibleRefresh = { scrollEl, onRefresh: onReturn, reload: onRefresh };

  const indicator = _pullIndicator(scrollEl, inner);

  const spinner = indicator.querySelector('.ptr-spinner');
  const arc     = indicator.querySelector('.ptr-arc');
  const CIRC    = 2 * Math.PI * 15;   // circumference of r=15 ≈ 94.25
  if (arc) arc.style.strokeDasharray = String(CIRC);

  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const THRESHOLD  = 72;    // damped pull (px) needed to trigger a refresh
  const MAX_PULL   = 120;   // cap on how far the content/spinner can travel
  const REST       = 56;    // resting offset of the spinner while refreshing
  const MIN_SPIN_MS = 600;  // keeps the spinner visible even on instant (cached) refreshes
  const EXIT_MS     = 200;  // fade-out/scale-down of the indicator before layout resets
  let startY     = 0;
  let pull       = 0;
  let pulling    = false;
  let refreshing = false;
  let crossed    = false;  // haptic latch — fires once per gesture

  // Snappy follow during the drag (no transition); spring settle on release.
  function setDragTransition(on) {
    const curve = REDUCED_MOTION
      ? 'transform .32s ease'
      : 'transform .42s cubic-bezier(.34,1.4,.5,1)';
    inner.style.transition = on ? curve : 'none';
    indicator.classList.toggle('releasing', on);
  }

  function setVisual(dist, progress) {
    const p = Math.min(1, progress);
    inner.style.transform     = 'translateY(' + dist + 'px)';
    indicator.style.opacity   = String(Math.min(1, progress * 1.3));
    const scale = 0.5 + p * 0.5;
    indicator.style.transform =
      'translateY(' + Math.min(dist, MAX_PULL) + 'px) scale(' + scale + ')';
    if (spinner) spinner.style.transform = 'rotate(' + (-90 + p * 180) + 'deg)';
    if (arc)     arc.style.strokeDashoffset = String(CIRC * (1 - p));
  }

  function reset() {
    inner.style.transform     = '';
    indicator.classList.remove('done');
    indicator.style.opacity   = '';
    indicator.style.transform = '';
  }

  function cancelPull() {
    setDragTransition(true);
    reset();
    pull = 0;
    setTimeout(function() { setDragTransition(false); }, 430);
  }

  scrollEl.addEventListener('touchstart', function(e) {
    if (refreshing) return;
    if (e.touches.length !== 1) {
      pulling = false;
      cancelPull();
      return;
    }
    if (scrollEl.scrollTop <= 0) {
      startY  = e.touches[0].clientY;
      pulling = true;
      pull    = 0;
      crossed = false;
      setDragTransition(false);
    }
  }, { passive: true });

  scrollEl.addEventListener('touchmove', function(e) {
    if (!pulling || refreshing) return;
    if (e.touches.length !== 1) {
      pulling = false;
      cancelPull();
      return;
    }
    const dy = e.touches[0].clientY - startY;
    if (dy <= 0 || scrollEl.scrollTop > 0) {
      if (pull > 0) { pull = 0; setVisual(0, 0); }
      return;
    }
    e.preventDefault();
    // Rubber-band: resistance kicks in past the threshold so it feels elastic.
    const damped = dy <= THRESHOLD ? dy : THRESHOLD + (dy - THRESHOLD) * 0.4;
    pull = Math.min(damped, MAX_PULL);
    // Haptic tick the moment the user crosses the threshold (Android only).
    if (pull >= THRESHOLD && !crossed) {
      crossed = true;
      if (navigator.vibrate) navigator.vibrate(8);
    } else if (pull < THRESHOLD) {
      crossed = false;
    }
    setVisual(pull, pull / THRESHOLD);
  }, { passive: false });

  scrollEl.addEventListener('touchend', async function() {
    if (!pulling || refreshing) { pulling = false; return; }
    pulling = false;

    if (pull >= THRESHOLD) {
      setDragTransition(true);
      refreshing = true;
      // Snap spinner to its resting spot and let it spin continuously.
      inner.style.transform     = 'translateY(' + REST + 'px)';
      indicator.style.transform = 'translateY(' + REST + 'px) scale(1)';
      indicator.style.opacity   = '1';
      if (spinner) spinner.style.transform = '';
      indicator.classList.add('refreshing');
      // Guarantee a minimum visible spin so a cached/instant refresh doesn't flash.
      const minSpin = new Promise(function(resolve) { setTimeout(resolve, MIN_SPIN_MS); });
      try {
        await Promise.all([onRefresh(), minSpin]);
      } finally {
        refreshing = false;
        indicator.classList.remove('refreshing');
        // Indicator fades/shrinks out on its own timeline while the content
        // springs back immediately via the transition set above — an
        // abrupt same-frame cut otherwise reads as broken.
        indicator.classList.add('done');
        indicator.style.opacity   = '0';
        indicator.style.transform = 'translateY(' + REST + 'px) scale(.4)';
        inner.style.transform = '';
        setTimeout(reset, EXIT_MS);
        setTimeout(function() { setDragTransition(false); }, 430);
      }
    } else {
      cancelPull();
    }
  });

  // iOS can cancel an in-progress gesture (notification, edge-swipe, call) —
  // without this, `pulling` stays true and the content stays translated.
  scrollEl.addEventListener('touchcancel', function() {
    if (!pulling || refreshing) return;
    pulling = false;
    cancelPull();
  }, { passive: true });
}

/**
 * Indicador do gesto, injetado antes do `.db-inner` se a página não o trouxe.
 * @param {HTMLElement} scrollEl @param {Element} inner
 * @returns {HTMLElement}
 */
function _pullIndicator(scrollEl, inner) {
  const existing = /** @type {HTMLElement|null} */ (scrollEl.querySelector('.pull-indicator'));
  if (existing) return existing;
  const indicator = document.createElement('div');
  indicator.className = 'pull-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.innerHTML =
    '<svg class="ptr-spinner" viewBox="0 0 36 36">' +
    '<circle class="ptr-track" cx="18" cy="18" r="15"></circle>' +
    '<circle class="ptr-arc"   cx="18" cy="18" r="15"></circle></svg>';
  scrollEl.insertBefore(indicator, inner);
  return indicator;
}

/**
 * Atualização da página montada que `refreshVisiblePage` roda quando o app volta
 * a ficar visível: a do gesto, salvo quando a página dá um `onReturn`.
 * `reload` é a do gesto, usada quando o dado muda (ver refreshMountedPage).
 * @type {{ scrollEl: HTMLElement, onRefresh: () => Promise<any>, reload: () => Promise<unknown> } | null}
 */
let _visibleRefresh = null;

/**
 * Atualiza a página visível sem o gesto, na volta ao app: sem isto a tela
 * seguia com o dado de quando foi desenhada até alguém puxar ou trocar de
 * página. Fica quieta quando a página já saiu do DOM ou quando um campo dela
 * está em edição (a descrição de Transações, por exemplo). A Configuração não
 * precisa de exceção: o `_refresh` dela não recarrega com alteração pendente.
 * @returns {Promise<any>|null} a atualização, ou null quando não houve
 */
// eslint-disable-next-line no-unused-vars -- chamado por web/lib/router.js
function refreshVisiblePage() {
  const r = _visibleRefresh;
  if (!r || !r.scrollEl.isConnected) return null;
  const ativo = document.activeElement;
  if (ativo && r.scrollEl.contains(ativo)
    && ativo.matches('input, textarea, select, [contenteditable="true"]')) return null;
  return r.onRefresh();
}

/**
 * Relê a página montada sem remontá-la: filtro, texto digitado e bloco aberto
 * ficam. Toda página que registra o gesto de atualizar ganha isto.
 * @returns {Promise<unknown>|null} null quando a página não registrou uma releitura
 */
// eslint-disable-next-line no-unused-vars -- chamado por web/lib/router.js
function refreshMountedPage() {
  const r = _visibleRefresh;
  if (!r || !r.scrollEl.isConnected) return null;
  return Promise.resolve(r.reload());
}

// ─── MONTH SWIPE ─────────────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars -- called from dashboard.js, plano.js, relatorios.js
function initMonthSwipe(scrollEl, onPrev, onNext) {
  if (!scrollEl) return;
  var startX = 0, startY = 0, locked = null, nestedScroll = false;
  var DIR_LOCK  = 10;  // px before locking to h or v axis
  var THRESHOLD = 52;  // px horizontal movement to trigger month change

  scrollEl.addEventListener('touchstart', function(e) {
    if (e.touches.length !== 1) {
      nestedScroll = true;
      locked = null;
      return;
    }
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    locked = null;
    // Tabelas largas têm o próprio gesto horizontal. Se o swipe mensal
    // cancelar esse touchmove, `.tscroll` deixa de rolar no iOS.
    nestedScroll = !!(e.target.closest && e.target.closest('.tscroll'));
  }, { passive: true });

  scrollEl.addEventListener('touchmove', function(e) {
    if (e.touches.length !== 1) {
      nestedScroll = true;
      locked = null;
      return;
    }
    if (nestedScroll) return;
    if (locked === 'v') return;
    var dx = e.touches[0].clientX - startX;
    var dy = e.touches[0].clientY - startY;
    if (!locked && (Math.abs(dx) > DIR_LOCK || Math.abs(dy) > DIR_LOCK)) {
      locked = Math.abs(dx) >= Math.abs(dy) ? 'h' : 'v';
    }
    // Prevent iOS back/forward browser gesture when swiping horizontally
    if (locked === 'h') e.preventDefault();
  }, { passive: false });

  scrollEl.addEventListener('touchend', function(e) {
    if (nestedScroll) return;
    if (locked !== 'h') return;
    var dx = e.changedTouches[0].clientX - startX;
    if (dx < -THRESHOLD) onNext();      // swipe left  → next month (more recent)
    else if (dx > THRESHOLD) onPrev();  // swipe right → prev month (older)
  }, { passive: true });
}

// ─── TOPBAR SCROLL TO TOP ────────────────────────────────────────────────────

// Tocar na topbar rola a página ao topo — padrão universal de app móvel. A
// topbar é sempre visível (shell flex: .db-topbar de altura fixa + .db-scroll,
// único scroller, abaixo dela), então serve de alvo sem conflitar com os cards
// tocáveis logo abaixo dela.
(function initTopbarScrollToTop() {
  var bar = document.querySelector('.db-topbar');
  if (!bar) return;  // página standalone (setup) não tem topbar

  bar.addEventListener('click', function (e) {
    // Alvo interativo executa a própria ação: a marca navega, os botões
    // (sino, privacidade, Dados do orçamento) disparam o próprio handler. O painel do
    // sino mora dentro da topbar: tocar no título, no
    // vão entre as linhas ou no fundo escurecido nunca vira "voltar ao topo".
    if (e.target.closest('a, button, input, select, textarea, [contenteditable="true"], .alerts-panel, .alerts-scrim')) return;

    // O router troca o scroller a cada navegação (`container.innerHTML = …`),
    // enquanto a topbar persiste — por isso o scroller se resolve no clique,
    // nunca no init. `#fc-scroll` da Projeção também carrega a classe.
    var scroller = document.querySelector('#page-content .db-scroll');
    if (!scroller || scroller.scrollTop <= 0) return;

    var reduced = !!(window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  });
}());

// ─── TAB BAR ─────────────────────────────────────────────────────────────────

(function initTabBar() {
  // A: Prevent reload when tapping the already-active tab
  document.addEventListener('click', function(e) {
    var link = e.target.closest('.mtab');
    if (link && link.getAttribute('aria-current') === 'page') e.preventDefault();
  });

  // B: Highlight tapped tab on touchstart (~100ms before click fires) so the
  // navigation feels instant rather than dead on first touch
  function _clearPending() {
    document.querySelectorAll('.mtab--pending').forEach(function(el) {
      el.classList.remove('mtab--pending');
    });
  }
  document.addEventListener('touchstart', function(e) {
    var link = e.target.closest('.mtab');
    if (!link || link.getAttribute('aria-current') === 'page') return;
    _clearPending();
    link.classList.add('mtab--pending');
  }, { passive: true });
  document.addEventListener('touchend',    _clearPending, { passive: true });
  document.addEventListener('touchcancel', _clearPending, { passive: true });
}());

// ─── SERVICE WORKER ───────────────────────────────────────────────────────────

(function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  // A instalação do service worker pré-carrega todas as telas: no assistente
  // standalone ela espera a abertura do app principal.
  if (document.body?.classList.contains('bare-body')) return;
  // updateViaCache:'none' bypasses the HTTP cache for sw.js on every update
  // check — iOS Safari otherwise caches the SW script and never detects
  // changes even with Cache-Control:no-cache on the server.
  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then(function (reg) {
      // A checagem de atualização falha quando o servidor está fora ou a
      // navegação a interrompe. Não é erro do app — a próxima checagem tenta de
      // novo —, e sem o catch a rejeição vira erro de página não tratado.
      var check = function () { reg.update().catch(function () {}); };
      check(); // check immediately on every page load
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') check();
      });
    })
    .catch(function () { /* SW not available (HTTP, unsupported browser) */ });
  // skipWaiting in sw.js makes the new SW take over immediately on install.
  // controllerchange fires when that happens; the page must reload to pick up
  // the fresh versioned assets. But an immediate reload with the tab visible
  // can drop a half-filled form (a Configuração é um form). So: reload now only
  // if the user isn't looking; otherwise defer until the tab is hidden, on
  // pagehide, or on the next navigation (guard em web/lib/router.js).
  var reloading = false;
  function _swReloadNow() {
    if (reloading) return;
    reloading = true;
    location.reload();
  }
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (document.visibilityState !== 'visible') { _swReloadNow(); return; }
    window.__swUpdatePending = true;
    document.addEventListener('visibilitychange', function onHide() {
      if (document.visibilityState !== 'hidden') return;
      document.removeEventListener('visibilitychange', onHide);
      _swReloadNow();
    });
    window.addEventListener('pagehide', _swReloadNow, { once: true });
  });

  // Toque numa notificação de push com o app já aberto: o service worker manda
  // o destino em vez de chamar client.navigate() (que o WebKit não honra de
  // forma confiável). Navegação normal, para o router da SPA assumir.
  navigator.serviceWorker.addEventListener('message', function (event) {
    var data = event.data || {};
    if (data.type !== 'navigate' || typeof data.path !== 'string') return;
    _goToPushTarget(data.path);
  });

  // Destino de notificação deixado pelo service worker. É o único caminho que
  // funciona no iOS com o PWA ENCERRADO: `clients.openWindow(url)` abre no
  // `start_url` e ignora a URL (WebKit 263687), então o toque numa notificação
  // de transação caía no /dashboard. O service worker não consegue dirigir a
  // janela que o sistema abriu — quem lê o destino tem de ser a página.
  //
  // Consome SEMPRE, mesmo quando expirado ou já estando na rota certa: o
  // registro é de uso único, e deixá-lo para trás faria a próxima abertura
  // manual do app pular para o destino de uma notificação antiga.
  var PENDING_MAX_AGE_MS = 60 * 1000;
  if (window.caches) {
    caches.open('actualplus-nav').then(function (cache) {
      return cache.match('/__pending-nav').then(function (hit) {
        if (!hit) return null;
        return cache.delete('/__pending-nav').then(function () { return hit.json(); });
      });
    }).then(function (pending) {
      if (!pending || typeof pending.path !== 'string') return;
      if (Date.now() - (pending.at || 0) > PENDING_MAX_AGE_MS) return;
      _goToPushTarget(pending.path);
    }).catch(function () { /* sem Cache Storage, resta o postMessage */ });
  }

  /** Navega para um destino vindo de push. `replace` e não `assign`: o
   * /dashboard que o iOS abriu por conta própria não merece entrada no
   * histórico — o botão voltar deve sair do app, não voltar para ele. */
  function _goToPushTarget(target) {
    if (!target.startsWith('/') || target.startsWith('//')) return;
    if (location.pathname === target) return;
    location.replace(target);
  }
})();

// ─── ALCANCE DO SERVIDOR ──────────────────────────────────────────────────────
// `navigator.onLine` só diz se o APARELHO tem rede: Wi-Fi sem a VPN que leva ao
// servidor responde `true`, e o app mostrava o dado guardado como se fosse atual,
// sem aviso. Só uma resposta do próprio servidor prova alcance — qualquer status,
// inclusive o 503 de banco ilegível. Sem resposta dentro do teto, está fora: sem a
// VPN, o endereço dela costuma não recusar a conexão, e sim deixá-la pendurada.

const SERVER_PROBE_TIMEOUT_MS = 6000;
const SERVER_RETRY_MS = 15000;

/** @typedef {'online'|'no-network'|'unreachable'} ServerState */

/** @type {ServerState} */
let _serverState = navigator.onLine ? 'online' : 'no-network';
/** @type {Promise<ServerState>|null} */
let _serverProbe = null;
/** @type {ReturnType<typeof setTimeout>|undefined} */
let _serverRetryTimer;

/** O servidor respondeu da última vez que se perguntou? @returns {boolean} */
function serverReachable() { return _serverState === 'online'; }

/**
 * Pergunta ao servidor se ele está aí. Sondas simultâneas viram uma só.
 * @returns {Promise<ServerState>} o estado resultante
 */
function probeServer() {
  if (!navigator.onLine) {
    _setServerState('no-network');
    return Promise.resolve(_serverState);
  }
  if (!_serverProbe) {
    _serverProbe = fetchWithTimeout('/api/health', { cache: 'no-store' }, SERVER_PROBE_TIMEOUT_MS)
      .then(() => /** @type {ServerState} */ ('online'),
        () => /** @type {ServerState} */ (navigator.onLine ? 'unreachable' : 'no-network'))
      .then((state) => {
        _serverProbe = null;
        _setServerState(state);
        _scheduleServerRetry();
        return state;
      });
  }
  return _serverProbe;
}

/** Uma resposta de /api/* chegou — o servidor está ao alcance. */
// eslint-disable-next-line no-unused-vars -- usado em lib/cache.js
function noteServerResponse() { _setServerState('online'); }

/** Fora de alcance, a página visível volta a perguntar até o servidor responder. */
function _scheduleServerRetry() {
  clearTimeout(_serverRetryTimer);
  if (_serverState === 'unreachable' && document.visibilityState === 'visible') {
    _serverRetryTimer = setTimeout(probeServer, SERVER_RETRY_MS);
  }
}

/** @param {ServerState} state */
function _setServerState(state) {
  if (state === _serverState) return;
  const voltou = state === 'online';
  _serverState = state;
  window.dispatchEvent(new CustomEvent('app:server', { detail: { state } }));
  // O que está na tela veio do cache enquanto o servidor estava fora.
  if (voltou && typeof refreshCurrentPage === 'function') refreshCurrentPage();
}

/** @param {ServerState} state @param {string|null} lastUpdated
 * @param {ReturnType<typeof import('../lib/i18n.js').createLocaleContext>} [context] */
function _offlineBannerText(state, lastUpdated, context) {
  const network = state === 'no-network';
  const key = network ? 'noNetwork' : 'noServer';
  const base = context ? context.t('offline.' + key) : (network ? 'Offline' : 'Sem conexão com o servidor');
  const date = new Date(parseInt(lastUpdated || '', 10));
  if (Number.isNaN(date.getTime())) return base;
  const pad = n => String(n).padStart(2, '0');
  const iso = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  const timestamp = fmtDayMonth(iso) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  return context ? context.t('offline.' + key + 'WithData', { timestamp }) : base + ' — dados de ' + timestamp;
}

(function initServerBanner() {
  var banner = document.createElement('div');
  banner.id = 'offline-banner';
  banner.setAttribute('role', 'status');
  banner.setAttribute('aria-live', 'polite');
  document.body.prepend(banner);

  function render() {
    if (serverReachable()) {
      banner.removeAttribute('data-visible');
      document.documentElement.removeAttribute('data-offline-banner');
      return;
    }
    var lastUpdated = null;
    try { lastUpdated = localStorage.getItem('actualplus-last-sync'); } catch {}
    banner.textContent = _offlineBannerText(_serverState, lastUpdated, typeof Locale !== 'undefined' ? Locale : undefined);
    banner.setAttribute('data-visible', '');
    // Banner é position:fixed (não pode virar flex item de .db-body sem quebrar o
    // layout row/column) — expõe sua altura real via CSS var para empurrar o
    // conteúdo abaixo dele, senão cobre o topo do topbar.
    document.documentElement.style.setProperty('--offline-banner-h', banner.offsetHeight + 'px');
    document.documentElement.setAttribute('data-offline-banner', '');
  }

  window.addEventListener('app:server', render);
  window.addEventListener('online', () => { probeServer(); });
  window.addEventListener('offline', () => { probeServer(); });
  // Reabrir o PWA suspenso é o momento em que a rede mais provavelmente mudou.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') probeServer();
    else clearTimeout(_serverRetryTimer);
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) probeServer(); });
  render();
  probeServer();
})();

// O IndexedDB e o Cache Storage são o que mostra o app com o servidor fora: pede
// ao navegador que não os despeje sob pressão de espaço. Melhor esforço.
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persisted()
    .then((ja) => ja || navigator.storage.persist())
    .catch(() => { /* sem a garantia, o cache segue valendo até ser despejado */ });
}

// Sino de alertas da topbar (web/alertas.js, carregado depois deste arquivo): o
// chrome persiste entre as páginas, então ele sobe uma vez, com o shell.
(function startAlertas() {
  const start = () => globalThis.Alertas?.init();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
