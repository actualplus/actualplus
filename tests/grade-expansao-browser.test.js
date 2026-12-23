'use strict';
// @ts-check
require('./_setup');

/**
 * GRADE · semântica de botão nos controles de expansão.
 *
 * A célula de rótulo é o `rowheader` (filha direta da `.grade-row`, sem o
 * invólucro `display:contents` que quebrava a marca dos pilares), e o controle
 * de abrir/fechar é um `<button>` dentro dela. Trocar o `role="button"` do
 * controle por `rowheader` sumia com ele da navegação por botões do leitor de
 * tela; `tabindex` e `aria-expanded` na célula, sozinhos, não criam um botão.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

const PAGINAS = [
  ['Relatórios', '/relatorios', '#rel-content', '#rel-grade'],
  ['Projeção', '/forecast', '#fc-content', '#fc-grade'],
];

for (const [nome, rota, pronto, grade] of PAGINAS) {
  test(`GRADE ${nome}: cada expansão de grupo é um botão com aria-expanded dentro da célula rowheader`, async t => {
    const server = createFakeServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections?.(); server.close(); });

    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}${rota}`,
      { waitUntil: 'load', timeout: 15000 });
    await page.locator(pronto).waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForTimeout(1200);

    const celulas = page.locator(`${grade} .grade-lbl--toggle, ${grade} .grade-lbl--gtoggle`);
    const total = await celulas.count();
    assert.ok(total > 0, `${nome}: a grade precisa de grupos para expandir`);

    for (let i = 0; i < total; i++) {
      const celula = celulas.nth(i);
      assert.equal(await celula.getAttribute('role'), 'rowheader',
        `${nome}: a célula de rótulo mantém o papel de rowheader`);
      assert.equal(await celula.evaluate(el => el.parentElement?.classList.contains('grade-row')), true,
        `${nome}: o rowheader é filho direto da linha`);

      const botao = celula.getByRole('button', { includeHidden: true });
      assert.equal(await botao.count(), 1,
        `${nome}: a célula expõe exatamente um botão de expansão`);
      assert.notEqual(await botao.getAttribute('aria-expanded'), null,
        `${nome}: o botão carrega aria-expanded`);
      assert.equal(await botao.getAttribute('aria-expanded'), await celula.getAttribute('aria-expanded'),
        `${nome}: o botão espelha o estado da célula`);
      assert.equal(await celula.evaluate(el => el.firstElementChild?.matches('button[aria-expanded]')), true,
        `${nome}: o botão fica dentro da célula, não no lugar dela`);
    }

    // Um bucket fechado qualquer: clicar, Enter e Espaço precisam abrir/fechar
    // o grupo e sincronizar o aria-expanded do botão. Só os buckets de topo
    // contam: o head de um subgrupo dentro de um bucket fechado está oculto.
    const fechados = page.locator(`${grade} .grade > .grade-grp:not(.open)`);
    if (!(await fechados.count())) {
      await page.locator(`${grade} .grade > .grade-grp.open > .grade-row > .grade-lbl--toggle`).first().click();
    }
    const grupoFechado = page.locator(`${grade} .grade > .grade-grp:not(.open)`).first();
    const chave = await grupoFechado.getAttribute('data-grp');
    const grupo = page.locator(`${grade} .grade > .grade-grp[data-grp="${chave}"]`);
    const celula = grupo.locator(':scope > .grade-row > .grade-lbl--toggle');
    const botao = celula.getByRole('button');
    const estado = async () => ({
      aberto: await grupo.evaluate(el => el.classList.contains('open')),
      celula: await celula.getAttribute('aria-expanded'),
      botao: await botao.getAttribute('aria-expanded'),
    });

    assert.deepEqual(await estado(), { aberto: false, celula: 'false', botao: 'false' });
    await botao.click();
    assert.deepEqual(await estado(), { aberto: true, celula: 'true', botao: 'true' },
      `${nome}: clique no botão abre o grupo`);

    await botao.focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await estado(), { aberto: false, celula: 'false', botao: 'false' },
      `${nome}: Enter no botão fecha o grupo`);

    await page.keyboard.press('Space');
    assert.deepEqual(await estado(), { aberto: true, celula: 'true', botao: 'true' },
      `${nome}: Espaço no botão abre o grupo`);
  });
}
