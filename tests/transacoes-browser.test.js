'use strict';
require('./_setup');

// Transações no navegador: resumo da fila, filtros, busca e layout móvel. Os
// demais temas ficam em
// transacoes-{revisao,revisao-aplicar,edicao}-browser.test.js.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { semNbsp } = require('./_web-harness.js');
const { mixedPayload, categoryReviewPayload, payeeReviewPayload, openReviews, openTransactionsPage } = require('./_transacoes-harness.js');

describe('TRANSAÇÕES no navegador', { concurrency: false }, () => {
test('TRANSAÇÕES não repete a faixa de regras de importação: ela vive só no sino', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    importRuleStatus: {
      proposalCounts: { new: 3, conflict: 1 },
      lastSuccessfulRun: { completedAt: '2026-07-29T15:45:00.000Z' },
    },
  });
  t.after(() => browser.close());

  await page.locator('#trx-list').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#trx-import-rules').count(), 0);
  assert.equal(await page.locator('a[href="/automacao"]').count(), 0,
    'a faixa saiu; os alertas da Automação vivem no sino');
});

test('TRANSAÇÕES não mistura patrimônio, transferência ou USD no fluxo mensal', async t => {
  const payload = mixedPayload();
  payload.transactions.push(
    { id: 'transfer-in', date: '2026-07-28', amount: 50000, description: 'Transferência de entrada', notes: '', payeeName: '', importedDescription: '', categoryName: null, accountName: 'Conta destino', currency: 'BRL', offBudget: false, transferAccount: 'Conta origem', flowKind: 'interna' },
  );
  const { browser, page } = await openTransactionsPage(payload);
  t.after(() => browser.close());

  assert.equal(await page.locator('#trx-error').isHidden(), true, await page.locator('#trx-error').innerText());
  // Manchete no cabeçalho; entradas/saídas no header da lista; a maior despesa
  // marcada na própria linha (o glassrow não existe mais).
  assert.match(semNbsp(await page.locator('.phead-val').innerText()), /\+R\$ 750,00/);
  assert.match(semNbsp(await page.locator('#f-count').innerText()), /entradas \+R\$ [\d.,]+ · saídas −R\$ 250,00/,
    'os dois números do resumo levam o nome dos filtros');
  assert.match(await page.locator('.txn-row--largest').innerText(), /Compra/);
  assert.match(await page.locator('.txn-largest').getAttribute('data-tooltip') || '', /Maior despesa do período exibido/,
    'o chip "maior despesa" precisa dizer qual é o recorte');
  assert.doesNotMatch(await page.locator('.phead-val').innerText(), /US\$/);
  // A lista nasce em "No orçamento"; este teste olha o recorte inteiro, com o
  // patrimônio fora do orçamento incluído.
  await page.locator('#f-scope').selectOption('all');
  assert.equal(await page.locator('.txn-row').count(), 6);
  assert.match(await page.locator('.txn-row', { hasText: 'Custódia' }).innerText(), /fora do orçamento/);
  assert.match(await page.locator('.txn-row', { hasText: 'Coffee' }).innerText(), /US\$/);
  assert.match(await page.locator('.txn-row', { hasText: 'Salário' }).innerText(), /\+R\$/);
  assert.equal(await page.locator('.txn-row', { hasText: 'Transferência de saída' }).locator('.txn-transfer').innerText(), 'para Conta destino');
  assert.equal(await page.locator('.txn-row', { hasText: 'Transferência de entrada' }).locator('.txn-transfer').innerText(), 'de Conta origem');

  // Categoria é texto corrido em toda página; só a TRANSFERÊNCIA veste o pill de
  // fundo — o mesmo estilo que o Dashboard sempre usou.
  const fundo = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);
  assert.equal(
    await fundo(page.locator('.txn-row', { hasText: 'Compra' }).locator('.txn-cat')),
    'rgba(0, 0, 0, 0)', 'categoria comum não pode ter fundo');
  assert.notEqual(
    await fundo(page.locator('.txn-row', { hasText: 'Transferência de saída' }).locator('.txn-transfer')),
    'rgba(0, 0, 0, 0)', 'transferência mantém o pill (mesmo estilo do Dashboard)');

  // O pill abraça o conteúdo — não estica até a largura da coluna.
  const pill = await page.locator('.txn-row', { hasText: 'Transferência de saída' }).locator('.txn-transfer')
    .evaluate(el => ({ box: Math.round(el.getBoundingClientRect().width), conteudo: Math.round(el.scrollWidth) }));
  assert.ok(pill.box <= pill.conteudo + 1,
    `o pill da transferência esticou além do conteúdo: ${JSON.stringify(pill)}`);
});

