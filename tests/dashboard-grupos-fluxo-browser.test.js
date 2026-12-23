'use strict';
require('./_setup');
// O card de Despesas por grupo e o Sankey do dinheiro são um só, com o
// alternador Grupos | Fluxo no cabeçalho. Aqui a troca, a persistência, as
// cores por grupo e a arrumação dos rótulos são verificadas no navegador.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard } = require('./_dashboard-harness.js');

const STORE = 'actualplus-dash-destino-view';

async function abrir(t, width, height = 900, opts = {}) {
  const page = await _loadDashboard(t, { width, height }, undefined, opts);
  await page.locator('#dash-mes-destino .dash-dest-card').waitFor();
  return page;
}

/** O ⇄ visível no degrau atual: o do cabeçalho do card no desktop, o da linha
 * do hub no telefone. */
const toggle = page => page.locator('.dash-dest-toggle:visible');
async function mostrarFluxo(page) {
  const botao = toggle(page);
  if (await botao.getAttribute('aria-pressed') !== 'true') await botao.click();
}
async function mostrarGrupos(page) {
  const botao = toggle(page);
  if (await botao.getAttribute('aria-pressed') === 'true') await botao.click();
}

test('DASHBOARD: botão ⇄ Grupos | Fluxo troca título, painel e persiste no aparelho', async t => {
  const page = await abrir(t, 1440);
  const botao = toggle(page);
  const card = page.locator('#dash-mes-destino .dash-dest-card');

  assert.equal(await botao.getAttribute('aria-pressed'), 'false', 'o padrão é Grupos');
  assert.equal(await botao.getAttribute('aria-label'), 'Ver fluxo do dinheiro');
  assert.equal(await card.getAttribute('data-dest-view'), 'groups');
  assert.equal(await page.locator('.dash-dest-title--groups').isVisible(), true);
  assert.equal(await page.locator('.dash-dest-title--flow').isVisible(), false);
  assert.equal(await page.locator('.dash-dest-pane--groups').isVisible(), true);
  assert.equal(await page.locator('.dash-dest-pane--flow').isVisible(), false);

  await botao.click();
  assert.equal(await botao.getAttribute('aria-pressed'), 'true');
  assert.equal(await botao.getAttribute('aria-label'), 'Ver despesas por grupo');
  assert.equal(await card.getAttribute('data-dest-view'), 'flow');
  assert.equal(await page.locator('.dash-dest-title--flow').isVisible(), true);
  assert.equal(await page.locator('.dash-dest-title--groups').isVisible(), false);
  assert.equal(await page.locator('.dash-dest-pane--flow').isVisible(), true);
  assert.equal(await page.locator('.mf-svg').isVisible(), true);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), STORE), 'flow');

  // Voltar ao mês recomeça a página: a escolha gravada volta sozinha.
  await page.reload();
  await page.locator('#dash-mes-destino .dash-dest-card').waitFor();
  assert.equal(await toggle(page).getAttribute('aria-pressed'), 'true');
  assert.equal(await toggle(page).getAttribute('aria-label'), 'Ver despesas por grupo');
  assert.equal(await page.locator('.dash-dest-pane--flow').isVisible(), true);
  assert.equal(await page.locator('.mf-svg').isVisible(), true);

  await toggle(page).click();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), STORE), 'groups');
  const donut = await page.locator('#dash-mes-destino .destino-canvas').boundingBox();
  assert.ok(donut && donut.width > 100, 'a rosca volta a medir ao sair do Fluxo (nasceu oculta)');
  await page.close();
});

