'use strict';
// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');

const PRIVACY = path.join(__dirname, '..', 'web', 'privacy.js');

/** @param {import('node:test').TestContext} t @param {string} html */
async function withPage(t, html) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(html);
  await page.addScriptTag({ path: PRIVACY });
  return page;
}

/** Página sem o motor de privacidade — para exercitar só o código do app.
 * @param {import('node:test').TestContext} t @param {string} html */
async function barePage(t, html) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(html);
  return page;
}

test('privacy: .prv é mascarado e restaurado', async t => {
  const page = await withPage(t, '<body><div class="prv" id="v">R$ 1.234,56</div></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(await page.locator('#v').innerText(), 'R$ \u2022.\u2022\u2022\u2022,\u2022\u2022');
  assert.equal(await page.locator('#v').getAttribute('data-prv-masked'), '');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#v').innerText(), 'R$ 1.234,56');
  assert.equal(await page.locator('#v').getAttribute('data-prv-masked'), null);
});

test('privacy: atributo visual mascara dígitos; a11y vira "Valor oculto"', async t => {
  const page = await withPage(t, '<body>'
    + '<button id="b" data-tooltip="Moradia: R$ 1.234,56 (34%)"'
    + ' aria-label="Moradia: R$ 1.234,56, 34%">x</button>'
    + '<span id="pure" aria-label="R$ 10,00"></span></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(
    await page.locator('#b').getAttribute('data-tooltip'),
    'Moradia: R$ \u2022.\u2022\u2022\u2022,\u2022\u2022 (34%)',
  );
  assert.equal(await page.locator('#b').getAttribute('aria-label'), 'Moradia: Valor oculto, 34%');
  assert.equal(await page.locator('#pure').getAttribute('aria-label'), 'Valor oculto');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#b').getAttribute('data-tooltip'), 'Moradia: R$ 1.234,56 (34%)');
  assert.equal(await page.locator('#b').getAttribute('aria-label'), 'Moradia: R$ 1.234,56, 34%');
  assert.equal(await page.locator('#pure').getAttribute('aria-label'), 'R$ 10,00');
});

test('privacy: o botão anuncia o estado em aria-pressed', async t => {
  const page = await withPage(
    t, '<body><button id="btn-privacy" aria-label="Ocultar valores">olho</button></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(await page.locator('#btn-privacy').getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#btn-privacy').getAttribute('aria-pressed'), 'false');
});

test('privacy: nó inserido com atributo no próprio root é mascarado', async t => {
  const page = await withPage(t, '<body><div id="host"></div></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  await page.evaluate(() => {
    document.getElementById('host').innerHTML =
      '<div id="row" data-tooltip="Moradia: R$ 1.234,56"'
      + ' aria-label="R$ 500,00">R$ 9.999,99</div>';
  });
  await page.waitForFunction(() =>
    document.getElementById('row').getAttribute('data-tooltip').includes('\u2022'));
  assert.equal(
    await page.locator('#row').getAttribute('data-tooltip'),
    'Moradia: R$ \u2022.\u2022\u2022\u2022,\u2022\u2022',
  );
  assert.equal(await page.locator('#row').getAttribute('aria-label'), 'Valor oculto');
});

test('privacy: tooltip dentro de .prv também é mascarado (valor sem símbolo monetário)', async t => {
  const page = await withPage(t, '<body><div class="prv" id="v">1.138 guaranis por real'
    + '<span id="tip" data-tooltip="out/2026 · 1.138 guaranis por real">.</span></div></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(await page.locator('#v').innerText(), '•.••• guaranis por real.');
  assert.equal(await page.locator('#tip').getAttribute('data-tooltip'), 'out/•••• · •.••• guaranis por real');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#tip').getAttribute('data-tooltip'), 'out/2026 · 1.138 guaranis por real');
});

test('privacy: atributo alterado depois é re-mascarado e restaurado', async t => {
  const page = await withPage(t, '<body><button id="b" data-tooltip="x">x</button></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  await page.evaluate(() => { document.getElementById('b').dataset.tooltip = 'Novo R$ 42,00'; });
  await page.waitForFunction(() => document.getElementById('b').dataset.tooltip.includes('\u2022'));
  assert.equal(
    await page.locator('#b').getAttribute('data-tooltip'),
    'Novo R$ \u2022\u2022,\u2022\u2022',
  );
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#b').getAttribute('data-tooltip'), 'Novo R$ 42,00');
});

test('privacy: atributo removido durante o modo não volta no OFF', async t => {
  const page = await withPage(t, '<body><button id="b" data-tooltip="R$ 42,00">x</button></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(
    await page.locator('#b').getAttribute('data-tooltip'),
    'R$ \u2022\u2022,\u2022\u2022',
  );
  await page.evaluate(() => { delete document.getElementById('b').dataset.tooltip; });
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#b').getAttribute('data-tooltip'), null);
});

test('privacy: valor não monetário escrito no modo vence no OFF', async t => {
  const page = await withPage(t, '<body><button id="b" data-tooltip="R$ 42,00">x</button></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  await page.evaluate(() => { document.getElementById('b').dataset.tooltip = 'sem dados'; });
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#b').getAttribute('data-tooltip'), 'sem dados');
});

test('fitMoney não mexe em title com o modo privacidade ligado', async t => {
  const fs = require('node:fs');
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  const start = appJs.indexOf('function fitMoney(');
  const end = appJs.indexOf('// fitMoney mede largura real', start);
  assert.ok(start >= 0 && end > start, 'bloco do fitMoney não encontrado');
  const page = await barePage(t, '<body><div class="phead-val" id="v">R$ 1.234,56</div></body>');
  await page.evaluate(source => {
    const w = /** @type {any} */ (window);
    w.Fmt = { formatBRLCompact: () => '' };
    w.parseMoney = () => null;
    // eslint-disable-next-line no-eval
    (0, eval)(source + '\nwindow.fitMoney = fitMoney;');
  }, appJs.slice(start, end));
  await page.evaluate(() => {
    document.getElementById('v').title = 'R$ 1.234,56';
    document.body.classList.add('privacy-mode');
    (/** @type {any} */ (window)).fitMoney(document);
  });
  assert.equal(await page.locator('#v').getAttribute('title'), 'R$ 1.234,56');
  await page.evaluate(() => {
    document.body.classList.remove('privacy-mode');
    (/** @type {any} */ (window)).fitMoney(document);
  });
  assert.equal(
    await page.locator('#v').getAttribute('title'),
    null,
    'fora do modo, fitMoney volta a agir',
  );
});

test('privacy: detecta dinheiro sem .prv e respeita input/data-privacy-ignore', async t => {
  const page = await withPage(t, '<body>'
    + '<div id="auto">Receita R$ 5.000,00</div>'
    + '<input id="inp" value="R$ 1,00">'
    + '<div id="ign" data-privacy-ignore>Exemplo R$ 1.000,00</div>'
    + '<div id="pct">34% da despesa</div></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(
    await page.locator('#auto').innerText(),
    'Receita R$ \u2022.\u2022\u2022\u2022,\u2022\u2022',
  );
  assert.equal(await page.locator('#inp').inputValue(), 'R$ 1,00');
  assert.equal(await page.locator('#ign').innerText(), 'Exemplo R$ 1.000,00');
  assert.equal(await page.locator('#pct').innerText(), '34% da despesa');
});

test('privacy: texto inserido depois é mascarado pelo observer', async t => {
  const page = await withPage(t, '<body><div id="host"></div></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  await page.evaluate(() => {
    document.getElementById('host').innerHTML = '<span id="novo">R$ 42,00</span>';
  });
  await page.waitForFunction(() => {
    const el = document.getElementById('novo');
    return el && el.textContent.includes('\u2022');
  });
  assert.equal(await page.locator('#novo').innerText(), 'R$ \u2022\u2022,\u2022\u2022');
});

test('privacy: dinheiro automático é restaurado no OFF', async t => {
  const page = await withPage(t, '<body><div id="auto">Receita R$ 5.000,00</div></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(
    await page.locator('#auto').innerText(),
    'Receita R$ \u2022.\u2022\u2022\u2022,\u2022\u2022',
  );
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('#auto').innerText(), 'Receita R$ 5.000,00');
});

test('privacy: a marca do root é removida no OFF', async t => {
  const page = await withPage(t, '<body>Total R$ 9,99</body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  assert.equal(
    await page.evaluate(() => document.body.getAttribute('data-prv-masked')),
    '',
  );
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(
    await page.evaluate(() => document.body.getAttribute('data-prv-masked')),
    null,
  );
});

test('privacy: observer cobre dinheiro fora de main.db-main', async t => {
  const page = await withPage(t, '<body><header id="hd"></header>'
    + '<main class="db-main"></main></body>');
  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(true));
  await page.evaluate(() => {
    document.getElementById('hd').innerHTML = '<span id="h">R$ 77,00</span>';
  });
  await page.waitForFunction(() => {
    const el = document.getElementById('h');
    return el && el.textContent.includes('\u2022');
  });
  assert.equal(await page.locator('#h').innerText(), 'R$ \u2022\u2022,\u2022\u2022');
});

test('privacy: campo preenchido pelo app vira senha no modo e volta ao sair', async t => {
  const page = await withPage(t, '<body><form id="f"></form></body>');
  await page.evaluate(() => {
    const form = /** @type {HTMLFormElement} */ (document.getElementById('f'));
    form.insertAdjacentHTML('beforeend',
      '<input name="antes" data-privacy-value autocomplete="off" value="1.234,56">');
    const w = /** @type {any} */ (window);
    w.Privacy.init();
    w.Privacy.setEnabled(true);
    const later = document.createElement('input');
    later.name = 'depois';
    later.setAttribute('data-privacy-value', '');
    later.value = '78,90';
    form.append(later);
  });
  for (const name of ['antes', 'depois']) {
    await page.waitForSelector(`[name="${name}"][type="password"]`);
  }
  const sent = () => page.evaluate(() => Object.fromEntries(
    new FormData(/** @type {HTMLFormElement} */ (document.getElementById('f')))));
  assert.deepEqual(await sent(), { antes: '1.234,56', depois: '78,90' }, 'o envio usa o valor real');

  await page.evaluate(() => (/** @type {any} */ (window)).Privacy.setEnabled(false));
  assert.equal(await page.locator('[type="password"]').count(), 0);
  assert.equal(await page.locator('[name="antes"]').getAttribute('type'), 'text');
  assert.equal(await page.locator('[name="antes"]').getAttribute('autocomplete'), 'off');
});
