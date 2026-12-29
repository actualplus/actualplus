/* sobre.js — página Sobre: estado do sistema, agenda de sincronização, aparelho
   e, atrás do menu ⋯, os Detalhes técnicos. Só orquestração de DOM: as regras
   moram em sobre-model.js. Depende de app.js. */
(function () {
'use strict';
// @ts-check

window.Pages = window.Pages || {};
window.Pages['sobre'] = { init: initSobre, teardown: teardownSobre };

const M = window.SobreModel.createForLocale(window.Locale);
const t = (key, params) => window.Locale.t('sobre:' + key, params || {});

/** @param {string} id @returns {HTMLElement} */
const _e = id => /** @type {HTMLElement} */ (document.getElementById(id));

let _pollTimeout = 0;
// Contador de geração do poll: incrementa em init/teardown. Um poll em voo de
// uma geração anterior (fetch ainda pendente quando a página desmonta) vê
// `gen !== _pollGen` ao retomar e não re-agenda — sem ele, a linha de
// reagendamento final rodaria para sempre e cada re-entrada somaria uma cadeia.
let _pollGen = 0;
// Geração da montagem, que só o teardown troca (o poll também troca a dele ao
// voltar ao app): resposta de push de uma montagem antiga não toca no card novo.
let _mountGen = 0;
// Última leitura VÁLIDA de /api/diagnostics. Serve de âncora ao aviso de erro:
// sem ela o primeiro erro só pode dizer "não consegui ler"; com ela, a página
// mostra desde quando os números que continuam na tela são verdadeiros.
/** @type {Date|null} */ let _lastDiagOk = null;
// Falhas SEGUIDAS da sondagem automática. A página e o sino só avisam a partir
// da 2ª; um sucesso zera a contagem. O sino tem regra própria de dedup por
// texto (30 min), então precisa de um texto estável, sem hora relativa.
let _diagFailCount = 0;
// Texto do aviso em tela. Guardado à parte: o DOM acrescenta o botão ao redor dele.
/** @type {string|null} */ let _diagShownMessage = null;
// Último estado de visibilidade observado: um evento repetido no mesmo estado
// não pode disparar outra leitura nem abrir uma segunda cadeia de sondagem.
let _wasHidden = false;

/** @type {'home'|'adv'} */ let _view = 'home';
/** @type {HTMLElement|null} */ let sbLogout    = null;
/** @type {HTMLElement|null} */ let sbRevokeAll = null;

// ── Render ────────────────────────────────────────────────────────────────────

/** @param {string} level @returns {string} */
const _dotClass = level => 'sdot sdot--' + level;

/**
 * Valor de uma linha: texto, data exata em cinza e o semáforo. O texto veste
 * âmbar/vermelho junto do ponto — a cor nunca fala sozinha.
 * @param {string} id @param {{text: string, dim: string, title?: string, level: string}} s
 */
function _setRow(id, s) {
  const val = _e(id);
  if (!val) return;
  val.textContent = s.text;
  if (s.title) val.dataset.tooltip = s.title;
  else delete val.dataset.tooltip;
  if (s.dim) {
    const dim = document.createElement('span');
    dim.className = 'sobre-dim';
    dim.textContent = ' ' + s.dim;
    val.appendChild(dim);
  }
  val.className = 'sobre-val' + (s.level === 'bad' ? ' sobre-val-r' : s.level === 'warn' ? ' sobre-val-a' : '');
  const dot = _e(id + '-dot');
  if (dot) dot.className = _dotClass(s.level);
}

function _renderEmailRows() {
  _e('sb-email-rows').innerHTML = M.EMAILS.map((/** @type {any} */ e) => '<div class="sobre-row">'
    + '<span class="sobre-label">' + esc(e.label) + '</span>'
    + '<div class="sobre-rhs"><span class="sobre-val" id="sb-' + e.id + '">—</span>'
    + '<span class="sdot" id="sb-' + e.id + '-dot"></span></div></div>').join('');
  const select = _e('sb-resend-email');
  select.innerHTML = M.EMAILS.map((/** @type {any} */ e) =>
    '<option value="' + esc(e.id) + '">' + esc(e.label) + '</option>').join('');
  // Select compacto: o texto à vista nasce com a primeira opção; depois quem o
  // acompanha é o ouvinte de `change` de web/app.js.
  /** @type {HTMLElement} */ (select.previousElementSibling).textContent = M.EMAILS[0].label;
}

/** Reenvia o e-mail escolhido no seletor; a ação (fila, poll, avisos) é do app.js. */
function _onResend() {
  const id = /** @type {HTMLSelectElement} */ (_e('sb-resend-email')).value;
  const email = M.EMAILS.find((/** @type {any} */ e) => e.id === id);
  if (email) /** @type {any} */ (window).AppActions.emailResend(email.id, email.label, _e('sb-resend'));
}

/** @param {any} d */
function _renderState(d) {
  const st = M.systemState(d);
  const frase = st.attention.length
    ? '<strong>' + esc(t('state.attention', { count: st.attention.length })) + '</strong> '
      + '<span class="state-strip-why">'
      + esc(st.attention.map((/** @type {any} */ s) => s.label + ': ' + s.text).join(' · ')) + '</span>'
    : st.pending
      ? '<strong>' + esc(t('state.pending')) + '</strong>'
      : '<strong>' + esc(t('state.allGood')) + '</strong>';
  const strip = _e('sb-state');
  // Estrutura criada uma vez: o poll atualiza os mesmos nós. Recriar os botões
  // a cada 30 s devolvia o foco do teclado ao body sem o estado ter mudado.
  if (!_e('sb-state-msg')) {
    strip.innerHTML = '<span class="' + _dotClass(st.level) + ' state-strip-dot"'
      + ' id="sb-state-dot" aria-hidden="true"></span>'
      + '<p class="state-strip-msg" id="sb-state-msg"></p>'
      + '<div class="svc-chips" id="sb-svc-chips"></div>';
  }
  _e('sb-state-dot').className = _dotClass(st.level) + ' state-strip-dot';
  _e('sb-state-msg').innerHTML = frase;

  const chips = _e('sb-svc-chips');
  if (chips.children.length && chips.children.length !== st.services.length) chips.innerHTML = '';
  for (const s of st.services) {
    let chip = /** @type {HTMLButtonElement|null} */ (_e('sb-svc-' + s.id));
    if (!chip) {
      chip = document.createElement('button');
      chip.type = 'button';
      chip.id = 'sb-svc-' + s.id;
      chip.className = 'chip chip--btn svc-chip';
      chips.appendChild(chip);
    }
    chip.className = 'chip chip--btn svc-chip';
    chip.dataset.target = s.target;
    chip.dataset.tooltip = s.text;
    chip.setAttribute('aria-label', s.label + ': ' + s.text);
    chip.innerHTML = '<span class="' + _dotClass(s.state) + '" aria-hidden="true"></span>' + esc(s.label);
  }
  strip.hidden = false;
}

// A sondagem repete o mesmo conteúdo a cada 30 s: só o que mudou é reescrito.
const _paintedHtml = new WeakMap();

/** @param {HTMLElement} el @param {string} html */
function _setHtml(el, html) {
  if (_paintedHtml.get(el) === html) return;
  el.innerHTML = html;
  _paintedHtml.set(el, html);
}

/** @param {any} d */
function _renderSchedule(d) {
  const plan = M.windowPlan(d.syncWindows, d.nextWake);
  const node = { done: '✓', next: '▶', fut: '·' };
  const hours = _e('sb-hours');
  hours.style.setProperty('--windows', String(plan.length || 1));
  _setHtml(hours, plan.map((/** @type {any} */ w) => '<li class="sobre-hour sobre-tl-' + w.state + '"'
    + (w.state === 'next' ? ' aria-current="step"' : '') + '>'
    + '<span class="sobre-tl-node" aria-hidden="true">' + node[/** @type {'done'|'next'|'fut'} */ (w.state)] + '</span>'
    + '<span class="sobre-hour-time">' + w.hour + 'h</span>'
    + '<span class="sobre-hour-lbl">' + esc(w.short) + '</span></li>').join(''));
  hours.hidden = plan.length === 0;

  const light = M.lightSyncNote(d.lightSyncWindows);
  const lightEl = _e('sb-light');
  if (lightEl) {
    lightEl.textContent = light ? light.short : '';
    // A explicação completa fica no tooltip: na agenda ela repetia, linha a
    // linha, o que cada horário faz.
    if (light) lightEl.setAttribute('data-tooltip', light.long);
    else lightEl.removeAttribute('data-tooltip');
  }

  if (!plan.length) {
    _setHtml(_e('sb-timeline'), emptyState(t('schedule.empty')));
    return;
  }
  _setHtml(_e('sb-timeline'), plan.map((/** @type {any} */ w) => '<div class="sobre-tl-item sobre-tl-' + w.state + '">'
    + '<div class="sobre-tl-node">' + node[/** @type {'done'|'next'|'fut'} */ (w.state)] + '</div>'
    + '<div class="sobre-tl-cont"><div class="sobre-tl-time">' + w.hour + 'h'
    + (w.inText ? ' <span class="pill pill--sm pill--action">'
      + esc(t('schedule.next', { when: w.inText })) + '</span>' : '') + '</div>'
    + '<div class="sobre-tl-desc">' + esc(w.long) + '</div></div></div>').join(''));
}

/** Versão em execução e o que se sabe da publicada. @param {any} d */
function _renderUpdate(d) {
  const view = M.updateView(d.update);
  const version = d.update?.current || d.version;
  _e('sb-version').textContent = version ? 'v' + version : '—';
  _e('sb-update').textContent = view ? view.text : '';
  _e('sb-update-detail').textContent = view ? view.detail : '';
  const notes = /** @type {HTMLAnchorElement} */ (_e('sb-update-notes'));
  const howTo = /** @type {HTMLAnchorElement} */ (_e('sb-update-howto'));
  notes.hidden = !view?.notesUrl;
  if (view?.notesUrl) notes.href = view.notesUrl;
  howTo.hidden = !view?.howTo;
  howTo.href = t('update.howToUrl');
  _e('sb-update-links').hidden = notes.hidden && howTo.hidden;
}

/** @param {any} d */
function _render(d) {
  _e('sb-h-version').textContent = d.version ? 'v' + d.version : '—';
  _e('sb-h-uptime').textContent = M.fmtUptime(d.uptime);
  // Mesmo formatador do rodapé da sidebar (app.js), quando ele está carregado.
  const wake = typeof _formatNextWakeShort === 'function' ? _formatNextWakeShort(d.nextWake) : null;
  _e('sb-wake').textContent = wake ? wake.text : '—';
  if (wake?.title) _e('sb-wake').dataset.tooltip = wake.title;
  else delete _e('sb-wake').dataset.tooltip;

  _renderState(d);
  _renderUpdate(d);
  _renderSchedule(d);

  _setRow('sb-pluggy', M.stampStatus(d.lastPluggyImport, M.PLUGGY));
  _e('sb-host').textContent = M.hostLine(d);
  _setRow('sb-server', M.actualStatus(d));
  _e('sb-actual-host').textContent = M.actualHostLine(d);
  for (const e of M.EMAILS) _setRow('sb-' + e.id, M.stampStatus(d[e.field], e));

  _e('sb-budget-name').textContent = M.budgetLine(d);
  _setRow('sb-openfinance', M.fmtOpenFinance(d.lastOpenFinanceExtract) || { text: '—', dim: '', level: 'wait' });
  _setRow('sb-llm', M.llmStatus(d));
  _e('sb-app-version').textContent = M.appVersionLine(d);
  _setRow('sb-sdk', { ...M.sdkLine(d), dim: '' });
  // Alvos de tooltip recém-renderizados: focáveis por teclado e tocáveis.
  if (typeof prepareTooltipTargets === 'function') prepareTooltipTargets(_e('sb-scroll'));
}

// ── Poll ──────────────────────────────────────────────────────────────────────

/**
 * @typedef {{kind: 'network'|'server'|'data', status?: number}} DiagFailure
 */

/** Motivo da falha em linguagem simples; o código HTTP só aparece na página. */
/** @param {DiagFailure} reason @param {boolean} withStatus @returns {string} */
function _diagReasonText(reason, withStatus) {
  if (reason.kind === 'server') {
    return withStatus && reason.status != null
      ? t('diag.reason.serverHttp', { status: reason.status })
      : t('diag.reason.server');
  }
  if (reason.kind === 'data') return t('diag.reason.data');
  return t('diag.reason.network');
}

/** Mensagem da página: cita desde quando os números em tela são válidos. @param {DiagFailure} reason */
function _diagPageText(reason) {
  const motivo = _diagReasonText(reason, true);
  return _lastDiagOk
    ? t('diag.stale', { reason: motivo, when: M.fmtRel(_lastDiagOk.toISOString()).text })
    : t('diag.readError', { reason: motivo });
}

/** Mensagem do sino: estável (sem hora relativa nem código HTTP) para deduplicar. @param {DiagFailure} reason */
function _diagNotifyText(reason) {
  const motivo = _diagReasonText(reason, false);
  return _lastDiagOk
    ? t('diag.notifyStale', { reason: motivo })
    : t('diag.notifyRead', { reason: motivo });
}

/** Aviso de leitura falha na página; se houve uma válida antes, diz desde quando. */
/** @param {DiagFailure} reason */
function _showDiagError(reason) {
  const el = _e('sb-diag-status');
  if (!el) return;
  const message = _diagPageText(reason);
  // A sondagem repete a mesma falha: não redesenhar preserva o foco no botão.
  if (message === _diagShownMessage) return;
  _diagShownMessage = message;
  el.hidden = false;
  mountErrorState(el, message, () => { _clearDiagError(); _refreshSobre(); });
}

/** Registra no sino somente a partir da 2ª falha seguida; o texto é estável. */
/** @param {DiagFailure} reason */
function _notifyDiagError(reason) {
  // Diagnóstico exibido ao usuário também entra no histórico do sino; a mesma
  // mensagem repetida pela sondagem é deduplicada no cliente e no servidor.
  try { /** @type {any} */ (globalThis).NotificationHistory?.captureLocal?.({ tone: 'warn', text: _diagNotifyText(reason) }); } catch {}
}

function _clearDiagError() {
  const el = _e('sb-diag-status');
  if (!el) return;
  el.hidden = true;
  el.textContent = '';
  _diagShownMessage = null;
}

/**
 * Conta a falha e decide o que aparece: página a partir da 2ª (ou na 1ª sem
 * leitura válida anterior, ou em atualização manual); sino sempre a partir da 2ª.
 * @param {DiagFailure} reason @param {unknown} err @param {{manual?: boolean}} [opts]
 */
function _noteDiagFailure(reason, err, opts = {}) {
  console.warn('Sobre: falha ao atualizar o estado do sistema', err);
  _diagFailCount += 1;
  if (_diagFailCount >= 2 || _lastDiagOk == null || opts.manual) _showDiagError(reason);
  if (_diagFailCount >= 2) _notifyDiagError(reason);
}

/** @param {number} gen @param {{manual?: boolean}} [opts] */
async function pollSobre(gen, opts = {}) {
  if (gen !== _pollGen || document.hidden) return;
  /** @type {DiagFailure|null} */
  let reason = null;
  /** @type {unknown} */
  let failure = null;
  try {
    const r = await _diagRequest();
    if (!r) { return; }
    if (gen !== _pollGen || document.hidden) return;
    if (!r.ok) {
      reason = { kind: 'server', status: r.status };
      failure = new Error('HTTP ' + r.status);
    } else {
      /** @type {any} */
      let d = null;
      try {
        d = await r.json();
      } catch (e) {
        reason = { kind: 'data' };
        failure = e;
      }
      if (!reason) {
        if (gen !== _pollGen || document.hidden) return;
        try {
          _render(d);
          _lastDiagOk = new Date();
          _diagFailCount = 0;
          _clearDiagError();
        } catch (e) {
          reason = { kind: 'data' };
          failure = e;
        }
      }
    }
  } catch (e) {
    if (gen !== _pollGen || document.hidden) return;
    reason = { kind: 'network' };
    failure = e;
  }
  if (gen !== _pollGen || document.hidden) return;
  if (reason) {
    // O estado anterior continua na tela, mas nunca sem aviso quando a falha
    // persiste: um 500 mudo deixaria números velhos passando por atuais.
    _noteDiagFailure(reason, failure, opts);
  }
  _reschedule(gen);
}

/**
 * Primeiro render usa o diagnóstico que o boot.js já pediu; depois disso cada
 * poll é uma requisição própria, sem reusar resposta de outra geração.
 * @returns {Promise<Response|null>}
 */
async function _diagRequest() {
  const w = /** @type {any} */ (window);
  const shared = w.ActualDiagnosticsRequest;
  if (shared) {
    w.ActualDiagnosticsRequest = null;
    const got = await shared;
    if (got) {
      if (got.status === 401) return null;
      return /** @type {any} */ ({
        ok: got.status >= 200 && got.status < 300,
        status: got.status,
        json: async () => got.data,
      });
    }
  }
  return apiFetch('/api/diagnostics');
}

// Cada medida da latência tem prazo próprio: um servidor pendurado não pode
// segurar a abertura dos Detalhes nem o pull-to-refresh.
const RTT_TIMEOUT_MS = 3000;

/**
 * Tempo de ida e volta deste aparelho até o servidor que atende a página:
 * mediana de 3 `GET /api/ping` sem cache, sob demanda (Detalhes técnicos).
 * Resposta não-2xx também é um servidor que respondeu: o tempo conta.
 * Para no meio se a página saiu.
 * @param {number} gen @returns {Promise<number|null>}
 */
async function _measureRtt(gen) {
  const tempos = [];
  for (let i = 0; i < 3 && gen === _pollGen; i++) {
    const ctl = new AbortController();
    const prazo = setTimeout(() => ctl.abort(), RTT_TIMEOUT_MS);
    const t0 = performance.now();
    try {
      // ap-lint-disable-next-line leitura-direta -- medida de latência com prazo próprio, corpo incluído
      const r = await fetch('/api/ping', { cache: 'no-store', signal: ctl.signal });
      await r.text();
      tempos.push(performance.now() - t0);
    } catch { /* sem resposta no prazo: a medida fica de fora */ }
    finally { clearTimeout(prazo); }
  }
  return M.medianMs(tempos);
}

/** Mede sob demanda e escreve na linha dos Detalhes, se a página continua. */
async function _refreshRtt() {
  const gen = _pollGen;
  const rtt = await _measureRtt(gen);
  const el = _e('sb-rtt');
  if (!el || gen !== _pollGen) return;
  el.textContent = M.fmtLatency(rtt);
}

function _reschedule(gen) {
  if (gen !== _pollGen || document.hidden) return;
  _pollTimeout = setTimeout(() => pollSobre(gen), 30000);
}

/** Aba oculta não sonda; ao voltar, lê imediatamente e retoma a cadeia única. */
function _onVisibilityChange() {
  if (document.hidden === _wasHidden) return;
  _wasHidden = document.hidden;
  if (document.hidden) {
    // Invalida a geração em voo (a falha que estava pendente não conta) e
    // cancela a próxima sonda agendada.
    _pollGen += 1;
    clearTimeout(_pollTimeout);
    return;
  }
  clearTimeout(_pollTimeout);
  pollSobre(_pollGen);
}

/** Puxar para atualizar: lê o estado agora e recomeça a contagem do poll. */
function _refreshSobre() {
  _pollGen += 1;
  clearTimeout(_pollTimeout);
  return Promise.all([pollSobre(_pollGen, { manual: true }), _refreshExtras()]);
}

/**
 * O que se relê além do diagnóstico. Sozinho, é a atualização da volta ao app:
 * ali a sondagem é do `_onVisibilityChange`, que cobre qualquer tempo oculto.
 */
function _refreshExtras() {
  return Promise.all([
    _view === 'adv' ? Promise.all([_loadPerf(), _refreshRtt()]) : null,
    sbPushToggle ? _refreshPush() : null,
  ]);
}

// ── Vistas e menu ⋯ ───────────────────────────────────────────────────────────

/** @param {'home'|'adv'} view */
function _setView(view) {
  _view = view;
  _e('sb-home').hidden = view !== 'home';
  _e('sb-adv').hidden = view !== 'adv';
  _onLogsViewport();
  if (view === 'adv') {
    _loadPerf();
    // A latência deste aparelho só é medida quando alguém abre os Detalhes:
    // antes, três chamadas a cada 30 s rodavam até com a linha escondida.
    _refreshRtt();
    // O item do menu (ou o chip) que abriu a vista fica no ramo escondido.
    // Sem mover o foco, quem navega pelo teclado perde o lugar; Voltar é o
    // primeiro controle da nova vista e devolve o caminho de saída.
    _e('sb-back').focus();
  }
}

// ── Desempenho (telemetria) ───────────────────────────────────────────────────

let _perfGen = 0;

/** Lê o resumo a cada abertura dos Detalhes: é estado do servidor, não vai ao cache. */
async function _loadPerf() {
  const gen = ++_perfGen;
  _e('sb-perf-status').innerHTML = '';
  try {
    const r = await apiFetch('/api/telemetry', { cache: 'no-store' });
    if (!r) return;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const t = await r.json();
    if (gen !== _perfGen || !_e('sb-perf-sec')) return;
    _renderPerf(M.performanceView(t, telemetryDevice()));
  } catch {
    if (gen !== _perfGen || !_e('sb-perf-sec')) return;
    _e('sb-perf-body').hidden = true;
    _e('sb-perf-status').innerHTML = emptyState(t('performance.readError'));
  }
}

/** @param {ReturnType<typeof M.performanceView>} v */
function _renderPerf(v) {
  if (!v.hasData) {
    _e('sb-perf-body').hidden = true;
    _e('sb-perf-hint').textContent = '';
    _e('sb-perf-status').innerHTML =
      emptyState(t('performance.empty'));
    return;
  }
  _e('sb-perf-hint').textContent = t('performance.hint', { period: v.period, device: v.deviceLabel });
  _e('sb-perf-facts').innerHTML = v.facts.length
    ? v.facts.map(f => '<div class="sobre-row"><span class="sobre-label">' + esc(f.label) + '</span>'
      + '<div class="sobre-rhs"><span class="sobre-val num">' + esc(f.value) + '</span></div></div>')
      .join('')
    : '<p class="sobre-hint sobre-perf-vazio">' + esc(t('performance.noDevice')) + '</p>';
  _e('sb-perf-rows').innerHTML = v.rows.map(r => '<div class="dtable-row" role="row">'
    + '<span class="trunc">' + esc(r.label) + '</span>'
    + '<span class="num">' + esc(r.server) + '</span>'
    + '<span class="num">' + esc(r.device) + '</span>'
    + '<span class="num">' + esc(r.cache) + '</span></div>').join('');
  _e('sb-perf-body').hidden = false;
}

/** @param {boolean} aberto */
function _setMenu(aberto) {
  _e('sb-menu').hidden = !aberto;
  _e('sb-more').setAttribute('aria-expanded', String(aberto));
  if (aberto) /** @type {HTMLElement|null} */ (_e('sb-menu').querySelector('[role="menuitem"]'))?.focus();
}

function _onMoreClick() { _setMenu(_e('sb-menu').hidden); }

/** Clique fora fecha o menu. @param {Event} ev */
function _onDocClick(ev) {
  const wrap = _e('sb-more')?.parentElement;
  if (wrap && !_e('sb-menu').hidden && !wrap.contains(/** @type {Node} */ (ev.target))) _setMenu(false);
}

/** @param {KeyboardEvent} ev */
function _onKeydown(ev) {
  if (!_e('sb-menu') || _e('sb-menu').hidden) return;
  if (ev.key === 'Escape') {
    _setMenu(false);
    _e('sb-more').focus();
  } else if (ev.key === 'Tab') {
    // Deixa o Tab/Shift+Tab mover o foco primeiro (esconder antes faz alguns
    // browsers perderem o foco) e fecha se ele saiu do menu; senão as setas
    // continuariam interceptadas no documento.
    setTimeout(() => {
      const menu = _e('sb-menu');
      if (!menu || menu.hidden) return;
      const active = /** @type {Node|null} */ (document.activeElement);
      if (!active || !menu.contains(active)) _setMenu(false);
    }, 0);
  } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    if (!_e('sb-menu').contains(/** @type {Node} */ (document.activeElement))) return;
    ev.preventDefault();
    // "Registros" some por CSS no celular: item oculto não recebe foco.
    const items = /** @type {HTMLElement[]} */ ([..._e('sb-menu').querySelectorAll('[role="menuitem"]')])
      .filter(item => item.getClientRects().length > 0);
    if (!items.length) return;
    const atual = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const delta = ev.key === 'ArrowDown' ? 1 : -1;
    items[atual < 0 ? 0 : (atual + delta + items.length) % items.length].focus({ preventScroll: true });
  }
}

/** @param {HTMLElement} el */
function _reveal(el) {
  el.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/** @param {Event} ev */
function _onMenuClick(ev) {
  const item = /** @type {HTMLElement|null} */ (/** @type {Element} */ (ev.target).closest('[data-menu]'));
  if (!item) return;
  _setMenu(false);
  _setView('adv');
  _reveal(item.dataset.menu === 'registros' ? _e('sb-logs-sec') : _e('sb-adv'));
}

function _onBack() {
  _setView('home');
  _e('sb-more').focus();
}

/** O chip leva à linha que detalha o serviço, abrindo os Detalhes se é lá que ela mora. @param {Event} ev */
function _onChipClick(ev) {
  const chip = /** @type {HTMLElement|null} */ (/** @type {Element} */ (ev.target).closest('[data-target]'));
  const alvo = chip && document.getElementById(/** @type {string} */ (chip.dataset.target));
  if (!alvo) return;
  if (_e('sb-adv').contains(alvo)) _setView('adv');
  const linha = /** @type {HTMLElement} */ (alvo.closest('.sobre-row') || alvo);
  _reveal(linha);
  linha.classList.remove('sobre-alvo');
  void linha.offsetWidth;
  linha.classList.add('sobre-alvo');
}

// ── Web Push ──────────────────────────────────────────────────────────────────
// Alerta de transações novas importadas. A inscrição é o ÚNICO momento que
// exige o app aberto: depois disso o daemon posta no push service, que entrega
// pela conexão do sistema operacional e acorda o service worker.

/** @type {HTMLElement|null} */ let sbPushSec     = null;
/** @type {HTMLElement|null} */ let sbPush        = null;
/** @type {HTMLElement|null} */ let sbPushDot     = null;
/** @type {HTMLElement|null} */ let sbPushActions = null;
/** @type {HTMLButtonElement|null} */ let sbPushToggle = null;
/** @type {HTMLButtonElement|null} */ let sbPushTest   = null;
/** @type {HTMLElement|null} */ let sbPushHint    = null;

let _pushBusy = false;

/**
 * `applicationServerKey` aceita string base64url por spec, mas o WebKit é
 * inconsistente entre versões — os bytes sempre funcionam. Cópia deliberada do
 * mesmo helper em web/sw.js: service worker não compartilha escopo com a página.
 * @param {string} base64url @returns {Uint8Array}
 */
function _vapidKeyToBytes(base64url) {
  const padded = (base64url + '==='.slice((base64url.length + 3) % 4))
    .replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const _isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent);

const _isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  /** @type {any} */ (window.navigator).standalone === true;

/**
 * O card de notificações só aparece em celular/tablet. No desktop a seção fica
 * fora da página inteira — não é um estado desabilitado, é ausência.
 *
 * O iPadOS 13+ se anuncia como MacIntel; `maxTouchPoints` é o que o separa de
 * um Mac de verdade.
 * @returns {boolean}
 */
function _isMobilePlatform() {
  if (/Android|iPad|iPhone|iPod/.test(navigator.userAgent)) return true;
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

/** @param {string} path @param {RequestInit} [opts] @returns {Promise<any>} */
async function _pushApi(path, opts) {
  const res = await apiFetch(path, { credentials: 'same-origin', ...opts });
  if (!res || res.status === 401) throw new Error(t('push.expired'));
  /** @type {any} */ let body = null;
  try { body = await res.json(); } catch { /* corpo não-JSON: o status decide */ }
  // Um 4xx/5xx (ou { ok: false }) é falha da operação. Antes, o corpo de erro
  // era devolvido como se fosse sucesso, e o cartão anunciava "ativado" mesmo
  // sem a inscrição ter sido gravada no servidor.
  if (!res.ok || !body || body.ok === false) {
    throw new Error(body && body.error ? body.error : t('push.httpError', { status: res.status }));
  }
  return body;
}

/**
 * `serviceWorker.ready` fica pendente PARA SEMPRE se nenhum worker ativar —
 * sem o timeout, o card trava em "—" sem dizer nada, que é o modo de falha que
 * este recurso inteiro existe para evitar.
 * @returns {Promise<ServiceWorkerRegistration>}
 */
function _swReady() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(
      () => reject(new Error(t('push.swTimeout'))), 5000)),
  ]);
}

