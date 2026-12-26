'use strict';
require('./_setup');

// Dashboard no telefone: seletor Mês | Segurança dentro do card do Resumo e
// card de Despesas por grupo sem linhas separadoras.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const fixtures = require('../tools/screenshots/fixtures.js');
const { _loadDashboard } = require('./_dashboard-harness.js');

const STORE = 'actualplus-dash-resumo-view';
const TAB = view => `#dash-mes-resumo .dash-sum-tab[data-sum-view="${view}"]`;
const altura = page => page.evaluate(() =>
  /** @type {Element} */ (document.querySelector('#dash-mes-resumo > .card')).getBoundingClientRect().height);

/** @param {any} t @param {{width: number, height?: number}} vp @param {string} [salvo]
 * @param {any} [opts] repassado ao harness (`horizonte`, `failMes`). */
async function abrir(t, vp, salvo, opts) {
  const page = await _loadDashboard(t, { width: vp.width, height: vp.height || 844 }, undefined, opts);
  if (salvo) {
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [STORE, salvo]);
    await page.reload();
    await page.locator('#dash-horizonte .card').first().waitFor({ state: 'attached' });
  }
  await page.locator('#dash-mes-resumo .destino-hd').waitFor({ state: 'attached' });
  // O painel de Segurança do Resumo é montado por _syncResumoSafety depois que
  // /api/seguranca chega (renderHorizonte), então pode entrar depois do topo.
  for (const sel of ['#dash-mes-resumo .dash-sum-res .dash-sum-lbl',
    '#dash-mes-resumo .dash-sum-res .dash-sum-val',
    '#dash-mes-resumo .dash-sum-ahead .dash-sum-amount']) {
    await page.locator(sel).first().waitFor({ state: 'attached' });
  }
  return page;
}

/** Abre o Dashboard com "Segurança" salva no motor pedido (o painel fica
 * montado no card do Resumo, cenário do link recortado). */
async function abrirComMotor(t, engine, width) {
  // O relógio acompanha a fixture do servidor: o mês do servidor é a referência.
  const page = await _loadDashboard(t, { width, height: width < 760 ? 844 : 900 }, undefined,
    { engine, now: '2026-06-12T14:00:00' });
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [STORE, 'safety']);
  await page.reload();
  await page.locator('#dash-mes-resumo .destino-hd').waitFor({ state: 'attached' });
  return page;
}

/** Navega por Tab e devolve os alvos cujo próprio retângulo ou um ancestral os
 * recorta/esconde — o caso do link que morava dentro do `.sr-only`.
 * @param {any} page */
async function tabRecortados(page) {
  await page.evaluate(() => {
    const ativo = /** @type {HTMLElement|null} */ (document.activeElement);
    if (ativo && ativo !== document.body) ativo.blur();
  });
  const recortados = [];
  const vistos = [];
  for (let i = 0; i < 300; i++) {
    await page.keyboard.press('Tab');
    const alvo = await page.evaluate(() => {
      const el = /** @type {HTMLElement|null} */ (document.activeElement);
      if (!el || el === document.body || el === document.documentElement) return { fim: true };
      let motivo = '';
      for (let n = /** @type {HTMLElement|null} */ (el); n && n !== document.documentElement; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') { motivo = 'oculto'; break; }
        if (cs.clip && cs.clip !== 'auto' && cs.clip !== 'none') { motivo = 'recorte'; break; }
        if (cs.clipPath && cs.clipPath !== 'none') { motivo = 'clip-path'; break; }
      }
      const r = el.getBoundingClientRect();
      if (!motivo && (r.width <= 1 || r.height <= 1)) motivo = 'caixa 1px';
      return {
        fim: false, motivo, noDashboard: !!el.closest('#dash-content'),
        dashTab: !!el.closest('.dash-sum-tabs'),
        desc: `${el.tagName.toLowerCase()}.${String(el.className || '').replace(/\s+/g, '.')}: `
          + (el.textContent || '').trim().slice(0, 48),
      };
    });
    if (alvo.fim) break;
    vistos.push(alvo);
    if (alvo.motivo) recortados.push(`${alvo.desc} [${alvo.motivo}]`);
  }
  return { recortados, vistos };
}

