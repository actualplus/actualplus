'use strict';
require('./_setup');

// Painel "Resumo dos gastos" de Transações no navegador: recolhido por padrão, preferência
// persistida, deep link ?grupo=, clique que filtra a lista e acumulado × média.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { openTransactionsPage } = require('./_transacoes-harness.js');

/** @param {string} id @param {string} date @param {number} amount
 *  @param {{id: string, name: string}|null} group @param {string} payee
 *  @param {Record<string, any>} [over] */
const tx = (id, date, amount, group, payee, over = {}) => ({
  id, date, amount, description: payee || 'Sem nome', notes: '', payeeName: payee, importedDescription: '',
  categoryId: null, categoryName: group ? group.name + ' cat' : null,
  groupId: group ? group.id : null, groupName: group ? group.name : null,
  accountName: 'Conta B', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa', ...over,
});
const CASA = { id: 'g-casa', name: '🏠 Casa' };
const LAZER = { id: 'g-lazer', name: '🎬 Lazer' };

function payloads() {
  const month = (m, base) => ({
    transactions: [
      tx(`${m}-1`, `${m}-02`, -base, CASA, 'Imobiliária'),
      tx(`${m}-2`, `${m}-10`, -base / 2, LAZER, 'Cinema'),
    ],
  });
  return {
    '2026-07': { transactions: [
      tx('a', '2026-07-03', -50000, CASA, 'Imobiliária'),
      tx('b', '2026-07-05', -20000, LAZER, 'Cinema Central'),
      tx('c', '2026-07-08', -10000, null, ''),
      tx('d', '2026-07-09', 5000, CASA, 'Imobiliária'),
      tx('e', '2026-07-10', 300000, null, 'Empresa', { flowKind: 'receita' }),
      tx('f', '2026-07-12', -90000, CASA, 'Transf', { flowKind: 'transferencia', transferAccount: 'Reserva' }),
      tx('g', '2026-07-28', -99999, CASA, 'Futuro'),
    ], reviewCounts: null },
    '2026-06': month('2026-06', 40000),
    '2026-05': month('2026-05', 60000),
    '2026-04': month('2026-04', 80000),
    '2026-03': month('2026-03', 20000),
  };
}

const open = (options = {}) => openTransactionsPage(payloads()['2026-07'], {
  payloads: payloads(), fixedNow: '2026-07-20T12:00:00', ...options,
});