test('DASHBOARD: no desktop o Sankey ocupa a meia largura e o card mantém a altura do vizinho', async t => {
  for (const width of [1440, 1280]) {
    const page = await abrir(t, width, 900);
    await mostrarFluxo(page);
    await page.locator('.mf-svg').waitFor({ state: 'visible' });
    const medidas = await page.evaluate(() => {
      const h = sel => Math.round(/** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect().height);
      const box = sel => /** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect();
      const card = box('#dash-mes-destino > .card');
      const svg = box('#dash-mes-destino .mf-svg');
      const labels = [...document.querySelectorAll('.mf-label-col .mf-lbl')].map(el => {
        const r = el.getBoundingClientRect();
        return { col: el.closest('.mf-label-col').className, top: r.top, bottom: r.bottom, left: r.left, right: r.right,
          name: el.querySelector('.mf-lbl-name').textContent };
      });
      const overlaps = [];
      for (let i = 0; i < labels.length; i++) {
        for (let j = i + 1; j < labels.length; j++) {
          const a = labels[i]; const b = labels[j];
          if (a.col !== b.col) continue;
          if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) overlaps.push([a.name, b.name]);
        }
      }
      return {
        destino: h('#dash-mes-destino > .card'),
        fluxo: h('#dash-mes-timeline > .card'),
        cardLeft: card.left, cardRight: card.right,
        svgLeft: svg.left, svgRight: svg.right,
        labels, overlaps,
        dentroDoCard: labels.every(l => l.left >= card.left - 1 && l.right <= card.right + 1
          && l.top >= card.top - 1 && l.bottom <= card.bottom + 1),
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      };
    });
    assert.ok(Math.abs(medidas.destino - medidas.fluxo) <= 1,
      `${width}px: Despesas (${medidas.destino}) e Fluxo de caixa (${medidas.fluxo}) com alturas diferentes`);
    assert.deepEqual(medidas.overlaps, [], `${width}px: rótulos diretos sobrepostos`);
    assert.equal(medidas.dentroDoCard, true, `${width}px: rótulo fora do card`);
    assert.equal(medidas.overflow, false, `${width}px: overflow horizontal`);
    assert.ok(medidas.svgLeft >= medidas.cardLeft && medidas.svgRight <= medidas.cardRight, `${width}px: Sankey fora do card`);
    assert.ok(medidas.labels.length >= 4, `${width}px: esperava rótulos nas duas pontas`);
    await page.close();
  }
});

test('DASHBOARD: rótulos decorativos do Sankey não entram na tabulação', async t => {
  const page = await abrir(t, 1440);
  await mostrarFluxo(page);
  await page.locator('.mf-svg').waitFor({ state: 'visible' });

  const focaveisOcultos = await page.evaluate(() => {
    const card = document.querySelector('#dash-mes-destino .dash-dest-card');
    if (!card) return ['card ausente'];
    const SEL = 'a[href],button,input,select,textarea,summary,[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
    return [...card.querySelectorAll(SEL)]
      .filter(el => el.closest('[aria-hidden="true"]'))
      .map(el => `${el.className || el.tagName}: ${(el.textContent || '').trim().slice(0, 32)}`);
  });
  assert.deepEqual(focaveisOcultos, [], 'nenhum elemento focável dentro de aria-hidden no card');

  const labels = page.locator('.mf-label-col .mf-lbl');
  assert.ok(await labels.count() > 0, 'os rótulos diretos continuam desenhados');
  assert.equal(await page.locator('.mf-label-col .mf-lbl[tabindex]').count(), 0,
    'rótulo decorativo não recebe tabindex');
  await page.close();
});

test('DASHBOARD: no desktop estreito os rótulos do Sankey ficam dentro do gráfico', async t => {
  // 6 grupos + 2 aportes + sobra = 9 destinos no cenário cheio da fixture.
  for (const width of [1024, 1040, 1060, 1080, 1100, 1280, 1440]) {
    const page = await abrir(t, width);
    await mostrarFluxo(page);
    await page.locator('.mf-svg').waitFor({ state: 'visible' });
    const medidas = await page.evaluate(() => {
      const svg = /** @type {Element} */ (document.querySelector('#dash-mes-destino .mf-svg'));
      const card = /** @type {Element} */ (document.querySelector('#dash-mes-destino > .card'));
      const svgBox = svg.getBoundingClientRect();
      const cardBox = card.getBoundingClientRect();
      const labels = [...document.querySelectorAll('#dash-mes-destino .mf-lbl')]
        .filter(el => /** @type {HTMLElement} */ (el).offsetParent !== null)
        .map(el => {
          const r = el.getBoundingClientRect();
          return {
            name: /** @type {Element} */ (el.querySelector('.mf-lbl-name')).textContent,
            col: /** @type {Element} */ (el.closest('.mf-label-col')).className,
            top: r.top, bottom: r.bottom,
          };
        });
      const overlaps = [];
      for (let i = 0; i < labels.length; i++) {
        for (let j = i + 1; j < labels.length; j++) {
          const a = labels[i]; const b = labels[j];
          if (a.col !== b.col) continue;
          if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) overlaps.push([a.name, b.name]);
        }
      }
      return {
        destinos: document.querySelectorAll('#dash-mes-destino .mf-label-col--dst .mf-lbl').length,
        foraDoGrafico: labels.filter(l => l.top < svgBox.top - 1 || l.bottom > svgBox.bottom + 1).map(l => l.name),
        foraDoCard: labels.filter(l => l.top < cardBox.top - 1 || l.bottom > cardBox.bottom + 1).map(l => l.name),
        overlaps,
      };
    });
    assert.equal(medidas.destinos, 9, `${width}px: cenário cheio com 6 grupos, aportes e sobra`);
    assert.deepEqual(medidas.foraDoGrafico, [], `${width}px: rótulo saiu da área do gráfico`);
    assert.deepEqual(medidas.foraDoCard, [], `${width}px: rótulo sobrepõe o rodapé do card`);
    assert.deepEqual(medidas.overlaps, [], `${width}px: rótulos diretos sobrepostos`);
    await page.close();
  }
});