test('RESUMO 390 e 1440: navegação por Tab não para em alvo recortado/invisível', async t => {
  for (const engine of [chromium, webkit]) {
    for (const width of [390, 1440]) {
      let page;
      try {
        page = await abrirComMotor(t, engine, width);
      } catch (error) {
        t.diagnostic(`${engine.name()} indisponível: ${/** @type {Error} */ (error).message}`);
        continue;
      }
      const { recortados, vistos } = await tabRecortados(page);
      await page.close();
      assert.ok(vistos.length >= 10, `${engine.name()} ${width}px: a tabulação visitou ${vistos.length} alvos`);
      assert.ok(vistos.some(v => v.noDashboard), `${engine.name()} ${width}px: a tabulação não chegou ao Dashboard`);
      // O WebKit do Playwright segue a preferência do macOS e não põe botões na
      // tabulação (só links/campos): o seletor é button, então esta checagem
      // vale só no Chromium. O link recortado que motivou o teste era <a> e
      // aparecia na tabulação dos dois motores.
      if (width === 390 && engine.name() === 'chromium') {
        assert.ok(vistos.some(v => v.dashTab), `${engine.name()} 390px: a tabulação não passou pelo seletor do Resumo`);
      }
      assert.deepEqual(recortados, [], `${engine.name()} ${width}px: alvo focável recortado/invisível`);
    }
  }
});

test('RESUMO 390 e 1440: aviso sem categoria preserva nome acessível e só é Tab com caixa visível', async t => {
  for (const engine of [chromium, webkit]) {
    for (const width of [390, 1440]) {
      const page = await abrirComMotor(t, engine, width);
      const avisos = await page.evaluate(() => [...document.querySelectorAll('#dash-content .txn-cat--warn')].map(el => {
        const r = el.getBoundingClientRect();
        return {
          role: el.getAttribute('role'),
          label: el.getAttribute('aria-label'),
          tabindex: el.getAttribute('tabindex'),
          width: r.width,
          height: r.height,
        };
      }));
      await page.close();
      assert.ok(avisos.length > 0, `${engine.name()} ${width}px: o aviso sem categoria segue no DOM`);
      for (const aviso of avisos) {
        assert.equal(aviso.role, 'img', `${engine.name()} ${width}px: aviso é imagem acessível`);
        assert.equal(aviso.label, 'sem categoria', `${engine.name()} ${width}px: nome acessível preservado`);
        const visivel = aviso.width > 1 && aviso.height > 1;
        assert.equal(aviso.tabindex, visivel ? '0' : null,
          `${engine.name()} ${width}px: aviso ${visivel ? 'visível é focável' : 'sem caixa fica fora do Tab'}`);
      }
      if (width === 390) {
        assert.ok(avisos.every(a => a.width <= 1 && a.tabindex === null),
          `${engine.name()} 390px: aviso sem espaço não entra na ordem de Tab`);
      } else {
        assert.ok(avisos.some(a => a.width > 1 && a.tabindex === '0'),
          `${engine.name()} 1440px: aviso visível continua focável`);
      }
    }
  }
});

test('RESUMO 390: seletor alterna Mês | Segurança sem mudar a altura do card', async t => {
  const page = await abrir(t, { width: 390 });
  await page.locator('#dash-mes-resumo .dash-sum-tabs').waitFor();
  const grupo = page.locator('#dash-mes-resumo .flow-tabs');
  assert.equal(await grupo.getAttribute('role'), 'group');
  assert.equal(await page.locator(TAB('month')).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#dash-mes-resumo .dash-summary-title').evaluate(el => {
    const b = el.getBoundingClientRect();
    return b.width <= 1 && b.height <= 1;
  }), true, 'com o seletor à vista o título "Resumo" não ocupa a tela');
  assert.match(await page.locator('#dash-mes-resumo .dash-summary-title').getAttribute('aria-label'), /^Resumo de .+/,
    'o nome acessível segue no h2');
  const h0 = await altura(page);

  await page.locator(TAB('safety')).click();
  assert.equal(await page.locator(TAB('safety')).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator(TAB('month')).getAttribute('aria-pressed'), 'false');
  assert.match(await page.locator('#dash-mes-resumo .dash-sum-title').innerText(), /segurança/i,
    'o título Segurança continua existindo para o leitor de tela');
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-title a').count(), 0,
    'o título só para leitor de tela é texto, sem link focável no recorte');
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-title [tabindex], #dash-mes-resumo .dash-sum-title a, #dash-mes-resumo .dash-sum-title button').count(), 0,
    'nada interativo dentro do h2 recortado');
  assert.ok(Math.abs(await altura(page) - h0) <= 1, 'alternar não empurra a página');
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-months').count(), 0, 'sem barra de meses no telefone');
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-res .dash-sum-lbl .dash-sum-cover').count(), 1,
    'cobertura na linha do rótulo da Reserva');

  await page.locator(TAB('month')).click();
  assert.ok(Math.abs(await altura(page) - h0) <= 1);
});