test('TRANSAÇÕES: Conta em coluna própria e fora da descrição', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    viewport: { width: 1440, height: 900 },
  });
  t.after(() => browser.close());

  const compra = page.locator('.txn-row', { hasText: 'Compra' }).first();
  const tracks = await compra.evaluate(el =>
    getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
  assert.equal(tracks, 5, 'Descrição · Favorecido · Conta · Categoria · Valor');
  assert.equal(await compra.locator('.txn-acct').getAttribute('aria-label'), 'Conta: Conta B');
  assert.equal(await compra.locator('.txn-acct-name').innerText(), 'Conta B');
  // A descrição não repete mais o nome da conta.
  assert.equal(await compra.locator('.trx-acct').count(), 0);
  assert.doesNotMatch(await compra.locator('.txn-desc').innerText(), /Conta B/);
});

test('TRANSAÇÕES busca notas, favorecido e descrição importada sem diferenciar acentos', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());

  for (const query of ['cafe', 'sao jorge', 'PADARIA']) {
    await page.locator('#f-search').fill(query);
    assert.equal(await page.locator('.txn-row').count(), 1);
    assert.match(await page.locator('.txn-row').innerText(), /Compra/);
  }
});

test('TRANSAÇÕES trata busca em branco como inativa sem alterar o texto digitado', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());

  await page.locator('#f-search').fill(' \t ');

  assert.equal(await page.locator('#f-search').inputValue(), ' \t ');
  assert.match(await page.locator('#f-count').innerText(), /^4 de 5 transações · /);
  assert.equal(await page.locator('.txn-row').count(), 4);
});

test('TRANSAÇÕES remove filtros órfãos ao trocar de mês', async t => {
  const augustPayload = {
    transactions: [
      { id: 'august', date: '2026-08-01', amount: -5000, description: 'Mercado', notes: '', payeeName: 'Feira', importedDescription: '', categoryName: 'Casa', accountName: 'Itaú', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa' },
    ],
  };
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    payloads: { '2026-07': mixedPayload(), '2026-08': augustPayload },
  });
  t.after(() => browser.close());

  await page.locator('#f-acct').selectOption({ label: 'Conta B' });
  await page.locator('#f-cat').selectOption({ label: 'Alimentação' });
  await page.evaluate(() => /** @type {any} */ (window).__trxNavigate('set', '2026-08'));
  await page.waitForFunction(() => {
    const account = document.querySelector('#f-acct');
    const category = document.querySelector('#f-cat');
    return account instanceof HTMLSelectElement && account.value === ''
      && category instanceof HTMLSelectElement && category.value === ''
      && document.querySelector('#trx-list')?.textContent?.includes('Mercado');
  });

  assert.equal(await page.locator('#f-acct').inputValue(), '');
  assert.equal(await page.locator('#f-cat').inputValue(), '');
  assert.equal(await page.locator('#f-acct option', { hasText: 'Conta B' }).count(), 0);
  assert.equal(await page.locator('#f-cat option', { hasText: 'Alimentação' }).count(), 0);
  assert.equal(await page.locator('.txn-row').count(), 1);
});

test('TRANSAÇÕES diferencia mês vazio de filtro sem resultados', async t => {
  const { browser, page } = await openTransactionsPage({
    transactions: [],
  });
  t.after(() => browser.close());

  assert.match(await page.locator('#trx-list').innerText(), /Sem transações neste mês/);
  // Sem o glass card "Maior despesa": em mês vazio simplesmente não há linha
  // marcada, e o vazio é dito pelo empty state da lista — não por um card com
  // travessão, que ocupava espaço para informar ausência.
  assert.equal(await page.locator('.txn-row--largest').count(), 0);
  assert.match(await page.locator('#f-count').innerText(), /^0 (de 0 )?transações$/, 'mês vazio não tem o que totalizar');
});