test('DASHBOARD: legendas compactas recortadas não viram parada de Tab no desktop', async t => {
  const page = await abrir(t, 1440);
  await mostrarFluxo(page);
  await page.locator('.mf-svg').waitFor({ state: 'visible' });

  const estado = await page.evaluate(() => {
    const card = /** @type {Element} */ (document.querySelector('#dash-mes-destino .dash-dest-card'));
    const SEL = 'a[href],button,input,select,textarea,summary,[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
    // Alvo conta como visível se o centro do próprio retângulo é pintado: o
    // recorte das listas compactas (clip 1×1) devolve outro elemento no ponto.
    const invisiveis = [...card.querySelectorAll(SEL)]
      .filter(el => /** @type {HTMLElement} */ (el).tabIndex >= 0)
      // display:none não é parada de Tab; o alvo que conta é o que o navegador
      // desenha (checkVisibility) mas o recorte deixa invisível.
      .filter(el => !el.checkVisibility || el.checkVisibility({ checkVisibilityCSS: true }))
      .filter(el => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return true;
        const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
        const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return true;
        const hit = document.elementFromPoint(x, y);
        return !hit || !(hit === el || el.contains(hit));
      })
      .map(el => `${el.className || el.tagName}: ${(el.textContent || '').trim().slice(0, 32)}`);
    const listas = /** @type {Element} */ (card.querySelector('.mf-legends--mobile'));
    const listBox = listas.getBoundingClientRect();
    return {
      invisiveis,
      listasRecortadas: listBox.width <= 1 || listBox.height <= 1,
      legTabindex: [...card.querySelectorAll('.mf-leg')].map(el => el.getAttribute('tabindex')),
    };
  });

  assert.equal(estado.listasRecortadas, true, 'no desktop as listas compactas seguem recortadas');
  assert.deepEqual(estado.invisiveis, [], 'nenhum alvo focável invisível no card');
  assert.ok(estado.legTabindex.length > 0, 'legendas continuam no DOM para o leitor de tela');
  assert.ok(estado.legTabindex.every(v => v === '-1'), 'linhas recortadas fora da tabulação');
  await page.close();
});

test('DASHBOARD: no telefone as legendas compactas continuam focáveis', async t => {
  const page = await abrir(t, 390, 844);
  await mostrarFluxo(page);
  await page.locator('.mf-svg').waitFor({ state: 'visible' });

  const legs = page.locator('.mf-legends--mobile .mf-leg');
  const total = await legs.count();
  assert.ok(total > 0, 'listas compactas no telefone');
  assert.equal(await page.locator('.mf-legends--mobile .mf-leg[tabindex="0"]').count(), total,
    'todas as linhas visíveis entram na tabulação');
  await legs.first().focus();
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.mf-leg')), true,
    'a primeira legenda recebe foco');
  await page.close();
});