/** Subscription que o browser tem em mãos agora, ou null. */
async function _browserSubscription() {
  const reg = await _swReady();
  return reg.pushManager.getSubscription();
}

/**
 * Estado a exibir. Cada ramo tem uma saída acionável — "não funcionou" sem
 * dizer o que fazer é o pior resultado possível numa tela de configuração.
 * @returns {Promise<{state: string, label: string, dot: string, hint: string}>}
 */
async function _pushState() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return _isIOS() && !_isStandalone()
      ? { state: 'needs-install', label: t('push.needsInstall'), dot: 'warn',
          hint: t('push.needsInstallHint') }
      : { state: 'unsupported', label: t('push.unsupported'), dot: 'wait',
          hint: t('push.unsupportedHint') };
  }

  const cfg = await _pushApi('/api/push/config');
  if (!cfg.enabled) {
    return { state: 'disabled', label: t('push.serverOff'), dot: 'wait',
             hint: t('push.serverOffHint') };
  }

  if (Notification.permission === 'denied') {
    return { state: 'denied', label: t('push.denied'), dot: 'bad',
             hint: t('push.deniedHint') };
  }

  const subscription = await _browserSubscription();
  if (!subscription) {
    return { state: 'off', label: t('push.off'), dot: 'wait', hint: '' };
  }

  // O aparelho acha que está inscrito, mas o servidor pode ter uma subscription
  // morta (iOS rotaciona sem avisar). Reconcilia em silêncio — sem isto, o push
  // simplesmente para de chegar e nada denuncia.
  const status = await _pushApi(
    '/api/push/config?endpoint=' + encodeURIComponent(subscription.endpoint));
  if (!status.subscribed) {
    await _pushApi('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(subscription),
    });
  }

  return { state: 'on', label: t('push.on'), dot: 'ok', hint: '' };
}