test('RESUMO 1440: título "Resumo" visível com o ⓘ da folha logo após, sem faixa vazia no topo', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, payload => {
    const mr = payload.spending.allocation.monthResult;
    mr.income += 80000;
    mr.expense += 5000;
    mr.result = mr.income - mr.expense;
    mr.payroll = { patrocinadora: 20000, fgts: 60000, total: 80000 };
  });
  await page.locator('#dash-mes-resumo .dash-sum-info').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const r = await page.evaluate(() => {
    const box = sel => {
      const el = /** @type {Element|null} */ (document.querySelector(sel));
      return el ? el.getBoundingClientRect() : null;
    };
    return {
      card: box('#dash-mes-resumo > .card'),
      title: box('#dash-mes-resumo .dash-summary-title'),
      info: box('#dash-mes-resumo .dash-sum-info'),
      head: box('#dash-mes-resumo .dash-card-hd'),
      panes: box('#dash-mes-resumo .dash-sum-panes'),
      texto: /** @type {HTMLElement} */ (document.querySelector('#dash-mes-resumo .dash-summary-title')).innerText.trim(),
    };
  });
  assert.match(r.texto, /^Resumo$/i, 'o título do Resumo está na tela no desktop');
  assert.ok(r.title.width > 1 && r.title.height > 1, 'título visível no desktop (fora do sr-only)');
  assert.ok(r.title.top >= r.card.top && r.title.bottom <= r.head.bottom + 1, 'título dentro do cabeçalho');
  assert.ok(r.info.left >= r.title.right - 1, 'o ⓘ vem depois do título');
  assert.ok(r.info.left - r.title.right <= 12,
    `o ⓘ acompanha o título, sem ir ao canto (${(r.info.left - r.title.right).toFixed(1)}px)`);
  assert.ok(Math.abs((r.info.top + r.info.bottom) / 2 - (r.title.top + r.title.bottom) / 2) <= 2,
    'o ⓘ fica na linha do título');
  assert.ok(r.panes.top - r.head.bottom <= 12, 'o bloco de números começa logo abaixo do cabeçalho');
});