// A legenda compacta aparece pela largura do CARD (`@container dash`), não da
// janela: numa janela de ~500px o `.dash-inner` fica em 472px e as listas
// entram na tela. O foco tem que acompanhar a mesma medida — antes ele vinha
// de `matchMedia` (janela), e as linhas visíveis saíam da tabulação.
test('DASHBOARD: foco das legendas compactas segue a largura do card, não a da janela', async t => {
  const medir = page => page.evaluate(() => {
    const inner = /** @type {Element} */ (document.querySelector('.dash-inner'));
    const listas = /** @type {Element} */ (document.querySelector('#dash-mes-destino .mf-legends--mobile'));
    const box = listas.getBoundingClientRect();
    return {
      card: Math.round(inner.getBoundingClientRect().width),
      janela: innerWidth,
      visiveis: box.width > 1 && box.height > 1,
      legs: [...document.querySelectorAll('#dash-mes-destino .mf-leg')].map(el => el.getAttribute('tabindex')),
    };
  });

  // Janela acima de 480px com o card abaixo disso: listas na tela e focáveis.
  for (const width of [490, 500]) {
    const page = await abrir(t, width, 844);
    await mostrarFluxo(page);
    await page.locator('.mf-svg').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const el = document.querySelector('#dash-mes-destino .mf-legends--mobile');
      return !!el && el.getBoundingClientRect().width > 1;
    });
    const estado = await medir(page);
    assert.ok(estado.janela > 480, `${width}px: a janela deveria passar do corte`);
    assert.ok(estado.card <= 480, `${width}px: o card deveria ficar no modo compacto (${estado.card}px)`);
    assert.equal(estado.visiveis, true, `${width}px: listas compactas visíveis`);
    assert.ok(estado.legs.length > 0, `${width}px: legendas no DOM`);
    assert.ok(estado.legs.every(v => v === '0'), `${width}px: linha visível fora da tabulação (${estado.legs[0]})`);
    await page.locator('#dash-mes-destino .mf-leg').first().focus();
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.mf-leg')), true,
      `${width}px: a legenda visível recebe foco`);
    await page.close();
  }

  // Mesma janela estreitando a partir do desktop: o card cruza o corte e o
  // tabindex acompanha sem recarregar a página.
  const page = await abrir(t, 1440);
  await mostrarFluxo(page);
  await page.locator('.mf-svg').waitFor({ state: 'visible' });
  let estado = await medir(page);
  assert.ok(estado.card > 480, 'desktop: card largo');
  assert.ok(estado.legs.every(v => v === '-1'), 'desktop: legendas recortadas fora da tabulação');
  await page.setViewportSize({ width: 500, height: 844 });
  await page.waitForFunction(() => {
    const el = document.querySelector('#dash-mes-destino .mf-legends--mobile');
    const legs = [...document.querySelectorAll('#dash-mes-destino .mf-leg')];
    return !!el && el.getBoundingClientRect().width > 1 && legs.length > 0
      && legs.every(l => l.getAttribute('tabindex') === '0');
  }, null, { timeout: 5000 });
  estado = await medir(page);
  assert.ok(estado.card <= 480, `1440→500: card no modo compacto (${estado.card}px)`);
  assert.ok(estado.legs.every(v => v === '0'), '1440→500: legendas visíveis entram na tabulação');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => {
    const el = document.querySelector('#dash-mes-destino .mf-legends--mobile');
    const legs = [...document.querySelectorAll('#dash-mes-destino .mf-leg')];
    return !!el && el.getBoundingClientRect().width <= 1 && legs.length > 0
      && legs.every(l => l.getAttribute('tabindex') === '-1');
  }, null, { timeout: 5000 });
  estado = await medir(page);
  assert.ok(estado.legs.every(v => v === '-1'), '500→1440: legendas recortadas saem da tabulação');
  await page.close();
});

test('DASHBOARD: rosca, barras e Sankey dão a mesma cor a cada grupo', async t => {
  const page = await abrir(t, 1440);
  const cores = await page.evaluate(() => {
    const bar = [...document.querySelectorAll('#dash-mes-destino .destino-leg')].map(el => ({
      label: el.querySelector('.destino-leg-lbl').textContent,
      color: /** @type {HTMLElement} */ (el.querySelector('.rpt-dot')).style.background,
    }));
    const sankey = [...document.querySelectorAll('#dash-mes-destino .mf-lbl--group')].map(el => ({
      label: el.querySelector('.mf-lbl-name').textContent,
      color: /** @type {HTMLElement} */ (el.querySelector('.mf-lbl-dot')).style.background,
    }));
    return { bar, sankey };
  });
  for (const row of cores.sankey) {
    const same = cores.bar.find(b => b.label === row.label);
    if (same) assert.equal(row.color, same.color, `${row.label}: cor divergente entre rosca e Sankey`);
  }
  assert.ok(cores.sankey.length > 0, 'sem rótulos de grupo no Sankey');
  await page.close();
});