/** @param {{state: string, label: string, dot: string, hint: string}} s */
function _renderPush(s) {
  if (!sbPush) return;
  sbPush.textContent  = s.label;
  sbPushDot.className = 'sdot sdot--' + s.dot;

  const actionable = s.state === 'on' || s.state === 'off';
  sbPushActions.hidden  = !actionable;
  sbPushToggle.textContent = s.state === 'on' ? t('push.disable') : t('push.enable');
  sbPushTest.hidden     = s.state !== 'on';
  sbPushHint.hidden     = !s.hint;
  sbPushHint.textContent = s.hint;
}

async function _refreshPush() {
  const mount = _mountGen;
  let state;
  try {
    state = await _pushState();
  } catch (e) {
    state = { state: 'error', label: t('push.error'), dot: 'bad',
              hint: t('push.readError', { detail: e && e.message ? e.message : e }) };
  }
  if (mount === _mountGen) _renderPush(state);
}

/** Liga: pede permissão (exige gesto do usuário no iOS), inscreve, registra. */
async function _enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return;

  const cfg = await _pushApi('/api/push/config');
  if (!cfg.publicKey) throw new Error(t('push.noVapid'));

  const reg = await _swReady();
  const subscription = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: _vapidKeyToBytes(cfg.publicKey),
  });

  await _pushApi('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(subscription),
  });
}

