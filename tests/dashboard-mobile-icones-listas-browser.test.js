'use strict';
require('./_setup');
// Faixa de metadados dos cards Últimas transações e Agendamentos no telefone:
// só o logo da conta e o ícone da categoria, sem nome de conta/categoria/grupo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard } = require('./_dashboard-harness');

const NOW = '2026-07-15T15:00:00.000Z'; // 12h em America/Sao_Paulo
const DAY = '2026-07-15';

/** Mesmas linhas nos dois cards: banco com logo, conta sem marca, categoria
 * sem emoji e a linha sem conta nem categoria. */
const ROWS = [
  { accountName: 'Conta B', accountType: 'checking', category: '🛒 Mercado', group: 'Essenciais' },
  { accountName: 'Conta Sem Marca', accountType: 'checking', category: 'Sem ícone', group: 'Outros' },
  { accountName: null, accountType: null, category: '🚗 Transporte', group: 'Essenciais' },
  { accountName: null, accountType: null, category: null, group: null },
  { accountName: 'Conta Digital', accountType: 'checking', category: '🍽️ Restaurantes', group: 'Lazer' },
];

/**
 * @param {any} t
 * @param {number} width
 */
async function _load(t, width) {
  return _loadDashboard(t, { width, height: 900 }, payload => {
    payload.overdueSchedules = [];
    payload.upcoming = [];
    payload.todaySchedules = ROWS.map((row, i) => ({
      id: `s${i}`,
      name: i === 0 ? 'PAGAMENTO PIX MERCADO LIVRE 12/12' : `Agenda ${i}`,
      date: DAY,
      amount: -(1000 + i * 100),
      status: 'pending',
      accountName: row.accountName,
      accountType: row.accountType,
      group: row.group,
      category: row.category,
    }));
  }, {
    now: NOW,
    clockInstall: true,
    transactions: ROWS.map((row, i) => ({
      id: `t${i}`,
      date: DAY,
      description: i === 0 ? 'PAGAMENTO PIX MERCADO LIVRE 12/12' : `Compra ${i}`,
      accountName: row.accountName,
      accountType: row.accountType,
      groupName: row.group,
      categoryName: row.category,
      amount: -(2000 + i * 100),
      currency: 'BRL',
    })),
  });
}

function _boxes() {
  const box = el => {
    const r = el.getBoundingClientRect();
    return {
      left: r.left, right: r.right, top: r.top, bottom: r.bottom,
      width: r.width, height: r.height, center: r.top + r.height / 2,
    };
  };
  return [...document.querySelectorAll('#dash-today .dash-today-row, #dash-upcoming .sched-row')]
    .map(row => {
      const today = row.classList.contains('dash-today-row');
      const meta = /** @type {HTMLElement} */ (row.querySelector(today ? '.dash-today-meta' : '.sched-meta'));
      const icons = [...meta.querySelectorAll('[role="img"]')]
        .filter(el => el.getClientRects().length > 0);
      const account = meta.querySelector('.txn-acct');
      const categoryEl = meta.querySelector(today ? '.dash-today-category [role="img"]' : '.sched-ico[role="img"]');
      // O badge da categoria pode estar no DOM e escondido (categoria sem
      // emoji no telefone): só entra na medida quando ocupa espaço na tela.
      const category = categoryEl && categoryEl.getClientRects().length > 0 ? categoryEl : null;
      const shown = el => !!el && getComputedStyle(el).display !== 'none';
      const date = /** @type {HTMLElement} */ (row.querySelector(today ? '.dash-today-date' : '.sched-date'));
      const cell = /** @type {HTMLElement} */ (row.querySelector(today ? '.dash-today-text' : '.sched-name'));
      const textEl = /** @type {HTMLElement} */ (row.querySelector(today ? '.dash-today-text' : '.sched-name-text'));
      const value = /** @type {HTMLElement} */ (row.querySelector(today ? ':scope > .prv' : '.sched-val'));
      const badge = row.querySelector('.sched-label');
      const cs = getComputedStyle(row);
      const padT = parseFloat(cs.paddingTop) || 0;
      const padB = parseFloat(cs.paddingBottom) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      const rect = row.getBoundingClientRect();
      const textCs = getComputedStyle(textEl);
      return {
        card: today ? 'today' : 'agenda',
        row: box(row),
        contentCenter: (rect.top + padT + rect.bottom - padB) / 2,
        date: box(date),
        cell: box(cell),
        meta: box(meta),
        icons: icons.map(box),
        account: account ? box(account) : null,
        category: category ? box(category) : null,
        badge: badge ? box(badge) : null,
        value: box(value),
        gap: parseFloat(cs.columnGap) || 0,
        tracks: cs.gridTemplateRows.trim().split(/\s+/).length,
        padT, padB, padR,
        descSW: textEl.scrollWidth,
        descCW: textEl.clientWidth,
        textOverflow: textCs.textOverflow,
        whiteSpace: textCs.whiteSpace,
        accountNameVisible: shown(meta.querySelector('.txn-acct-name')),
        categoryTextVisible: shown(meta.querySelector('.ico-txt')),
        groupCount: row.querySelectorAll('.dash-today-group, .sched-group').length,
        text: meta.innerText,
        overflow: row.scrollWidth - row.clientWidth,
      };
    });
}