test('TRANSAÇÕES explica totais contextuais nos filtros', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());

  await page.locator('#f-search').fill('inexistente');
  assert.match(await page.locator('#trx-list').innerText(), /Nenhuma transação corresponde aos filtros/);
  assert.match(await page.locator('#f-count').innerText(), /^0 de \d+ transações$/, 'lista vazia não diz "sem total"');

  await page.locator('#f-search').fill('');
  await page.locator('.chip-tog[data-kind="xfer"]').click();
  assert.match(await page.locator('#f-count').innerText(), /· sem total$/);
  const listNoTotal = semNbsp(await page.locator('#f-count [data-tooltip]').getAttribute('data-tooltip') || '');
  const [listComposition, listResult, listNotes] = listNoTotal.split('\n\n');
  assert.match(listComposition, /^Lançamentos: 1$/);
  assert.equal(listResult, 'Total: indisponível');
  assert.match(listNotes, /1 transferência fica fora do total: não é receita nem despesa\./);
  assert.match(await page.locator('#f-count [data-tooltip]').getAttribute('data-tooltip') || '', /transferência/);
  assert.doesNotMatch(await page.locator('#f-count').innerText(), /R\$/);

  await page.locator('.chip-tog[data-kind="out"]').click();
  assert.match(semNbsp(await page.locator('#f-count').innerText()), /resultado no orçamento −R\$ 250,00/);
});

test('TRANSAÇÕES filtra por escopo on/off do orçamento', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());

  // Nasce em "No orçamento".
  assert.equal(await page.locator('#f-scope').inputValue(), 'on');
  assert.equal(await page.locator('.txn-row').count(), 4);
  assert.match(await page.locator('#f-count').innerText(), /^4 de 5 transações · /);
  assert.equal(await page.locator('.txn-row', { hasText: 'Custódia' }).count(), 0);

  await page.locator('#f-scope').selectOption('off');
  assert.equal(await page.locator('.txn-row').count(), 1);
  assert.match(await page.locator('#f-count').innerText(), /^1 de 5 transações · /);
  assert.match(await page.locator('.txn-row').innerText(), /Custódia/);
  assert.match(await page.locator('#f-count').innerText(), /· sem total$/);
  // Cabeçalho do dia sem total comparável: travessão com a explicação no
  // tooltip — o "sem total BRL comparável" era jargão e quebrava no telefone.
  const dayTotal = page.locator('.trx-day-total').first();
  assert.equal(await dayTotal.innerText(), '—');
  assert.match(await dayTotal.locator('[data-tooltip]').getAttribute('data-tooltip') || '', /fora do orçamento/);

  await page.locator('#f-scope').selectOption('all');
  assert.equal(await page.locator('.txn-row').count(), 5);
  assert.match(await page.locator('#f-count').innerText(), /^5 transações · /);
});

test('TRANSAÇÕES abre com escopo "No orçamento" por padrão', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());

  assert.equal(await page.locator('#f-scope').inputValue(), 'on');
  assert.equal(await page.locator('.txn-row').count(), 4);
  assert.equal(await page.locator('.txn-row', { hasText: 'Custódia' }).count(), 0);
  assert.match(await page.locator('#f-count').innerText(), /^4 de 5 transações · /);
});