/** Desliga: cancela no browser E remove no servidor, nesta ordem. */
async function _disablePush() {
  const subscription = await _browserSubscription();
  if (!subscription) return;
  const { endpoint } = subscription;

  await subscription.unsubscribe();
  await _pushApi('/api/push/unsubscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  });
}

async function _onPushToggle() {
  if (_pushBusy) return;
  _pushBusy = true;
  const mount = _mountGen;
  const button = /** @type {HTMLButtonElement} */ (sbPushToggle);
  button.disabled = true;
  try {
    const on = button.textContent === t('push.disable');
    if (on) await _disablePush();
    else    await _enablePush();
    if (mount === _mountGen) await _refreshPush();
  } catch (e) {
    if (mount !== _mountGen) return;
    _renderPush({ state: 'error', label: t('push.failed'), dot: 'bad',
                  hint: t('push.changeError', { detail: e && e.message ? e.message : e }) });
  } finally {
    button.disabled = false;
    if (mount === _mountGen) _pushBusy = false;
  }
}

async function _onPushTest() {
  // O botão desta montagem: depois de sair da página ele está fora do documento.
  const button = /** @type {HTMLButtonElement} */ (sbPushTest);
  button.disabled = true;
  const original = button.textContent;
  try {
    const subscription = await _browserSubscription();
    const res = await _pushApi('/api/push/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: subscription?.endpoint }),
    });
    button.textContent = res.ok && res.sent > 0 ? t('push.testSent') : t('push.testNotSent');
  } catch {
    button.textContent = t('push.testFailed');
  } finally {
    setTimeout(() => { button.textContent = original; button.disabled = false; }, 2000);
  }
}

