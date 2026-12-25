'use strict';
require('./_setup');

// /configuracao no navegador: cabeçalho, tipografia, layout e responsividade.
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness.js');
const { renderConfig, comSegredos, abrirAba, abrirConexao, abrirMaisOpcoes, comPagina } = require('./_configuracao-harness.js');

// ─── Cabeçalho rico ──────────────────────────────────────────────────────────

test('cabeçalho: o título tem a tipografia das demais páginas e nenhuma manchete', async () => {
  await comPagina(async (page) => {
    const titulo = page.locator('#cfg-head h1.phead-month');
    assert.equal(await titulo.innerText(), 'Configuração');
    // Mesmo degrau do título de Insights/Mercado (--type-control-lg), não os 24px
    // em peso 800 de quando a página tinha cabeçalho próprio.
    const estilo = await titulo.evaluate(el => {
      const cs = getComputedStyle(el);
      return { size: cs.fontSize, weight: cs.fontWeight, margin: cs.marginTop };
    });
    assert.deepEqual(estilo, { size: '18px', weight: '600', margin: '0px' });
    assert.equal(await page.locator('#cfg-head .phead-val, #cfg-head .phead-lbl').count(), 0, 'manchete sobreviveu');
  });
});

test('cabeçalho: título, busca e menu ⋯ — sem subtítulo nem pílulas', async () => {
  await comPagina(async (page) => {
    const cabeca = page.locator('#cfg-head');
    assert.equal(await cabeca.locator('.phead-r--acoes #cfg-search-btn').isVisible(), true);
    assert.equal(await cabeca.locator('.phead-r--acoes #cfg-more').isVisible(), true);
    assert.equal(await cabeca.locator('.phead-ctx').isVisible(), false, 'contexto: é a faixa de estado');
    assert.equal(await cabeca.locator('.pill, [id="cfg-status"], [id="cfg-version"]').count(), 0);
    assert.doesNotMatch(await cabeca.innerText(), /parâmetros|em dia|v2\./);
  });
});

// ─── Tipografia ──────────────────────────────────────────────────────────────

test('controles seguem a escala da linha editorial', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    /** @param {string} sel */
    const fs = sel => page.locator(sel).first().evaluate(el => getComputedStyle(el).fontSize);

    // Rótulo e controle no MESMO degrau (--type-body): o par rótulo→controle é
    // a linha editorial, e o 16px antigo fazia do controle o texto mais
    // imponente da linha.
    assert.equal(await fs('.cfg-label'), '14px', 'rótulo fora da escala');
    // Os controles da conta e o chip de categoria ficam na aba Meu dinheiro —
    // medir antes de trocar de aba.
    assert.equal(await fs('.cfg-conta .cfg-input'), '14px', 'conta fora do --type-body');
    assert.equal(await fs('select.cfg-chipsel'), '14px', 'chip de categoria fora da escala');

    // Combobox no mesmo degrau do input: os dois divergiam em 4px.
    await abrirConexao(page, 'llm');
    assert.equal(await fs('.cfg-row-ctl select.cfg-input'), '14px', 'select fora da escala');
    // Campo de texto e lista só sobram no Avançado (e atrás do "Editar").
    await abrirMaisOpcoes(page, 'forecast.cadenceFollows');
    assert.equal(await fs('.cfg-row-ctl input.cfg-input'), '14px', 'input fora da escala');
    assert.equal(await fs('.cfg-row-ctl textarea'), '14px', 'textarea fora da escala');
    assert.equal(await fs('.cfg-unit'), '14px', 'prefixo R$ divergiu do texto do input');

    // A barra de ações não pode ter botões irmãos divergentes: o .btn puro
    // herdaria 16px do body ao lado do .btn--primary de 13px.
    assert.equal(await fs('#cfg-reset'), '14px', 'botão Descartar fora da escala');
    assert.equal(await fs('#cfg-save'), '14px', 'botão Salvar fora da escala');
  });
});

// ─── Layout ──────────────────────────────────────────────────────────────────

test('nenhuma rolagem horizontal no viewport móvel', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await renderConfig(page);
    await abrirAba(page, 'Contas e categorias');
    const vazando = await page.evaluate(() =>
      document.documentElement.scrollWidth > document.documentElement.clientWidth);
    assert.equal(vazando, false, 'a página rola na horizontal a 390px');

    // O nome da conta é o identificador da linha: nunca abaixo de 95px.
    const larguraNome = await page.locator('[data-conta-row] .cfg-conta-nome')
      .first().evaluate(el => el.getBoundingClientRect().width);
    assert.ok(larguraNome >= 95, `nome com ${Math.round(larguraNome)}px, piso é 95px`);
  } finally { await browser.close(); }
});