test('mobile · Últimas transações e Agendamentos mostram só logo e categoria na linha única', async t => {
  for (const width of [320, 390, 430]) {
    const page = await _load(t, width);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.locator('#dash-today .dash-today-row').first().waitFor();
    await page.locator('#dash-upcoming .sched-row').first().waitFor();
    const rows = await page.evaluate(_boxes);
    assert.equal(rows.length, 10, `${width}px: cinco linhas em cada card`);

    for (const row of rows) {
      assert.ok(row.overflow <= 1, `${width}px: linha sem overflow horizontal`);
      assert.equal(row.accountNameVisible, false, `${width}px: nome da conta oculto`);
      assert.equal(row.categoryTextVisible, false, `${width}px: nome da categoria oculto`);
      assert.equal(row.groupCount, 0, `${width}px: sem coluna Grupo`);
      assert.doesNotMatch(row.text, /Conta B|Conta Sem Marca|Mercado|Transporte|Sem ícone|Essenciais|Outros/,
        `${width}px: a linha não repete nomes`);
      // Uma linha só: uma trilha de grade e altura de UMA linha de conteúdo.
      assert.equal(row.tracks, 1, `${width}px: grid-template-rows com uma faixa só`);
      const content = Math.max(row.date.height, row.cell.height, row.meta.height, row.value.height,
        ...row.icons.map(i => i.height));
      assert.ok(row.row.height <= content + row.padT + row.padB + 1.5,
        `${width}px: altura de uma linha (${row.row.height} × ${content}+${row.padT + row.padB})`);
      // Data, descrição, ícones e valor com o mesmo centro vertical.
      for (const [name, part] of Object.entries({ date: row.date, description: row.cell, value: row.value })) {
        assert.ok(Math.abs(part.center - row.contentCenter) <= 2,
          `${width}px: ${name} fora do eixo da linha (${part.center} × ${row.contentCenter})`);
      }
      for (const icon of row.icons) {
        assert.ok(Math.abs(icon.center - row.contentCenter) <= 2,
          `${width}px: ícone fora do eixo da linha`);
      }
      // Valor na última trilha, alinhado à direita.
      assert.ok(Math.abs(row.value.right - (row.row.right - row.padR)) <= 1,
        `${width}px: valor alinhado à direita`);
      // Ícones imediatamente após a descrição, antes do valor.
      if (row.meta.width > 0) {
        assert.ok(row.meta.left - row.cell.right >= -0.5
          && row.meta.left - row.cell.right <= row.gap + 1,
          `${width}px: ícones logo após a descrição (${row.meta.left - row.cell.right}px)`);
        assert.ok(row.meta.right <= row.value.left + 1,
          `${width}px: ícones não invadem o valor`);
      }
      // Descrição truncada com reticências, sem quebrar nem empurrar a linha.
      assert.equal(row.whiteSpace, 'nowrap', `${width}px: descrição sem quebra`);
      assert.equal(row.textOverflow, 'ellipsis', `${width}px: descrição com reticências`);
    }

    // A descrição longa prova o ellipsis; as curtas cabem por inteiro.
    const longToday = rows.find(r => r.card === 'today' && r.descSW > r.descCW);
    const longAgenda = rows.find(r => r.card === 'agenda' && r.descSW > r.descCW);
    assert.ok(longToday, `${width}px: descrição longa trunca em Transações`);
    assert.ok(longAgenda, `${width}px: descrição longa trunca na Agenda`);
    assert.ok(rows.filter(r => r.card === 'today' && r.descSW <= r.descCW).length > 0,
      `${width}px: descrição curta não é truncada`);

    const [nubank, semMarca, semConta, semTudo, mercadoPago] = rows.filter(r => r.card === 'today');
    // A linha sem conta nem categoria ganha o aviso "sem categoria" de Transações:
    // o nome acessível existe (role=img), mas no telefone ele não ocupa espaço.
    assert.deepEqual(rows.filter(r => r.card === 'today').map(r => r.icons.length), [2, 1, 1, 1, 2]);
    assert.ok(nubank.account && nubank.category && semMarca.account && mercadoPago.account && mercadoPago.category);
    assert.equal(semMarca.category, null,
      `${width}px: categoria sem emoji não vira letra solta ao lado do logo`);
    assert.ok(semConta.category, `${width}px: conta ausente não deixa buraco no ícone da categoria`);
    assert.equal(semTudo.account, null);
    assert.equal(semTudo.category?.width ?? 0, 0, `${width}px: aviso sem categoria não ocupa espaço`);
    assert.equal(semTudo.meta.height, 0, `${width}px: célula vazia não ocupa altura`);
    const aviso = page.locator('#dash-today .dash-today-row').nth(3).locator('.txn-cat--warn');
    assert.equal(await aviso.count(), 1, `${width}px: aviso sem categoria segue no DOM`);
    assert.equal(await aviso.getAttribute('role'), 'img');
    assert.equal(await aviso.getAttribute('aria-label'), 'sem categoria');
    assert.equal(await aviso.getAttribute('tabindex'), null,
      `${width}px: aviso sem caixa visível não entra na ordem de Tab`);

    // Categoria sem emoji: o badge fica no DOM (nome acessível no desktop), mas
    // não ocupa a faixa do telefone — nada de "S" solto entre o logo e o valor.
    const initial = page.locator('#dash-today .dash-today-row').nth(1).locator('.cat-initial');
    assert.equal(await initial.isVisible(), false);
    assert.equal(await initial.getAttribute('aria-label'), 'Sem ícone');
    assert.equal(await initial.getAttribute('data-tooltip'), 'Sem ícone');
    assert.equal((await page.locator('#dash-today .dash-today-row').nth(1).locator('.dash-today-meta').innerText()).trim(), '',
      `${width}px: faixa sem texto de categoria`);
    assert.equal((await page.locator('#dash-upcoming .sched-row').nth(1).locator('.sched-meta').innerText()).trim(), '',
      `${width}px: Agenda também não deixa a inicial solta`);
    // Conta sem logo usa o fallback genérico, nunca uma marca inventada.
    assert.equal(await page.locator('#dash-today .dash-today-row').nth(1).locator('.acct-logo img').count(), 0);
    assert.equal(await page.locator('#dash-today .dash-today-row').nth(1).locator('.acct-logo .acct-fb').count(), 1);

    // Mesmo gap e mesma coluna de ícones dentro de cada card (uma instância só
    // de conta e categoria): logo, depois emoji, ambos no eixo da linha.
    const sameRow = rows.filter(r => r.account && r.category);
    for (const row of sameRow) {
      assert.ok(Math.abs(row.category.left - row.account.right - 4) <= 1,
        `${width}px: gap de 4px entre logo e emoji`);
      assert.ok(Math.abs(row.category.center - row.account.center) <= 1,
        `${width}px: logo e emoji no mesmo eixo`);
    }
    for (const card of ['today', 'agenda']) {
      const inCard = sameRow.filter(r => r.card === card);
      for (const slot of ['account', 'category']) {
        const columns = inCard.map(r => r[slot].left);
        assert.ok(Math.max(...columns) - Math.min(...columns) <= 1,
          `${width}px ${card}: ${slot} na mesma coluna entre as linhas`);
      }
    }

    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      `${width}px: sem overflow horizontal na página`);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('mobile · tooltips devolvem os nomes ocultos da conta e da categoria', async t => {
  const page = await _load(t, 390);
  await page.locator('#dash-today .dash-today-row').first().waitFor();

  // Categoria com emoji: o ícone continua na faixa e devolve o nome completo.
  const category = page.locator('#dash-today .dash-today-row').first().locator('.dash-today-icon');
  await category.hover();
  await page.waitForFunction(() => {
    const tip = document.getElementById('js-tooltip');
    return !!tip && tip.classList.contains('visible') && tip.textContent === '🛒 Mercado';
  });
  await page.mouse.move(2, 2);
  // Sem emoji o badge não aparece no telefone: não há alvo de tooltip solto.
  assert.equal(await page.locator('#dash-today .dash-today-row').nth(1).locator('.cat-initial').isVisible(), false);

  const account = page.locator('#dash-today .dash-today-row').first().locator('.txn-acct');
  await account.hover();
  await page.waitForFunction(() => {
    const tip = document.getElementById('js-tooltip');
    return !!tip && tip.classList.contains('visible') && tip.textContent === 'Conta B';
  });
  await page.mouse.move(2, 2);

  const agendaCategory = page.locator('#dash-upcoming .sched-row').first().locator('.sched-ico');
  await agendaCategory.hover();
  await page.waitForFunction(() => {
    const tip = document.getElementById('js-tooltip');
    return !!tip && tip.classList.contains('visible') && tip.textContent === '🛒 Mercado';
  });
  // O alvo visível continua acessível pelo teclado: Tab chega ao ícone e abre o
  // tooltip; o aviso sem caixa não aparece no caminho (coberto acima).
  await page.mouse.move(2, 2);
  await page.evaluate(() => { const el = /** @type {HTMLElement|null} */ (document.activeElement); if (el) el.blur(); });
  let chegou = false;
  for (let i = 0; i < 160; i++) {
    await page.keyboard.press('Tab');
    chegou = await page.evaluate(() => {
      const ativo = document.activeElement;
      const primeiro = document.querySelector('#dash-today .dash-today-row');
      return !!ativo && !!primeiro && primeiro.contains(ativo)
        && ativo.matches('.dash-today-icon[role="img"]');
    });
    if (chegou) break;
  }
  assert.equal(chegou, true, 'o ícone visível de categoria é alcançável por Tab');
  await page.waitForFunction(() => {
    const tip = document.getElementById('js-tooltip');
    return !!tip && tip.classList.contains('visible') && tip.textContent === '🛒 Mercado';
  });
});

test('mobile · selo de atraso e Pular continuam na mesma linha', async t => {
  const seed = payload => {
    payload.overdueSchedules = [{
      id: 'late', name: 'Seguro Veicular', date: '2026-07-13', amount: -123456, daysLate: 2,
      accountName: 'Conta B', accountType: 'checking', category: '🚗 Transporte', group: 'Essenciais',
    }];
    payload.todaySchedules = [];
    payload.upcoming = [{
      id: 'long', name: 'PAGAMENTO PIX MERCADO LIVRE 12/12', date: DAY, amount: -1234567,
      accountName: 'Conta Sem Marca', accountType: 'checking', category: 'Sem ícone', group: 'Outros',
    }];
  };

  for (const width of [320, 390, 430]) {
    const page = await _loadDashboard(t, { width, height: 900 }, seed, {
      now: NOW, clockInstall: true, transactions: [],
    });
    await page.locator('#dash-upcoming .sched-row').first().waitFor();
    const [late, long] = await page.evaluate(_boxes);
    assert.ok(late.badge, `${width}px: selo de atraso visível`);
    assert.match(await page.locator('#dash-upcoming .sched-label').innerText(), /dias/);
    assert.equal(late.tracks, 1, `${width}px: selo dentro da linha única`);
    assert.ok(Math.abs(late.badge.center - late.contentCenter) <= 2,
      `${width}px: selo no eixo da linha`);
    assert.ok(late.badge.left >= late.cell.left - 0.5 && late.badge.right <= late.cell.right + 0.5,
      `${width}px: selo inteiro dentro da célula da descrição`);
    assert.ok(late.meta.left >= late.cell.right - 0.5,
      `${width}px: ícones continuam depois da descrição e do selo`);
    // O nome cede espaço para o selo, mas continua existindo e sem quebrar.
    assert.ok(late.descCW > 0, `${width}px: nome ainda ocupa espaço`);
    assert.equal(late.whiteSpace, 'nowrap', `${width}px: nome sem quebra`);
    assert.equal(late.textOverflow, 'ellipsis', `${width}px: nome com reticências quando não cabe`);
    assert.ok(late.row.height <= Math.max(late.cell.height, late.badge.height, late.meta.height, late.value.height)
      + late.padT + late.padB + 1.5, `${width}px: linha com selo não cresce`);
    assert.ok(late.overflow <= 1 && long.overflow <= 1, `${width}px: sem overflow`);
    await page.close();
  }

  // Landscape (o "Pular" só aparece fora do portrait): o botão entra na mesma
  // linha, com o alvo de toque intacto e sem mudar a altura da linha.
  const page = await _loadDashboard(t, { width: 844, height: 390 }, seed, {
    now: NOW, clockInstall: true, transactions: [],
  });
  const row = page.locator('#dash-upcoming .sched-row').first();
  await row.waitFor();
  const before = (await row.boundingBox()).height;
  await row.locator('.sched-name-text').click();
  const skip = row.locator('.sched-skip');
  assert.equal(await skip.isVisible(), true, 'Pular visível na linha selecionada');
  const box = await skip.boundingBox();
  const rowBox = await row.boundingBox();
  assert.ok(box.width >= 24 && box.height >= 24, 'alvo de toque do Pular ≥ 24px');
  assert.ok(box.y >= rowBox.y && box.y + box.height <= rowBox.y + rowBox.height + 1,
    'Pular dentro da mesma linha');
  assert.ok(Math.abs((await row.boundingBox()).height - before) <= 2, 'selecionar não muda a altura');
  await page.close();
});

test('desktop · a faixa continua com os nomes por extenso', async t => {
  const page = await _load(t, 1440);
  await page.locator('#dash-today .dash-today-row').first().waitFor();
  await page.locator('#dash-upcoming .sched-row').first().waitFor();
  const rows = await page.evaluate(_boxes);
  for (const row of rows.filter(r => r.account && r.category)) {
    assert.equal(row.accountNameVisible, true, 'nome da conta visível');
    assert.equal(row.categoryTextVisible, true, 'nome da categoria visível');
  }
  const today = page.locator('#dash-today .dash-today-row').first();
  assert.equal(await today.locator('.dash-today-meta .txn-acct').innerText(), 'Conta B');
  assert.equal(await today.locator('.dash-today-category').innerText(), '🛒 Mercado');
  assert.equal(await page.locator('#dash-upcoming .sched-group, #dash-today .dash-today-group').count(), 0);
  assert.equal(await page.locator('#dash-upcoming .sched-row').first().locator('.sched-ico').innerText(), '🛒 Mercado');
  // A inicial existe no DOM mas só aparece no telefone.
  const initial = page.locator('#dash-today .dash-today-row').nth(1).locator('.cat-initial');
  assert.equal(await initial.locator('.cat-initial-glyph').isVisible(), false);
  assert.equal(await initial.locator('.ico-txt').innerText(), 'Sem ícone');
});