// ── Sessão ───────────────────────────────────────────────────────────────────

async function _onLogout() {
  const button = /** @type {HTMLButtonElement} */ (sbLogout);
  if (button.disabled) return;
  button.disabled = true;
  try {
    await clearLocalData({
      onBlocked: () => showToast(t('session.cacheBlocked'), 'error', 10000),
      afterClear: async () => {
        const response = await fetchWithTimeout('/logout', { method: 'POST', cache: 'no-store' }, 10000);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      },
    });
    location.href = '/login';
  } catch {
    showToast(t('session.cacheFailed'), 'error');
    button.disabled = false;
  }
}

async function _onRevokeAll() {
  const ok = await confirmDialog({
    title: t('session.confirmTitle'),
    body: t('session.confirmBody'),
    confirmLabel: t('session.confirmLabel'),
    cancelLabel: window.Locale.t('common:actions.cancel'),
    danger: true,
  });
  if (!ok) return;
  const status = _e('sb-revoke-status');
  status.hidden = true;
  try {
    const res = await fetch('/api/sessions/revoke-all', { method: 'POST', credentials: 'same-origin' });
    if (!res.ok && res.status !== 401) throw new Error(`HTTP ${res.status}`);
    if (res.ok && (await res.json()).pushCleared === false) {
      status.textContent = t('session.pushNotCleared');
      status.hidden = false;
      sbRevokeAll.textContent = t('session.retry');
      return;
    }
  } catch {
    sbRevokeAll.textContent = t('session.failed');
    return;
  }
  try {
    await clearLocalData({ onBlocked: () => showToast(t('session.cacheBlocked'), 'error', 10000) });
    location.href = '/login';
  } catch {
    status.textContent = t('session.cacheFailed');
    status.hidden = false;
    sbRevokeAll.textContent = t('session.retry');
  }
}