test('a 390px a conta aberta empilha rótulo e controle, e os controles têm a mesma largura', async () => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await renderConfig(page);
    await abrirAba(page, 'Contas e categorias');
    const row = page.locator('[data-conta-row]').first();
    await row.locator('summary').click();
    const modo = row.locator('[data-conta-field="chequeEspecialModo"]');
    const papel = row.locator('[data-conta-field="papel"]');
    const [modoBox, papelBox] = await Promise.all([modo.boundingBox(), papel.boundingBox()]);
    assert.ok(modoBox && papelBox, 'papel ou origem não renderizado');
    assert.equal(Math.round(modoBox.x), Math.round(papelBox.x), 'os controles não começam na mesma coluna');
    assert.ok(Math.abs(modoBox.width - papelBox.width) <= 2,
      `origem mede ${modoBox.width}px e papel mede ${papelBox.width}px`);
  } finally { await browser.close(); }
});

test('a 390px o rótulo do aporte fica acima do seletor e na horizontal', async () => {
  // F04: com o chip ao lado, o `max-content` do <select> (que inclui o nome da
  // maior categoria do orçamento) espremia "Reserva"/"Investimentos" a ~6px e o
  // rótulo virava uma coluna de letras, com 156–273px de altura.
  await comPagina(async page => {
    await abrirAba(page, 'Contas e categorias');
    const cartao = page.locator('.cfg-q[data-q="aporte"]');
    const linhas = cartao.locator('.cfg-row--chip');
    assert.ok(await linhas.count() >= 2, 'as duas linhas de aporte precisam existir');
    const medidas = await linhas.evaluateAll(rows => rows.map(row => {
      const lbl = /** @type {HTMLElement} */ (row.querySelector('.cfg-row-lbl')).getBoundingClientRect();
      const ctl = /** @type {HTMLElement} */ (row.querySelector('.cfg-row-ctl')).getBoundingClientRect();
      const sel = /** @type {HTMLElement} */ (row.querySelector('select')).getBoundingClientRect();
      return {
        texto: /** @type {HTMLElement} */ (row.querySelector('.cfg-label')).innerText,
        lbl: { width: lbl.width, height: lbl.height, bottom: lbl.bottom },
        ctl: { left: ctl.left, width: ctl.width },
        sel: { left: sel.left, right: sel.right },
      };
    }));
    for (const m of medidas) {
      assert.ok(m.lbl.width >= 100, `${m.texto}: rótulo com ${Math.round(m.lbl.width)}px`);
      assert.ok(m.lbl.height <= 30, `${m.texto}: rótulo em ${Math.round(m.lbl.height)}px de altura (coluna de letras)`);
      assert.ok(m.sel.left >= m.ctl.left && Math.abs(m.ctl.left - m.sel.left) <= 1,
        `${m.texto}: seletor fora da coluna do cartão`);
    }
    const cartaoBox = await cartao.boundingBox();
    assert.ok(cartaoBox && medidas.every(m => m.sel.right <= cartaoBox.x + cartaoBox.width + 1),
      'seletor vazando para fora do cartão');
    assert.equal(await page.evaluate(() =>
      document.documentElement.scrollWidth > document.documentElement.clientWidth), false,
    'a página rola na horizontal a 390px');
  }, undefined, { width: 390, height: 844 });
});

// ─── Linha editorial ─────────────────────────────────────────────────────────

test('cada campo é uma linha rótulo→controle', async () => {
  await comPagina(async (page) => {
    const linhas = page.locator('.cfg-row');
    assert.ok(await linhas.count() > 0, 'nenhuma linha renderizada');
    const primeira = linhas.first();
    assert.equal(await primeira.locator('.cfg-row-lbl').count(), 1);
    assert.equal(await primeira.locator('.cfg-row-ctl').count(), 1);
  });
});

test('a explicação vira tooltip no rótulo, não parágrafo fixo', async () => {
  await comPagina(async (page) => {
    assert.equal(await page.locator('.cfg-hint').count(), 0, 'hint em parágrafo sobreviveu');
    const info = page.locator('.cfg-row .rpt-info').first();
    assert.ok(await info.getAttribute('data-tooltip'), 'tooltip sem texto');
    assert.notEqual(await info.getAttribute('aria-label'), 'Referência',
      'ícone sem nome acessível próprio');
  });
});

