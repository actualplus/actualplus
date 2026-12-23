'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { comPagina, abrirAba, abrirConexao, comSegredos } = require('./_configuracao-harness');
const { baseParameters } = require('./_setup');

test('Avisos: dependentes, aviso e credenciais reagem antes de salvar em 390px', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Conexões');
    assert.equal(await page.locator('#cfg-state [data-svc="email"]').count(), 1);
    await page.locator('#cfg-state [data-service-action="email"]').click();
    assert.equal(await page.locator('[data-editar="email"]').evaluate(el => el === document.activeElement), true);
    await abrirAba(page, 'Avisos');
    for (const id of ['email', 'pushover']) {
      assert.equal(await page.locator(`[data-q="${id}"].cfg-conn [data-dependents]`).count(), 1);
      await abrirAba(page, 'Conexões');
      await page.locator(`#cfg-state .svc-chip[data-svc="${id}"]`).click();
      assert.equal(await page.locator(`[data-editar="${id}"]`).evaluate(el => el === document.activeElement), true);
    }
    await abrirAba(page, 'Conexões');
    await page.locator('#cfg-state .svc-chip[data-svc="webpush"]').click();
    assert.equal(await page.locator('[data-q="webpush"]').isVisible(), true);
    assert.equal(await page.locator('[data-dependents="email"]').innerText(), '7 relatórios dependem dele');
    assert.equal(await page.locator('[data-dependents="pushover"]').innerText(), '1 relatório depende dele');
    const column = page.locator('[data-channel-column="email"]').first();
    assert.equal(await column.evaluate(el => getComputedStyle(el).backgroundColor),
      await page.evaluate(() => {
        const el = document.createElement('span');
        el.style.background = 'var(--amber-bg)';
        document.body.append(el);
        const color = getComputedStyle(el).backgroundColor;
        el.remove();
        return color;
      }));
    await page.locator('[data-channel-help="email"]').click();
    assert.equal(await page.locator('[data-editar="email"]').evaluate(el => el === document.activeElement), true);
    await abrirConexao(page, 'email');
    for (const [key, value] of Object.entries({ smtpHost: 'smtp.test', smtpUser: 'a@test.com', smtpPass: 'new-secret', to: 'b@test.com' })) {
      await page.locator(`[data-path="email.${key}"]`).fill(value);
    }
    assert.equal(await page.locator('[data-channel-column="email"].cfg-mx-missing').count(), 0);
    const before = await page.locator('[data-dependents="email"]').innerText();
    const box = page.locator('[data-channel="email"]').first();
    await box.setChecked(!await box.isChecked());
    assert.notEqual(await page.locator('[data-dependents="email"]').innerText(), before);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#cfg-save').click();
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.equal(saved.email.smtpHost, 'smtp.test');
  }, undefined, { width: 390, height: 844 });
});

test('Avisos: Pushover pode ser escolhido sem credenciais e preserva os caminhos ao salvar', async () => {
  const parametros = comSegredos();
  parametros.pushover = {};
  parametros.notify = { ...parametros.notify, errors: 'off' };
  await comPagina(async page => {
    await abrirAba(page, 'Avisos');
    const note = page.locator('[data-dependents="pushover"]');
    assert.equal(await note.innerText(), 'Nenhum relatório usa este canal');
    assert.equal(await page.locator('[data-channel-column="pushover"]').first().getAttribute('class').then(c => c.includes('cfg-mx-missing')), true);
    await page.locator('[data-channel-path="notify.errors"][data-channel="pushover"]').check();
    assert.equal(await note.innerText(), '1 relatório depende dele');
    await page.locator('[data-channel-help="pushover"]').click();
    assert.equal(await page.locator('[data-editar="pushover"]').evaluate(el => el === document.activeElement), true);
    await abrirConexao(page, 'pushover');
    await page.locator('[data-path="pushover.user"]').fill('new-user');
    assert.equal(await page.locator('[data-channel-help="pushover"]').isVisible(), true);
    await page.locator('[data-path="pushover.token"]').fill('new-token');
    assert.equal(await page.locator('[data-channel-column="pushover"].cfg-mx-missing').count(), 0);
    assert.equal(await page.locator('[data-channel-help="pushover"]').isVisible(), false);
    await abrirAba(page, 'Conexões');
    await abrirAba(page, 'Avisos');
    assert.equal(await note.innerText(), '1 relatório depende dele');
    assert.equal(await page.locator('[data-channel-column="pushover"].cfg-mx-missing').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#cfg-save').click();
    const saved = await page.evaluate(() => /** @type {any} */ (window).__puts[0]);
    assert.deepEqual(saved.pushover, { user: 'new-user', token: 'new-token' });
    assert.equal(saved.notify.errors, 'pushover');
  }, { parametros }, { width: 390, height: 844 });
});

test('Avisos: o cartão de e-mail mantém o aviso de canal ausente e o resumo host → destinatário', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Avisos');
    const status = page.locator('[data-conn-status="email"]');
    // Há relatórios por e-mail e nenhum SMTP: aviso, não "Não configurado".
    assert.match(await status.textContent(), /há relatório saindo por ele/);
    assert.equal(await status.locator('.sdot--warn').count(), 1);
    await abrirConexao(page, 'email');
    for (const [key, value] of Object.entries({ smtpHost: 'smtp.test', smtpUser: 'a@test.com', smtpPass: 'segredo', to: 'b@test.com' })) {
      await page.locator(`[data-path="email.${key}"]`).fill(value);
    }
    assert.match(await status.textContent(), /smtp\.test → b@test\.com/);
    assert.equal(await status.locator('.sdot--ok').count(), 1);
  });
});

