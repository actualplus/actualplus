/* mais.js — página Mais: navegação das áreas que não têm aba própria na
 * barra inferior (avaliação mobile de 03/10/2026). Conteúdo estático; o único
 * estado vivo é o sino de alertas do shell. */
(function () {
'use strict';
// @ts-check

window.Pages = window.Pages || {};

/** @param {HTMLElement} _root */
function initMais(_root) {
  // Puxar para atualizar relê os alertas, a única fonte viva desta página.
  const refresh = () => {
    const alertas = /** @type {any} */ (window).Alertas;
    return alertas && typeof alertas.load === 'function' ? alertas.load() : Promise.resolve();
  };
  initPullToRefresh(document.getElementById('mais-scroll'), refresh);
}

window.Pages['mais'] = {
  init: initMais,
  teardown: function () {},
};
})();