describe('TRANSAÇÕES: painel de análise', { concurrency: false }, () => {
  test('nasce recolhido, com resumo de uma linha, e a preferência persiste', async t => {
    const { browser, page } = await open();
    t.after(() => browser.close());
    const toggle = page.locator('#trx-charts-toggle');
    assert.equal((await page.locator('.trx-charts-title').textContent()).trim(), 'Resumo dos gastos');
    assert.equal(await page.locator('#trx-charts').getAttribute('aria-label'), 'Resumo dos gastos');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#trx-charts-body').isVisible(), false);
    await page.waitForFunction(() => /Acumulado .* vs média/.test(document.querySelector('#trx-charts-summary').textContent));
    const summary = page.locator('#trx-charts-summary');
    const text = (await summary.textContent()).replace(/\s/g, ' ');
    assert.match(text, /Maior grupo: 🏠 Casa 6\d%/);
    assert.match(text, /Maior favorecido: Imobiliária/);
    const box = await summary.evaluate(el => ({ line: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el).lineHeight) || 20 }));
    assert.ok(box.line < box.lh * 1.6, 'resumo em uma linha');

    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#trx-charts-body').isVisible(), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('actualplus-trx-charts')), '1');
    // Remontar a página lê a preferência salva.
    await page.evaluate(async () => {
      const w = /** @type {any} */ (window);
      w.Pages.transacoes.teardown();
      await w.Pages.transacoes.init(document.body);
    });
    assert.equal(await page.locator('#trx-charts-toggle').getAttribute('aria-expanded'), 'true');
    await page.locator('#trx-charts-toggle').click();
    assert.equal(await page.evaluate(() => localStorage.getItem('actualplus-trx-charts')), '0');
    assert.equal(await page.locator('#trx-charts-body').isVisible(), false);
  });

  test('título "Resumo dos gastos" cabe numa linha só em 360 px', async t => {
    const { browser, page } = await open({ viewport: { width: 360, height: 800 } });
    t.after(() => browser.close());
    const title = page.locator('.trx-charts-title');
    assert.equal((await title.textContent()).trim(), 'Resumo dos gastos');
    const box = await title.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
      return { height: rect.height, lineHeight, scroll: el.scrollWidth, client: el.clientWidth };
    });
    assert.ok(box.lineHeight > 0, 'linha do título sem altura calculada');
    assert.ok(box.height < box.lineHeight * 1.6,
      `título quebrou em ${box.height}px com linha de ${box.lineHeight}px`);
    assert.ok(box.scroll <= box.client + 1, `título cortado: ${box.scroll}px em ${box.client}px`);
  });

  test('aberto: três cards, valores líquidos e o acumulado contra a média', async t => {
    const { browser, page } = await open();
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    assert.equal(await page.locator('.trx-chart-card').count(), 3);
    const groups = page.locator('[data-trx-group]');
    assert.equal(await groups.count(), 3);
    // Casa: 500 − 50 de reembolso; transferência e o lançamento futuro ficam de fora.
    assert.match((await groups.nth(0).textContent()).replace(/\s/g, ' '), /🏠 Casa.*R\$ 450,00.*6\d%/);
    assert.match(await groups.nth(2).textContent(), /Sem categoria/);
    const payees = page.locator('[data-trx-payee]');
    assert.match(await payees.nth(0).textContent(), /Imobiliária/);
    await page.waitForFunction(() => {
      const canvas = document.getElementById('trx-cum-canvas');
      return canvas && /** @type {any} */ (window).Chart.getChart(canvas)?.data.datasets.length === 2;
    });
    const series = await page.evaluate(() => {
      const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('trx-cum-canvas'));
      return { days: chart.data.labels.length, last: chart.data.datasets[0].data.at(-1), avg: chart.data.datasets[1].data.at(-1),
        dashed: chart.data.datasets[1].borderDash.length > 0 };
    });
    assert.equal(series.days, 20, 'o mês corrente vai até hoje');
    assert.equal(series.last, 750, 'acumulado = 500+200+100−50, sem futuro/transferência');
    assert.equal(series.avg, (600 + 900 + 1200) / 3, 'média do acumulado dos 3 meses anteriores no dia 20');
    assert.equal(series.dashed, true);
    assert.match(await page.locator('.trx-chart-card').nth(1).locator('.rpt-info').getAttribute('data-tooltip'), /média do acumulado/);
  });

  test('clique numa barra filtra a lista pelo grupo e outro clique remove', async t => {
    const { browser, page } = await open();
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    const rows = () => page.locator('#trx-list .txn-row').count();
    const before = await rows();
    const lazer = page.locator('[data-trx-group="g-lazer"]');
    assert.equal(await lazer.getAttribute('aria-pressed'), 'false');
    await lazer.click();
    assert.equal(await rows(), 1);
    assert.equal(await page.locator('[data-trx-group="g-lazer"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('#trx-charts-filter').textContent(), /Grupo: 🎬 Lazer/);
    assert.match(await page.evaluate(() => location.search), /grupo=g-lazer/);
    await page.locator('[data-trx-group="g-lazer"]').click();
    assert.equal(await rows(), before);
    assert.equal(await page.locator('#trx-charts-filter').isVisible(), false);
    // O chip do filtro também remove.
    await page.locator('[data-trx-group="g-casa"]').click();
    await page.locator('.trx-gpill-x').click();
    assert.equal(await rows(), before);
  });

  test('clique num favorecido aplica a busca e outro clique a limpa', async t => {
    const { browser, page } = await open();
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    await page.locator('[data-trx-payee="Cinema Central"]').click();
    assert.equal(await page.locator('#f-search').inputValue(), 'Cinema Central');
    assert.equal(await page.locator('#trx-list .txn-row').count(), 1);
    await page.locator('[data-trx-payee="Cinema Central"]').click();
    assert.equal(await page.locator('#f-search').inputValue(), '');
  });

  test('ativar uma barra pelo teclado mantém o foco na barra atualizada', async t => {
    const { browser, page } = await open();
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    await page.locator('[data-trx-group="g-lazer"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#trx-list .txn-row').count(), 1);
    const grupo = await page.evaluate(() => {
      const el = /** @type {HTMLElement|null} */ (document.activeElement);
      return el ? { tag: el.tagName, grupo: el.getAttribute('data-trx-group') } : null;
    });
    assert.deepEqual(grupo, { tag: 'BUTTON', grupo: 'g-lazer' }, 'o foco volta para a barra do grupo');

    await page.locator('[data-trx-payee="Cinema Central"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#f-search').inputValue(), 'Cinema Central');
    const favorecido = await page.evaluate(() => {
      const el = /** @type {HTMLElement|null} */ (document.activeElement);
      return el ? { tag: el.tagName, payee: el.getAttribute('data-trx-payee') } : null;
    });
    assert.deepEqual(favorecido, { tag: 'BUTTON', payee: 'Cinema Central' }, 'o foco volta para a barra do favorecido');
  });

  test('os gráficos seguem os filtros da lista', async t => {
    const { browser, page } = await open();
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    const unchanged = await page.locator('#f-search').evaluate(el => {
      const input = /** @type {HTMLInputElement} */ (el);
      const chart = document.querySelector('#trx-cum-canvas');
      for (const value of ['c', 'cin', 'cinema']) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return chart === document.querySelector('#trx-cum-canvas');
    });
    assert.equal(unchanged, true, 'a digitação não recria o gráfico antes de estabilizar');
    await page.waitForFunction(() => document.querySelectorAll('[data-trx-group]').length === 1);
    assert.match(await page.locator('[data-trx-group]').first().textContent(), /Lazer/);
    assert.equal(await page.locator('.txn-row').count(), 1);
    await page.locator('#f-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('[data-trx-group]').length > 1);
    assert.equal(await page.locator('.txn-row').count(), 7);
  });

  test('deep link ?grupo= filtra, abre o painel sem gravar a preferência; inválido é ignorado', async t => {
    const first = await open({ search: '?grupo=g-lazer' });
    t.after(() => first.browser.close());
    assert.equal(await first.page.locator('#trx-charts-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(await first.page.locator('#trx-list .txn-row').count(), 1);
    assert.equal(await first.page.evaluate(() => localStorage.getItem('actualplus-trx-charts')), null);

    const bad = await open({ search: '?grupo=nao-existe' });
    t.after(() => bad.browser.close());
    assert.equal(await bad.page.locator('#trx-charts-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(await bad.page.locator('#trx-charts-filter').isVisible(), false);
    assert.ok(await bad.page.locator('#trx-list .txn-row').count() > 1);
  });

  test('deep link ?grupo= sobrevive ao cache antigo sem groupId até o dado fresco validar', async t => {
    const all = payloads();
    // Payload anterior à mudança: tem groupName, não tem groupId.
    const legacy = { transactions: all['2026-07'].transactions.map(({ groupId: _groupId, ...txn }) => txn) };
    const { browser, page } = await openTransactionsPage(legacy, {
      payloads: { ...all, '2026-07': legacy }, fixedNow: '2026-07-20T12:00:00',
      search: '?grupo=g-lazer', deferTransactionUpdate: true,
      transactionUpdatePayload: all['2026-07'], waitForInit: false,
    });
    t.after(() => browser.close());
    // Cache pintado sem o grupo: nada de descartar o parâmetro ainda.
    await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length > 1);
    assert.equal(await page.locator('#trx-charts-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#trx-charts-filter').isVisible(), false);
    await page.evaluate(() => /** @type {any} */ (window).__resolveTransactionUpdate());
    await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length === 1);
    assert.equal(await page.locator('#trx-charts-toggle').getAttribute('aria-expanded'), 'true');
    assert.match(await page.locator('#trx-charts-filter').textContent(), /Grupo: 🎬 Lazer/);
    assert.equal(await page.locator('#trx-error').isVisible(), false);
  });

  test('grupo inexistente no dado fresco descarta o deep link sem quebrar', async t => {
    const all = payloads();
    const legacy = { transactions: all['2026-07'].transactions.map(({ groupId: _groupId, ...txn }) => txn) };
    const { browser, page } = await openTransactionsPage(legacy, {
      payloads: { ...all, '2026-07': legacy }, fixedNow: '2026-07-20T12:00:00',
      search: '?grupo=nao-existe', deferTransactionUpdate: true,
      transactionUpdatePayload: all['2026-07'], waitForInit: false,
    });
    t.after(() => browser.close());
    await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length > 1);
    await page.evaluate(() => /** @type {any} */ (window).__resolveTransactionUpdate());
    await page.waitForFunction(() => /** @type {any} */ (window).__transactionUpdates === 1);
    assert.equal(await page.locator('#trx-charts-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#trx-charts-filter').isVisible(), false);
    assert.ok(await page.locator('#trx-list .txn-row').count() > 1);
    assert.equal(await page.locator('#trx-error').isVisible(), false);
  });

  test('histórico revalidado substitui a média do acumulado', async t => {
    const all = payloads();
    const freshJune = {
      transactions: [
        tx('2026-06-1', '2026-06-02', -50000, CASA, 'Imobiliária'),
        tx('2026-06-2', '2026-06-10', -25000, LAZER, 'Cinema'),
      ],
    };
    const { browser, page } = await openTransactionsPage(all['2026-07'], {
      payloads: all, fixedNow: '2026-07-20T12:00:00',
      historySequence: { '2026-06': { cached: all['2026-06'], fresh: freshJune } },
    });
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    // Cache antigo de junho (600 no dia 20) entra na média: 900.
    await page.waitForFunction(() => /vs média/.test(document.querySelector('#trx-charts-summary').textContent)
      && /R\$\s900,00/.test(document.querySelector('#trx-charts-summary').textContent));
    await page.evaluate(() => /** @type {any} */ (window).__resolveHistoryUpdate('2026-06'));
    // Junho fresco (750 no dia 20) redesenha a média: (750+900+1200)/3 = 950.
    await page.waitForFunction(() => /R\$\s950,00/.test(document.querySelector('#trx-charts-summary').textContent));
    await page.waitForFunction(() => {
      const chart = /** @type {any} */ (window).Chart.getChart(document.getElementById('trx-cum-canvas'));
      return chart && chart.data.datasets[1].data.at(-1) === 950;
    });
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__historyUpdates), 1);
  });

  test('histórico pedido para o mês anterior redesenha o mês exibido quando chega', async t => {
    const all = payloads();
    const { browser, page } = await openTransactionsPage(all['2026-07'], {
      payloads: all, fixedNow: '2026-07-20T12:00:00',
      deferHistoryMonths: ['2026-03', '2026-04', '2026-05', '2026-06'],
    });
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    const summary = () => page.locator('#trx-charts-summary').textContent();
    // Julho pediu abril, maio e junho; todos seguem em voo.
    await page.waitForFunction(() => {
      const w = /** @type {any} */ (window);
      return ['2026-04', '2026-05', '2026-06'].every(month => w.__historyLoads[month] === 1);
    });
    // Troca para junho com abril e maio ainda pendentes: junho só pede março.
    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-06'));
    await page.waitForFunction(() => /** @type {any} */ (window).__historyLoads['2026-03'] === 1);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__historyLoads['2026-06']), 1,
      'junho já estava em voo e não é relido');
    assert.doesNotMatch(await summary(), /vs média/);
    // Março chega primeiro: média parcial, só com um dos três meses.
    await page.evaluate(() => /** @type {any} */ (window).__resolveHistory('2026-03'));
    await page.waitForFunction(() => /vs média R\$\s300,00/.test(
      /** @type {HTMLElement} */ (document.querySelector('#trx-charts-summary')).textContent || ''));
    assert.match(await page.locator('.trx-cum-note').textContent(), /Só 1 de 3/);
    // Abril e maio, pedidos enquanto julho estava aberto, chegam depois e
    // pertencem à janela de junho: a média passa a usar os três meses.
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__resolveHistory('2026-04');
      w.__resolveHistory('2026-05');
    });
    await page.waitForFunction(() => /vs média R\$\s800,00/.test(
      /** @type {HTMLElement} */ (document.querySelector('#trx-charts-summary')).textContent || ''));
    assert.equal(await page.locator('.trx-cum-note').count(), 0, 'a nota de histórico incompleto some');
    await page.waitForFunction(() => {
      const w = /** @type {any} */ (window);
      const chart = w.Chart.getChart(document.getElementById('trx-cum-canvas'));
      return chart && chart.data.datasets[1]?.data.at(-1) === 800;
    });
    assert.equal(await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return w.Chart.getChart(document.getElementById('trx-cum-canvas')).data.datasets[1].label;
    }), 'Média dos 3 meses anteriores');
  });

  test('mês histórico fora da janela do mês exibido não redesenha nem quebra', async t => {
    const all = payloads();
    const { browser, page } = await openTransactionsPage(all['2026-07'], {
      payloads: all, fixedNow: '2026-07-20T12:00:00',
      deferHistoryMonths: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2025-11', '2025-12'],
    });
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    await page.waitForFunction(() => {
      const w = /** @type {any} */ (window);
      return ['2026-04', '2026-05', '2026-06'].every(month => w.__historyLoads[month] === 1);
    });
    // Fevereiro olha janeiro, dezembro e novembro: abril (pedido por julho)
    // não faz parte da janela exibida.
    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-02'));
    await page.waitForFunction(() => /** @type {any} */ (window).__historyLoads['2026-01'] === 1);
    await page.waitForFunction(() => {
      const w = /** @type {any} */ (window);
      return Boolean(w.Chart.getChart(document.getElementById('trx-cum-canvas')));
    });
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__chartBefore = w.Chart.getChart(document.getElementById('trx-cum-canvas'));
      w.__resolveHistory('2026-04');
    });
    // Espera os microtasks da leitura e um quadro para qualquer redesenho.
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const kept = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return w.Chart.getChart(document.getElementById('trx-cum-canvas')) === w.__chartBefore;
    });
    assert.equal(kept, true, 'o gráfico não foi redesenhado');
    assert.equal(await page.locator('.trx-cum-note').count(), 1);
    assert.match(await page.locator('.trx-cum-note').textContent(), /Sem meses anteriores/);
    assert.equal(await page.locator('#trx-error').isVisible(), false);
  });

  test('edição no mês vizinho atualiza a média por grupo ao voltar, sem remontar', async t => {
    // Julho carrega junho no histórico. A troca de categoria em junho move a
    // despesa para outro grupo: a média filtrada de julho precisa enxergar o
    // dado novo assim que a pessoa volta, sem teardown/init da página.
    const july = { transactions: [tx('jul-casa', '2026-07-05', -10000, CASA, 'Imobiliária')] };
    const june = {
      transactions: [
        tx('jun-edit', '2026-06-10', -50000, LAZER, 'Cinema', { editable: true, categoryId: 'cat-lazer' }),
        tx('jun-casa', '2026-06-02', -20000, CASA, 'Imobiliária'),
      ],
    };
    const all = {
      '2026-07': july,
      '2026-06': june,
      '2026-05': { transactions: [tx('mai-casa', '2026-05-02', -30000, CASA, 'Imobiliária')] },
      '2026-04': { transactions: [tx('abr-casa', '2026-04-02', -40000, CASA, 'Imobiliária')] },
    };
    const { browser, page } = await openTransactionsPage(july, {
      payloads: all, fixedNow: '2026-07-20T12:00:00',
    });
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    // Histórico de julho: junho (200 de Casa), maio (300) e abril (400).
    await page.waitForFunction(() => {
      const w = /** @type {any} */ (window);
      return w.__historyLoads['2026-06'] === 1 && /vs média/.test(
        document.querySelector('#trx-charts-summary')?.textContent || '');
    });

    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-06'));
    await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length === 2);
    await page.route('**/api/categories', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, categories: [
        { id: 'cat-casa', name: '🏠 Casa', group: CASA.name },
        { id: 'cat-lazer', name: '🎬 Lazer', group: LAZER.name },
      ] }),
    }));
    await page.route('**/api/transaction-category', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }),
    }));
    // Depois da gravação o servidor devolve junho com a categoria nova; só a
    // carga primária (não o histórico em background) muda nesta simulação.
    const freshJune = structuredClone(june);
    freshJune.transactions[0] = {
      ...freshJune.transactions[0], categoryId: 'cat-casa', categoryName: '🏠 Casa cat',
      groupId: CASA.id, groupName: CASA.name,
    };
    await page.evaluate(fresh => {
      const w = /** @type {any} */ (window);
      const original = w.cachedFetch;
      w.cachedFetch = async (url, opts = {}) => {
        const month = new URL(url, location.origin).searchParams.get('month');
        if (!opts.background && month === '2026-06' && w.__toasts.length) {
          return { data: { ok: true, ...fresh }, fromCache: false };
        }
        return original(url, opts);
      };
    }, freshJune);

    const row = page.locator('.txn-row', { hasText: 'Cinema' });
    await row.locator('button.txn-cat-edit').click();
    await row.locator('select.txn-cat-select').selectOption('cat-casa');
    await page.waitForFunction(() => {
      const edited = [...document.querySelectorAll('#trx-list .txn-row')]
        .find(element => element.textContent.includes('Cinema'));
      return !!edited && /Casa/.test(edited.textContent);
    });

    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-07'));
    await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length === 1);
    await page.locator('[data-trx-group="g-casa"]').click();
    // Junho agora soma 700 de Casa: (700 + 300 + 400) / 3 = 466,67.
    await page.waitForFunction(() => /R\$\s466,67/.test(
      document.querySelector('#trx-charts-summary')?.textContent || ''));
    const average = await page.evaluate(() => /** @type {any} */ (window)
      .Chart.getChart(document.getElementById('trx-cum-canvas')).data.datasets[1].data.at(-1));
    assert.ok(Math.abs(average - 1400 / 3) < 0.01, `média do acumulado: ${average}`);
  });

  test('cache velho do mês não sobrescreve o histórico já editado', async t => {
    const august = { transactions: [tx('aug-casa', '2026-08-04', -10000, CASA, 'Imobiliária')] };
    const july = {
      transactions: [
        tx('jul-edit', '2026-07-10', -50000, LAZER, 'Cinema', { editable: true, categoryId: 'cat-lazer' }),
        tx('jul-casa', '2026-07-02', -20000, CASA, 'Imobiliária'),
      ],
    };
    const all = {
      '2026-08': august,
      '2026-07': july,
      '2026-06': { transactions: [tx('jun-casa', '2026-06-02', -20000, CASA, 'Imobiliária')] },
      '2026-05': { transactions: [tx('mai-casa', '2026-05-02', -30000, CASA, 'Imobiliária')] },
    };
    const { browser, page } = await openTransactionsPage(august, {
      payloads: all, currentMonth: '2026-08', fixedNow: '2026-08-20T12:00:00',
    });
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    await page.waitForFunction(() => {
      const w = /** @type {any} */ (window);
      return w.__historyLoads['2026-07'] === 1 && /vs média/.test(
        document.querySelector('#trx-charts-summary')?.textContent || '');
    });

    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-07'));
    await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length === 2);
    await page.route('**/api/categories', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, categories: [
        { id: 'cat-casa', name: '🏠 Casa', group: CASA.name },
        { id: 'cat-lazer', name: '🎬 Lazer', group: LAZER.name },
      ] }),
    }));
    await page.route('**/api/transaction-category', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }),
    }));
    const freshJuly = structuredClone(july);
    freshJuly.transactions[0] = {
      ...freshJuly.transactions[0], categoryId: 'cat-casa', categoryName: '🏠 Casa cat',
      groupId: CASA.id, groupName: CASA.name,
    };
    await page.evaluate(fresh => {
      const w = /** @type {any} */ (window);
      const original = w.cachedFetch;
      w.cachedFetch = async (url, opts = {}) => {
        const month = new URL(url, location.origin).searchParams.get('month');
        if (!opts.background && month === '2026-07' && w.__toasts.length) {
          // A releitura pós-edição substitui o `cachedFetch` real; ela é uma
          // carga da lista como qualquer outra e precisa entrar na contagem.
          w.__countTransactionLoad(url, opts);
          return { data: { ok: true, ...fresh }, fromCache: false };
        }
        return original(url, opts);
      };
    }, freshJuly);
    const row = page.locator('.txn-row', { hasText: 'Cinema' });
    await row.locator('button.txn-cat-edit').click();
    await row.locator('select.txn-cat-select').selectOption('cat-casa');
    await page.waitForFunction(() => {
      const edited = [...document.querySelectorAll('#trx-list .txn-row')]
        .find(element => element.textContent.includes('Cinema'));
      return !!edited && /Casa/.test(edited.textContent);
    });

    // Julho editado soma 700; com junho (200) e maio (300), média 400.
    const beforeEdited = await page.evaluate(() => /** @type {any} */ (window).__transactionLoads);
    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-08'));
    await page.waitForFunction(loads => /** @type {any} */ (window).__transactionLoads > loads, beforeEdited);
    await page.locator('[data-trx-group="g-casa"]').click();
    await page.waitForFunction(() => /R\$\s400,00/.test(
      document.querySelector('#trx-charts-summary')?.textContent || ''));

    // Reabre julho com o cache ANTERIOR à gravação: o payload não é fresco e
    // não pode substituir a série editada que agosto usa na média.
    await page.evaluate(stale => {
      const w = /** @type {any} */ (window);
      const original = w.cachedFetch;
      w.cachedFetch = async (url, opts = {}) => {
        const month = new URL(url, location.origin).searchParams.get('month');
        if (!opts.background && month === '2026-07') {
          // A navegação para julho responde do cache vencido: é uma carga da
          // lista, e o teste espera a contagem subir para saber que a tela
          // pediu o mês, não que o payload fresco chegou.
          w.__countTransactionLoad(url, opts);
          return { data: { ok: true, ...stale }, fromCache: true };
        }
        return original(url, opts);
      };
    }, july);
    const beforeJuly = await page.evaluate(() => /** @type {any} */ (window).__transactionLoads);
    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-07'));
    await page.waitForFunction(before => /** @type {any} */ (window).__transactionLoads > before, beforeJuly);
    const beforeAugust = await page.evaluate(() => /** @type {any} */ (window).__transactionLoads);
    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-08'));
    await page.waitForFunction(before => /** @type {any} */ (window).__transactionLoads > before, beforeAugust);
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.match(await page.locator('#trx-charts-summary').textContent(), /R\$\s400,00/);
    const average = await page.evaluate(() => /** @type {any} */ (window)
      .Chart.getChart(document.getElementById('trx-cum-canvas')).data.datasets[1].data.at(-1));
    assert.equal(average, 400);
  });

  test('recorte de intervalo não grava meses vizinhos no histórico do mês', async t => {
    const august = {
      transactions: [
        tx('aug-range', '2026-08-01', -2000, CASA, 'Imobiliária'),
        tx('aug-fora', '2026-08-20', -4000, CASA, 'Imobiliária'),
      ],
    };
    const july = {
      transactions: [
        tx('jul-fora', '2026-07-02', -10000, CASA, 'Imobiliária'),
        tx('jul-range', '2026-07-29', -1000, CASA, 'Imobiliária'),
      ],
    };
    const all = {
      '2026-08': august,
      '2026-07': july,
      '2026-06': { transactions: [tx('jun-casa', '2026-06-02', -20000, CASA, 'Imobiliária')] },
      '2026-05': { transactions: [tx('mai-casa', '2026-05-02', -30000, CASA, 'Imobiliária')] },
    };
    const { browser, page } = await openTransactionsPage(august, {
      // Dia 31: o acumulado de julho já conta o lançamento do fim do mês.
      payloads: all, currentMonth: '2026-08', fixedNow: '2026-08-31T12:00:00',
    });
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    await page.waitForFunction(() => /vs média/.test(
      document.querySelector('#trx-charts-summary')?.textContent || ''));
    await page.locator('[data-trx-group="g-casa"]').click();
    // Julho inteiro (110) + junho (200) + maio (300): média 203,33.
    await page.waitForFunction(() => {
      const w = /** @type {any} */ (window);
      return w.__historyLoads['2026-07'] === 1 && w.__historyLoads['2026-06'] === 1
        && w.__historyLoads['2026-05'] === 1;
    });
    await page.waitForFunction(() => /R\$\s203,33/.test(
      document.querySelector('#trx-charts-summary')?.textContent || ''));

    // Recorte de 29/07 a 03/08: a lista compõe julho + agosto, mas o histórico
    // de julho tem de continuar sendo SÓ julho.
    await page.evaluate(() => /** @type {any} */ (window).__trxRange.onApply({
      de: '2026-07-28', ate: '2026-08-03',
    }));
    await page.waitForFunction(() => document.querySelectorAll('#trx-list .txn-row').length === 2);
    assert.equal(await page.locator('#trx-range').isVisible(), true);

    const before = await page.evaluate(() => /** @type {any} */ (window).__transactionLoads);
    await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-08'));
    await page.waitForFunction(loads => /** @type {any} */ (window).__transactionLoads > loads, before);
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(await page.locator('#trx-charts-summary').textContent().then(
      text => /R\$\s203,33/.test(text)), true, 'média de agosto não recebe as despesas de agosto como julho');
    const average = await page.evaluate(() => /** @type {any} */ (window)
      .Chart.getChart(document.getElementById('trx-cum-canvas')).data.datasets[1].data.at(-1));
    assert.ok(Math.abs(average - 61000 / 300) < 0.01, `média do acumulado: ${average}`);
  });

  test('sem histórico: só a linha do mês e a nota', async t => {
    const only = { '2026-07': payloads()['2026-07'] };
    const { browser, page } = await openTransactionsPage(only['2026-07'], { payloads: only, fixedNow: '2026-07-20T12:00:00' });
    t.after(() => browser.close());
    await page.locator('#trx-charts-toggle').click();
    await page.waitForFunction(() => /Sem meses anteriores/.test(document.querySelector('.trx-cum-note')?.textContent || ''));
    await page.waitForFunction(() => /** @type {any} */ (window).Chart.getChart(document.getElementById('trx-cum-canvas')));
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).Chart.getChart(document.getElementById('trx-cum-canvas')).data.datasets.length), 1);
    assert.doesNotMatch(await page.locator('#trx-charts-summary').textContent(), /vs média/);
  });
});
