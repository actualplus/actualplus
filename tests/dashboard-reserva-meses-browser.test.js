'use strict';
require('./_setup');

// Dashboard, card Resumo com a aba Segurança no telefone: a Reserva mostra a
// cobertura em texto na linha do rótulo (sem barra de meses), com plural, meta
// atingida e sem dados. O card de Segurança do desktop mantém os blocos (um por
// mês da meta). Também cobre "Faltam" na linha do valor do Mês à frente.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('../tools/screenshots/fixtures.js');
const { semNbsp } = require('./_web-harness.js');
const { _loadDashboard } = require('./_dashboard-harness.js');

const TAB = '#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]';
const PANE = '#dash-mes-resumo .dash-sum-safety';

/** Horizonte sintético com a reserva informada. @param {Record<string, number|null>} reserve */
function horizonteComReserva(reserve) {
  return {
    ...structuredClone(fixtures.horizonte),
    reserve: reserve && {
      complete: false, name: 'Economias', avgSpending: 523000,
      currentBalance: 2200000, currentMonths: 4.2, targetMonths: 6,
      targetAmount: 3138000, gapAmount: 938000, gapMonths: 1.8, pct: 70,
      ...reserve,
    },
  };
}

/** @param {any} t @param {Record<string, number|null>} reserve @param {number} [width] */
async function abrirPane(t, reserve, width = 390) {
  const page = await _loadDashboard(t, { width, height: 844 }, undefined, { horizonte: horizonteComReserva(reserve) });
  await page.locator(TAB).click();
  await page.locator(PANE).waitFor();
  return page;
}

/** Arredonda os preenchimentos para comparar com folga de 1%. @param {number[]} values */
const _pct = values => values.map(v => Math.round(v * 100));

/** Cobertura na linha do rótulo da Reserva (telefone) e ausência da barra.
 * @param {any} page */
const _cobertura = page => page.evaluate(() => {
  const pane = /** @type {Element} */ (document.querySelector('#dash-mes-resumo .dash-sum-safety'));
  const res = /** @type {Element} */ (pane.querySelector('.dash-sum-res'));
  const rotulo = /** @type {Element} */ (res.querySelector('.dash-sum-lbl'));
  const nome = /** @type {Element} */ (rotulo.querySelector('.dash-sum-name'));
  const cobertura = /** @type {HTMLElement|null} */ (rotulo.querySelector('.dash-sum-cover'));
  const valor = /** @type {Element} */ (res.querySelector('.dash-sum-val'));
  const centro = el => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
  return {
    barras: pane.querySelectorAll('.dash-sum-months, .dash-sum-seg, .dash-sum-slot, .dash-sum-meta').length,
    filhosDaColuna: [...res.children].map(c => c.className),
    texto: cobertura ? cobertura.innerText.trim() : '',
    separador: cobertura ? getComputedStyle(cobertura, '::before').content : '',
    corCobertura: cobertura ? getComputedStyle(cobertura).color : '',
    corRotulo: getComputedStyle(nome).color,
    corMuted: getComputedStyle(document.documentElement).getPropertyValue('--muted').trim(),
    mesmaLinha: cobertura ? Math.abs(centro(cobertura) - centro(nome)) <= 2 : null,
    valorAbaixo: valor.getBoundingClientRect().top >= rotulo.getBoundingClientRect().bottom - 0.5,
    valor: valor.textContent.trim(),
  };
});

test('RESERVA 390: a cobertura sobe para a linha do rótulo e a aba não tem barra', async t => {
  const page = await abrirPane(t, {
    currentBalance: 563, currentMonths: 2.6, targetMonths: 6, pct: 43, targetAmount: 3138000,
  });
  const r = await _cobertura(page);
  assert.equal(r.barras, 0, 'sem barra de meses na aba Segurança do telefone');
  assert.deepEqual(r.filhosDaColuna, ['dash-sum-lbl', 'dash-sum-val'], 'coluna Reserva com duas linhas: rótulo e valor');
  assert.equal(semNbsp(r.texto), '2,6 de 6 meses', 'forma curta, sem "cobre"');
  assert.match(r.separador, /·/, 'separador entre o rótulo e a cobertura');
  assert.equal(r.mesmaLinha, true, 'cobertura na mesma linha do rótulo');
  assert.equal(r.valorAbaixo, true, 'valor abaixo do rótulo');
  assert.notEqual(r.corCobertura, r.corRotulo, 'cobertura em tom mais discreto que o rótulo');
  assert.equal(semNbsp(r.valor), 'R$ 5,63');
});