test('Avisos: cabeçalho de canal em até 2 linhas, sem palavra partida, e explicação uma vez fora da matriz', async () => {
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 800 }, { width: 390, height: 844 }]) {
    // Sem SMTP e sem Pushover: os dois cabeçalhos de canal ficam no estado ausente.
    await comPagina(async page => {
      await abrirAba(page, 'Avisos');
      const medido = await page.evaluate(() => {
        const matrix = /** @type {HTMLElement} */ (document.querySelector('.cfg-mx'));
        /** @param {Element} el */
        const lineTops = el => {
          const tops = [];
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!(node.textContent || '').trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const rect of range.getClientRects()) tops.push(rect.top);
          }
          // O mesmo line box pode voltar com top fracionário diferente entre
          // nós inline (botão + texto); agrupa com folga de 2px.
          const linhas = [];
          for (const top of tops.sort((a, b) => a - b)) {
            if (!linhas.length || top - linhas[linhas.length - 1] > 2) linhas.push(top);
          }
          return linhas;
        };
        /** @param {Element} el */
        const splitWords = el => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const out = [];
          while (walker.nextNode()) {
            const node = walker.currentNode;
            const re = /\S+/g;
            let match;
            while ((match = re.exec(node.textContent || ''))) {
              const range = document.createRange();
              range.setStart(node, match.index);
              range.setEnd(node, match.index + match[0].length);
              if (range.getClientRects().length > 1) out.push(match[0]);
            }
          }
          return out;
        };
        const heads = [...document.querySelectorAll('.cfg-mx-head')]
          .filter(el => /** @type {HTMLElement} */ (el).offsetParent !== null)
          .map(el => {
            const rect = el.getBoundingClientRect();
            return {
              text: (el.textContent || '').trim().replace(/\s+/g, ' '),
              height: rect.height,
              lines: lineTops(el).length,
              splitWords: splitWords(el),
              top: rect.top,
              bottom: rect.bottom,
            };
          });
        const notes = [...document.querySelectorAll('[data-channel-missing-note]')];
        const note = notes[0];
        return {
          heads,
          matrixTop: matrix.getBoundingClientRect().top,
          matrixBottom: matrix.getBoundingClientRect().bottom,
          noteCount: notes.length,
          noteVisible: note ? /** @type {HTMLElement} */ (note).offsetParent !== null : false,
          noteText: note ? (note.textContent || '').trim() : '',
          noteInsideMatrix: note ? matrix.contains(note) : false,
          documentScrollWidth: document.documentElement.scrollWidth,
          innerWidth,
        };
      });

      assert.equal(medido.heads.length, 2, 'os dois canais deveriam estar visíveis');
      for (const head of medido.heads) {
        assert.ok(head.height <= 44.5, `${head.text}: cabeçalho com ${head.height}px`);
        assert.ok(head.lines <= 2, `${head.text}: ${head.lines} linhas`);
        assert.deepEqual(head.splitWords, [], `${head.text}: palavra partida`);
        assert.ok(head.top >= medido.matrixTop - 0.5 && head.bottom <= medido.matrixBottom + 0.5,
          `${head.text}: fora da matriz`);
      }
      assert.equal(medido.noteCount, 1, 'a explicação longa deve existir uma única vez');
      assert.equal(medido.noteVisible, true, 'a explicação longa deveria estar visível com canal ausente');
      assert.equal(medido.noteInsideMatrix, false, 'a explicação longa não pode voltar às colunas da matriz');
      assert.match(medido.noteText, /Cana(l|is) n[ãa]o configurado/);
      assert.ok(medido.documentScrollWidth <= medido.innerWidth + 1, 'overflow horizontal na página');
    }, { parametros: baseParameters() }, viewport);
  }
});

test('Avisos: a explicação longa acompanha um ou nenhum canal ausente e some com os dois configurados', async () => {
  const soPushover = comSegredos(); // pushover com credenciais; e-mail vazio
  await comPagina(async page => {
    await abrirAba(page, 'Avisos');
    const nota = page.locator('[data-channel-missing-note]');
    assert.equal(await nota.isVisible(), true);
    assert.equal(await nota.innerText(), 'Canal não configurado: configure abaixo');
    assert.equal(await page.locator('.cfg-mx-head').count(), 2);
    assert.equal(await page.locator('[data-channel-help="email"]').isVisible(), true);
    assert.equal(await page.locator('[data-channel-help="pushover"]').isVisible(), false);
  }, { parametros: soPushover }, { width: 390, height: 844 });

  const ambos = comSegredos();
  ambos.email = { smtpHost: 'smtp.test', smtpPort: 587, smtpUser: 'a@test.com', smtpPass: 'segredo', from: '', to: 'b@test.com' };
  await comPagina(async page => {
    await abrirAba(page, 'Avisos');
    assert.equal(await page.locator('[data-channel-missing-note]').isVisible(), false);
    assert.equal(await page.locator('[data-channel-missing-note]').innerText(), '');
    const heads = await page.locator('.cfg-mx-head').evaluateAll(els => els.map(el => ({
      height: el.getBoundingClientRect().height,
      stateVisible: !!(/** @type {HTMLElement|null} */ (el.querySelector('[data-channel-help]')))?.offsetParent,
    })));
    assert.deepEqual(heads.map(h => h.stateVisible), [false, false]);
    for (const head of heads) assert.ok(head.height <= 44.5);
  }, { parametros: ambos }, { width: 390, height: 844 });
});
