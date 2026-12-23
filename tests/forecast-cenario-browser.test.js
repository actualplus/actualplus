'use strict';
require('./_setup');

// Projeção no navegador: o cenário rege a página, tabelas sem rolagem horizontal,
// Avulsos e Divergências.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');
const { renderForecast, snapshot, toggle, openCategory } = require('./_forecast-harness.js');

test('PROJEÇÃO: botão de categoria mantém tipografia e alinhamento em desktop e tablet', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const width of [1280, 600]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await renderForecast(page, { realCss: true });
    const cinema = await openCategory(page, 'guilt', 'Lazer', 'cinema');
    const style = await cinema.evaluate(el => {
      // O toggle de categoria vive dentro da célula `rowheader`; a linha é o
      // ancestral estável para alcançar as células de valor.
      const value = el.closest('.grade-row').querySelector('.grade-td');
      const buttonStyle = getComputedStyle(el);
      const valueStyle = getComputedStyle(value);
      return {
        buttonFontSize: buttonStyle.fontSize,
        valueFontSize: valueStyle.fontSize,
        textAlign: buttonStyle.textAlign,
        buttonTop: Math.round(el.getBoundingClientRect().top),
        valueTop: Math.round(value.getBoundingClientRect().top),
      };
    });
    assert.equal(style.buttonFontSize, '12px', `${width}px: botão usa --fs-sm`);
    assert.equal(style.valueFontSize, '14px', `${width}px: valor mantém a escala principal`);
    assert.equal(style.textAlign, 'left', `${width}px: rótulo continua alinhado à esquerda`);
    assert.equal(style.buttonTop, style.valueTop, `${width}px: rótulo e valores ocupam a mesma linha`);
    await page.close();
  }
});

test('PROJEÇÃO: desligar uma categoria rege a página inteira, não só a grade', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);

  const antes = await snapshot(page);
  await toggle(page, 'cinema');
  const depois = await snapshot(page);

  // Os que já funcionavam — guarda contra regressão do que motivou o pedido.
  assert.notEqual(depois.despesaTotal, antes.despesaTotal, 'grade: despesa total');
  assert.notEqual(depois.acumulado, antes.acumulado, 'chart: saldo acumulado');
  assert.notEqual(depois.despesaChart, antes.despesaChart, 'chart: receita × despesa');
  assert.notEqual(depois.big4Livre, antes.big4Livre, 'chart: Big-4 (segmento Não alocado)');

  // Os seis que não reagiam.
  assert.ok(antes.banda > depois.banda,
    `banda encolhe sem a dispersão da categoria (${antes.banda} → ${depois.banda})`);
  assert.notEqual(depois.referencia, antes.referencia, 'grade: linha de referência da outra base');
  assert.notEqual(depois.divergTotal, antes.divergTotal, 'divergências: linha de total');
  assert.equal(antes.divergTemCinema, true, 'a categoria estava listada nas divergências');
  assert.equal(depois.divergTemCinema, false, 'e sai da lista com o cenário');
  assert.equal(antes.avulsosOff, 0);
  assert.equal(depois.avulsosOff, 1, 'avulsos: a linha da categoria fica esmaecida');
  assert.equal(antes.projecaoOff, 0);
  assert.equal(depois.projecaoOff, 1, '60 dias: a linha da categoria fica esmaecida');
  assert.notEqual(depois.projecaoAcumulado, antes.projecaoAcumulado,
    '60 dias: o acumulado pula a linha excluída');

  // O tooltip do bucket passa a nomear o valor que saiu — o percentual é
  // inteiro e a maioria das categorias não o move, então sem isso ele parece
  // não ter ouvido o clique (foi exatamente o sintoma relatado).
  const comSufixo = depois.bucketTooltips.filter(t => /fora do cenário/.test(t));
  assert.equal(antes.bucketTooltips.some(t => /fora do cenário/.test(t)), false,
    'sem cenário não há valor excluído a anunciar');
  assert.equal(comSufixo.length, 1, 'só o bucket que perdeu a categoria anuncia');
  // O tooltip abre com o valor CHEIO porque a célula passou a imprimir o
  // compacto ("11,9 mil") — com 12 meses o valor completo não cabe na coluna.
  // O número exato não sumiu, mudou de lugar: é o tooltip que o guarda.
  assert.match(semNbsp(comSufixo[0]),
    /^mês: .+\nvalor: R\$ .+\n(despesa|receita) do mês: .+\n\n\d+% da (despesa|receita) de .+\n\nR\$ .+ fora do cenário$/);
});