test('DASHBOARD: o ⇄ do hub some no mês sem destino alternável e volta com o estado salvo', async t => {
  // Mês cheio → mês sem despesa → mês cheio. Na volta, o botão precisa reaparecer
  // com a leitura salva; no mês vazio, não pode sobrar um botão que só grava a
  // preferência sem trocar conteúdo (o destino vira card vazio, sem ⇄).
  // Relógio fixo em novembro/2026: o teste navega para outubro (mês sem despesa)
  // e volta; com o mês real, "anterior" deixaria de ser outubro e a espera estoura.
  const page = await abrir(t, 390, 844, { now: '2026-11-20T12:00:00-03:00' });
  const hub = page.locator('#dash-hub-dest-toggle');
  const cheio = page.locator('#dash-mes-destino .dash-dest-card');
  assert.equal(await hub.isVisible(), true, 'mês cheio: ⇄ na linha do seletor');
  await hub.click();
  assert.equal(await hub.getAttribute('aria-pressed'), 'true', 'entrou no Fluxo');

  // O mês anterior responde sem despesa: `/api/mes` sem expenseFlow nem timeline.
  await page.route('**/api/mes?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    if (mes !== '2026-10') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, expenseFlow: null, timeline: null }) });
  });
  // No telefone o botão do month-nav não fica visível (a navegação é por
  // gesto/seletor): o clique programático é o mesmo caminho do botão.
  await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('dash-btn-prev')).click());
  await page.waitForFunction(() => /outubro/i.test(
    document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.waitForFunction(() => !document.querySelector('#dash-mes-destino .dash-dest-card'));
  assert.equal(await cheio.count(), 0, 'mês vazio: sem card alternável');
  assert.equal(await hub.isHidden(), true, 'mês vazio: o ⇄ some junto com o card');

  await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('dash-btn-next')).click());
  await page.waitForFunction(() => /novembro/i.test(
    document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.locator('#dash-mes-destino .dash-dest-card').waitFor();
  assert.equal(await hub.isVisible(), true, 'mês cheio: o ⇄ volta');
  assert.equal(await hub.getAttribute('aria-pressed'), 'true', 'e volta no Fluxo salvo');
  assert.equal(await hub.getAttribute('aria-label'), 'Ver despesas por grupo');
  assert.equal(await page.locator('#dash-mes-destino .dash-dest-card').getAttribute('data-dest-view'), 'flow');
  await page.close();
});

test('DASHBOARD: o ⇄ do hub some na falha do /api/mes e volta no estado certo ao retomar o mês cheio', async t => {
  // Mês cheio com a aba Despesas → mês cujo /api/mes falha → mês cheio. A falha
  // chama `_setMesHidden(true)`, que esconde resumo, gráficos e abas; o ⇄ recém
  // externalizado precisa sumir junto (antes só trocava a preferência sobre um
  // hub vazio). Na volta ele reaparece com o estado salvo.
  // Mesmo relógio fixo do teste anterior: navega para outubro e volta a novembro.
  const page = await abrir(t, 390, 844, { now: '2026-11-20T12:00:00-03:00' });
  const hub = page.locator('#dash-hub-dest-toggle');
  await hub.click();
  assert.equal(await hub.getAttribute('aria-pressed'), 'true', 'entrou no Fluxo');

  await page.route('**/api/mes?*', route => {
    const mes = new URL(route.request().url()).searchParams.get('month');
    if (mes !== '2026-10') return route.continue();
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
  });

  await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('dash-btn-prev')).click());
  await page.waitForFunction(() => /outubro/i.test(
    document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.locator('#dash-mes-erro').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#dash-mes-destino').isHidden(), true, 'blocos do mês ocultos na falha');
  assert.equal(await page.locator('#dash-hub-tabs').isHidden(), true, 'abas do hub ocultas na falha');
  assert.equal(await hub.isHidden(), true, 'falha do /api/mes: o ⇄ some junto com os blocos');

  await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('dash-btn-next')).click());
  await page.waitForFunction(() => /novembro/i.test(
    document.querySelector('#dash-nav-mount .month-label')?.textContent || ''));
  await page.locator('#dash-mes-destino .dash-dest-card').waitFor();
  assert.equal(await hub.isVisible(), true, 'mês cheio: o ⇄ volta');
  assert.equal(await hub.getAttribute('aria-pressed'), 'true', 'e volta no Fluxo salvo');
  assert.equal(await hub.getAttribute('aria-label'), 'Ver despesas por grupo');
  assert.equal(await page.locator('#dash-mes-destino .dash-dest-card').getAttribute('data-dest-view'), 'flow');
  await page.close();
});

