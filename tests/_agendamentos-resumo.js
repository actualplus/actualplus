'use strict';

/** No celular o resumo de custo começa recolhido: abre para alcançar pilares e meses.
 * No computador o botão não aparece e nada é feito.
 * @param {import('playwright').Page} page */
async function abrirResumo(page) {
  const toggle = page.locator('.ag-cost-toggle[aria-expanded="false"]');
  if (await toggle.isVisible()) await toggle.click();
}

module.exports = { abrirResumo };
