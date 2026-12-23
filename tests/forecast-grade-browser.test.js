'use strict';
require('./_setup');

// Projeção no navegador: tabela de 60 dias e a rolagem da grade de meses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');
const { renderForecast, toggle } = require('./_forecast-harness.js');

// A marca de crédito esgotado mora na visão de saldo bancário dos 60 dias: a de
// caixa soma cartão e empréstimo e não julga. Eventos do payload de teste, numa
// conta só: Aluguel −1.800 (05/07), Salário +11.850 (10/07), Cinema −220 (20/07).
const linhasSemCredito = page => page.locator('#fc-projecao .dtable-row').evaluateAll(rows =>
  rows.map(r => ({
    texto: r.querySelector('.txn-desc-text')?.textContent,
    marcada: r.classList.contains('fc-prj-semcredito'),
    tip: r.getAttribute('data-tooltip'),
  })));

test('PROJEÇÃO 60 DIAS: linha além do limite do cheque especial fica vermelha, com legenda e tooltip', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } });
  // Saldo 1.000 e limite 200: o aluguel leva a −800, R$ 600 além do limite.
  await renderForecast(page, { realCss: true, banco: { balance: 100000, limite: 20000 } });

  const linhas = await linhasSemCredito(page);
  assert.deepEqual(linhas.map(l => [l.texto, l.marcada]), [
    ['Aluguel', true], ['Salário', false], ['Cinema/Shows', false],
  ], 'só o que passa do limite; a receita que repõe o saldo encerra a marca');
  assert.equal(semNbsp(linhas[0].tip), 'crédito esgotado: R$ 600,00 além do limite');
  assert.equal(linhas[1].tip, null);
  assert.match(await page.locator('#fc-projecao .dtable-note').first().innerText(),
    /Em vermelho: crédito esgotado\./, 'a cor tem legenda');
  const fundo = await page.locator('#fc-projecao .fc-prj-semcredito').evaluate(el => {
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--red-bg');
    document.body.appendChild(probe);
    const esperado = getComputedStyle(probe).color;
    probe.remove();
    return { atual: getComputedStyle(el).backgroundColor, esperado };
  });
  assert.equal(fundo.atual, fundo.esperado, 'fundo é o --red-bg');
  // O cabeçalho diz a mesma data, pela mesma trajetória.
  assert.match(await page.locator('#fc-head').innerText(), /crédito acaba em 05\/07/);
});

test('PROJEÇÃO 60 DIAS: limite que cobre a janela, sem marca e sem legenda', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { banco: { balance: 100000, limite: 500000 } });
  assert.ok((await linhasSemCredito(page)).every(l => !l.marcada));
  assert.doesNotMatch(await page.locator('#fc-projecao .dtable-note').first().innerText(), /Em vermelho/);
});

test('PROJEÇÃO 60 DIAS: sem limite conhecido não há piso, e nada é marcado; a visão de caixa não julga', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { banco: { balance: -9000000, limite: null } });
  assert.ok((await linhasSemCredito(page)).every(l => !l.marcada));
  await page.selectOption('#fc-cash-view', 'caixa');
  assert.ok((await linhasSemCredito(page)).every(l => !l.marcada));
  assert.doesNotMatch(await page.locator('#fc-projecao').innerText(), /Em vermelho/);
});

test('PROJEÇÃO 60 DIAS: linha fora do cenário não é marcada', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { banco: { balance: -3000000, limite: 100000 } });
  assert.ok((await linhasSemCredito(page)).every(l => l.marcada), 'tudo além do limite');
  await toggle(page, 'cinema');
  const cinema = (await linhasSemCredito(page)).find(l => l.texto === 'Cinema/Shows');
  assert.equal(cinema.marcada, false, 'a linha desligada não entra no acumulado');
  assert.match(cinema.tip, /fora do cenário/);
});