test('RESERVA 390: plural, alvo atingido e meta acima de 12 meses na linha do rótulo', async t => {
  /** @type {[Record<string, number>, string][]} */
  const casos = [
    [{ currentBalance: 563, currentMonths: 0, targetMonths: 1, pct: 0 }, '< 1 dia'],
    [{ currentBalance: 3500000, currentMonths: 6.4, targetMonths: 6, pct: 100 }, 'alvo atingido'],
    [{ currentBalance: 3200000, currentMonths: 5.8, targetMonths: 5.5, pct: 100 }, 'alvo atingido'],
    [{ currentBalance: 3800000, currentMonths: 9.5, targetMonths: 18, pct: 53 }, '9,5 de 18 meses'],
    [{ currentBalance: 5000000, currentMonths: 7.3, targetMonths: 12, pct: 61 }, '7,3 de 12 meses'],
  ];
  for (const [reserve, esperado] of casos) {
    const page = await abrirPane(t, reserve);
    const r = await _cobertura(page);
    assert.equal(semNbsp(r.texto), esperado);
    assert.equal(r.barras, 0, `${esperado}: sem barra`);
    await page.close();
  }
});

test('RESERVA 390: sem dados não há cobertura nem barra e o valor é —', async t => {
  const page = await abrirPane(t, null);
  const r = await _cobertura(page);
  assert.equal(r.barras, 0);
  assert.equal(r.texto, '', 'sem cobertura no rótulo');
  assert.equal(r.valor, '—');
});

test('RESERVA 360 a 440: cobertura cabe na linha do rótulo sem empurrar o valor', async t => {
  for (const width of [360, 390, 412, 440]) {
    const page = await abrirPane(t, {
      currentBalance: 9876543, currentMonths: 7.3, targetMonths: 12, pct: 61, targetAmount: 6276000,
    }, width);
    const r = await _cobertura(page);
    assert.equal(r.mesmaLinha, true, `${width}px: cobertura na linha do rótulo`);
    assert.equal(r.barras, 0, `${width}px: sem barra`);
    await page.close();
  }
});