test('PROJEÇÃO: desligar um aporte recompõe a curva de patrimônio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);

  const antes = await snapshot(page);
  await toggle(page, 'investimentos');
  const comAporteFora = await snapshot(page);
  await toggle(page, 'investimentos');   // religa
  await toggle(page, 'cinema');
  const comDespesaFora = await snapshot(page);

  const a = antes.patrimonio.split(',').map(Number);
  const semAporte = comAporteFora.patrimonio.split(',').map(Number);
  const semDespesa = comDespesaFora.patrimonio.split(',').map(Number);

  assert.equal(a[0], semAporte[0], 'a âncora é medida e não muda com o cenário');
  // O INVARIANTE: desligar um aporte sobe o CAIXA e tira o mesmo valor do lado
  // do ativo. Se esta curva se mexesse, o app estaria dizendo que parar de
  // poupar enriquece.
  assert.deepEqual(semAporte, a, 'aporte é movimento, não perda');
  assert.ok(semAporte.some((v, i) => v !== a[i]) === false);
  // Contraprova: desligar DESPESA de verdade tem que mover a curva — senão a
  // asserção acima passaria só por a curva ser insensível a tudo.
  assert.ok(semDespesa[1] > a[1], 'dinheiro que deixa de sair fica no patrimônio');
});

test('PROJEÇÃO: cancelar o formulário do cenário devolve o foco ao botão que o abriu', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);

  await page.locator('#fc-cen-open').click();
  const abridor = page.locator('#fc-scenario [data-cen-form="extra"]');
  await abridor.click();
  assert.equal(await page.locator('#fc-scenario form[data-cen-type="extra"]').count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'SELECT', 'o formulário abre no primeiro campo');

  await page.locator('#fc-scenario [data-cen-cancel]').click();
  assert.equal(await page.locator('#fc-scenario form').count(), 0, 'o formulário fecha');
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('data-cen-form')),
    'extra',
    'o foco volta ao botão que abriu aquele formulário',
  );
});

test('PROJEÇÃO: limpar o cenário devolve a página ao estado do servidor', async t => {
  // A invariante que mais importa: ida e volta pelo caminho de recálculo tem
  // que reproduzir, campo a campo, o que o servidor mandou.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);

  const antes = await snapshot(page);
  await toggle(page, 'cinema');
  await page.locator('#fc-scenario-clear').click();
  const depois = await snapshot(page);

  assert.deepEqual(depois, antes);
});

test('PROJEÇÃO: nenhuma tabela cria rolagem horizontal no viewport móvel', async t => {
  // 390px é o alvo (iPhone padrão); 313px é a área útil depois dos paddings.
  // O sintoma que originou isto: a coluna de dinheiro saía da tela e a borda
  // cortava o valor no meio — `−R$ 88` no lugar de `−R$ 881,32`. Valor cortado
  // não parece cortado, então isto é dado errado na tela, não só desconforto.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderForecast(page, { realCss: true });

  const medidas = await page.evaluate(() => {
    const alvos = ['#fc-oneoffs', '#fc-diverg', '#fc-projecao'];
    return alvos.map(sel => {
      const dt = document.querySelector(`${sel} .dtable`);
      const sc = dt && dt.closest('.tscroll');
      return {
        sel,
        achou: !!dt,
        // Tabela em .tscroll transborda de propósito — o contrato dela é outro
        // (coluna fixa + snap + sombra), coberto pelos testes da grade.
        rola: !!sc,
        stick: sc ? /** @type {HTMLElement} */ (sc).style.getPropertyValue('--stick').trim() : '',
        scrollWidth: dt ? Math.round(dt.scrollWidth) : 0,
        clientWidth: dt ? Math.round(dt.parentElement.clientWidth) : 0,
      };
    });
  });

  for (const m of medidas) {
    assert.ok(m.achou, `${m.sel}: .dtable não renderizou`);
    if (m.rola) {
      assert.match(m.stick, /^\d+px$/,
        `${m.sel} rola horizontalmente mas não declara --stick — a coluna fixa não se ancora`);
      continue;
    }
    assert.ok(m.scrollWidth <= m.clientWidth,
      `${m.sel} estoura a área útil: ${m.scrollWidth}px de conteúdo em ${m.clientWidth}px — `
      + 'coluna de dinheiro sai da tela e o valor é cortado na borda');
  }
});