test('RESUMO 360 a 440: rótulos e valores das duas abas caem na mesma altura', async t => {
  for (const width of [360, 390, 412, 440]) {
    const page = await abrir(t, { width, height: 844 });
    const topos = () => page.evaluate(() => {
      const top = sel => Math.round(/** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect().top * 10) / 10;
      return {
        rotuloMes: top('#dash-mes-resumo .destino-hd-lbl'), valorMes: top('#dash-mes-resumo .destino-hd-val'),
        rotuloReserva: top('#dash-mes-resumo .dash-sum-res .dash-sum-lbl'),
        valorReserva: top('#dash-mes-resumo .dash-sum-res .dash-sum-val'),
        valorAhead: top('#dash-mes-resumo .dash-sum-ahead .dash-sum-amount'),
        linhasSeguranca: document.querySelectorAll('#dash-mes-resumo .dash-sum-res > *').length,
        barras: document.querySelectorAll('#dash-mes-resumo .dash-sum-months').length,
      };
    });
    const r = await topos();
    assert.equal(r.rotuloMes, r.rotuloReserva, `${width}px: rótulos na mesma altura`);
    assert.equal(r.valorMes, r.valorReserva, `${width}px: valores na mesma altura`);
    assert.equal(r.valorAhead, r.valorReserva, `${width}px: valor do Mês à frente na linha de base da Reserva`);
    assert.equal(r.linhasSeguranca, 2, `${width}px: rótulo (com a cobertura) e valor`);
    assert.equal(r.barras, 0, `${width}px: sem barra de meses na Segurança`);
    await page.locator(TAB('safety')).click();
    assert.deepEqual(await topos(), r, `${width}px: alternar de aba não move nada`);
    await page.close();
  }
});

test('RESUMO 390: ⓘ da folha só aparece com ajuste e fica no canto direito do cabeçalho', async t => {
  const comFolha = await _loadDashboard(t, { width: 390, height: 844 }, payload => {
    const mr = payload.spending.allocation.monthResult;
    mr.income += 80000;
    mr.expense += 5000;
    mr.result = mr.income - mr.expense;
    mr.payroll = { patrocinadora: 20000, fgts: 60000, total: 80000 };
  });
  await comFolha.locator('#dash-mes-resumo .dash-sum-info').waitFor();
  const geo = await comFolha.evaluate(() => {
    const box = sel => /** @type {Element} */ (document.querySelector(sel)).getBoundingClientRect();
    return { info: box('#dash-mes-resumo .dash-sum-info'), tabs: box('#dash-mes-resumo .dash-sum-tabs'), head: box('#dash-mes-resumo .dash-card-hd') };
  });
  assert.ok(geo.info.left > geo.tabs.right, 'o ⓘ fica depois do seletor');
  assert.ok(geo.info.right >= geo.head.right - 1, 'o ⓘ encosta no canto direito do cabeçalho');
  assert.ok(geo.info.right <= geo.head.right + 1 && geo.info.left >= geo.head.left, 'o ⓘ não vaza do cabeçalho');
  await comFolha.close();

  const semFolha = await _loadDashboard(t, { width: 390, height: 844 }, payload => {
    const mr = payload.spending.allocation.monthResult;
    mr.payroll = null;
    mr.income = 0;
    mr.expense = 0;
    mr.result = 0;
  });
  await semFolha.locator('#dash-mes-resumo .destino-hd').waitFor();
  assert.equal(await semFolha.locator('#dash-mes-resumo .dash-sum-info').count(), 0,
    'sem ajuste da folha o cabeçalho não ganha ícone');
  await semFolha.close();
});

/** Sobra vertical sob a aba ativa: espaço entre o fim do conteúdo visível e o
 * respiro inferior do card. @param {any} page */
const sobra = page => page.evaluate(() => {
  const card = /** @type {HTMLElement} */ (document.querySelector('#dash-mes-resumo .dash-summary'));
  const visivel = el => el.checkVisibility({ visibilityProperty: true });
  const fundo = Math.max(...[...card.querySelectorAll('.destino-hd-cell, .dash-sum-res, .dash-sum-ahead')]
    .filter(visivel).map(el => el.getBoundingClientRect().bottom));
  return card.getBoundingClientRect().bottom - parseFloat(getComputedStyle(card).paddingBottom) - fundo;
});

const CENARIOS_SOBRA = {
  'início do mês': { balance: 563, months: 0, target: 1, shortfall: 4726419, income: 0, expense: 0 },
  'cheio, meta 6': { balance: 9876543, months: 2.6, target: 6, shortfall: 9876543, income: 12345678, expense: 9876543 },
  'cheio, meta 12': { balance: 9876543, months: 7.3, target: 12, shortfall: 1234567, income: 23456789, expense: 12345678 },
};

test('RESUMO 360 a 440: aba Mês sem sobra vertical (<= 2px) e sem barra na Segurança', async t => {
  for (const [nome, c] of Object.entries(CENARIOS_SOBRA)) {
    const horizonte = {
      ...structuredClone(fixtures.horizonte),
      reserve: {
        complete: false, name: 'Economias', avgSpending: 523000, currentBalance: c.balance,
        currentMonths: c.months, targetMonths: c.target, targetAmount: 3138000, gapAmount: 0, gapMonths: 0, pct: 0,
      },
      oneMonthAhead: {
        achieved: false, hasData: true, openingBalance: 0, projectedExpenses: c.shortfall, coveragePct: 0,
        shortfall: c.shortfall, currentMonth: '2026-07', currentMonthLabel: 'julho de 2026',
      },
    };
    for (const width of [360, 390, 412, 440]) {
      const page = await _loadDashboard(t, { width, height: 844 }, payload => {
        Object.assign(payload.spending.allocation.monthResult,
          { income: c.income, expense: c.expense, result: c.income - c.expense });
      }, { horizonte });
      await page.locator('#dash-mes-resumo .destino-hd').waitFor({ state: 'attached' });
      const mes = await sobra(page);
      assert.ok(mes <= 2, `${nome} ${width}px: sobra da aba Mês ${mes}px (máx. 2px)`);
      await page.locator(TAB('safety')).click();
      assert.equal(await page.locator('#dash-mes-resumo .dash-sum-months').count(), 0, `${nome} ${width}px: sem barra`);
      const seguranca = await sobra(page);
      assert.ok(seguranca <= 2, `${nome} ${width}px: sobra da aba Segurança ${seguranca}px (máx. 2px)`);
      await page.close();
    }
  }
});

test('RESUMO 390: a última aba fica guardada e volta ao recarregar', async t => {
  const page = await abrir(t, { width: 390 });
  await page.locator(TAB('safety')).click();
  assert.equal(await page.evaluate(k => localStorage.getItem(k), STORE), 'safety');
  await page.reload();
  await page.locator(TAB('safety')).waitFor();
  assert.equal(await page.locator(TAB('safety')).getAttribute('aria-pressed'), 'true');
  await page.locator(TAB('month')).click();
  assert.equal(await page.evaluate(k => localStorage.getItem(k), STORE), 'month');
});

test('RESUMO 360: rótulo da Reserva não quebra e nenhum valor passa do cabeçalho', async t => {
  const page = await abrir(t, { width: 360, height: 780 }, 'safety');
  const r = await page.evaluate(() => {
    const head = parseFloat(getComputedStyle(/** @type {Element} */ (document.querySelector('.phead-val'))).fontSize);
    const lbls = [...document.querySelectorAll('#dash-mes-resumo .dash-sum-lbl')].map(e => {
      const tops = [...e.children].map(c => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2));
      return Math.max(...tops) - Math.min(...tops) + (e.scrollWidth > e.clientWidth + 1 ? 99 : 0);
    });
    const maior = [...document.querySelectorAll('#dash-mes-resumo .dash-sum-val')]
      .map(e => parseFloat(getComputedStyle(e).fontSize));
    const card = /** @type {Element} */ (document.querySelector('#dash-mes-resumo > .card')).getBoundingClientRect();
    const dentro = [...document.querySelectorAll('#dash-mes-resumo .dash-sum-safety *')]
      .every(e => e.getBoundingClientRect().right <= card.right + 0.5);
    return { head, lbls, maior, dentro };
  });
  assert.ok(r.lbls.every(d => d <= 3), `rótulos numa linha só, sem corte (${r.lbls})`);
  assert.ok(r.maior.every(fs => fs <= r.head), 'valor maior que o cabeçalho');
  assert.ok(r.dentro, 'nada vaza do card');
});

test('RESUMO: mês fechado não tem seletor, mesmo com "Segurança" salva', async t => {
  const page = await abrir(t, { width: 390 }, 'safety');
  assert.equal(await page.locator(TAB('safety')).getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('dash-btn-prev')).click());
  await page.locator('#dash-content[data-scope="past"]').waitFor();
  await page.locator('#dash-mes-resumo .destino-hd').waitFor({ state: 'attached' });
  await page.waitForFunction(() => !document.querySelector('#dash-mes-resumo .dash-sum-tabs'));
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-safety').count(), 0);
  assert.match(await page.locator('#dash-mes-resumo .dash-summary-title').innerText(), /^Resumo$/i);
  assert.equal(await page.locator('#dash-mes-resumo .destino-hd').isVisible(), true);
});