// ── Registros do sistema (só desktop) ────────────────────────────────────────

const LOGS_DESKTOP_MQ = '(min-width: 1024px)';
const LOGS_PAGE_SIZE = 200;
const LOGS_DEBOUNCE_MS = 300;
const LOGS_LIVE_MS = 5000;
// Teto de entradas em memória/DOM: paginar e atualizar sem parar não cresce sem fim.
const LOGS_MAX_ENTRIES = 500;

/** @type {any[]} */ let _logsEntries = [];
let _logsHasMore = false;
// Filtro (nível + busca) que gerou a lista e os cursores na tela. Paginar com
// outro filtro selecionado misturaria páginas de buscas diferentes.
/** @type {string|null} */ let _logsFilter = null;
// Mesma ideia do _pollGen: toda carga nova (e o teardown) invalida a anterior.
let _logsGen = 0;
/** @type {ReturnType<typeof setTimeout>|undefined} */ let _logsDebounce;
/** @type {MediaQueryList|null} */ let _logsMq = null;
/** @type {MutationObserver|null} */ let _logsPrivacyObs = null;
let _logsMounted = false;
// Atualização automática: ligada ao abrir a página; a escolha sobrevive a
// estreitar e alargar a janela, não a sair do Sobre.
let _logsLive = true;
/** @type {ReturnType<typeof setTimeout>|undefined} */ let _logsLiveTimer;

const _logsEl = id => /** @type {any} */ (document.getElementById(id));

/** Filtro selecionado agora; igual ao que gerou os cursores só depois da 1ª página. */
function _logsFilterKey() {
  return _logsEl('sb-logs-level').value + '\u0000' + _logsEl('sb-logs-q').value.trim();
}

/** @param {string|null} filtro @returns {boolean} */
function _logsFilterIsTudo(filtro) {
  return typeof filtro === 'string' && filtro.startsWith('tudo\u0000');
}

/** Esvazia a lista e os cursores sem esperar rede (privacidade, troca de filtro). */
function _clearLogsList() {
  _logsEntries = [];
  _logsHasMore = false;
  _logsFilter = null;
  _logsEl('sb-logs-list').innerHTML = '';
  _logsEl('sb-logs-card').hidden = true;
  _logsEl('sb-logs-more').hidden = true;
}

/** @param {Record<string,string>} extra @returns {string} */
function _logsUrl(extra) {
  const params = new URLSearchParams({ limit: String(LOGS_PAGE_SIZE), level: _logsEl('sb-logs-level').value });
  const q = _logsEl('sb-logs-q').value.trim();
  if (q) params.set('q', q);
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  return '/api/logs?' + params.toString();
}

const LOG_LEVEL_KEYS = {
  erro: 'logs.levelErrorShort', aviso: 'logs.levelWarningShort',
  dados: 'logs.levelDataShort', info: 'logs.levelInfoShort',
};
/** @param {any} entry @returns {string} */
function _logRowHtml(entry) {
  const src = entry.source === 'systemd' ? '<span class="sb-logs-src">systemd</span> ' : '';
  const levelKey = LOG_LEVEL_KEYS[entry.level];
  const level = levelKey ? t(levelKey) : entry.level;
  return '<div class="dtable-row sb-logs-row">'
    + '<span class="num sb-logs-time">' + esc(entry.time) + '</span>'
    + '<span class="sb-logs-lvl sb-logs-lvl--' + esc(entry.level) + '">' + esc(level) + '</span>'
    + '<span class="sb-logs-msg">' + src + esc(entry.message) + '</span>'
    + '</div>';
}

/** Entradas vêm do mais novo para o mais antigo; o cabeçalho abre a cada dia novo. @param {any[]} entries @returns {string} */
function _logsHtml(entries) {
  let html = '';
  let day = '';
  for (const entry of entries) {
    if (entry.day !== day) {
      day = entry.day;
      html += '<div class="sb-logs-day" role="heading" aria-level="3">' + esc(fmtDayHeader(day)) + '</div>';
    }
    html += _logRowHtml(entry);
  }
  return html;
}

function _renderLogsList() {
  _logsEl('sb-logs-list').innerHTML = _logsHtml(_logsEntries);
  _logsEl('sb-logs-card').hidden = !_logsEntries.length;
  _logsEl('sb-logs-more').hidden = !_logsHasMore;
}

/** @param {string} msg */
function _setLogsStatus(msg) {
  _logsEl('sb-logs-status').innerHTML = msg ? emptyState(msg) : '';
}

/** Falha de leitura não derruba o resto da página: só a seção mostra o erro. */
async function _logsRequest(url) {
  const res = await apiFetch(url, { credentials: 'same-origin' });
  if (!res) throw new DOMException('Aborted', 'AbortError');
  let body = null;
  try { body = await res.json(); } catch { /* corpo não-JSON: cai na mensagem curta */ }
  if (!res.ok || !body || !body.ok) {
    const localized = body && body.errorKey ? window.Locale.t(body.errorKey) : null;
    throw new Error(localized || (body && body.error) || t('logs.httpError', { status: res.status }));
  }
  return body;
}

