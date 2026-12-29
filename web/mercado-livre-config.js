/* Configuração por instalação; rascunho só em memória e Secret nunca retornado pelo servidor. */
(function () {
  'use strict';
  const M = window.MercadoLivreConfigModel;
  const PREFIX = '/api/integrations/mercado-livre';
  const t = key => Locale.t('config:meli.' + key);
  let root = null, settings = {}, connected = false, draft = null;
  let unlocked = null; // null: decidido pela URL salva e pela sugerida
  let busy = false, generation = 0, controller = null, canNavigate = () => true;
  let loaded = false, failed = false;
  /** @type {(summary: object) => void} */
  let onState = () => {};

  function input(id) { return root?.querySelector('#' + id); }
  function capture(force = false) {
    if (!force && !draft) return;
    if (!root || !input('meli-id')) return;
    draft = { clientId: input('meli-id').value, clientSecret: input('meli-secret').value, redirectUri: input('meli-callback').value };
  }
  function dirty() {
    capture();
    return Boolean(draft && (draft.clientId !== (settings.clientId || '') || draft.clientSecret
      || draft.redirectUri !== (settings.redirectUri || suggested())));
  }
  function defaultCallback() { return location.origin + '/api/integrations/mercado-livre/callback'; }
  function suggested() { return settings.suggestedRedirectUri || defaultCallback(); }
  function withSuggestion(result) {
    return { ...result, suggestedRedirectUri: result.suggestedRedirectUri ?? settings.suggestedRedirectUri };
  }
  function status(message) {
    if (root) root.querySelector('#meli-status').textContent = message;
  }
  function feedback(message) {
    if (root) root.querySelector('#meli-feedback').textContent = message;
  }
  /** Estado da linha do cartão: o que o servidor informou, ou que ainda não se sabe. */
  function summary() {
    if (failed) return { state: 'warn', key: 'failed', configured: null };
    if (!loaded) return { state: 'wait', key: 'loading', configured: null };
    if (connected) return { state: 'ok', key: 'connected', configured: true };
    return settings.configured ? { state: 'warn', key: 'pending', configured: true }
      : { state: 'off', key: 'notConfigured', configured: false };
  }
  /** O servidor respondeu com o estado: a falha de consulta anterior deixa de valer. */
  function confirmed(value) {
    connected = Boolean(value.connected);
    loaded = true;
    failed = false;
  }
  function controls() {
    if (!root) return;
    const changed = dirty();
    for (const element of root.querySelectorAll('input, button')) element.disabled = busy;
    for (const action of ['save', 'discard']) root.querySelector(`[data-meli="${action}"]`).disabled = busy || !changed;
    for (const action of ['connect', 'probe', 'disconnect']) {
      const button = root.querySelector(`[data-meli="${action}"]`);
      button.disabled = busy || changed || !settings.configured || (action !== 'connect' && !connected);
    }
    status(busy ? t('busy') : changed ? t('dirty') : connected ? t('connected')
      : settings.configured ? t('configured') : t('notConfigured'));
    onState(summary());
  }
  function draw() {
    if (!root) return;
    root.innerHTML = M.cardHtml({ ...settings, suggestedRedirectUri: suggested() },
      { unlocked: unlocked ?? undefined, value: draft?.redirectUri });
    input('meli-id').value = draft?.clientId ?? settings.clientId ?? '';
    input('meli-secret').value = draft?.clientSecret || '';
    controls();
  }
  /** Sessão vencida (401 → /login), cancelamento e resposta obsoleta: web/lib/http.js. */
  function request(suffix, method = 'GET', body) {
    const gen = generation;
    return apiJson(PREFIX + suffix, { method, body, signal: controller?.signal, isCurrent: () => gen === generation, requireOk: true });
  }
  /** Volta do login: mostra o resultado e tira o parâmetro da URL. Sucesso só se o servidor confirmar. */
  function showReturn() {
    const url = new URL(location.href);
    const errorCode = url.searchParams.get('meli_error');
    if (!errorCode && !url.searchParams.has('meli')) return;
    const message = errorCode ? M.errorMessage(errorCode) : connected ? t('returnConnected') : '';
    url.searchParams.delete('meli_error');
    url.searchParams.delete('meli');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    if (!message) return;
    feedback(message);
    const target = root.querySelector('#meli-feedback');
    requestAnimationFrame(() => target.scrollIntoView({ block: 'center' }));
  }
  async function load() {
    const gen = generation;
    busy = true;
    failed = false;
    controls();
    try {
      const value = await request('/settings');
      const state = await request('/status');
      if (gen !== generation || !root) return;
      settings = value;
      confirmed(state);
      draw();
      showReturn();
    } catch (error) {
      if (gen === generation && root) { failed = true; feedback(M.errorMessage(error.message)); }
    } finally {
      if (gen === generation) { busy = false; controls(); }
    }
  }
  async function save() {
    capture(true);
    const result = await request('/settings', 'PUT', draft);
    settings = withSuggestion(result);
    draft = null;
    unlocked = null;
    confirmed(await request('/status'));
    draw();
    feedback(t('saved'));
  }
  async function copyCallback() {
    try { await navigator.clipboard.writeText(input('meli-callback').value); }
    catch { feedback(t('copyFailed')); return; }
    feedback(t('copied'));
  }
  async function detail(button) {
    const id = button.dataset.order;
    const result = await request('/order', 'POST', { id });
    const target = root?.querySelector(`[data-detail="${id}"]`);
    if (target) target.innerHTML = M.detailHtml(result);
  }
  async function run(action, button) {
    if (action === 'save') await save();
    else if (action === 'discard') { draft = null; unlocked = null; draw(); }
    else if (action === 'unlock') { capture(true); unlocked = true; draw(); }
    else if (action === 'use-suggested') { capture(true); draft.redirectUri = suggested(); unlocked = false; draw(); }
    else if (action === 'copy') await copyCallback()
    else if (action === 'connect') {
      if (!(await canNavigate())) return;
      const value = await request('/authorize', 'POST');
      const url = new URL(value.authorizationUrl);
      if (url.origin !== 'https://auth.mercadolivre.com.br') throw new Error('unknown');
      location.assign(url.href);
    } else if (action === 'probe') {
      const result = await request('/probe', 'POST');
      if (root) root.querySelector('#meli-results').innerHTML = M.ordersHtml(result);
    } else if (action === 'detail') await detail(button);
    else if (action === 'disconnect' && await confirmDialog({ title: t('disconnect'), body: t('disconnectConfirm'),
      confirmLabel: t('disconnect'), cancelLabel: Locale.t('actions.cancel'), danger: true })) {
      confirmed(await request('/disconnect', 'POST'));
      draw();
    } else if (action === 'reset' && await confirmDialog({ title: t('reset'), body: t('resetConfirm'),
      confirmLabel: t('reset'), cancelLabel: Locale.t('actions.cancel'), danger: true })) {
      settings = withSuggestion(await request('/reset', 'POST', { confirm: true }));
      draft = null;
      unlocked = null;
      confirmed({ connected: false });
      draw();
    }
  }
  function onInput(event) { event.stopPropagation(); capture(true); controls(); }
  async function onClick(event) {
    const button = event.target.closest('[data-meli]');
    if (!button || !root?.contains(button)) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const gen = generation;
    busy = true;
    controls();
    feedback('');
    try { await run(button.dataset.meli, button); }
    catch (error) { if (gen === generation && root && error.name !== 'AbortError') feedback(M.errorMessage(error.message)); }
    finally { if (gen === generation) { busy = false; controls(); } }
  }
  function unmount() {
    capture();
    generation++;
    controller?.abort();
    root?.removeEventListener('input', onInput);
    root?.removeEventListener('click', onClick);
    root = null;
    busy = false;
  }
  function mount(element, options = {}) {
    unmount();
    root = element;
    controller = new AbortController();
    canNavigate = options.canNavigate || (() => true);
    onState = options.onState || (() => {});
    draw();
    root.addEventListener('input', onInput);
    root.addEventListener('click', onClick);
    void load();
  }
  function reset() { unmount(); draft = null; unlocked = null; settings = {}; connected = false; loaded = false; failed = false; }
  const api = { mount, unmount, reset, capture, dirty };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.MercadoLivreConfig = api;
})();
