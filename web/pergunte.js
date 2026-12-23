// @ts-check
'use strict';
(function () {
  if (!document.querySelector('.db-body #page-content')) return;
  const model = /** @type {any} */ (window).PergunteModel;
  const { t, escape } = model;
  /** Ponteiro do aparelho, na mesma regra que `placeLauncher` usa para decidir a tela de toque. */
  const pointerEnv = () => ({
    coarse: window.matchMedia('(any-pointer: coarse)').matches,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });
  /** @type {any} */ let monthly = null;
  let pending = false;
  let statusPending = false;
  let statusReady = false;
  const MAX_HISTORY = 6;
  /** @type {{question: string, plan: any, summary: any}[]} */ let history = [];
  /** Conversa guardada na memória do servidor (laço de ferramentas); some ao limpar ou recarregar. */
  let conversationId = '';
  const launcher = document.createElement('button');
  launcher.id = 'pergunte-open';
  launcher.type = 'button';
  launcher.setAttribute('aria-label', t('title'));
  launcher.title = t('title');
  launcher.setAttribute('aria-haspopup', 'dialog');
  launcher.setAttribute('aria-controls', 'pergunte-panel');
  const ICON_PATH = '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>';
  const dialog = document.createElement('dialog');
  dialog.id = 'pergunte-panel';
  dialog.className = 'side-panel pergunte-panel';
  dialog.setAttribute('aria-labelledby', 'pergunte-title');
  dialog.innerHTML = panelHtml();
  document.body.append(dialog);
  placeLauncher();
  liftAboveActionBar();
  quietWhileScrolling();
  const messages = dialog.querySelector('.pergunte-messages');
  const question = /** @type {HTMLTextAreaElement} */ (dialog.querySelector('#pergunte-question'));
  const consent = /** @type {HTMLInputElement} */ (dialog.querySelector('#pergunte-consent'));
  const disclosure = /** @type {HTMLElement} */ (dialog.querySelector('[data-disclosure]'));
  const consentBox = /** @type {HTMLElement} */ (dialog.querySelector('.pergunte-consent'));
  const consentSummary = /** @type {HTMLButtonElement} */ (dialog.querySelector('[data-consent-summary]'));
  /** Versão do aviso aceita nesta página; o consentimento só dura enquanto a página estiver aberta. */
  let acceptedVersion = null;
  const send = /** @type {HTMLButtonElement} */ (dialog.querySelector('[type=submit]'));
  const state = dialog.querySelector('[data-state]');
  const quota = dialog.querySelector('[data-quota]');
  const empty = /** @type {HTMLElement} */ (dialog.querySelector('[data-empty]'));
  const clear = /** @type {HTMLButtonElement} */ (dialog.querySelector('[data-clear]'));
  launcher.addEventListener('click', open);
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  // `preventScroll` mantém o documento no lugar: no iPhone, o foco "normal"
  // rolaria até o botão e a topbar podia ficar fora da tela.
  const binding = bindDialog(dialog, { opener: launcher, closeOnBackdrop: true, preventScroll: true });
  dialog.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('a')) dialog.close();
  });
  dialog.querySelector('form').addEventListener('submit', submit);
  question.addEventListener('input', updateControls);
  consent.addEventListener('change', onConsentChange);
  consentSummary.addEventListener('click', () => { showConsent(true); consent.focus(); });
  question.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!send.disabled) dialog.querySelector('form').requestSubmit(); }
  });
  dialog.querySelectorAll('[data-suggestion]').forEach(button => button.addEventListener('click', () => {
    question.value = button.textContent; question.focus(); updateControls();
  }));
  messages.addEventListener('click', event => {
    const option = event.target instanceof Element ? event.target.closest('[data-option]') : null;
    if (!option || pending) return;
    question.value = /** @type {HTMLElement} */ (option).dataset.question || '';
    updateControls();
    if (send.disabled) question.focus(); else dialog.querySelector('form').requestSubmit();
  });
  clear.addEventListener('click', () => {
    if (pending) return;
    history = [];
    conversationId = '';
    messages.querySelectorAll('[data-message]').forEach(node => node.remove());
    empty.hidden = false;
    state.textContent = t('cleared');
    question.focus();
  });

  /**
   * Em tela de toque (mesma regra do app: `any-pointer: coarse`; o iPadOS 13+ se anuncia como MacIntel e
   * `maxTouchPoints` o separa de um Mac) o Pergunte vira ícone da topbar, ao lado do sino, e não cobre o conteúdo.
   * Com mouse continua o botão flutuante. Reavalia quando o tipo de ponteiro muda.
   */
  function placeLauncher() {
    const query = window.matchMedia('(any-pointer: coarse)');
    const apply = () => {
      const touch = model.isTouchPointer(pointerEnv());
      const bell = touch ? document.getElementById('alerts-anchor') : null;
      if (bell?.parentElement) {
        launcher.className = 'btn tb-icon-btn pergunte-tb';
        launcher.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${ICON_PATH}</svg>`;
        bell.after(launcher);
      } else {
        launcher.className = 'pergunte-fab';
        launcher.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${ICON_PATH}</svg>`;
        document.body.append(launcher);
      }
    };
    apply();
    query.addEventListener('change', apply);
  }

  /** Mantém o botão acima da barra de ação fixa (ex.: Salvar da Configuração) enquanto ela estiver visível. */
  function liftAboveActionBar() {
    const root = document.documentElement;
    const resize = new ResizeObserver(update);
    /** @type {Element | null} */ let watched = null;
    function update() {
      const bar = document.querySelector('.cfg-actions:not([hidden])');
      if (bar !== watched) {
        if (watched) resize.unobserve(watched);
        if (bar) resize.observe(bar);
        watched = bar;
      }
      root.style.setProperty('--pergunte-lift', bar ? `${Math.ceil(bar.getBoundingClientRect().height) + 16}px` : '0px');
    }
    new MutationObserver(update).observe(document.querySelector('#page-content') ?? document.body,
      { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    update();
  }

  /**
   * Recolhe o botão (menor e translúcido) enquanto a página rola para baixo, para não cobrir a coluna de valores,
   * e o devolve ao rolar para cima ou ao parar. Não muda o layout nem reserva margem nas telas.
   */
  function quietWhileScrolling() {
    const SETTLE_MS = 700;
    const lastTop = new WeakMap();
    /** @type {ReturnType<typeof setTimeout> | undefined} */ let timer;
    document.addEventListener('scroll', event => {
      const target = event.target instanceof Element ? event.target : document.scrollingElement;
      if (!target || dialog.open || target.closest('dialog')) return;
      const top = target.scrollTop;
      const delta = top - (lastTop.get(target) ?? 0);
      lastTop.set(target, top);
      if (delta > 0) launcher.dataset.quiet = '';
      else if (delta < 0) delete launcher.dataset.quiet;
      clearTimeout(timer);
      timer = setTimeout(() => { delete launcher.dataset.quiet; }, SETTLE_MS);
    }, { capture: true, passive: true });
  }

  function panelHtml() {
    const suggestions = [0, 1, 2, 3, 4].map(index => `<button type="button" data-suggestion>${escape(t('suggestions.' + index))}</button>`).join('');
    return `<div class="side-panel-body"><div class="side-panel-grab" aria-hidden="true"></div>
      <header class="side-panel-header"><h2 id="pergunte-title">${escape(t('title'))}</h2><span data-context class="pergunte-context"></span><button type="button" class="side-panel-close" data-close aria-label="${escape(t('close'))}">×</button></header>
      <div class="pergunte-messages" role="log" aria-live="polite" aria-relevant="additions" aria-label="${escape(t('title'))}">
        <div data-empty><h3>${escape(t('heading'))}</h3><p>${escape(t('intro'))}</p><div class="pergunte-suggestions">${suggestions}</div></div>
      </div><form class="pergunte-input">
        <button type="button" class="pergunte-consent-summary" data-consent-summary aria-expanded="false" hidden>${escape(t('consentAccepted'))} · <span>${escape(t('consentDetails'))}</span></button>
        <div class="pergunte-disclosure" data-disclosure></div>
        <label class="pergunte-consent"><input type="checkbox" id="pergunte-consent">${escape(t('consent'))}</label>
        <div class="pergunte-box"><textarea id="pergunte-question" maxlength="1000" rows="1" aria-label="${escape(t('placeholder'))}" placeholder="${escape(t('placeholder'))}"></textarea><button type="submit" disabled aria-label="${escape(t('send'))}">↑</button></div>
        <p class="pergunte-state" data-state role="status"></p>
        <footer><span data-quota></span></footer>
        <button class="pergunte-clear" type="button" data-clear>${escape(t('clear'))}</button>
      </form></div>`;
  }

  function context() {
    const raw = new URLSearchParams(location.search).get('month');
    const selected = /** @type {HTMLElement|null} */ (document.querySelector('#page-content [data-view-month]'));
    const month = /^\d{4}-\d{2}$/.test(raw || '') ? raw
      : selected?.dataset.viewMonth || window.Fmt.todayISO().slice(0, 7);
    const page = location.pathname.slice(1) || 'dashboard';
    return { page, month };
  }

  async function open() {
    const ctx = context();
    const pageName = window.Locale.tSafe('navigation:pages.' + ctx.page);
    dialog.querySelector('[data-context]').textContent = t('context', { page: pageName, month: model.monthName(ctx.month) });
    binding.show();
    // Em tela de toque o teclado abre quando o dedo toca o campo: o foco
    // automático aqui deslocaria o documento e levaria a topbar junto.
    if (model.shouldAutoFocusField(pointerEnv())) question.focus();
    await refreshStatus();
  }

  async function refreshStatus() {
    if (statusPending) return;
    statusPending = true;
    statusReady = false;
    updateControls();
    try {
      const data = await request('/api/pergunte/status');
      monthly = data;
      statusReady = true;
      if (consent.checked && acceptedVersion !== data.consentVersion) { consent.checked = false; showConsent(true); }
      quota.textContent = t('monthly', { count: data.questions, limit: data.limit });
      disclosure.innerHTML = disclosureHtml(data.provider);
      if (!pending) state.textContent = data.demo ? t('demoUnavailable') : (data.configured ? '' : t('noProvider'));
    } catch (error) { state.textContent = errorText(error); }
    finally { statusPending = false; updateControls(); }
  }

  /** Aviso de envio em itens curtos: o que vai, para quem, por quanto tempo e o que fica aqui. */
  function disclosureHtml(provider) {
    const items = ['sent', 'query', 'kept', 'local'].map(key => `<li>${escape(t('disclosure.' + key, { provider }))}</li>`).join('');
    return `<p>${escape(t('disclosure.lead'))}</p><ul>${items}</ul>`;
  }

  /** Mostra a divulgação com a caixa, ou só a linha compacta quando o envio já foi autorizado. */
  function showConsent(expanded) {
    const compact = consent.checked && !expanded;
    disclosure.hidden = compact;
    consentBox.hidden = compact;
    consentSummary.hidden = !compact;
    consentSummary.setAttribute('aria-expanded', String(!compact));
  }

  function onConsentChange() {
    acceptedVersion = consent.checked ? monthly?.consentVersion ?? null : null;
    showConsent(false);
    // O teclado só abre no toque do campo; no iPhone o foco automático dentro
    // do gesto rolava o documento e escondia a topbar.
    if (consent.checked && model.shouldAutoFocusField(pointerEnv())) question.focus();
    updateControls();
  }

  function updateControls() {
    const blocked = pending || statusPending || !statusReady || monthly?.demo || !monthly?.configured || monthly.questions >= monthly.limit;
    send.disabled = blocked || !consent.checked || !question.value.trim();
    question.disabled = pending;
    clear.disabled = pending;
    dialog.querySelectorAll('[data-suggestion], [data-option]').forEach(button => { /** @type {HTMLButtonElement} */ (button).disabled = pending; });
    if (statusPending && !pending) state.textContent = t('statusLoading');
    if (statusReady && monthly.questions >= monthly.limit && !pending) state.textContent = t('error.monthly_limit', { limit: monthly.limit });
    const configLink = dialog.querySelector('[data-configure]');
    if (statusReady && !monthly.demo && !monthly.configured && !configLink) {
      const link = document.createElement('a'); link.href = '/configuracao'; link.dataset.configure = ''; link.textContent = t('configure');
      state.append(' ', link);
    }
  }

  async function request(url, /** @type {any} */ body = null) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000) // maior que QUESTION_BUDGET_MS (daemon/pergunte-service.js);
    try {
      const response = await apiFetch(url, { cache: 'no-store', signal: ctrl.signal,
        ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      if (!response) throw new Error('unauthorized');
      const data = await response.json();
      if (!response.ok || data.ok !== true) throw new Error(data.error || 'unavailable');
      return data;
    } finally { clearTimeout(timer); }
  }

  function errorText(error) {
    const code = error.name === 'AbortError' ? 'timeout' : error.message;
    const known = ['invalid_request', 'consent_required', 'invalid_plan', 'invalid_range', 'invalid_category', 'not_configured',
      'invalid_filter', 'monthly_limit', 'provider_failed', 'unavailable', 'unauthorized', 'usage_unavailable', 'catalog_unavailable', 'timeout'];
    return t('error.' + (known.includes(code) ? code : 'unavailable'), { limit: monthly?.limit });
  }

  async function submit(event) {
    event.preventDefault();
    if (send.disabled) return;
    let failed = false;
    const text = question.value.trim();
    pending = true; updateControls();
    empty.hidden = true;
    addMessage(text, false);
    state.textContent = t('loading');
    messages.setAttribute('aria-busy', 'true');
    try {
      const data = await request('/api/pergunte', { question: text, consent: consent.checked,
        consentVersion: monthly?.consentVersion, ...context(), history: history.slice(-MAX_HISTORY),
        ...(conversationId ? { conversationId } : {}) });
      if (data.mode === 'tools') conversationId = data.conversationId || '';
      // Só consultas executadas viram contexto: o servidor devolve o plano validado e o resumo do resultado.
      if (data.plan && data.summary) history = [...history, { question: text, plan: data.plan, summary: data.summary }].slice(-MAX_HISTORY);
      addMessage(model.answerHtml(data), true);
      monthly = data.monthly;
      quota.textContent = t('monthly', { count: monthly.questions, limit: monthly.limit });
      question.value = '';
      state.textContent = '';
    } catch (error) { failed = true; state.textContent = errorText(error); }
    finally {
      const errorMessage = state.textContent;
      pending = false; messages.removeAttribute('aria-busy'); updateControls();
      question.focus();
      await refreshStatus();
      if (failed) state.textContent = errorMessage;
    }
  }

  function addMessage(content, answer) {
    const node = document.createElement('div');
    node.dataset.message = '';
    node.className = answer ? 'pergunte-answer' : 'pergunte-user';
    if (answer) { node.dataset.answer = ''; node.innerHTML = content; }
    else node.textContent = content;
    messages.appendChild(node);
    while (messages.querySelectorAll('[data-message]').length > 40) messages.querySelector('[data-message]').remove();
    messages.scrollTop = messages.scrollHeight;
  }
}());
