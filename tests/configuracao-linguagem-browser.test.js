'use strict';
require('./_setup');

// /configuracao em linguagem de uso: faixa de estado só onde é assunto, aba
// ativa inteira, Avançado recolhido e rótulos sem jargão.
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { comSegredos, abrirAba, comPagina } = require('./_configuracao-harness.js');

/** Base com os canais configurados: a faixa fica sem nada pedindo atenção. */
function comTudoEmDia() {
  const p = comSegredos();
  p.email = { ...p.email, smtpHost: 'smtp.exemplo.com', smtpUser: 'eu', smtpPass: 'senha-smtp', to: 'eu@exemplo.com' };
  return p;
}

test('faixa de estado: completa só em Conexões; nas outras, some quando está tudo em dia', async () => {
  await comPagina(async page => {
    assert.equal(await page.locator('#cfg-state').isVisible(), false, 'Plano não repete a saúde das conexões');
    await abrirAba(page, 'Conexões');
    assert.equal(await page.locator('#cfg-state').isVisible(), true);
    assert.match(await page.locator('#cfg-state .state-strip-msg').textContent(), /Conexões em dia/);
    assert.equal(await page.locator('#cfg-state .svc-chip').count(), 6);
    await abrirAba(page, 'Avisos');
    assert.equal(await page.locator('#cfg-state').isVisible(), false);
  }, { parametros: comTudoEmDia() });
});

test('faixa compacta: uma linha, sem chips, só quando há problema fora de Conexões', async () => {
  await comPagina(async page => {
    const faixa = page.locator('#cfg-state');
    assert.equal(await faixa.isVisible(), true);
    assert.match(await faixa.getAttribute('class'), /state-strip--compact/);
    assert.equal(await faixa.locator('.svc-chip').count(), 0, 'chip de serviço é assunto de Conexões');
    assert.equal(await faixa.locator('.state-strip-msg').count(), 1);
    assert.ok((await faixa.boundingBox()).height < 80, 'a faixa compacta cabe numa linha');
    await abrirAba(page, 'Conexões');
    assert.doesNotMatch(await faixa.getAttribute('class'), /state-strip--compact/);
  });
});

test('Avançado nasce recolhido e leva o nome que o usuário procura', async () => {
  await comPagina(async page => {
    const grupo = page.locator('[data-options="folga"]');
    assert.equal(await grupo.count(), 1);
    assert.equal(await grupo.getAttribute('open'), null, 'Avançado não pode abrir sozinho');
    assert.match(await grupo.locator('summary').textContent(), /^Avançado/);
    assert.equal(await page.locator('[data-path="plano.safetyMargin"]').isVisible(), false);
  });
});

test('a 360 e 390px a aba ativa fica inteira, fora das áreas esmaecidas da faixa', async () => {
  for (const width of [360, 390]) {
    await comPagina(async page => {
      for (const aba of ['Contas e categorias', 'Conexões', 'Sistema', 'Integrações']) {
        // Clique pelo DOM: o do Playwright rola o botão sozinho e esconderia a regressão.
        await page.evaluate(rotulo => {
          document.querySelector('#cfg-tabs').scrollLeft = 0;
          [...document.querySelectorAll('#cfg-tabs .viewtab')].find(b => b.textContent.includes(rotulo))?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }, aba);
        const medidas = await page.evaluate(() => {
          const faixa = document.querySelector('#cfg-tabs');
          const css = getComputedStyle(faixa);
          const f = faixa.getBoundingClientRect();
          const b = faixa.querySelector('.viewtab[aria-pressed="true"]').getBoundingClientRect();
          return {
            fadeEsq: parseFloat(css.scrollPaddingLeft), fadeDir: parseFloat(css.scrollPaddingRight),
            esq: b.left - f.left, dir: f.right - b.right, rolada: faixa.scrollLeft > 2,
            mascara: css.maskImage,
          };
        });
        assert.ok(medidas.fadeEsq > 0 && medidas.fadeDir > 0, `${width}/${aba}: larguras do esmaecimento ausentes`);
        assert.ok(medidas.dir >= medidas.fadeDir - 1, `${width}/${aba}: fim sob o esmaecimento (${medidas.dir} < ${medidas.fadeDir})`);
        // O esmaecimento da esquerda só existe depois de rolar.
        if (medidas.rolada) assert.ok(medidas.esq >= medidas.fadeEsq - 1, `${width}/${aba}: começo sob o esmaecimento (${medidas.esq} < ${medidas.fadeEsq})`);
        else assert.ok(medidas.esq >= -1, `${width}/${aba}: começo cortado`);
      }
    }, undefined, { width, height: 844 });
  }
});

test('horários aparecem com o formato explicado no rótulo, sem "janela" de jargão', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Automação');
    const rotulos = await page.locator('.cfg-label').allTextContents();
    assert.ok(rotulos.includes('Horários da sincronização completa'));
    assert.ok(rotulos.includes('Horários da sincronização leve'));
    assert.doesNotMatch(rotulos.join(' | '), /Janelas de sincronização/);
  });
});

test('remover conta é ação destrutiva, editar não', async () => {
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    await page.locator('[data-conta-row]').first().locator('summary').click();
    assert.match(await page.locator('.cfg-conta-del').first().getAttribute('class'), /btn--danger/);
    await abrirAba(page, 'Conexões');
    assert.match(await page.locator('[data-editar="actual"]').getAttribute('class'), /btn--ghost/);
  });
});