test('PROJEÇÃO: o título da seção fica visível ao rolar, como o rótulo da linha', async t => {
  // A célula do título ocupa `grid-column: 1 / -1`, então ela não pode ser a
  // coluna fixa — quem gruda é o span de dentro. Sem ele, "Despesas do dia a
  // dia" saía da tela no primeiro arrasto e a faixa parava de dizer de que
  // bloco eram os números embaixo dela.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderForecast(page, { realCss: true });

  const medida = await page.evaluate(async () => {
    const sc = document.querySelector('.grade').closest('.tscroll');
    const titulos = [...document.querySelectorAll('.grade-row--section .grade-section-txt')];
    const ler = () => titulos.map(t => Math.round(t.getBoundingClientRect().left));
    const antes = ler();
    // Uma coluna de valores como testemunha: se ela não se mover, o scroller
    // não rolou e o teste não prova nada sobre o título.
    const td = document.querySelector('.grade-row .grade-td');
    const tdAntes = Math.round(td.getBoundingClientRect().left);
    sc.scrollLeft = 400;
    await new Promise(r => setTimeout(r, 300));
    return {
      antes, depois: ler(),
      textos: titulos.map(t => t.textContent.trim()),
      tdAntes, tdDepois: Math.round(td.getBoundingClientRect().left),
      rolou: Math.round(sc.scrollLeft) > 0,
    };
  });

  assert.ok(medida.rolou, 'o scroller não rolou');
  // Desde que Aportes virou grupo, a única seção da grade é "Despesas do dia a dia".
  assert.deepEqual(medida.textos, ['Despesas do dia a dia']);
  assert.ok(medida.tdDepois < medida.tdAntes,
    'a coluna de valores não se moveu — o scroll não aconteceu de fato');
  assert.deepEqual(medida.depois, medida.antes,
    `título de seção saiu da tela ao rolar: ${medida.textos.join(', ')} `
    + `(${medida.antes.join(', ')} → ${medida.depois.join(', ')})`);
});

test('PROJEÇÃO: o scroll da grade pousa em borda de coluna, nunca no meio de um valor', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderForecast(page, { realCss: true });

  const medida = await page.evaluate(async () => {
    const sc = document.querySelector('.grade').closest('.tscroll');
    const pad = parseFloat(getComputedStyle(sc).scrollPaddingLeft) || 0;
    // Posição em espaço de conteúdo de cada coluna, menos o scroll-padding:
    // é o scrollLeft que o snap deve produzir. offsetLeft não serve — o
    // offsetParent das células não é o scroller.
    const origem = sc.getBoundingClientRect().left + sc.scrollLeft;
    const bordas = [...document.querySelectorAll('.grade-row--hdr .grade-th')]
      .map(th => Math.round(th.getBoundingClientRect().left - origem - pad))
      .filter(b => b >= 0 && b <= sc.scrollWidth - sc.clientWidth);
    // Alvo no MEIO de duas bordas, e dentro do range: pedir além do fim faz o
    // browser clampar no máximo, que é posição válida com ou sem snap — o
    // teste passaria/falharia por motivo nenhum.
    const alvo = Math.round((bordas[1] + bordas[2]) / 2);
    sc.scrollLeft = alvo;
    await new Promise(r => setTimeout(r, 400));
    return { alvo, pousou: Math.round(sc.scrollLeft), bordas, max: Math.round(sc.scrollWidth - sc.clientWidth) };
  });

  assert.ok(medida.bordas.length >= 3,
    `a grade precisa de ao menos 3 colunas roláveis (achou ${medida.bordas.length})`);
  assert.ok(medida.alvo < medida.max,
    `alvo ${medida.alvo} fora do range de scroll (max ${medida.max}) — o teste não mede snap`);
  assert.notEqual(medida.pousou, medida.alvo,
    `scrollLeft ficou exatamente no alvo ${medida.alvo}: não houve snap nenhum`);
  // Tolerância de 2px para arredondamento sub-pixel do layout.
  const perto = medida.bordas.some(b => Math.abs(b - medida.pousou) <= 2);
  assert.ok(perto,
    `scrollLeft pousou em ${medida.pousou}, que não é borda de coluna (${medida.bordas.join(', ')})`);
});

test('PROJEÇÃO: a grade anuncia que há mais conteúdo à direita, e para de anunciar no fim', async t => {
  // No iOS a scrollbar só existe durante o gesto. Sem afordância, tabela
  // cortada parece tabela inteira — que é como `−R$ 88` passou por valor.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderForecast(page, { realCss: true });

  const estados = await page.evaluate(async () => {
    const sc = document.querySelector('.grade').closest('.tscroll');
    const espera = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 80)));
    await espera();
    const inicio = sc.classList.contains('tscroll--more');
    sc.scrollLeft = sc.scrollWidth;
    await espera();
    const fim = sc.classList.contains('tscroll--more');
    sc.scrollLeft = 0;
    await espera();
    return { inicio, fim, volta: sc.classList.contains('tscroll--more') };
  });

  assert.equal(estados.inicio, true, 'no início há conteúdo à direita e nada anuncia');
  assert.equal(estados.fim, false, 'no fim do scroll a sombra deveria sumir');
  assert.equal(estados.volta, true, 'ao voltar ao início a sombra deveria reaparecer');
});

