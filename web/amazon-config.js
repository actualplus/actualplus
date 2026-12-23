/* Sessão da Amazon por instalação; o cookie fica só no campo e em memória até salvar, e nunca volta do servidor. */
(function () {
  'use strict';
  const M = window.AmazonConfigModel;
  const PREFIX = '/api/integrations/amazon';
  const t = key => Locale.t('config:amazon.' + key);
  let root = null, state = { connected: false, state: 'none' }, draft = '', storageError = false;
  let busy = false, generation = 0, controller = null;

  function input() { return root?.querySelector('#amz-cookie'); }
  function capture() { if (input()) draft = input().value; }
  function dirty() { capture(); return draft.length > 0; }
  function feedback(message) { if (root) root.querySelector('#amz-feedback').textContent = message; }
  function controls() {
    if (!root) return;
    const changed = dirty();
    input().placeholder = state.connected ? t('cookieSaved') : '';
    for (const element of root.querySelectorAll('input, button')) element.disabled = busy;
    for (const action of ['save', 'discard']) root.querySelector(`[data-amz="${action}"]`).disabled = busy || !changed;
    root.querySelector('[data-amz="query"]').disabled = busy || changed || !state.connected;
    root.querySelector('[data-amz="disconnect"]').disabled = busy || (state.state === 'none' && !storageError);
    const key = busy ? 'busy' : changed ? 'dirty' : state.connected ? 'connected' : state.state === 'invalid' ? 'invalid' : 'none';
    root.querySelector('#amz-status').textContent = t('status.' + key);
    root.querySelector('#amz-sync').textContent = state.connected ? [M.syncNoticeText(state.lastSync), M.renewedNoticeText(state.renewedAt)].filter(Boolean).join(' ') : '';
  }
  function draw() {
    if (!root) return;
    root.innerHTML = M.cardHtml();
    input().value = draft;
    controls();
  }
  /** Sessão vencida (401 → /login), cancelamento e resposta obsoleta: web/lib/http.js. */
  function request(suffix, method = 'GET', body) {
    const gen = generation;
    return apiJson(PREFIX + suffix, { method, body, signal: controller?.signal, isCurrent: () => gen === generation, requireOk: true });
  }
  async function refreshStatus() {
    try { state = await request('/status'); storageError = false; }
    catch (error) { if (error.name === 'AbortError') throw error; storageError = error.message === 'AMAZON_STORAGE_ERROR'; throw error; }
  }
  async function load() {
    const gen = generation;
    busy = true;
    controls();
    try { await refreshStatus(); if (gen === generation && root) draw(); }
    catch (error) { if (gen === generation && root && error.name !== 'AbortError') feedback(M.errorMessage(error.message)); }
    finally { if (gen === generation) { busy = false; controls(); } }
  }
  async function run(action) {
    if (action === 'save') {
      capture();
      await request('/session', 'PUT', { cookie: draft, userAgent: navigator.userAgent });
      draft = '';
      await refreshStatus();
      draw();
      feedback(t('saved'));
    } else if (action === 'discard') { draft = ''; draw(); }
    else if (action === 'query') {
      const result = await request('/query', 'POST');
      root.querySelector('#amz-results').innerHTML = M.resultsHtml(result);
      await refreshStatus();
    } else if (action === 'disconnect' && await confirmDialog({ title: t('disconnect'), body: t('disconnectConfirm'),
      confirmLabel: t('disconnect'), cancelLabel: Locale.t('actions.cancel'), danger: true })) {
      await request('/disconnect', 'POST');
      state = { connected: false, state: 'none' };
      storageError = false;
      draft = '';
      draw();
    }
  }
  async function onClick(event) {
    const button = event.target.closest('[data-amz]');
    if (!button || !root?.contains(button)) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const gen = generation;
    busy = true;
    controls();
    feedback('');
    try { await run(button.dataset.amz); }
    catch (error) {
      if (gen === generation && root && error.name !== 'AbortError') {
        feedback(M.errorMessage(error.message));
        await refreshStatus().catch(() => {});
      }
    } finally { if (gen === generation) { busy = false; controls(); } }
  }
  function onInput(event) { event.stopPropagation(); capture(); controls(); }
  function unmount() {
    capture();
    generation++;
    controller?.abort();
    root?.removeEventListener('input', onInput);
    root?.removeEventListener('click', onClick);
    root = null;
    busy = false;
  }
  function mount(element) {
    unmount();
    root = element;
    controller = new AbortController();
    draw();
    root.addEventListener('input', onInput);
    root.addEventListener('click', onClick);
    void load();
  }
  function reset() { unmount(); draft = ''; state = { connected: false, state: 'none' }; storageError = false; }
  window.AmazonConfig = { mount, unmount, reset, dirty };
})();
