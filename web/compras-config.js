/* Cartão "detalhes das compras" em Conexões: uma linha por serviço, com o painel próprio recolhido.
   O elemento sobrevive aos redesenhos da aba, para não perder rascunho, consulta nem pedido em voo. */
(function () {
  'use strict';
  const t = (key, values) => Locale.t('config:' + key, values);
  const SERVICES = [
    { id: 'meli', name: () => 'Mercado Livre', panel: () => window.MercadoLivreConfig },
    { id: 'amazon', name: () => t('compras.amazon'), panel: () => window.AmazonConfig },
  ];
  const open = new Set();
  const states = new Map();
  let node = null;

  const services = () => SERVICES.filter(service => service.panel());
  const find = selector => node.querySelector(selector);

  function rowHtml(service) {
    return `<div class="cfg-compra"><div class="cfg-conn-bar">
      <p class="cfg-conn-status"><span class="cfg-conn-name">${esc(service.name())}</span>
        <span class="cfg-conn-state" data-compra-estado="${service.id}" role="status"></span></p>
      <button type="button" class="btn btn--ghost cfg-conn-edit" data-compra="${service.id}"
        aria-controls="cfg-compra-${service.id}"></button></div>
      <div class="cfg-compra-painel" id="cfg-compra-${service.id}"></div></div>`;
  }

  /** Estado desconhecido (consultando ou falhou) não vira "não configurado": o botão segue "Editar". */
  function paintButton(id) {
    const aberto = open.has(id);
    const button = find(`[data-compra="${id}"]`);
    const label = aberto ? 'close' : states.get(id)?.configured === false ? 'configure' : 'edit';
    button.textContent = t('actions.' + label);
    button.setAttribute('aria-expanded', String(aberto));
    find(`#cfg-compra-${id}`).hidden = !aberto;
  }

  function paint(id, summary) {
    states.set(id, summary);
    const target = find(`[data-compra-estado="${id}"]`);
    const html = `<span class="sdot sdot--${summary.state}" aria-hidden="true"></span>
      <span class="trunc">${esc(t('compras.state.' + summary.key))}</span>`;
    if (target.innerHTML !== html) target.innerHTML = html;
    paintButton(id);
  }

  function onClick(event) {
    const button = event.target.closest('[data-compra]');
    if (!button) return;
    const id = button.dataset.compra;
    if (!open.delete(id)) open.add(id);
    paintButton(id);
    button.focus();
    if (open.has(id)) find(`#cfg-compra-${id} input:not([disabled]):not([readonly])`)?.focus();
  }

  function build(options) {
    node = document.createElement('section');
    node.className = 'card cfg-q cfg-conn';
    node.dataset.q = 'compras';
    node.innerHTML = `<div class="cfg-q-hd"><h2 class="cfg-q-title rpt-title">${esc(t('compras.question'))}</h2>
      ${infoIcon(t('compras.about'), t('field.about', { label: t('compras.label') }))}</div>
      ${services().map(rowHtml).join('')}`;
    node.addEventListener('click', onClick);
    for (const service of services()) {
      paintButton(service.id);
      service.panel().mount(find(`#cfg-compra-${service.id}`),
        { ...options, onState: summary => paint(service.id, summary) });
    }
  }

  /** O mesmo elemento a cada chamada, até `release`. */
  function element(options) {
    if (!node) build(options);
    return node;
  }
  function expand(id) {
    open.add(id);
    if (node) paintButton(id);
  }
  function release() {
    for (const service of services()) service.panel().unmount();
    node = null;
  }
  function reset() {
    release();
    for (const service of services()) service.panel().reset();
    open.clear();
    states.clear();
  }
  const dirty = () => services().some(service => service.panel().dirty());

  const api = { element, expand, release, reset, dirty };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.ComprasConfig = api;
})();