test('segredo já gravado mostra a nota de manter sem interação', async () => {
  await comPagina(async (page) => {
    await abrirConexao(page, 'actual');
    const linha = page.locator('.cfg-row', { has: page.locator('[data-path="actual.password"]') });
    assert.match(await linha.locator('.cfg-note').textContent(), /Em branco mantém a atual\./);
  });
});

test('campo de arranjo ocupa a largura inteira, abaixo do rótulo', async () => {
  await comPagina(async (page) => {
    await abrirMaisOpcoes(page, 'forecast.cadenceFollows');
    const larga = page.locator('.cfg-row--wide', { has: page.locator('[data-path="forecast.cadenceFollows"]') });
    assert.equal(await larga.count(), 1, 'lista não é linha larga');
    const caixa = await larga.boundingBox();
    const ctl   = await larga.locator('.cfg-row-ctl').boundingBox();
    assert.ok(ctl.width > caixa.width * 0.9,
      `controle de arranjo espremido: ${ctl.width} de ${caixa.width}`);
  });
});

test('campo numérico usa alinhamento tabular', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Sistema');
    const num = page.locator('.cfg-input.num').first();
    const fv = await num.evaluate(el => getComputedStyle(el).fontVariantNumeric);
    assert.match(fv, /tabular-nums/);
  });
});

// ─── Cabeça de grupo ─────────────────────────────────────────────────────────

test('cada assunto é um cartão com a pergunta no título interno canônico (.rpt-title)', async () => {
  await comPagina(async (page) => {
    const titulos = await page.locator('.cfg-q .cfg-q-title').allTextContents();
    assert.ok(titulos.length > 0);
    // O texto editorial das perguntas continua; só o papel tipográfico mudou.
    assert.ok(titulos.every(t => t.trim().endsWith('?')), titulos.join(' | '));
    assert.equal(titulos[0], 'Quanto cabe em cada pilar?');
    const estilo = await page.locator('.cfg-q-title').first().evaluate(el => {
      const s = getComputedStyle(el);
      return {
        fontSize: s.fontSize, fontWeight: s.fontWeight, letterSpacing: s.letterSpacing,
        textTransform: s.textTransform, color: s.color,
        after: getComputedStyle(el, '::after').content,
        family: s.fontFamily,
      };
    });
    assert.equal(estilo.fontSize, '12px');
    assert.equal(estilo.fontWeight, '600');
    assert.equal(estilo.letterSpacing, '0.96px');
    assert.equal(estilo.textTransform, 'uppercase');
    assert.equal(estilo.after, 'none', 'título interno não leva o filete do .sec-title');
    assert.match(estilo.family, /Plus Jakarta Sans/);
  });
});

// ─── Responsividade ──────────────────────────────────────────────────────────

const ABAS = ['Plano', 'Contas e categorias', 'Automação', 'Avisos', 'Conexões', 'Sistema'];

for (const [w, h] of [[1440, 1024], [1024, 900], [1023, 900], [768, 900], [390, 844]]) {
  test(`nada transborda em ${w}×${h}`, async () => {
    await comPagina(async (page) => {
      await page.setViewportSize({ width: w, height: h });
      for (const aba of ABAS) {
        await abrirAba(page, aba);
        const colunas = await page.locator('.cfg-cards').evaluate(el =>
          getComputedStyle(el).gridTemplateColumns.split(' ').length);
        assert.equal(colunas, w >= 1024 ? 2 : 1, `${aba}: grade a ${w}px`);
        await assertNoOverflow(page, { label: `configuracao ${aba} ${w}px` });
      }
    });
  });
}