test('RESUMO 1440: desktop inalterado — Resumo | Segurança lado a lado, sem seletor', async t => {
  const page = await abrir(t, { width: 1440, height: 900 }, 'safety');
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-tabs').isVisible(), false);
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-safety').isVisible(), false);
  const [r, s] = await page.evaluate(() => ['dash-mes-resumo', 'dash-horizonte'].map(id => {
    const b = /** @type {Element} */ (document.getElementById(id)).getBoundingClientRect();
    return { x: b.left, right: b.right, y: b.top, bottom: b.bottom };
  }));
  assert.ok(Math.abs(r.y - s.y) < 2 && s.x >= r.right - 1, 'lado a lado');
  assert.ok(Math.abs(r.bottom - s.bottom) < 2, 'mesma altura');
  assert.equal(await page.locator('#dash-mes-resumo .destino-hd').isVisible(), true);
});

test('RESUMO 360 e 390: falta de R$ 122.500,00 fica dentro da coluna', async t => {
  const fixtures = require('../tools/screenshots/fixtures.js');
  const horizonte = {
    ...structuredClone(fixtures.horizonte),
    oneMonthAhead: {
      achieved: false, hasData: true, openingBalance: 0, projectedExpenses: 12250000,
      coveragePct: 0, shortfall: 12250000, currentMonth: '2026-07', currentMonthLabel: 'julho de 2026',
    },
  };
  for (const width of [360, 390]) {
    const page = await abrir(t, { width, height: width === 360 ? 780 : 844 }, 'safety', { horizonte });
    await page.locator('#dash-mes-resumo .dash-sum-safety').waitFor();
    const r = await page.evaluate(() => {
      const ahead = /** @type {Element} */ (document.querySelector('#dash-mes-resumo .dash-sum-ahead'));
      const val = /** @type {Element} */ (document.querySelector('#dash-mes-resumo .dash-sum-ahead .dash-sum-val'));
      const lbl = /** @type {Element} */ (document.querySelector('#dash-mes-resumo .dash-sum-ahead .dash-sum-lbl'));
      const card = /** @type {Element} */ (document.querySelector('#dash-mes-resumo > .card'));
      const range = document.createRange();
      range.selectNodeContents(val);
      const text = range.getBoundingClientRect();
      return {
        texto: val.textContent.replace(/\s+/g, ' ').trim(),
        rotulo: lbl.textContent.replace(/\s+/g, ' ').trim(),
        scrollWidth: val.scrollWidth,
        coluna: ahead.clientWidth,
        textoDireita: text.right,
        colunaDireita: ahead.getBoundingClientRect().right,
        cardDireita: card.getBoundingClientRect().right,
      };
    });
    assert.equal(r.texto, 'Contas do mês sem o dinheiro do dia 1ºR$ 122.500,00', `${width}px: "Faltam" e o valor na linha do valor`);
    assert.match(r.rotulo, /^mês à frente$/i, `${width}px: o rótulo fica só com o nome`);
    assert.ok(r.scrollWidth <= r.coluna + 1,
      `${width}px: texto (${r.scrollWidth}px) cabe na coluna (${r.coluna}px)`);
    assert.ok(r.textoDireita <= r.colunaDireita + 0.5 && r.textoDireita <= r.cardDireita + 0.5,
      `${width}px: texto termina dentro da coluna e do card (${r.textoDireita}px)`);
    const hSeg = await altura(page);
    await page.locator(TAB('month')).click();
    assert.ok(Math.abs(await altura(page) - hSeg) <= 1, `${width}px: alternar não muda a altura`);
    await page.close();
  }
});