test('DASHBOARD: no telefone o Sankey fica sem rótulos e as listas compactas aparecem', async t => {
  for (const width of [360, 390, 412, 440]) {
    const page = await abrir(t, width, 844);
    await mostrarFluxo(page);
    await page.locator('.mf-svg').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.mf-label-col').first().isVisible(), false, `${width}px: rótulos diretos escondidos`);
    assert.equal(await page.locator('.mf-legends--mobile').isVisible(), true, `${width}px: listas compactas visíveis`);
    const listas = page.locator('.mf-legends--mobile');
    assert.match(await listas.innerText(), /De onde veio/);
    assert.match(await listas.innerText(), /Para onde foi/);
    assert.equal(await listas.locator('.mf-leg-pct').count(), 0, `${width}px: lista sem percentual`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false,
      `${width}px: overflow horizontal`);
    await page.close();
  }
});

test('DASHBOARD: cruzar o breakpoint compacto refaz a geometria do Sankey', async t => {
  const page = await abrir(t, 390, 844);
  const medir = () => page.evaluate(() => {
    const svg = /** @type {SVGSVGElement} */ (document.querySelector('#dash-mes-destino .mf-svg'));
    const plot = /** @type {Element} */ (document.querySelector('#dash-mes-destino .mf-plot'));
    const card = /** @type {Element} */ (document.querySelector('#dash-mes-destino > .card'));
    const plotBox = plot.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    const labels = [...document.querySelectorAll('#dash-mes-destino .mf-lbl')]
      .filter(el => /** @type {HTMLElement} */ (el).offsetParent !== null)
      .map(el => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, col: /** @type {Element} */ (el.closest('.mf-label-col')).className,
          name: /** @type {Element} */ (el.querySelector('.mf-lbl-name')).textContent };
      });
    const overlaps = [];
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        const a = labels[i]; const b = labels[j];
        if (a.col !== b.col) continue;
        if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) overlaps.push([a.name, b.name]);
      }
    }
    return {
      viewH: svg.viewBox.baseVal.height,
      labels,
      overlaps,
      foraDoPlot: labels.filter(l => l.top < plotBox.top - 1 || l.bottom > plotBox.bottom + 1).map(l => l.name),
      foraDoCard: labels.filter(l => l.top < cardBox.top - 1 || l.bottom > cardBox.bottom + 1).map(l => l.name),
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
  const desktopOk = (m, quando) => {
    assert.ok(m.viewH >= 500, `${quando}: geometria compacta mantida (${m.viewH})`);
    assert.ok(m.labels.length >= 6, `${quando}: esperava os rótulos das duas pontas`);
    assert.deepEqual(m.overlaps, [], `${quando}: rótulos sobrepostos`);
    assert.deepEqual(m.foraDoPlot, [], `${quando}: rótulo saiu da área do gráfico`);
    assert.deepEqual(m.foraDoCard, [], `${quando}: rótulo sobrepõe o rodapé do card`);
    assert.equal(m.overflow, false, `${quando}: overflow horizontal`);
  };

  // Abre no telefone, já no Fluxo: a geometria nasce compacta (sem rótulos diretos).
  await mostrarFluxo(page);
  await page.locator('.mf-svg').waitFor({ state: 'visible' });
  const compacta = await medir();
  assert.ok(compacta.viewH <= 400, `compacto: geometria inesperada (${compacta.viewH})`);
  assert.deepEqual(compacta.labels, [], 'compacto: rótulos diretos escondidos');

  // 390 → 1440 sem recarregar: o observador refaz o desenho na altura do desktop.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => {
    const svg = /** @type {SVGSVGElement} */ (document.querySelector('#dash-mes-destino .mf-svg'));
    return !!svg && svg.viewBox.baseVal.height >= 500;
  });
  desktopOk(await medir(), '390→1440');

  // 1440 → 390: volta ao modo compacto e às listas de nome + valor.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => {
    const svg = /** @type {SVGSVGElement} */ (document.querySelector('#dash-mes-destino .mf-svg'));
    return !!svg && svg.viewBox.baseVal.height <= 400;
  });
  assert.equal(await page.locator('.mf-label-col').first().isVisible(), false, '390: rótulos diretos escondidos');
  assert.equal(await page.locator('.mf-legends--mobile').isVisible(), true, '390: listas compactas visíveis');

  // Caminho inverso com o Fluxo oculto: 390 → 1440 → Fluxo regenera ao abrir a aba.
  await mostrarGrupos(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mostrarFluxo(page);
  await page.waitForFunction(() => {
    const svg = /** @type {SVGSVGElement} */ (document.querySelector('#dash-mes-destino .mf-svg'));
    return !!svg && svg.viewBox.baseVal.height >= 500;
  });
  desktopOk(await medir(), 'aba Fluxo aberta no desktop');
  await page.close();
});