test('PROJEÇÃO: sem overflow também na faixa de tablet (600px)', async t => {
  // Sem .tscroll, entre 481px e 767px vale --cols (6 colunas na tabela de 60
  // dias). Texto comprimindo com ellipsis é aceitável nessa faixa; conteúdo
  // estourando a área útil não é.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 600, height: 900 } });
  await renderForecast(page, { realCss: true });

  const medidas = await page.evaluate(() =>
    ['#fc-oneoffs', '#fc-projecao'].map(sel => {
      // #fc-diverg fica de fora: rola de propósito em toda largura.
      const dt = document.querySelector(`${sel} .dtable`);
      return {
        sel,
        scrollWidth: Math.round(dt.scrollWidth),
        clientWidth: Math.round(dt.parentElement.clientWidth),
      };
    }));
  for (const m of medidas) {
    assert.ok(m.scrollWidth <= m.clientWidth, `${m.sel}: ${m.scrollWidth}px em ${m.clientWidth}px`);
  }
});

test('PROJEÇÃO: Avulsos e Divergências ocupam linhas próprias em largura total', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await renderForecast(page, { realCss: true });

  const boxes = await page.evaluate(() => {
    const rect = selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, right: r.right, bottom: r.bottom };
    };
    return { grid: rect('.fc-tables-grid'), oneoffs: rect('#fc-oneoffs'), diverg: rect('#fc-diverg') };
  });
  assert.ok(Math.abs(boxes.oneoffs.x - boxes.grid.x) < 1
    && Math.abs(boxes.oneoffs.right - boxes.grid.right) < 1,
    `Avulsos não ocupa toda a largura da grade: ${JSON.stringify(boxes)}`);
  assert.ok(Math.abs(boxes.diverg.x - boxes.grid.x) < 1
    && Math.abs(boxes.diverg.right - boxes.grid.right) < 1,
    `Divergências não ocupa toda a largura da grade: ${JSON.stringify(boxes)}`);
  assert.ok(boxes.diverg.y >= boxes.oneoffs.bottom,
    'Divergências deve começar na linha abaixo de Avulsos');
});

test('PROJEÇÃO: Avulsos abre pelos Meses e recompõe as quatro células no mobile', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    await renderForecast(page, { realCss: true });

    assert.deepEqual(await page.locator('#fc-oneoffs .dtable-hd > span').allTextContents(),
      ['Meses', 'Agendamento', 'Categoria', 'Valor']);
    const first = page.locator('#fc-oneoffs .dtable-row').first();
    assert.equal(await first.locator(':scope > span').nth(0).innerText(), 'Dez',
      'a 1ª coluna é o mês da ocorrência');
    assert.equal(await first.locator(':scope > span').nth(1).innerText(), 'Seguro auto — renovação');
    assert.equal(await first.locator(':scope > span').nth(2).innerText(), 'Seguro auto',
      'a categoria é o nome do catálogo, não o rótulo do agendamento');

    if (viewport.width === 390) {
      const cells = await first.locator(':scope > span').evaluateAll(spans => spans.map(span => {
        const r = span.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right) };
      }));
      // Agendamento (1) abre a linha à esquerda; Meses (0) o acompanha à
      // direita. Categoria (2) | Valor (3) formam a 2ª linha. Fontes secundárias
      // podem deslocar a caixa em até 2px na mesma linha.
      assert.ok(Math.abs(cells[1].y - cells[0].y) <= 2, 'Agendamento e Meses dividem a 1ª linha');
      assert.ok(Math.abs(cells[3].y - cells[2].y) <= 2, 'Categoria e Valor dividem a 2ª linha');
      assert.ok(cells[2].y > cells[1].y + 2, 'Categoria fica abaixo do Agendamento');
      assert.ok(cells[0].x >= cells[1].right && cells[3].x >= cells[2].right,
        `coluna direita invadiu a esquerda: ${JSON.stringify(cells)}`);
    }
    await page.close();
  }
});