test('o rótulo nunca cai abaixo do piso, e o controle nunca aperta', async () => {
  await comPagina(async (page) => {
    // Abre o cartão com campos longos para medir o piso da linha.
    await abrirMaisOpcoes(page, 'forecast.cadenceFollows');
    // Conta quantas linhas foram medidas EM DUAS COLUNAS. Sem isto o teste é
    // vazio: se o `@container` nunca engatasse, todo `continue` abaixo dispararia
    // e a suíte ficaria verde sobre um layout que nunca existiu.
    let medidasEmDuasColunas = 0;

    for (const largura of [1440, 1024, 1023, 900, 768, 560, 480, 390]) {
      await page.setViewportSize({ width: largura, height: 900 });
      for (const linha of await page.locator('.cfg-row:visible:not(.cfg-row--wide):not(.cfg-row--switch):not(.cfg-row--slider)').all()) {
        const lbl = await linha.locator('.cfg-row-lbl').boundingBox();
        const ctl = await linha.locator('.cfg-row-ctl').boundingBox();
        if (!lbl || !ctl) continue;
        // Duas colunas se detecta pelo X, nunca pelo Y: a linha é
        // `align-items: baseline`, então rótulo e controle têm tops DIFERENTES
        // de propósito mesmo lado a lado. Comparar Y dava "empilhado" sempre, e
        // o teste passava sem medir nada.
        if (ctl.x < lbl.x + lbl.width - 1) continue;
        medidasEmDuasColunas++;
        assert.ok(lbl.width >= 180, `${largura}px: rótulo com ${lbl.width}px, abaixo do piso de 180`);
        assert.ok(ctl.width >= 220, `${largura}px: controle com ${ctl.width}px, abaixo de 220`);
      }
    }

    assert.ok(medidasEmDuasColunas > 0,
      'nenhuma linha foi medida em duas colunas — o @container não engatou em largura nenhuma');
  });
});

// ─── F6 — página de Configuração (P12, P6) ───────────────────────────────────

test('F6.1 — vão rótulo→controle deixa de crescer com a largura da janela', async () => {
  // Medido na antiga aba Integrações antes do teto: mediana 540px a 1280 e 888px
  // a 1920 — o vão crescia PROPORCIONALMENTE à janela porque o rótulo era `1fr`.
  // Hoje a linha mora num cartão, e o cartão numa grade de largura máxima
  // (--container): a partir dela, janela maior não muda nada. O teto de 320px do
  // rótulo continua sendo o limite teórico do vão.
  //
  // O vão que o olho vê é do fim do TEXTO do rótulo (.cfg-label) até o
  // controle — não do fim da CAIXA de .cfg-row-lbl, que preenche a coluna do
  // grid e esconderia o problema que motivou o F6.1.
  await comPagina(async (page) => {
    await abrirMaisOpcoes(page, 'forecast.cadenceFollows');

    /** @type {Record<number, number>} */
    const medianas = {};
    for (const largura of [1440, 1920]) {
      await page.setViewportSize({ width: largura, height: 900 });
      const vaos = [];
      for (const linha of await page.locator('.cfg-row:visible:not(.cfg-row--wide):not(.cfg-row--switch):not(.cfg-row--slider)').all()) {
        const caixaLbl = await linha.locator('.cfg-row-lbl').boundingBox();
        const ctl = await linha.locator('.cfg-row-ctl').boundingBox();
        if (!caixaLbl || !ctl || ctl.x < caixaLbl.x + caixaLbl.width - 1) continue;
        const texto = await linha.locator('.cfg-label').boundingBox();
        if (!texto) continue;
        vaos.push(ctl.x - (texto.x + texto.width));
      }
      assert.ok(vaos.length > 0, `${largura}px: nenhuma linha em duas colunas no Avançado`);
      vaos.sort((a, b) => a - b);
      medianas[largura] = vaos[Math.floor(vaos.length / 2)];
      assert.ok(medianas[largura] <= 320,
        `${largura}px: mediana de ${medianas[largura]}px — acima do teto teórico de 320px do rótulo`);
    }
    assert.ok(Math.abs(medianas[1920] - medianas[1440]) <= 2,
      `o vão ainda cresce com a janela: ${medianas[1440]}px a 1440, ${medianas[1920]}px a 1920`);
  });
});

test('F6.2 — controles da mesma coluna têm altura consistente (36 ou 40px, nunca 22–75px espalhado)', async () => {
  await comPagina(async (page) => {
    /** @param {string} aba */
    const alturas = async aba => {
      await abrirAba(page, aba);
      const els = page.locator(
        '.cfg-row-ctl > input.cfg-input, .cfg-row-ctl > select.cfg-input:not(.cfg-category-pairs), '
        + '.cfg-row-ctl > .cfg-input-wrap input.cfg-input, .cfg-row-ctl > label.cfg-switch',
      );
      const boxes = await els.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
      // 0px é seção avançada recolhida (hidden) — não é uma altura real de
      // controle visível, é ausência de layout.
      return boxes.filter(h => h > 0);
    };

    for (const aba of ABAS) {
      const boxes = await alturas(aba);
      for (const h of boxes) {
        assert.ok(h >= 36 && h <= 40,
          `aba ${aba}: controle com ${h}px — fora da faixa 36–40px (input/switch 36, select 40)`);
      }
    }
  });
});