test('RESUMO 390: /api/mes 500 mantém o card de Segurança no telefone', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, undefined, { failMes: true });
  await page.locator('#dash-content').waitFor({ state: 'visible' });
  const seg = page.locator('#dash-horizonte');
  await seg.locator('.dash-safety-card').waitFor({ state: 'visible' });
  assert.equal(await seg.isVisible(), true, 'a Segurança própria não pode sumir');
  const texto = await seg.innerText();
  assert.match(texto, /Reserva/);
  assert.match(texto, /Mês à frente/);
  assert.equal(await page.locator('#dash-mes-resumo .dash-sum-tabs').count(), 0, 'sem painel no Resumo');
});

/** Geometria do bloco de três colunas do Resumo no desktop: onde começam os
 * rótulos/valores e quanto sobra acima e abaixo do bloco dentro do card.
 * @param {any} page */
const _resumoDesktop = page => page.evaluate(() => {
  const card = /** @type {Element} */ (document.querySelector('#dash-mes-resumo > .card'));
  const panes = /** @type {Element} */ (card.querySelector('.dash-sum-panes'));
  const month = /** @type {Element} */ (card.querySelector('.dash-sum-month'));
  const cells = [...card.querySelectorAll('.destino-hd-cell')].map(c => {
    const lbl = /** @type {Element} */ (c.querySelector('.destino-hd-lbl'));
    const val = /** @type {Element} */ (c.querySelector('.destino-hd-val'));
    const lb = lbl.getBoundingClientRect();
    const vb = val.getBoundingClientRect();
    return {
      lblTop: lb.top, lblLeft: lb.left, valTop: vb.top, valLeft: vb.left, valWidth: vb.width,
      clipped: val.scrollWidth > val.clientWidth + 1,
    };
  });
  const bloco = [...month.children].map(e => e.getBoundingClientRect()).filter(b => b.height > 0);
  return {
    cells,
    panesTop: panes.getBoundingClientRect().top,
    panesBottom: panes.getBoundingClientRect().bottom,
    blockTop: Math.min(...bloco.map(b => b.top)),
    blockBottom: Math.max(...bloco.map(b => b.bottom)),
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
});

test('RESUMO 1280 e 1440: rótulos e valores alinhados e centrados no card', async t => {
  for (const width of [1280, 1440]) {
    // Valores de sete dígitos: a coluna não pode empurrar o Resultado para
    // outra linha nem cortar o número.
    const page = await _loadDashboard(t, { width, height: 900 }, payload => {
      const mr = payload.spending.allocation?.monthResult;
      if (mr) { mr.income = 987654321; mr.expense = 654321098; mr.result = mr.income - mr.expense; }
    });
    await page.locator('#dash-mes-resumo .destino-hd').waitFor({ state: 'attached' });
    await page.locator('#dash-horizonte .dash-safety-card').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const r = await _resumoDesktop(page);
    const [a, b, c] = r.cells;
    assert.equal(r.cells.length, 3, `${width}px: três colunas`);
    assert.ok(Math.abs(a.lblTop - b.lblTop) <= 1 && Math.abs(b.lblTop - c.lblTop) <= 1,
      `${width}px: rótulos na mesma linha (${r.cells.map(x => x.lblTop)})`);
    assert.ok(Math.abs(a.valTop - b.valTop) <= 1 && Math.abs(b.valTop - c.valTop) <= 1,
      `${width}px: valores na mesma linha (${r.cells.map(x => x.valTop)})`);
    for (const cell of r.cells) {
      assert.ok(Math.abs(cell.valLeft - cell.lblLeft) <= 1, `${width}px: valor sob o próprio rótulo`);
      assert.equal(cell.clipped, false, `${width}px: valor inteiro dentro da coluna`);
    }
    assert.ok(Math.abs(a.valWidth - b.valWidth) <= 1 && Math.abs(b.valWidth - c.valWidth) <= 1,
      `${width}px: colunas com a mesma largura (${r.cells.map(x => x.valWidth)})`);
    const passo1 = b.valLeft - a.valLeft;
    const passo2 = c.valLeft - b.valLeft;
    assert.ok(Math.abs(passo1 - passo2) <= 1, `${width}px: colunas igualmente espaçadas (${passo1.toFixed(1)} / ${passo2.toFixed(1)})`);
    const acima = r.blockTop - r.panesTop;
    const abaixo = r.panesBottom - r.blockBottom;
    assert.ok(Math.abs(acima - abaixo) <= 2,
      `${width}px: bloco centrado no espaço abaixo do título (${acima.toFixed(1)} / ${abaixo.toFixed(1)})`);
    assert.equal(r.overflowX, false, `${width}px: sem rolagem horizontal`);
    await page.close();
  }
});

test('RESUMO 1440 e 390: despesa sem sinal nem cor (magnitude) e o resultado segue o saldo', async t => {
  for (const width of [1440, 390]) {
    const page = await _loadDashboard(t, { width, height: width > 480 ? 900 : 844 }, payload => {
      const mr = payload.spending.allocation?.monthResult;
      if (mr) { mr.income = 800000; mr.expense = 500000; mr.result = 300000; }
    });
    await page.locator('#dash-mes-resumo .destino-hd').waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    const r = await page.evaluate(() => {
      const vals = [...document.querySelectorAll('#dash-mes-resumo .destino-hd-val')];
      // Cor computada a partir do próprio token do app: o teste falha se a
      // classe parar de cair no vermelho/verde semântico de app.css.
      const probe = token => {
        const el = document.createElement('span');
        el.style.color = `var(${token})`;
        document.body.append(el);
        const color = getComputedStyle(el).color;
        el.remove();
        return color;
      };
      return {
        cls: vals.map(v => v.className.replace('destino-hd-val', '').trim()),
        colors: vals.map(v => getComputedStyle(v).color),
        red: probe('--red-h'), green: probe('--green-l'),
      };
    });
    assert.equal(r.cls.length, 3, `${width}px: três valores no Resumo`);
    assert.deepEqual(r.cls, ['pos', '', 'pos'], `${width}px: classes semânticas (${r.cls})`);
    assert.equal(r.colors[0], r.green, `${width}px: receita no verde`);
    assert.notEqual(r.colors[1], r.red, `${width}px: despesa é magnitude, sem o vermelho`);
    assert.notEqual(r.colors[1], r.green, `${width}px: despesa é magnitude, sem o verde`);
    assert.equal(r.colors[2], r.green, `${width}px: resultado superavitário no verde`);
    await page.close();
  }
});

/** Abre o Dashboard no desktop e força a largura DISPONÍVEL do container `dash`
 * (o `.dash-inner`): o corte entre telefone e desktop é do container, e a janela
 * sozinha não reproduz o 760px exato. @param {any} t @param {number} largura
 * @param {(payload: any) => void} [mutatePayload] */
async function _resumoNoContainer(t, largura, mutatePayload = () => {}) {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, mutatePayload);
  await page.locator('#dash-mes-resumo .destino-hd').waitFor({ state: 'attached' });
  await page.evaluate(w => {
    const inner = /** @type {HTMLElement} */ (document.querySelector('.dash-inner'));
    inner.style.width = `${w}px`;
    inner.style.maxWidth = 'none';
  }, largura);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Geometria das três colunas do Resumo dentro do container forçado: cada célula,
 * o texto do rótulo e o valor, além do card que os contém. @param {any} page */
const _resumoNoContainerGeometria = page => page.evaluate(() => {
  const inner = /** @type {Element} */ (document.querySelector('.dash-inner'));
  const card = /** @type {Element} */ (document.querySelector('#dash-mes-resumo > .card'));
  const cells = [...card.querySelectorAll('.destino-hd-cell')].map(c => {
    const cb = c.getBoundingClientRect();
    const lbl = /** @type {Element} */ (c.querySelector('.destino-hd-lbl'));
    const val = /** @type {Element} */ (c.querySelector('.destino-hd-val'));
    const range = document.createRange();
    range.selectNodeContents(lbl);
    const txt = range.getBoundingClientRect();
    const lb = lbl.getBoundingClientRect();
    const vb = val.getBoundingClientRect();
    return {
      left: cb.left, right: cb.right, top: cb.top, width: cb.width, height: cb.height,
      lblTop: lb.top, lblLeft: lb.left, txtLeft: txt.left, txtRight: txt.right,
      valTop: vb.top, valLeft: vb.left,
      clipped: val.scrollWidth > val.clientWidth + 1,
    };
  });
  const cardBox = card.getBoundingClientRect();
  return {
    container: inner.clientWidth,
    cardLeft: cardBox.left, cardRight: cardBox.right,
    cells,
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
});

test('RESUMO 759–769: container de 760px mantém as três colunas sem sobreposição', async t => {
  // Valores de sete dígitos como no desktop largo: a célula precisa continuar
  // com largura própria em todo o degrau, sem herdar o `flex-basis:100%` do
  // bloco de telefone (`@container dash (max-width:768px)`).
  for (const largura of [759, 760, 764, 768, 769]) {
    const page = await _resumoNoContainer(t, largura, payload => {
      const mr = payload.spending.allocation?.monthResult;
      if (mr) { mr.income = 987654321; mr.expense = 654321098; mr.result = mr.income - mr.expense; }
    });
    const r = await _resumoNoContainerGeometria(page);
    assert.ok(Math.abs(r.container - largura) <= 1,
      `${largura}px: container medido em ${r.container}px`);
    assert.equal(r.cells.length, 3, `${largura}px: três colunas`);
    assert.ok(r.cells.every(c => c.width > 40),
      `${largura}px: nenhuma coluna colapsa (${r.cells.map(c => c.width.toFixed(1))})`);
    for (let i = 1; i < r.cells.length; i++) {
      assert.ok(r.cells[i - 1].right <= r.cells[i].left + 0.5,
        `${largura}px: colunas ${i - 1}/${i} não se sobrepõem`);
      assert.ok(r.cells[i - 1].txtRight <= r.cells[i].left + 0.5,
        `${largura}px: rótulo da coluna ${i - 1} não invade a ${i}`);
      assert.ok(r.cells[i - 1].valLeft < r.cells[i].left,
        `${largura}px: valor da coluna ${i - 1} fica à esquerda da ${i}`);
    }
    const tops = r.cells.map(c => c.top);
    const lbls = r.cells.map(c => c.lblTop);
    const vals = r.cells.map(c => c.valTop);
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 1,
      `${largura}px: colunas na mesma linha (${tops.map(v => v.toFixed(1))})`);
    assert.ok(Math.max(...lbls) - Math.min(...lbls) <= 1,
      `${largura}px: rótulos na mesma linha (${lbls.map(v => v.toFixed(1))})`);
    assert.ok(Math.max(...vals) - Math.min(...vals) <= 1,
      `${largura}px: valores na mesma linha (${vals.map(v => v.toFixed(1))})`);
    for (const c of r.cells) {
      assert.ok(c.valLeft >= c.left - 0.5 && c.valLeft < c.right,
        `${largura}px: valor dentro da própria coluna (${c.valLeft} em ${c.left}–${c.right})`);
      assert.equal(c.clipped, false, `${largura}px: valor inteiro dentro da coluna`);
      assert.ok(c.left >= r.cardLeft - 0.5 && c.right <= r.cardRight + 0.5,
        `${largura}px: coluna dentro do card`);
    }
    const larguras = r.cells.map(c => c.width);
    assert.ok(Math.max(...larguras) - Math.min(...larguras) <= 1,
      `${largura}px: colunas com a mesma largura (${larguras.map(v => v.toFixed(1))})`);
    assert.equal(r.overflowX, false, `${largura}px: sem rolagem horizontal`);
    await page.close();
  }
});

test('DESPESAS: sem linhas separadoras internas; 40px no telefone', async t => {
  for (const width of [390, 1440]) {
    const page = await abrir(t, { width, height: width > 480 ? 900 : 844 });
    await page.locator('.destino-leg').first().waitFor();
    const r = await page.evaluate(() => {
      const w = el => parseFloat(getComputedStyle(el).borderBottomWidth) + parseFloat(getComputedStyle(el).borderTopWidth);
      const legs = [...document.querySelectorAll('.destino-leg')].filter(e => e.getBoundingClientRect().height > 0);
      const bridge = document.querySelector('.destino-bridge');
      return { bordas: legs.map(w), bridge: bridge ? w(bridge) : 0, min: Math.min(...legs.map(e => e.getBoundingClientRect().height)) };
    });
    assert.ok(r.bordas.every(b => b === 0), `${width}px: linhas de grupo sem borda`);
    assert.equal(r.bridge, 0, `${width}px: bloco de abatimento/investimentos sem borda superior`);
    if (width < 480) assert.ok(r.min >= 40 && r.min < 44, `${width}px: linha de 40px (${r.min})`);
    await page.close();
  }
});