/** @param {'first'|'older'|'newer'} mode */
async function _loadLogs(mode) {
  if (!_logsMounted) return;
  const filtro = _logsFilterKey();
  // Cursores pertencem ao filtro que os gerou. Antes da primeira página do
  // filtro novo, nem "anteriores" nem "atualizar" têm cursor válido: a
  // paginação espera em vez de misturar listas.
  if (mode !== 'first' && filtro !== _logsFilter) return;
  const gen = ++_logsGen;
  clearTimeout(_logsLiveTimer);
  if (mode === 'first') {
    _logsHasMore = false;
    _logsEl('sb-logs-more').hidden = true;
  }
  /** @type {Record<string, string>} */
  const params = {};
  if (mode === 'older') params.before = _logsEntries[_logsEntries.length - 1].cursor;
  if (mode === 'newer') params.after = _logsEntries[0].cursor;
  let body;
  try {
    body = await _logsRequest(_logsUrl(params));
  } catch (e) {
    if (gen !== _logsGen) return;
    if (mode === 'first') { _clearLogsList(); _logsFilter = filtro; }
    _setLogsStatus(e && e.message ? e.message : t('logs.readError'));
    _scheduleLogsTick(gen);
    return;
  }
  if (gen !== _logsGen) return;
  // A privacidade pode ligar com o pedido em voo: resposta do nível
  // confidencial não entra na tela, mesmo antes de o observador rodar.
  if (document.body.classList.contains('privacy-mode') && _logsFilterIsTudo(filtro)) {
    _reloadLogsAllowed();
    return;
  }
  if (!body.available) {
    _logsEl('sb-logs-bar').hidden = true;
    _clearLogsList();
    _logsFilter = filtro;
    _setLogsStatus(body.reasonKey ? window.Locale.t(body.reasonKey)
      : body.reason || t('logs.unavailable'));
    return;
  }
  if (mode === 'first') _logsFilter = filtro;
  _applyLogsPage(mode, body);
  _scheduleLogsTick(gen);
}

/** @param {'first'|'older'|'newer'} mode @param {any} body */
function _applyLogsPage(mode, body) {
  if (mode === 'newer' && body.hasMore) {
    // Chegou mais do que uma página: acrescentar deixaria um buraco na lista.
    _loadLogs('first');
    return;
  }
  if (mode === 'newer') _prependLogs(body.entries);
  else {
    _logsEntries = mode === 'first' ? body.entries : _logsEntries.concat(body.entries);
    _logsHasMore = body.hasMore;
    if (_logsEntries.length > LOGS_MAX_ENTRIES) {
      // Chegou ao teto paginando para trás: não há mais o que oferecer.
      _logsEntries = _logsEntries.slice(0, LOGS_MAX_ENTRIES);
      _logsHasMore = false;
    }
    _renderLogsList();
  }
  _setLogsStatus(_logsEntries.length ? '' : t('logs.empty'));
}

/**
 * Sem linha nova a lista não é redesenhada (perderia a seleção a cada tick).
 * Com linha nova, quem já rolou para dentro da lista continua vendo as mesmas
 * linhas: o scroller desce o que a lista cresceu acima delas.
 * @param {any[]} entries
 */
function _prependLogs(entries) {
  if (!entries.length) return;
  const list = _logsEl('sb-logs-list');
  const scroller = _logsEl('sb-scroll');
  const before = list.offsetHeight;
  // Rolado para dentro da lista: só então a leitura precisa de compensação.
  const inside = list.getBoundingClientRect().top < scroller.getBoundingClientRect().top;
  const anchor = inside ? _logsAnchor(list, scroller) : null;
  const firstDay = _logsEntries.length ? _logsEntries[0].day : '';
  _logsEntries = entries.concat(_logsEntries);
  if (_logsEntries.length > LOGS_MAX_ENTRIES) {
    // No teto o mais antigo sai e volta a existir "anteriores" no servidor.
    _logsEntries = _logsEntries.slice(0, LOGS_MAX_ENTRIES);
    _logsHasMore = true;
    _renderLogsList();
    // As linhas cortadas no fim anulam a altura das inseridas: medir a lista não serve.
    if (anchor && anchor.index + entries.length < list.querySelectorAll('.sb-logs-row').length) {
      const row = list.querySelectorAll('.sb-logs-row')[anchor.index + entries.length];
      scroller.scrollTop += row.getBoundingClientRect().top - anchor.top;
    }
    return;
  }
  _insertLogsOnTop(list, entries, firstDay);
  if (inside) scroller.scrollTop += list.offsetHeight - before;
}

/** Primeira linha visível da área rolada (inclusive a que começa na borda ou logo
 * abaixo de um cabeçalho de dia): posição e índice entre as linhas.
 * @param {any} list @param {any} scroller @returns {{index: number, top: number}|null} */
function _logsAnchor(list, scroller) {
  const limit = scroller.getBoundingClientRect().top;
  const rows = list.querySelectorAll('.sb-logs-row');
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].getBoundingClientRect();
    if (r.bottom > limit) return { index: i, top: r.top };
  }
  return null;
}

/** Só os nós novos entram no topo. O cabeçalho do dia da antiga 1ª entrada já
 * está na lista: as linhas novas desse dia vão logo depois dele.
 * @param {any} list @param {any[]} entries @param {string} firstDay dia da antiga 1ª entrada */
function _insertLogsOnTop(list, entries, firstDay) {
  const same = firstDay ? entries.filter(e => e.day === firstDay) : [];
  const newer = entries.slice(0, entries.length - same.length);
  if (same.length) list.firstElementChild.insertAdjacentHTML('afterend', same.map(_logRowHtml).join(''));
  if (newer.length) list.insertAdjacentHTML('afterbegin', _logsHtml(newer));
  _logsEl('sb-logs-card').hidden = false;
}

/** O próximo tick só nasce depois que a carga termina: nunca há duas no ar. @param {number} gen */
function _scheduleLogsTick(gen) {
  if (gen !== _logsGen || !_logsLive) return;
  _logsLiveTimer = setTimeout(_onLogsTick, LOGS_LIVE_MS);
}

/** Texto selecionado na lista: redesenhar agora desfaria a seleção. */
function _logsSelecting() {
  const sel = document.getSelection();
  return !!sel && !sel.isCollapsed && _logsEl('sb-logs-list').contains(sel.anchorNode);
}

// Aba escondida ou seleção em curso: o tick passa a vez sem chamar a API.
function _onLogsTick() {
  if (document.hidden || _logsSelecting()) {
    _logsLiveTimer = setTimeout(_onLogsTick, LOGS_LIVE_MS);
    return;
  }
  _onLogsRefresh();
}

function _syncLogsLive() {
  _logsEl('sb-logs-live').textContent = _logsLive
    ? t('logs.liveEvery', { seconds: LOGS_LIVE_MS / 1000 })
    : t('logs.paused');
  _logsEl('sb-logs-pause').textContent = _logsLive ? t('logs.pause') : t('logs.resume');
}

function _onLogsPause() {
  _logsLive = !_logsLive;
  _syncLogsLive();
  if (_logsLive) _onLogsRefresh();
  else clearTimeout(_logsLiveTimer);
}

function _onLogsRefresh() {
  // Sem lista não há cursor: a primeira página é o único pedido possível.
  _loadLogs(_logsEntries.length ? 'newer' : 'first');
}
function _onLogsOlder() {
  if (!_logsEntries.length) return;
  _loadLogs('older');
}
function _onLogsLevel() { _loadLogs('first'); }
function _onLogsSearch() {
  // Um tick no meio da digitação buscaria "as novas" com o filtro pela metade.
  clearTimeout(_logsLiveTimer);
  clearTimeout(_logsDebounce);
  _logsDebounce = setTimeout(() => _loadLogs('first'), LOGS_DEBOUNCE_MS);
}