test('PROJEÇÃO: a coluna identificadora não é apagada no viewport móvel', async t => {
  // Caber não basta. Ao remover o .tscroll, os --cols-sm passaram a valer pela
  // primeira vez (antes o min-width:max-content os anulava, então nunca tinham
  // sido exercitados) e a coluna de NOME resolveu para 43px em Avulsos e 47px
  // em Divergências: `PCE G…`, `Aniver…`, `Res. N…` — quatro linhas viram o
  // mesmo prefixo e o dado deixa de identificar o que descreve. Isso não é
  // truncar texto, é apagá-lo.
  // O piso vem de um critério declarado, não do número que passa hoje: 13
  // caracteres em --fs-sm (11px, ~7px por caractere em Plus Jakarta Sans) ≈
  // 95px. Abaixo disso o texto não é truncado, é apagado — 43px dava 5
  // caracteres e quatro linhas viravam "Aniver…".
  //
  // LIMITAÇÃO CONHECIDA: 13 caracteres não separam TODO par. Em #fc-projecao,
  // "Plano de Saúde Exemplo - Beneficiário Exemplo" e "Plano de Saúde Exemplo - Pessoa C" compartilham 17
  // caracteres de prefixo e continuam colidindo a 107px; só a ~150px se
  // separariam, o que não cabe com Data + Valor + Acumulado em 313px. O piso
  // impede o apagamento; não promete unicidade.
  const MIN = 95;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderForecast(page, { realCss: true });

  const medidas = await page.evaluate(() =>
    [
      { sel: '#fc-oneoffs', col: 'Agendamento' },
      { sel: '#fc-diverg', col: 'Categoria' },
      { sel: '#fc-projecao', col: 'Descrição' },
    ].map(alvo => {
      const row = document.querySelector(`${alvo.sel} .dtable-row`);
      const cells = [...row.children];
      // Em #fc-oneoffs a coluna 0 é a Data (52px) — a identificadora é a
      // Agendamento (coluna 1). Em #fc-projecao a coluna 0 também é a Data
      // (36px), mas a 1ª célula de texto já é a Descrição.
      const alvoCell = alvo.sel === '#fc-oneoffs'
        ? cells[1]
        : cells.find(c => c.classList.contains('trunc') || c.classList.contains('txn-desc'));
      return { ...alvo, w: Math.round(alvoCell.getBoundingClientRect().width) };
    }));

  for (const m of medidas) {
    assert.ok(m.w >= MIN,
      `${m.sel} — coluna "${m.col}" com ${m.w}px (mínimo ${MIN}px): o nome fica ilegível `
      + 'e itens diferentes viram o mesmo prefixo truncado');
  }
});