test('RESERVA 390: cenários cabem na coluna e os dois valores usam o mesmo nível', async t => {
  const cenarios = {
    zero: { currentBalance: 563, currentMonths: 0, targetMonths: 6, pct: 0, targetAmount: 3138000 },
    parcial: { currentBalance: 1260000, currentMonths: 2.6, targetMonths: 6, pct: 43, targetAmount: 3138000 },
    atingida: { currentBalance: 3500000, currentMonths: 6.4, targetMonths: 6, pct: 100, targetAmount: 3138000 },
    semdados: null,
  };
  for (const [nome, reserve] of Object.entries(cenarios)) {
    const page = await abrirPane(t, reserve);
    const r = await page.evaluate(() => {
      const card = /** @type {Element} */ (document.querySelector('#dash-mes-resumo > .card'));
      const pane = /** @type {Element} */ (document.querySelector('#dash-mes-resumo .dash-sum-safety'));
      const cobertura = /** @type {Element|null} */ (document.querySelector('#dash-mes-resumo .dash-sum-cover'));
      return {
        fontes: [...pane.querySelectorAll('.dash-sum-val')].map(v => parseFloat(getComputedStyle(v).fontSize)),
        dentro: [...pane.querySelectorAll('*')].every(e => {
          const b = e.getBoundingClientRect();
          return b.right <= card.getBoundingClientRect().right + 0.5;
        }),
        coberturaCortada: cobertura ? cobertura.scrollWidth > cobertura.clientWidth + 1 : false,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    assert.equal(r.dentro, true, `${nome}: nada passa do card`);
    assert.equal(r.coberturaCortada, false, `${nome}: cobertura inteira na coluna`);
    assert.equal(r.overflowX, false, `${nome}: sem rolagem horizontal`);
    assert.equal(r.fontes.length, 2, `${nome}: dois valores`);
    assert.ok(Math.abs(r.fontes[0] - r.fontes[1]) <= 0.1, `${nome}: mesma escala nos dois valores (${r.fontes})`);
    assert.ok(r.fontes[0] >= 15, `${nome}: valores no nível 3 (${r.fontes[0]}px)`);
    await page.close();
  }
});

test('RESERVA 390: "Contas do mês sem o dinheiro do dia 1º" abre a célula do valor, alinhada à da Reserva', async t => {
  const horizonte = {
    ...horizonteComReserva({}),
    oneMonthAhead: {
      achieved: false, hasData: true, openingBalance: 0, projectedExpenses: 12250000,
      coveragePct: 0, shortfall: 12250000, currentMonth: '2026-07', currentMonthLabel: 'julho de 2026',
    },
  };
  const page = await _loadDashboard(t, { width: 390, height: 844 }, undefined, { horizonte });
  await page.locator(TAB).click();
  await page.locator(PANE).waitFor();
  const r = await page.evaluate(() => {
    const ahead = /** @type {Element} */ (document.querySelector('#dash-mes-resumo .dash-sum-ahead'));
    const kicker = /** @type {HTMLElement} */ (ahead.querySelector('.dash-sum-val .dash-sum-kicker'));
    const amount = /** @type {HTMLElement} */ (ahead.querySelector('.dash-sum-amount'));
    const reserva = /** @type {Element} */ (document.querySelector('#dash-mes-resumo .dash-sum-res .dash-sum-val'));
    const estilo = getComputedStyle(kicker);
    return {
      kickerNoRotulo: !!ahead.querySelector('.dash-sum-lbl .dash-sum-kicker'),
      resto: ahead.querySelectorAll('.dash-sum-sep').length,
      texto: kicker.innerText.trim(),
      acimaDoValor: kicker.getBoundingClientRect().bottom <= amount.getBoundingClientRect().top + 1,
      topoValor: amount.getBoundingClientRect().top,
      estouroReserva: reserva.scrollWidth - reserva.clientWidth,
      topoReserva: reserva.getBoundingClientRect().top,
      cor: estilo.color, peso: estilo.fontWeight, tamanho: parseFloat(estilo.fontSize),
      tamanhoValor: parseFloat(getComputedStyle(amount).fontSize),
      corTexto2: getComputedStyle(document.documentElement).getPropertyValue('--text2').trim(),
    };
  });
  assert.equal(r.kickerNoRotulo, false, 'o kicker saiu da linha do rótulo');
  assert.equal(r.resto, 0, 'sem ponto separador');
  assert.equal(r.texto, 'Contas do mês sem o dinheiro do dia 1º');
  assert.equal(r.acimaDoValor, true, 'kicker na linha acima do valor');
  assert.ok(Math.abs(r.topoValor - r.topoReserva) <= 0.5,
    `valor do Mês à frente na altura do valor da Reserva (${r.topoValor} / ${r.topoReserva})`);
  assert.ok(r.estouroReserva <= 0, `a frase não espreme o valor da Reserva (${r.estouroReserva}px)`);
  assert.equal(r.peso, '400');
  assert.ok(r.tamanho < r.tamanhoValor, `kicker em tamanho secundário (${r.tamanho} < ${r.tamanhoValor})`);
});

// ─── Card Segurança do desktop ───────────────────────────────────────────────
// A Reserva do card ao lado do Resumo mostra a barra segmentada e a linha de meta.

const DESKTOP = '#dash-horizonte .dash-safety-card';

/** @param {any} t @param {Record<string, number|null>} reserve */
async function abrirDesktop(t, reserve) {
  return _loadDashboard(t, { width: 1440, height: 900 }, undefined,
    { horizonte: horizonteComReserva(reserve) });
}

/** @param {any} page */
const _blocosDesktop = page => page.evaluate(() => {
  const card = /** @type {Element} */ (document.querySelector('#dash-horizonte .dash-safety-card'));
  const res = /** @type {Element} */ (card.querySelector('.dash-safety-reserve'));
  const bar = res.querySelector('.dash-sum-months');
  const preenchimentos = bar
    ? [...bar.querySelectorAll('.dash-sum-seg')].map(b => {
      const fill = /** @type {HTMLElement} */ (b.querySelector('span'));
      return b.clientWidth ? fill.getBoundingClientRect().width / b.getBoundingClientRect().width : 0;
    })
    : null;
  return {
    barra: !!bar,
    continua: !!(bar && bar.classList.contains('dash-sum-months--cont')),
    blocos: preenchimentos ? preenchimentos.length : 0,
    preenchimentos,
    gaps: bar && preenchimentos && preenchimentos.length > 1
      ? [...bar.children].slice(1).map((b, i) => Math.round(b.getBoundingClientRect().left - bar.children[i].getBoundingClientRect().right))
      : [],
    altura: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
    larguraBarra: bar ? bar.getBoundingClientRect().width : 0,
    larguraColuna: res.clientWidth
      - parseFloat(getComputedStyle(res).paddingLeft) - parseFloat(getComputedStyle(res).paddingRight),
    meta: /** @type {HTMLElement|null} */ (res.querySelector('.dash-sum-meta'))?.innerText.trim() || '',
    valor: res.querySelector('.dash-safety-value')?.textContent.trim() || '',
    metrosAntigos: { meter: card.querySelectorAll('.dash-safety-meter').length,
      meta: card.querySelectorAll('.dash-safety-meta').length },
    dentro: [...card.querySelectorAll('*')].every(e => e.getBoundingClientRect().right
      <= card.getBoundingClientRect().right + 0.5),
  };
});

test('RESERVA 1440: card Segurança desenha os mesmos 6 blocos e a linha de cobertura', async t => {
  const page = await abrirDesktop(t, {
    currentBalance: 1260000, currentMonths: 2.6, targetMonths: 6, pct: 43, targetAmount: 3138000,
  });
  await page.locator(DESKTOP + ' .dash-safety-value').waitFor();
  const r = await _blocosDesktop(page);
  assert.equal(r.barra, true, 'barra segmentada na coluna Reserva');
  assert.equal(r.continua, false);
  assert.equal(r.blocos, 6, 'um bloco por mês da meta');
  assert.deepEqual(_pct(r.preenchimentos), [100, 100, 60, 0, 0, 0], `preenchimento parcial: ${_pct(r.preenchimentos)}`);
  assert.ok(r.gaps.every(g => Math.abs(g - 4) <= 0.5), `vão de 4px (--space-1) entre blocos (${r.gaps})`);
  assert.ok(Math.abs(r.altura - 6) <= 1, `altura de 6px (${r.altura})`);
  assert.ok(Math.abs(r.larguraBarra - r.larguraColuna) <= 1, `barra na largura da coluna (${r.larguraBarra} / ${r.larguraColuna})`);
  assert.equal(semNbsp(r.meta), 'cobre 2,6 de 6 meses');
  assert.doesNotMatch(r.meta, /\d\.\d/, 'meses com vírgula decimal, nunca ponto');
  assert.equal(semNbsp(r.valor), 'R$ 12.600,00');
  assert.deepEqual(r.metrosAntigos, { meter: 0, meta: 0 }, 'a barra contínua e o "Meta:" antigos saíram');
  assert.equal(r.dentro, true, 'nada passa do card');
});

test('RESERVA 1440: alvo atingido enche todos os blocos e imprime "6 meses" sem ",0"', async t => {
  const page = await abrirDesktop(t, {
    currentBalance: 3500000, currentMonths: 6.4, targetMonths: 6, pct: 100, targetAmount: 3138000,
  });
  await page.locator(DESKTOP + ' .dash-safety-value').waitFor();
  const r = await _blocosDesktop(page);
  assert.equal(r.blocos, 6);
  assert.deepEqual(_pct(r.preenchimentos), [100, 100, 100, 100, 100, 100]);
  assert.equal(semNbsp(r.meta), 'alvo de 6 meses atingido');
  assert.doesNotMatch(r.meta, /6[.,]0/, 'a meta inteira não ganha ",0"');

  const frac = await abrirDesktop(t, {
    currentBalance: 3200000, currentMonths: 5.8, targetMonths: 5.5, pct: 100, targetAmount: 2876500,
  });
  await frac.locator(DESKTOP + ' .dash-safety-value').waitFor();
  const rf = await _blocosDesktop(frac);
  assert.equal(rf.blocos, 6);
  assert.deepEqual(_pct(rf.preenchimentos), [100, 100, 100, 100, 100, 100]);
  assert.equal(semNbsp(rf.meta), 'alvo de 5,5 meses atingido', 'alvo fracionário mantém a casa decimal');
});

test('RESERVA 1440: sem dados não há barra nem linha de meta e o valor é —', async t => {
  const page = await abrirDesktop(t, null);
  await page.locator(DESKTOP + ' .dash-safety-value').waitFor();
  const r = await _blocosDesktop(page);
  assert.equal(r.barra, false, 'sem barra');
  assert.equal(r.meta, '', 'sem linha de meta');
  assert.equal(r.valor, '—');
});

test('RESERVA 1440: reserva em zero desenha os blocos vazios e a cobertura', async t => {
  const page = await abrirDesktop(t, {
    currentBalance: 563, currentMonths: 0, targetMonths: 6, pct: 0, targetAmount: 3138000,
  });
  await page.locator(DESKTOP + ' .dash-safety-value').waitFor();
  const r = await _blocosDesktop(page);
  assert.equal(r.blocos, 6);
  assert.deepEqual(_pct(r.preenchimentos), [0, 0, 0, 0, 0, 0]);
  assert.equal(semNbsp(r.meta), 'cobre menos de 1 dia');
});

test('RESERVA 1440: meta acima de 12 meses usa a barra contínua', async t => {
  const page = await abrirDesktop(t, {
    currentBalance: 3800000, currentMonths: 9.5, targetMonths: 18, pct: 53, targetAmount: 9414000,
    gapAmount: 5614000, gapMonths: 8.5,
  });
  await page.locator(DESKTOP + ' .dash-safety-value').waitFor();
  const r = await _blocosDesktop(page);
  assert.equal(r.barra, true);
  assert.equal(r.continua, true, 'barra contínua');
  assert.equal(r.blocos, 0, 'sem segmentos');
  assert.equal(semNbsp(r.meta), 'cobre 9,5 de 18 meses');
});

test('RESERVA 1440: colunas com a mesma altura, rótulos no topo e valores no nível 3', async t => {
  const page = await abrirDesktop(t, {
    currentBalance: 1260000, currentMonths: 2.6, targetMonths: 6, pct: 43, targetAmount: 3138000,
  });
  await page.locator(DESKTOP + ' .dash-safety-value').waitFor();
  const r = await page.evaluate(() => {
    const card = /** @type {Element} */ (document.querySelector('#dash-horizonte .dash-safety-card'));
    const res = /** @type {Element} */ (card.querySelector('.dash-safety-reserve'));
    const ahead = /** @type {Element} */ (card.querySelector('.dash-safety-ahead'));
    const fonte = el => parseFloat(getComputedStyle(/** @type {Element} */ (el)).fontSize);
    return {
      alturas: [res.getBoundingClientRect().height, ahead.getBoundingClientRect().height],
      topos: [...card.querySelectorAll('.dash-safety-reserve > .dash-safety-row, .dash-safety-ahead > .dash-safety-lbl')]
        .map(el => el.getBoundingClientRect().top),
      fontes: [fonte(res.querySelector('.dash-safety-value')), fonte(ahead.querySelector('.dash-safety-amount'))],
    };
  });
  assert.ok(Math.abs(r.alturas[0] - r.alturas[1]) <= 1, `colunas com a mesma altura (${r.alturas})`);
  assert.ok(Math.abs(r.topos[0] - r.topos[1]) <= 1, `rótulos alinhados no topo (${r.topos})`);
  assert.equal(r.fontes.length, 2);
  assert.ok(Math.abs(r.fontes[0] - r.fontes[1]) <= 0.1, `mesma escala nos dois valores (${r.fontes})`);
  assert.ok(r.fontes.every(f => f >= 18), `valores no nível 3 do desktop (${r.fontes})`);
});