test('TRANSAÇÕES troca "sem categoria" pela bandeira do país em conta USD', async t => {
  const payload = mixedPayload();
  payload.transactions.push(
    { id: 'usd-uncat', date: '2026-07-25', amount: -3500, description: 'Corrida', notes: '', payeeName: '', importedDescription: '', categoryName: null, accountName: 'Conta em Dólar (USD)', currency: 'USD', offBudget: false, transferAccount: null, flowKind: 'fora' },
    { id: 'brl-uncat', date: '2026-07-25', amount: -1200, description: 'Feira', notes: '', payeeName: '', importedDescription: '', categoryName: null, accountName: 'Conta B', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa' },
  );
  const { browser, page } = await openTransactionsPage(payload);
  t.after(() => browser.close());

  const usdRow = page.locator('.txn-row', { hasText: 'Corrida' });
  assert.equal(await usdRow.locator('.txn-cat').innerText(), '🇺🇸');
  assert.doesNotMatch(await usdRow.innerText(), /sem categoria/);
  assert.equal(await usdRow.locator('.trx-scope').count(), 0,
    'a linha com bandeira não repete o texto USD');

  const brlRow = page.locator('.txn-row', { hasText: 'Feira' });
  assert.equal(await brlRow.locator('.txn-cat').innerText(), 'sem categoria');
  assert.equal(await brlRow.locator('.trx-scope').count(), 0);

  const coffee = page.locator('.txn-row', { hasText: 'Coffee' });
  assert.match(await coffee.locator('.trx-scope').innerText(), /USD/);
});

test('TRANSAÇÕES não repete "lançamento futuro": o dia já diz "futuro"', async t => {
  const pad = n => String(n).padStart(2, '0');
  const future = new Date();
  future.setDate(future.getDate() + 5);
  const iso = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}`;
  const month = iso.slice(0, 7);
  const payload = {
    transactions: [
      { id: 'future', date: iso, amount: -1000, description: 'Assinatura futura', notes: '', payeeName: '', importedDescription: '', categoryName: 'Assinaturas', accountName: 'Conta B', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa' },
    ],
  };
  const { browser, page } = await openTransactionsPage(payload, {
    currentMonth: month,
    payloads: { [month]: payload },
  });
  t.after(() => browser.close());

  assert.match(await page.locator('.trx-day-lbl').innerText(), /· futuro/i);
  assert.equal(await page.locator('.trx-scope--future').count(), 0);
  assert.equal(await page.locator('.txn-row', { hasText: 'lançamento futuro' }).count(), 0);
});

test('TRANSAÇÕES qualifica total diário quando há fluxo elegível e itens excluídos', async t => {
  const payload = mixedPayload();
  payload.transactions.push({
    id: 'usd-same-day',
    date: '2026-07-29',
    amount: -1000,
    description: 'Compra em dólar',
    notes: '',
    payeeName: 'Loja',
    importedDescription: '',
    categoryName: 'Compras',
    accountName: 'Conta em Dólar (USD)',
    currency: 'USD',
    offBudget: false,
    flowKind: 'fora',
    transferAccount: null,
  });
  const { browser, page } = await openTransactionsPage(payload);
  t.after(() => browser.close());

  const day = page.locator('.trx-day', { hasText: '29/07' });
  assert.equal(semNbsp(await day.locator('.trx-day-total').innerText()), 'resultado no orçamento +R$ 750,00');
});

test('TRANSAÇÕES expõe lista, itens, dias, busca, contador e tooltips acessíveis', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());

  // O resultado do mês é o mesmo número para qualquer filtro: o tooltip diz de
  // onde ele vem e o que fica fora, em blocos separados.
  const headerTip = semNbsp(await page.locator('.phead [data-tooltip]').first().getAttribute('data-tooltip') || '');
  const [composition, notes] = headerTip.split('\n\n');
  assert.equal(composition, 'Receita: +R$ 1.000,00\nDespesa: −R$ 250,00');
  assert.doesNotMatch(headerTip, /Período:|Resultado do mês:/);
  assert.match(notes, /Transferências, contas fora do orçamento e lançamentos em outra moeda ficam fora do total\./);

  assert.equal(await page.getByRole('region', { name: 'Transações do mês' }).count(), 1);
  const extrato = page.getByRole('region', { name: 'Transações do mês' });
  assert.equal(await extrato.getByRole('list').count(), 3, 'uma lista por dia, sob o cabeçalho dele');
  assert.equal(await page.getByRole('listitem').count(), 4);
  assert.equal(await page.getByRole('heading', { level: 2 }).count(), 3);
  assert.equal(await page.getByLabel('Buscar por descrição, favorecido ou categoria').getAttribute('type'), 'search');
  assert.equal(await page.locator('#f-count').getAttribute('aria-live'), 'polite');

  const tooltipTargets = page.locator('.phead [data-tooltip]');
  assert.ok(await tooltipTargets.count() > 0);
  assert.deepEqual(await tooltipTargets.evaluateAll(elements =>
    elements.map(element => element.getAttribute('tabindex'))), Array(await tooltipTargets.count()).fill('0'));

  // O resumo da lista muda com os filtros; o tooltip do recorte diz isso e
  // repete o perímetro, para não ser confundido com o total do mês.
  const listTip = semNbsp(await page.locator('#f-count [data-tooltip]').first().getAttribute('data-tooltip') || '');
  assert.match(listTip, /Recorte: os lançamentos da lista/);
  assert.match(listTip, /Entradas no recorte: \+R\$/);
  assert.match(listTip, /Saídas no recorte: −R\$/);
  assert.match(listTip, /estorno de despesa entra nas entradas e reversão de receita, nas saídas/);
  assert.doesNotMatch(listTip, /Receita no recorte|Despesa no recorte/);
  assert.match(listTip, /Transferências, contas fora do orçamento e lançamentos em outra moeda ficam fora do total\./);
  assert.match(listTip, /este número muda com os filtros e a busca/);
  assert.equal(await page.locator('#f-count [data-tooltip]').first().getAttribute('tabindex'), '0');
});

test('TRANSAÇÕES resume entradas e saídas por sinal com estornos, legível em 390 e 1440', async () => {
  // Estorno de despesa (+) e reversão de receita (−) entram nos totais por
  // sinal. O resumo cheio precisa dizer Entradas/Saídas, explicar o critério e
  // continuar sem rolagem horizontal nas duas larguras.
  for (const width of [390, 1440]) {
    const payload = mixedPayload();
    payload.transactions.push(
      { id: 'refund', date: '2026-07-25', amount: 5000, description: 'Estorno de despesa', notes: '', payeeName: 'Padaria', importedDescription: '', categoryName: 'Alimentação', accountName: 'Conta B', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'despesa' },
      { id: 'reversal', date: '2026-07-24', amount: -3000, description: 'Reversão de receita', notes: '', payeeName: 'Empresa', importedDescription: '', categoryName: 'Receita', accountName: 'Conta Corrente A', currency: 'BRL', offBudget: false, transferAccount: null, flowKind: 'receita' },
    );
    const { browser, page } = await openTransactionsPage(payload, {
      viewport: { width, height: 900 },
    });
    try {
      await page.locator('#trx-list').waitFor({ state: 'visible' });
      const summary = semNbsp(await page.locator('#f-count').innerText());
      assert.match(summary, /entradas \+R\$ 1\.050,00 · saídas −R\$ 280,00/, width + 'px: ' + summary);

      const target = page.locator('#f-count [data-tooltip]').first();
      const tip = semNbsp(await target.getAttribute('data-tooltip') || '');
      assert.match(tip, /Entradas no recorte: \+R\$ 1\.050,00/);
      assert.match(tip, /Saídas no recorte: −R\$ 280,00/);
      assert.match(tip, /somam pelo sinal do valor: estorno de despesa entra nas entradas e reversão de receita, nas saídas/);
      assert.doesNotMatch(tip, /Receita no recorte|Despesa no recorte/);

      const dimensions = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(dimensions.scrollWidth <= dimensions.clientWidth, width + 'px: ' + JSON.stringify(dimensions));
      const box = await target.boundingBox();
      assert.ok(box && box.height >= 16 && box.width > 0,
        width + 'px: alvo do tooltip esmagado: ' + JSON.stringify(box));
      assert.equal(await target.getAttribute('tabindex'), '0');
    } finally {
      await browser.close();
    }
  }
});

test('TRANSAÇÕES mantém busca, chips e selects com a mesma altura', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());

  const heights = await page.evaluate(() => [...document.querySelectorAll(
    '#trx-filters .trx-search, #trx-filters .trx-select, #trx-filters .chip-tog')]
    .map(el => Math.round(el.getBoundingClientRect().height)));

  assert.deepEqual([...new Set(heights)], [40], `alturas: ${heights.join(', ')}`);
});

test('TRANSAÇÕES: os três selects dividem a mesma linha e a contagem sai em corpo legível', async () => {
  for (const width of [1440, 600, 481]) {
    const { browser, page } = await openTransactionsPage(mixedPayload(), {
      viewport: { width, height: 900 },
    });
    try {
      await page.locator('#trx-content').waitFor({ state: 'visible' });
      const layout = await page.evaluate(() => {
        const rect = id => {
          const r = document.getElementById(id).getBoundingClientRect();
          return { y: Math.round(r.y), h: Math.round(r.height) };
        };
        return {
          acct: rect('f-acct'), cat: rect('f-cat'), scope: rect('f-scope'),
          countFont: parseFloat(getComputedStyle(document.getElementById('f-count')).fontSize),
        };
      });
      assert.equal(layout.acct.y, layout.cat.y, `${width}px: conta e categoria em linhas diferentes`);
      assert.equal(layout.cat.y, layout.scope.y, `${width}px: "No orçamento" ficou sozinho numa linha`);
      assert.ok(layout.countFont >= 13, `${width}px: resumo em ${layout.countFont}px`);
    } finally {
      await browser.close();
    }
  }
});

test('TRANSAÇÕES no telefone: filtros abertos alinham todos os controles e o resumo dos gastos não trunca', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    viewport: { width: 390, height: 844 },
  });
  t.after(() => browser.close());
  await page.locator('#trx-content').waitFor({ state: 'visible' });
  await page.locator('#f-toggle').click();
  await page.waitForFunction(() => (document.getElementById('trx-charts-summary')?.textContent || '').trim());

  const layout = await page.evaluate(() => {
    const box = el => {
      const r = el.getBoundingClientRect();
      return { y: Math.round(r.y), h: Math.round(r.height), w: Math.round(r.width) };
    };
    const controls = [...document.querySelectorAll(
      '#trx-filters .trx-search, #trx-filters .trx-ftoggle, #trx-filters .trx-select, #trx-filters .chip-tog')];
    const summary = document.getElementById('trx-charts-summary');
    return {
      heights: controls.map(el => box(el).h),
      selects: ['f-acct', 'f-cat', 'f-scope'].map(id => box(document.getElementById(id))),
      countFont: parseFloat(getComputedStyle(document.getElementById('f-count')).fontSize),
      summary: {
        whiteSpace: getComputedStyle(summary).whiteSpace,
        scroll: summary.scrollWidth,
        client: summary.clientWidth,
        height: Math.round(summary.getBoundingClientRect().height),
      },
    };
  });

  assert.deepEqual([...new Set(layout.heights)], [40], `alturas: ${layout.heights.join(', ')}`);
  assert.equal(layout.selects[0].y, layout.selects[1].y, 'conta e categoria em linhas diferentes');
  assert.equal(layout.selects[1].y, layout.selects[2].y, '"No orçamento" ficou sozinho');
  assert.ok(layout.countFont >= 13, `resumo em ${layout.countFont}px`);
  assert.equal(layout.summary.whiteSpace, 'normal', 'o resumo dos gastos continua com nowrap');
  assert.ok(layout.summary.scroll <= layout.summary.client + 1,
    `resumo cortado: ${layout.summary.scroll}px de texto em ${layout.summary.client}px`);
  assert.ok(layout.summary.height > 20, 'o resumo precisa ocupar mais de uma linha no telefone');
});

test('TRANSAÇÕES: nome longo da linha quebra em no máximo duas linhas, com o texto inteiro no tooltip', async () => {
  const longName = 'Compra parcelada de equipamento para o escritório com garantia estendida e frete';
  for (const width of [390, 844]) {
    const payload = mixedPayload();
    payload.transactions.find(txn => txn.id === 'expense').payeeName = longName;
    const { browser, page } = await openTransactionsPage(payload, {
      viewport: { width, height: 844 },
      contextOptions: { hasTouch: true, isMobile: true },
    });
    try {
      await page.locator('#trx-content').waitFor({ state: 'visible' });
      const row = page.locator('.txn-row', { hasText: longName.slice(0, 20) }).first();
      const info = await row.locator('.txn-desc-text').evaluate(el => {
        const style = getComputedStyle(el);
        return {
          lines: Math.round(el.getBoundingClientRect().height / parseFloat(style.lineHeight)),
          clamp: style.webkitLineClamp,
        };
      });
      assert.equal(info.clamp, '2', `${width}px: clamp de duas linhas ausente`);
      assert.ok(info.lines <= 2, `${width}px: nome ocupou ${info.lines} linhas`);
      const tip = row.locator('[data-txn-sheet]');
      assert.equal(await tip.getAttribute('data-tooltip'), longName,
        `${width}px: o toque não tem o texto inteiro`);
    } finally {
      await browser.close();
    }
  }
});

test('TRANSAÇÕES: Tab alcança a linha inteira e ela carrega o texto completo do tooltip', async t => {
  const longName = 'Compra parcelada de equipamento para o escritório com garantia estendida e frete';
  const payload = mixedPayload();
  const expense = payload.transactions.find(txn => txn.id === 'expense');
  expense.payeeName = longName;
  expense.editable = false;
  const { browser, page } = await openTransactionsPage(payload, {
    viewport: { width: 390, height: 844 },
  });
  t.after(() => browser.close());
  await page.locator('#trx-content').waitFor({ state: 'visible' });

  const target = page.locator('.txn-row', { hasText: longName.slice(0, 20) })
    .locator('[data-txn-sheet]');
  assert.equal(await target.getAttribute('tabindex'), '0', 'a linha é uma parada de foco');

  let reached = false;
  for (let presses = 0; presses < 80 && !reached; presses++) {
    await page.keyboard.press('Tab');
    reached = await target.evaluate(el => el === document.activeElement);
  }
  assert.ok(reached, 'Tab não chegou à linha');
  assert.equal(await target.getAttribute('data-tooltip'), longName,
    'o alvo focado precisa carregar o texto inteiro que o tooltip mostra');
});

test('TRANSAÇÕES rotula o total de todo dia com mais de um lançamento elegível', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload());
  t.after(() => browser.close());
  await page.locator('#trx-list').waitFor({ state: 'visible' });

  const day = page.locator('.trx-day', { hasText: '29/07' });
  assert.match(await day.locator('.trx-day-total').innerText(), /^resultado no orçamento /,
    'dia com dois lançamentos elegíveis voltou a mostrar o valor sem rótulo');
});

test('TRANSAÇÕES não cria rolagem horizontal no viewport móvel', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    viewport: { width: 390, height: 844 },
  });
  t.after(() => browser.close());

  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(dimensions.scrollWidth <= dimensions.clientWidth, JSON.stringify(dimensions));
});

test('TRANSAÇÕES no telefone: cada linha mostra favorecido em cima e categoria · conta embaixo', async t => {
  const payload = mixedPayload();
  payload.transactions.push({
    id: 'emoji-cat', date: '2026-07-27', amount: -3000, description: 'Uber',
    notes: '', payeeName: '', importedDescription: '',
    categoryName: '🚕 Transporte', accountName: 'Itaú', currency: 'BRL',
    offBudget: false, transferAccount: null, flowKind: 'despesa',
  });
  const { browser, page } = await openTransactionsPage(payload, {
    viewport: { width: 390, height: 844 },
  });
  t.after(() => browser.close());

  const linhas = page.locator('.txn-row');
  assert.ok(await linhas.count() >= 5, 'espera as linhas do mês');
  const medidas = await page.evaluate(() => [...document.querySelectorAll('.txn-row')].map(row => {
    const box = row.querySelector('[data-txn-sheet]').getBoundingClientRect();
    const top = row.querySelector('.txn-tap-top').getBoundingClientRect();
    const sub = row.querySelector('.txn-tap-sub').getBoundingClientRect();
    return {
      height: Math.round(box.height),
      twoLines: sub.top >= top.bottom - 1,
      cat: row.querySelector('.txn-tap-cat').textContent,
      acct: row.querySelector('.txn-tap-acct').textContent,
      subLeft: Math.round(sub.left),
      valueRight: Math.round(row.querySelector('.txn-val').getBoundingClientRect().right),
      subFont: parseFloat(getComputedStyle(row.querySelector('.txn-tap-sub')).fontSize),
    };
  }));
  assert.ok(medidas.every(linha => linha.height >= 56), `alturas: ${medidas.map(l => l.height).join(', ')}`);
  assert.ok(medidas.every(linha => linha.twoLines), 'favorecido e metadados em linhas distintas');
  assert.ok(medidas.every(linha => linha.subFont === 12), `metadados em ${medidas[0].subFont}px`);
  assert.deepEqual([...new Set(medidas.map(linha => linha.subLeft))], [medidas[0].subLeft],
    'categoria e conta começam na mesma coluna em todas as linhas');
  assert.deepEqual([...new Set(medidas.map(linha => linha.valueRight))], [medidas[0].valueRight],
    'coluna de valor desalinhada');

  const cats = Object.fromEntries(medidas.map(linha => [linha.cat, linha.acct]));
  assert.equal(cats['🚕 Transporte'], 'Itaú', 'categoria com emoji por extenso');
  assert.equal(cats['Alimentação'], 'Conta B', 'categoria sem emoji por extenso');
  assert.equal(cats['para Conta destino'], 'Conta B', 'sentido da transferência');
});

test('linha fora do orçamento no telefone estreito abre o resumo sem overflow', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    viewport: { width: 362, height: 844 },
  });
  t.after(() => browser.close());

  // No telefone o escopo mora no painel recolhido de filtros.
  await page.locator('#f-toggle').click();
  await page.evaluate(() => {
    const scope = /** @type {HTMLSelectElement} */ (document.getElementById('f-scope'));
    scope.value = 'all';
    scope.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.txn-row')]
    .some(row => row.textContent.includes('Investimentos')));
  await page.locator('.txn-row', { hasText: 'Investimentos' }).locator('[data-txn-sheet]').click();
  await page.waitForFunction(() => {
    const dialog = document.querySelector('dialog.txn-sheet[open]');
    return !!dialog && getComputedStyle(dialog).transform === 'none';
  });
  assert.equal(await page.locator('dialog.txn-sheet [data-sheet-reason="offbudget"]').count(), 1);
  const dimensions = await page.evaluate(() => {
    const sheet = document.querySelector('dialog.txn-sheet[open]').getBoundingClientRect();
    const facts = document.querySelector('.txn-sheet-facts').getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      sheetLeft: sheet.left,
      sheetRight: sheet.right,
      factsLeft: facts.left,
      factsRight: facts.right,
      viewport: document.documentElement.clientWidth,
    };
  });
  assert.ok(dimensions.scrollWidth <= dimensions.clientWidth, JSON.stringify(dimensions));
  assert.ok(dimensions.sheetLeft >= 0 && dimensions.sheetRight <= dimensions.viewport, JSON.stringify(dimensions));
  assert.ok(dimensions.factsLeft >= dimensions.sheetLeft && dimensions.factsRight <= dimensions.sheetRight,
    JSON.stringify(dimensions));
});

test('revisão com sugestão longa não cria overflow móvel', async t => {
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    viewport: { width: 390, height: 844 },
    payeeReview: payeeReviewPayload([
      {
        id: 'p1',
        confidence: 'média',
        payeeName: 'Favorecido com um nome extremamente longo que precisa quebrar em várias linhas no cartão',
      },
    ]),
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-payee .uncat-row').length === 1);
  await openReviews(page, '#trx-payee');
  const dimensions = await page.evaluate(() => {
    const pick = document.querySelector('#trx-payee .uncat-pick').getBoundingClientRect();
    const card = document.querySelector('#trx-revisar').getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      pickLeft: pick.left,
      pickRight: pick.right,
      cardLeft: card.left,
      cardRight: card.right,
    };
  });
  assert.ok(dimensions.scrollWidth <= dimensions.clientWidth, JSON.stringify(dimensions));
  assert.ok(dimensions.pickLeft >= dimensions.cardLeft && dimensions.pickRight <= dimensions.cardRight,
    JSON.stringify(dimensions));
});

test('valores da revisão permanecem em uma linha no viewport móvel', async t => {
  const categoryReview = categoryReviewPayload();
  categoryReview.transactions[0].description = 'PIX QR PADARIA SAO JORGE';
  categoryReview.transactions[0].amount = -8730;
  const { browser, page } = await openTransactionsPage(mixedPayload(), {
    viewport: { width: 390, height: 844 },
    categoryReview,
  });
  t.after(() => browser.close());
  await page.waitForFunction(() => document.querySelectorAll('#trx-uncat .uncat-val').length === 2);
  await openReviews(page, '#trx-uncat');

  const lineCount = await page.locator('#trx-uncat .uncat-val').first().evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects().length;
  });

  assert.equal(lineCount, 1);
});

});