// Nenhum teste travava o número de células de #fc-oneoffs/#fc-diverg/#fc-projecao.
// No mobile, Avulsos recompõe quatro células em dois tracks; nos demais casos,
// uma célula continua correspondendo a um track. Header, linha e total precisam
// sempre concordar entre si para o valor não cair sob o rótulo errado.
test('PROJEÇÃO: header, linha e total (quando existe) têm o mesmo número de colunas', async t => {
  const alvos = [
    { sel: '#fc-oneoffs', total: false },
    { sel: '#fc-diverg', total: true },
    { sel: '#fc-projecao', total: false },
  ];

  for (const largura of [390, 1200]) {
    const browser = await launchShared(chromium, chromiumLaunchOptions());
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: largura, height: 900 } });
    await renderForecast(page, { realCss: true });

    const medidas = await page.evaluate((alvos) => {
      const visiveis = (el) => [...el.children].filter(c => c.offsetParent !== null).length;
      return alvos.map(({ sel, total }) => {
        const card = document.querySelector(sel);
        const hd = card.querySelector('.dtable-hd');
        const row = card.querySelector('.dtable-row:not(.dtable-row--total)');
        const totRow = total ? card.querySelector('.dtable-row--total') : null;
        const tracks = getComputedStyle(hd).gridTemplateColumns.trim().split(/\s+/).length;
        return {
          sel, tracks,
          hd: visiveis(hd),
          row: row ? visiveis(row) : null,
          totRow: totRow ? visiveis(totRow) : null,
        };
      });
    }, alvos);

    for (const m of medidas) {
      const tracksEsperados = largura <= 480 && m.sel === '#fc-oneoffs' ? 2 : m.hd;
      assert.equal(m.tracks, tracksEsperados,
        `${m.sel} @${largura}px: --cols resolve ${m.tracks} tracks; esperado ${tracksEsperados}`);
      if (m.row !== null) {
        assert.equal(m.row, m.hd,
          `${m.sel} @${largura}px: linha tem ${m.row} células e header tem ${m.hd}`);
      }
      if (m.totRow !== null) {
        assert.equal(m.totRow, m.hd,
          `${m.sel} @${largura}px: total tem ${m.totRow} células e header tem ${m.hd}`);
      }
    }
  }
});

// O ⏰ marcava a categoria cuja projeção vem do agendamento, mas era um emoji
// solto: leitor de tela anunciava "relógio despertador" e a tela não explicava
// o símbolo em lugar nenhum. A explicação mora no PRÓPRIO ⏰ (aria-label para
// leitor de tela, data-tooltip para o toque/hover) — a nota da tabela não a
// repete.
test('PROJEÇÃO: o ⏰ explica o marcador de agendamento no tooltip, não na nota', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);

  const marca = page.locator('#fc-diverg .dtable-row [role="img"]').first();
  assert.equal(await marca.innerText(), '⏰');
  assert.equal(await marca.getAttribute('aria-label'),
    'projeção vem do agendamento, não da mediana histórica');
  assert.equal(await marca.getAttribute('data-tooltip'),
    'projeção vem do agendamento, não da mediana histórica');

  const nota = await page.locator('#fc-diverg .dtable-note').innerText();
  assert.doesNotMatch(nota, /⏰/, 'a nota secundária não carrega mais a legenda do relógio');
});

test('PROJEÇÃO: sem categoria dirigida por agendamento, o ⏰ não é explicado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { noDriven: true });

  assert.equal(await page.locator('#fc-diverg .dtable-row [role="img"]').count(), 0);
  assert.doesNotMatch(await page.locator('#fc-diverg .dtable-note').innerText(), /⏰/);
});

test('PROJEÇÃO: bucket recolhido ou aberto pelo usuário volta assim depois de re-renderizar a grade', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } });
  await renderForecast(page, { realCss: true });
  const cabecalho = bucket => page.locator(`.grade-grp[data-grp="${bucket}"] > .grade-row .grade-lbl--toggle`);
  assert.equal(await cabecalho('fixos').getAttribute('aria-expanded'), 'true', 'Fixos nasce aberto');
  assert.equal(await cabecalho('aportes').getAttribute('aria-expanded'), 'false', 'Aportes nasce fechado');

  await cabecalho('fixos').click();
  await cabecalho('aportes').click();
  const gravado = await page.evaluate(() => ({
    fixos: /** @type {any} */ (window).Dobras.get('projecao.grade.fixos'),
    aportes: /** @type {any} */ (window).Dobras.get('projecao.grade.aportes'),
  }));
  assert.deepEqual(gravado, { fixos: false, aportes: true });

  // O what-if de categoria refaz a grade inteira. A categoria escolhida vive no
  // bucket "Aportes" (aberto pelo usuário); o clique programático não depende de
  // visibilidade, que é justamente o que este teste não está medindo.
  const catId = await page.locator('.grade-grp[data-grp="aportes"] .grade-cat-tog').first().getAttribute('data-cat-id');
  await toggle(page, catId);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
  assert.equal(await cabecalho('fixos').getAttribute('aria-expanded'), 'false', 'o que o usuário fechou segue fechado');
  assert.equal(await cabecalho('aportes').getAttribute('aria-expanded'), 'true', 'o que o usuário abriu segue aberto');
  assert.equal(await page.locator('.grade-grp[data-grp="fixos"]').evaluate(el => el.classList.contains('open')), false);
});