/** Descarta a lista/cursores do nível confidencial e busca o permitido. */
function _reloadLogsAllowed() {
  const level = _logsEl('sb-logs-level');
  if (level.value === 'tudo') level.value = 'info';
  // A lista com dados confidenciais sai da tela JÁ; esperar a resposta
  // deixaria os valores visíveis durante a rede (e uma remontagem os
  // traria de volta do array guardado).
  _clearLogsList();
  _setLogsStatus('');
  _loadLogs('first');
}

// Os dados (prioridade 7) trazem valores sem "R$" que a máscara não reconhece:
// com o modo privacidade ligado a opção some das escolhas.
/** @returns {boolean} true quando já disparou a recarga do nível permitido. */
function _syncLogsPrivacy() {
  const on = document.body.classList.contains('privacy-mode');
  _logsEl('sb-logs-opt-tudo').disabled = on;
  if (!on) return false;
  const level = _logsEl('sb-logs-level');
  // Olha o filtro selecionado E o que gerou a lista na tela: trocar para Info
  // deixa as linhas de Tudo visíveis até a resposta, e elas também precisam sair.
  if (level.value !== 'tudo' && !_logsFilterIsTudo(_logsFilter)) return false;
  _reloadLogsAllowed();
  return true;
}

function _mountLogs() {
  if (_logsMounted) return;
  _logsMounted = true;
  _logsEl('sb-logs-sec').hidden = false;
  _logsEl('sb-logs-level').addEventListener('change', _onLogsLevel);
  _logsEl('sb-logs-q').addEventListener('input', _onLogsSearch);
  _logsEl('sb-logs-refresh').addEventListener('click', _onLogsRefresh);
  _logsEl('sb-logs-pause').addEventListener('click', _onLogsPause);
  _logsEl('sb-logs-older').addEventListener('click', _onLogsOlder);
  _syncLogsLive();
  _logsPrivacyObs = new MutationObserver(_syncLogsPrivacy);
  _logsPrivacyObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  // Se a privacidade já pediu a recarga, não dispara uma segunda busca.
  if (!_syncLogsPrivacy()) _loadLogs('first');
}

function _unmountLogs() {
  if (!_logsMounted) return;
  _logsMounted = false;
  _logsGen += 1;
  clearTimeout(_logsDebounce);
  clearTimeout(_logsLiveTimer);
  _logsPrivacyObs?.disconnect();
  _logsPrivacyObs = null;
  const sec = document.getElementById('sb-logs-sec');
  if (!sec) return;
  sec.hidden = true;
  _logsEl('sb-logs-level').removeEventListener('change', _onLogsLevel);
  _logsEl('sb-logs-q').removeEventListener('input', _onLogsSearch);
  _logsEl('sb-logs-refresh').removeEventListener('click', _onLogsRefresh);
  _logsEl('sb-logs-pause').removeEventListener('click', _onLogsPause);
  _logsEl('sb-logs-older').removeEventListener('click', _onLogsOlder);
}

// Os registros moram nos Detalhes técnicos: só montam (e só chamam a API) com
// essa vista aberta E a janela larga.
function _onLogsViewport() {
  if (_logsMq && _logsMq.matches && _view === 'adv') _mountLogs(); else _unmountLogs();
}

function _initLogs() {
  _logsMq = window.matchMedia(LOGS_DESKTOP_MQ);
  _logsMq.addEventListener('change', _onLogsViewport);
  _onLogsViewport();
}

function _teardownLogs() {
  _logsMq?.removeEventListener('change', _onLogsViewport);
  _logsMq = null;
  _unmountLogs();
  _logsEntries = [];
  _logsHasMore = false;
  _logsFilter = null;
  _logsLive = true;
}

// ── Lifecycle ─────────────────────────────────────────────────────────────────

function initSobre(_root) {
  _view = 'home';
  _lastDiagOk = null;
  _diagFailCount = 0;
  _clearDiagError();
  _renderEmailRows();

  // O bloco de notificações só existe em celular — assim ele nunca pisca no
  // desktop antes do JS decidir, e nem chega a bater na API.
  sbPushSec = _e('sb-push-sec');
  if (_isMobilePlatform()) {
    sbPushSec.hidden = false;
    sbPush        = _e('sb-push');
    sbPushDot     = _e('sb-push-dot');
    sbPushActions = _e('sb-push-actions');
    sbPushToggle  = /** @type {HTMLButtonElement} */ (_e('sb-push-toggle'));
    sbPushTest    = /** @type {HTMLButtonElement} */ (_e('sb-push-test'));
    sbPushHint    = _e('sb-push-hint');
    sbPushToggle.addEventListener('click', _onPushToggle);
    sbPushTest.addEventListener('click', _onPushTest);
    _refreshPush();
  }

  sbLogout    = _e('sb-logout');
  sbRevokeAll = _e('sb-revoke-all');
  sbLogout.addEventListener('click', _onLogout);
  sbRevokeAll.addEventListener('click', _onRevokeAll);

  _e('sb-more').addEventListener('click', _onMoreClick);
  _e('sb-menu').addEventListener('click', _onMenuClick);
  _e('sb-back').addEventListener('click', _onBack);
  _e('sb-state').addEventListener('click', _onChipClick);
  _e('sb-resend').addEventListener('click', _onResend);
  document.addEventListener('click', _onDocClick);
  document.addEventListener('keydown', _onKeydown);

  _initLogs();
  _setView('home');
  initPullToRefresh(_e('sb-scroll'), _refreshSobre, _refreshExtras);
  _wasHidden = document.hidden;
  document.addEventListener('visibilitychange', _onVisibilityChange);

  _pollGen += 1;
  if (document.hidden) return Promise.resolve();
  return pollSobre(_pollGen);
}

function teardownSobre() {
  _teardownLogs();
  _pollGen += 1;
  _mountGen += 1;
  _pushBusy = false;
  _lastDiagOk = null;
  _diagFailCount = 0;
  clearTimeout(_pollTimeout);
  document.removeEventListener('visibilitychange', _onVisibilityChange);
  document.removeEventListener('click', _onDocClick);
  document.removeEventListener('keydown', _onKeydown);
  _e('sb-more')?.removeEventListener('click', _onMoreClick);
  _e('sb-menu')?.removeEventListener('click', _onMenuClick);
  _e('sb-back')?.removeEventListener('click', _onBack);
  _e('sb-state')?.removeEventListener('click', _onChipClick);
  _e('sb-resend')?.removeEventListener('click', _onResend);
  sbPushToggle?.removeEventListener('click', _onPushToggle);
  sbPushTest?.removeEventListener('click', _onPushTest);
  sbLogout?.removeEventListener('click', _onLogout);
  sbRevokeAll?.removeEventListener('click', _onRevokeAll);
  sbLogout = sbRevokeAll = null;
  sbPushSec = sbPush = sbPushDot = sbPushActions = sbPushHint = null;
  sbPushToggle = sbPushTest = null;
}

})();
