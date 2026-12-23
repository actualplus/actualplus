'use strict';
// @ts-check
require('./_setup');

/**
 * `initCollapsibles` (web/app.js) — a delegação única de expandir/recolher.
 * Existia em três versões: Contas, Plano e a grade da Projeção. As três faziam
 * o mesmo trio (toggle de `.open`, `aria-expanded`, botão "Expandir tudo") e só
 * uma sincronizava o rótulo do botão quando um grupo era aberto na mão.
 *
 * Os três formatos reais estão cobertos aqui: header separado do container
 * (Contas/Plano), header que É o container (linha de conta) e aninhamento
 * subgrupo-dentro-de-bucket (Projeção).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, installCollapsibles } = require('./_web-harness.js');

const MARKUP = `
  <style>
    .cat-body { display: none; }
    .cat-group.open > .cat-body { display: block; }
  </style>
  <div id="root">
    <div class="sec-title">Contas<button type="button" class="sec-expand-all">Expandir tudo</button></div>
    <div class="grid">
      <div class="cat-group">
        <div class="cat-hdr" id="h1" role="button" tabindex="0" aria-expanded="false" aria-controls="p1">G1</div>
        <div class="cat-body" id="p1" aria-hidden="true">
          <div class="acct-row" data-account-id="a1" role="button" tabindex="0"
               aria-expanded="false" aria-controls="ap1">Conta 1</div>
          <div class="txn-list" id="ap1" aria-hidden="true">extrato</div>
        </div>
      </div>
      <div class="cat-group">
        <div class="cat-hdr" id="h2" role="button" tabindex="0" aria-expanded="false" aria-controls="p2">G2</div>
        <div class="cat-body" id="p2" aria-hidden="true">vazio</div>
      </div>
    </div>
  </div>`;

async function open(t) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(MARKUP);
  await installCollapsibles(page);
  await page.evaluate(() => {
    /** @type {any} */ (window).initCollapsibles(document.querySelector('#root'), {
      toggles: [
        { header: '.acct-row[data-account-id]' },
        { header: '.cat-hdr', container: '.cat-group' },
      ],
      expandAll: { button: '.sec-expand-all', container: '.cat-group' },
    });
  });
  return page;
}

test('colapsável: header separado do container abre grupo e painel', async t => {
  const page = await open(t);
  const header = page.locator('#h1');
  const group = page.locator('.cat-group').first();

  assert.equal(await header.getAttribute('aria-expanded'), 'false');
  await header.click();
  assert.equal(await header.getAttribute('aria-expanded'), 'true');
  assert.ok((await group.getAttribute('class')).includes('open'));
  assert.equal(await page.locator('#p1').getAttribute('aria-hidden'), 'false');

  await header.click();
  assert.equal(await header.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#p1').getAttribute('aria-hidden'), 'true');
});

test('colapsável: header que é o próprio container (linha de conta)', async t => {
  const page = await open(t);
  await page.locator('#h1').click();          // abre o grupo para a linha aparecer
  const row = page.locator('.acct-row');
  await row.click();
  assert.equal(await row.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#ap1').getAttribute('aria-hidden'), 'false');
  await row.click();
  assert.equal(await row.getAttribute('aria-expanded'), 'false');
});

test('colapsável: Enter e Espaço fazem o mesmo que o clique', async t => {
  const page = await open(t);
  const header = page.locator('#h1');
  await header.press('Enter');
  assert.equal(await header.getAttribute('aria-expanded'), 'true');
  await header.press(' ');
  assert.equal(await header.getAttribute('aria-expanded'), 'false');
});

test('colapsável: tecla em elemento que não é toggle não é sequestrada', async t => {
  const page = await open(t);
  // Espaço fora de um toggle precisa continuar rolando a página — o handler
  // antigo de Contas chamava preventDefault antes de saber se havia alvo.
  const prevented = await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    document.querySelector('#p2').dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(prevented, false);
});

test('colapsável: "Expandir tudo" abre todos, alterna rótulo e recolhe todos', async t => {
  const page = await open(t);
  const btn = page.locator('.sec-expand-all');

  await btn.click();
  assert.equal(await btn.innerText(), 'Recolher tudo');
  assert.equal(await page.locator('.cat-group.open').count(), 2);
  assert.equal(await page.locator('#h1').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#p2').getAttribute('aria-hidden'), 'false');

  await btn.click();
  assert.equal(await btn.innerText(), 'Expandir tudo');
  assert.equal(await page.locator('.cat-group.open').count(), 0);
});

test('colapsável: abrir os grupos na mão sincroniza o rótulo do botão', async t => {
  const page = await open(t);
  const btn = page.locator('.sec-expand-all');

  await page.locator('#h1').click();
  assert.equal(await btn.innerText(), 'Expandir tudo', 'com um grupo aberto ainda há o que expandir');

  await page.locator('#h2').click();
  assert.equal(await btn.innerText(), 'Recolher tudo',
    'com todos abertos o botão precisa oferecer recolher — só o Plano fazia isso');

  await page.locator('#h2').click();
  assert.equal(await btn.innerText(), 'Expandir tudo');
});

test('colapsável: init repetido na mesma raiz não duplica listeners', async t => {
  const page = await open(t);
  await page.evaluate(() => {
    /** @type {any} */ (window).initCollapsibles(document.querySelector('#root'), {
      toggles: [{ header: '.cat-hdr', container: '.cat-group' }],
    });
  });
  // Com listener duplicado o toggle seria aplicado duas vezes e voltaria ao
  // estado inicial — o clique pareceria não funcionar.
  await page.locator('#h1').click();
  assert.equal(await page.locator('#h1').getAttribute('aria-expanded'), 'true');
});

test('colapsável aninhado: subgrupo abre sem abrir o bucket que o contém', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <div id="grade">
      <div class="grade-grp" data-grp="fixos">
        <div class="grade-lbl--toggle" id="b" role="button" tabindex="0" aria-expanded="false">Fixos</div>
        <div class="grade-subgrp" data-grp="fixos::Moradia">
          <div class="grade-lbl--gtoggle" id="g" role="button" tabindex="0" aria-expanded="false">Moradia</div>
        </div>
      </div>
    </div>`);
  await installCollapsibles(page);
  await page.evaluate(() => {
    /** @type {any} */ (window).initCollapsibles(document.querySelector('#grade'), {
      toggles: [
        { header: '.grade-lbl--gtoggle', container: '.grade-subgrp' },
        { header: '.grade-lbl--toggle', container: '.grade-grp' },
      ],
    });
  });

  await page.locator('#g').click();
  assert.equal(await page.locator('#g').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#b').getAttribute('aria-expanded'), 'false',
    'abrir o subgrupo não pode arrastar o bucket junto');

  await page.locator('#b').click();
  assert.equal(await page.locator('#b').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#g').getAttribute('aria-expanded'), 'true',
    'o subgrupo mantém o próprio estado');
});