test('F6.4 — nenhum input[type=checkbox] menor que 24×24 (WCAG 2.5.8)', async () => {
  await comPagina(async (page) => {
    await abrirAba(page, 'Contas e categorias');
    const boxes = page.locator('.cfg-check input[type="checkbox"]');
    const count = await boxes.count();
    assert.ok(count > 0, 'nenhum checkbox de conta renderizado — fixture sem contas?');
    for (let i = 0; i < count; i++) {
      const box = await boxes.nth(i).boundingBox();
      assert.ok(box && box.width >= 24 && box.height >= 24,
        `checkbox #${i} mede ${box?.width}×${box?.height}, abaixo de 24×24`);
    }
  });
});

test('F6.3 — .cfg-note neutro usa --muted, só .cfg-note--warn usa cor de status', async () => {
  const p = comSegredos();
  p.llm.anthropic.model = 'claude-opus-latest';
  await comPagina(async (page) => {
    // Conexões: actual.password já está gravado (comSegredos) — a nota de
    // manter é neutra, não avisa nada de errado.
    await abrirConexao(page, 'llm');
    const notaManter = page.locator('[data-q="llm"] .cfg-note:visible').filter({ hasText: 'Em branco mantém a atual.' }).first();
    await notaManter.waitFor();
    assert.equal(await notaManter.evaluate(el => el.classList.contains('cfg-note--warn')), false,
      'nota de manter (neutra) carrega a classe de aviso');
    const corNeutra = await notaManter.evaluate(el => getComputedStyle(el).color);

    // Na mesma aba, modelo salvo fora da lista viva — aviso real, âmbar.
    const notaAviso = page.locator('[data-q="llm"] .cfg-note--warn:visible')
      .filter({ hasText: 'não está na lista da conta' }).first();
    await notaAviso.waitFor();
    const corAviso = await notaAviso.evaluate(el => getComputedStyle(el).color);

    assert.notEqual(corAviso, corNeutra,
      'nota de aviso usa a mesma cor da nota neutra');
  }, { parametros: p });
});

// ─── Aba ativa na faixa ──────────────────────────────────────────────────────

/** A aba ativa inteira dentro da faixa e fora dos esmaecimentos, sem rolar a página.
 * @param {import('playwright').Page} page @param {string} aba */
async function assertAbaNaFaixa(page, aba) {
  const medida = await page.locator('#cfg-tabs').evaluate(faixa => {
    const ativa = /** @type {HTMLElement} */ (faixa.querySelector('[aria-pressed="true"]'));
    const f = faixa.getBoundingClientRect();
    const a = ativa.getBoundingClientRect();
    return { aba: ativa.dataset.aba, esquerda: a.left - f.left, direita: f.right - a.right,
      pagina: [window.scrollX, window.scrollY] };
  });
  assert.equal(medida.aba, aba);
  assert.ok(medida.esquerda >= -1, `aba ${aba} cortada à esquerda: ${medida.esquerda}px`);
  assert.ok(medida.direita >= -1, `aba ${aba} cortada à direita: ${medida.direita}px`);
  assert.deepEqual(medida.pagina, [0, 0], 'a página não rola');
}

for (const [aba, consulta] of [['conexoes', 'aba=conexoes'], ['sistema', 'aba=sistema'],
  ['conexoes', 'meli=ok&aba=conexoes']]) {
  test(`390px: ?${consulta} carrega com a aba ativa inteira na faixa`, async () => {
    await comPagina(page => assertAbaNaFaixa(page, aba),
      { url: `http://actual.test/configuracao?${consulta}` }, { width: 390, height: 844 });
  });
}

test('390px: a troca de hash leva a faixa até a aba nova', async () => {
  await comPagina(async page => {
    for (const aba of ['sistema', 'conexoes']) {
      await page.evaluate(destino => { location.hash = destino; }, aba);
      await page.locator(`#cfg-tabs [data-aba="${aba}"][aria-pressed="true"]`).waitFor();
      await assertAbaNaFaixa(page, aba);
    }
  }, undefined, { width: 390, height: 844 });
});