test('PROJEÇÃO: Divergências distribui toda a sobra para Categoria no desktop', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const envelope of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await renderForecast(page, { realCss: true, envelope });
    const medidas = await page.locator('#fc-diverg .fc-diverg-table').evaluate(table => {
      const scroller = table.parentElement;
      const cols = [...table.querySelector('.dtable-hd').children].map(cell =>
        Math.round(cell.getBoundingClientRect().width));
      return {
        table: Math.round(table.getBoundingClientRect().width),
        available: Math.round(scroller.getBoundingClientRect().width),
        cols,
      };
    });
    assert.ok(Math.abs(medidas.table - medidas.available) <= 1,
      `tabela não ocupa o card: ${JSON.stringify(medidas)}`);
    assert.ok(medidas.cols[0] > medidas.cols[1],
      `Categoria não absorveu a sobra: ${JSON.stringify(medidas.cols)}`);
    assert.ok(Math.max(...medidas.cols.slice(1)) - Math.min(...medidas.cols.slice(1)) <= 1,
      `colunas numéricas não têm larguras iguais: ${JSON.stringify(medidas.cols)}`);
    // Tabela cheia e sem rolagem: a sombra da coluna fixa não tem mais o que
    // proteger e virava um separador à esquerda de "Projeção".
    const shadow = await page.locator('#fc-diverg .fc-diverg-table .dtable-hd > :first-child')
      .evaluate(el => getComputedStyle(el).boxShadow);
    assert.equal(shadow, 'none',
      `separador à esquerda de Projeção deveria sumir no desktop: ${shadow}`);
    await page.close();
  }
});

test('PROJEÇÃO: hover na linha de Divergências tira a sombra da Categoria', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    await renderForecast(page, { realCss: true });
    const row = page.locator('#fc-diverg .fc-diverg-table .dtable-row').first();
    await row.hover();
    const shadow = await row.locator(':scope > :first-child')
      .evaluate(el => getComputedStyle(el).boxShadow);
    assert.equal(shadow, 'none',
      `hover deveria tirar a sombra da Categoria em ${viewport.width}px: ${shadow}`);
    await page.close();
  }
});

test('PROJEÇÃO: Atrasado fica à direita do texto na célula Descrição', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const page = await browser.newPage({ viewport });
    await renderForecast(page, { realCss: true });
    const desc = page.locator('#fc-projecao .dtable-row:has(.fc-overdue-badge) > .txn-desc').first();
    // O selo carrega as classes compartilhadas do componente (`pill ...`), então
    // a ordem é conferida pela presença das classes, não pelo `className` exato.
    const estrutura = await desc.evaluate(el => [...el.children].map(child => ({
      texto: child.classList.contains('txn-desc-text'),
      selo: child.classList.contains('fc-overdue-badge'),
    })));
    assert.deepEqual(estrutura, [
      { texto: true, selo: false },
      { texto: false, selo: true },
    ], `${viewport.width}px: texto deve vir antes do status dentro da Descrição`);
    const posicao = await desc.evaluate(el => {
      const text = el.querySelector('.txn-desc-text').getBoundingClientRect();
      const badge = el.querySelector('.fc-overdue-badge').getBoundingClientRect();
      return { textRight: text.right, badgeLeft: badge.left, badgeWidth: badge.width };
    });
    assert.ok(posicao.badgeLeft >= posicao.textRight,
      `${viewport.width}px: Atrasado não ficou à direita do texto (${JSON.stringify(posicao)})`);
    assert.ok(posicao.badgeWidth > 0, `${viewport.width}px: Atrasado foi comprimido`);
    await page.close();
  }
});

test('PROJEÇÃO: a grade mantém o rótulo da linha visível ao rolar entre meses', async t => {
  // 1285px de grade em 313px úteis: um mês por vez. Sem coluna fixa, ao rolar
  // para a direita os rótulos (💰 Receita, Despesa total, Caixa no fechamento) saem
  // junto e sobra uma coluna de números sem identidade de linha.
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderForecast(page, { realCss: true });

  const medida = await page.evaluate(async () => {
    const grade = document.querySelector('.grade');
    const sc = grade.closest('.tscroll');
    const lbl = [...grade.querySelectorAll('.grade-row--bold .grade-lbl')]
      .find(e => e.textContent.includes('Caixa no fechamento'));
    const antes = Math.round(lbl.getBoundingClientRect().left);
    sc.scrollLeft = 400;
    await new Promise(r => setTimeout(r, 300));
    return {
      antes,
      depois: Math.round(lbl.getBoundingClientRect().left),
      texto: lbl.textContent.trim(),
      rolou: Math.round(sc.scrollLeft) > 0,
      scrollWidth: Math.round(sc.scrollWidth),
      clientWidth: Math.round(sc.clientWidth),
    };
  });

  assert.ok(medida.scrollWidth > medida.clientWidth,
    'a grade precisa ser mais larga que a tela para o teste significar algo');
  assert.ok(medida.rolou, 'o scroller não rolou');
  assert.equal(medida.depois, medida.antes,
    `o rótulo "${medida.texto}" saiu da tela ao rolar (${medida.antes}px → ${medida.depois}px)`);
});
