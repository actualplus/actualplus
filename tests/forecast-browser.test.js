'use strict';
require('./_setup');

/**
 * O toggle what-if da Projeção no DOM de verdade.
 *
 * tests/forecast-whatif.test.js cobre a aritmética do cenário; estes arquivos
 * cobrem a outra metade, que é onde o bug esteve: os renderers serem CHAMADOS. Seis
 * blocos (banda de incerteza, projeção de patrimônio, linha de referência da
 * grade, divergências, avulsos e a tabela de 60 dias) ficavam de fora de
 * `_renderScenarioParts` e seguiam mostrando a projeção cheia ao lado de
 * números que já respeitavam o toggle — um cenário e meio na mesma tela.
 *
 * Payload montado com `shapeForecastForWeb` sobre o fixture real, para o teste
 * exercitar o formato que o servidor publica, não um objeto inventado aqui.
 *
 * Este arquivo: base, Reserva, pilares e gráficos. Os demais temas ficam em
 * forecast-{cenario,grade,colunas}-browser.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { renderForecast, snapshot, toggle, openCategory } = require('./_forecast-harness.js');

test('fixture pública reconcilia posição, liquidez e fluxo diário', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const port = /** @type {any} */ (server.address()).port;
  const response = await fetch(`http://127.0.0.1:${port}/api/forecast`);
  assert.equal(response.status, 200);
  const data = await response.json();

  const caixa = fixtures.onBudgetBalances.reduce((sum, account) => sum + account.balance, 0);
  const dividas = [
    ...fixtures.morning.creditCardBalances,
    ...fixtures.morning.loanBalances,
  ].reduce((sum, account) => sum + account.balance, 0);

  assert.equal(data.kpis.saldoHoje, caixa + dividas,
    'posição viva inclui caixa, cartão e empréstimo');
  assert.equal(data.liquidez.caixa, caixa, 'caixa não incorpora cartão ou empréstimo');
  assert.equal(Object.hasOwn(data.liquidez, 'saldoTotal'), false,
    'payload público não expõe o saldoTotal interno');
  assert.equal(Object.hasOwn(fixtures.forecast, 'saldoBase'), true,
    'a âncora mensal precisa ser explícita na fixture');
  assert.equal(data.kpis.saldoBase, -1500000, 'fechamento sintético do mês anterior');
  assert.notEqual(data.kpis.saldoBase, data.kpis.saldoHoje,
    'âncora mensal não é a posição viva');
  assert.notEqual(data.kpis.saldoBase, data.liquidez.caixa,
    'âncora mensal não é o caixa');

  let cumulative = data.kpis.saldoHoje;
  for (const event of data.projecao) {
    cumulative += event.amount;
    assert.equal(event.cumulative, cumulative,
      `${event.id}: cumulativo diário não reconcilia com saldoHoje + eventos`);
  }
});

// O saldo da Reserva mora no tooltip de cada célula da linha Reserva (a linha
// "Reserva acumulada" saiu da grade).
const saldosReserva = async page => (await page.locator('.grade-pillar--res > .grade-td')
  .evaluateAll(cells => cells.map(cell => cell.getAttribute('data-tooltip'))))
  .filter(t => t && t.includes('saldo no fechamento: '))
  .map(t => semNbsp(t).split('\n').find(line => line.includes('saldo no fechamento: '))
    .split('saldo no fechamento: ')[1]);

test('PROJEÇÃO: saldo da Reserva parte do saldo atual e reage ao cenário', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { realCss: true });

  assert.deepEqual(await saldosReserva(page), [
    'R$ 22.000,00', 'R$ 22.600,00', 'R$ 23.200,00',
    'R$ 23.800,00', 'R$ 24.400,00', 'R$ 25.000,00',
  ]);

  await openCategory(page, 'res', null, 'economias');
  await toggle(page, 'economias');
  assert.deepEqual(await saldosReserva(page), [
    'R$ 22.000,00', 'R$ 22.000,00', 'R$ 22.000,00',
    'R$ 22.000,00', 'R$ 22.000,00', 'R$ 22.000,00',
  ]);
});

test('PROJEÇÃO: saldo da Reserva no tooltip preserva saldo negativo', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { reservaHoje: -2200000 });

  assert.equal((await saldosReserva(page))[0], '−R$ 22.000,00');
});

test('PROJEÇÃO: grade separa despesas de aportes sem repetir o contexto familiar', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } });
  await renderForecast(page, { realCss: true });

  assert.match(await page.locator('#fc-grade').innerText(),
    /Seu plano em quatro pilares\. Clique em uma categoria para simular sua retirada\./);
  assert.doesNotMatch(await page.locator('#fc-grade').innerText(), /familiar/i);
  assert.equal(await page.locator('.grade-row--hdr .grade-lbl').textContent(),
    'Categoria / indicador · R$', 'a unidade das células vai no cabeçalho (T9)');

  assert.deepEqual(await page.locator(
    '.grade-row--section .grade-lbl, .grade-row.buck > .grade-lbl',
  ).allTextContents(), [
    'Despesas do dia a dia',
    'Fixos',
    'Gasto livre',
    'Outros',
  ]);
  assert.deepEqual(await page.locator('.grade-grp[data-grp="aportes"] .grade-pillar > .grade-lbl')
    .allTextContents(), ['Reserva', 'Investimentos'], 'os pilares de aporte moram no grupo');

  // O fecho não repete conta de linha vizinha: Total destinado (despesas +
  // aportes) e a referência da outra base saíram; o saldo da Reserva foi para o
  // tooltip da linha Reserva.
  const labels = await page.locator('.grade-row--bold > .grade-lbl').allTextContents();
  assert.deepEqual(labels, [
    'Receita',
    'Total de despesas',
    'Aportes líquidos',
    'Não alocado',
    'Caixa no fechamento',
  ]);
  assert.deepEqual(await page.locator('.grade-row--total > .grade-lbl').allTextContents(),
    ['Não alocado'], 'o destaque do fecho é o Não alocado');
  assert.doesNotMatch(await page.locator('#fc-grade').innerText(),
    /Total destinado|Aportes e resgates|Não alocado (orçado|projetado)|Reserva acumulada/);

  const firstTooltip = label => page.locator('.grade-row--bold', { hasText: label })
    .locator('.grade-td').first().getAttribute('data-tooltip');
  assert.equal(semNbsp(await firstTooltip('Total de despesas')), 'R$ 3.505,00');
  assert.equal(semNbsp(await firstTooltip('Aportes líquidos')), '+R$ 1.900,00');
  const naoAlocadoTip = semNbsp(await firstTooltip('Não alocado'));
  assert.match(naoAlocadoTip, /\+R\$ 6\.445,00/);
  assert.match(naoAlocadoTip, /orçado: \+R\$ 6\.695,00/);

  assert.equal(semNbsp(await page.locator('.grade-alloc').innerText()).replace(/\s+/g, ' '),
    'Fixos 27% Gasto livre 2% Reserva 5% Investimentos 11% Outros 2% Não alocado 52%');
  assert.equal(await page.locator('.grade-alloc').getAttribute('aria-label'),
    'Parte da receita no período');
  assert.equal(await page.locator('.grade-alloc-item').first().getAttribute('data-tooltip'),
    '27% da receita no período');
  assert.doesNotMatch(await page.locator('#fc-grade').innerHTML(), /familiar/i);
});

test('PROJEÇÃO: Envelope separa projeção de capacidade e mantém funding no what-if', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1024 } });
  await renderForecast(page, { realCss: true, envelope: true });

  assert.equal(await page.locator('#fc-base').isHidden(), true);
  assert.equal(await page.locator('#fc-mode-badge').textContent(), 'Envelope');
  assert.match(await page.locator('#fc-grade').innerText(), /Envelope mês a mês/i);
  assert.deepEqual(await page.locator('.grade-row--bold > .grade-lbl').allTextContents(), [
    'Receita', 'Total de despesas', 'Aportes líquidos', 'Projetado', 'Capacidade', 'A orçar', 'Gap de cobertura',
    'Não alocado', 'Caixa no fechamento',
  ]);
  // Projetado fica no Envelope: o Gap de cobertura é Projetado − Capacidade.
  assert.doesNotMatch(await page.locator('#fc-grade').innerText(), /Reserva acumulada/);
  assert.doesNotMatch(
    await page.locator('.grade-row--total .grade-td').first().getAttribute('data-tooltip'),
    / · /, 'Envelope não anuncia orçado de Tracking no Não alocado');
  assert.match(
    semNbsp(await page.locator('.grade-row--funded .grade-td').first().getAttribute('data-tooltip')),
    /mês: Jul[\s\S]*capacidade do mês: R\$ 3\.000,00/,
  );
  assert.match(await page.locator('.grade-row--funded .grade-td').nth(1).getAttribute('data-tooltip'),
    /definida mês a mês/);
  assert.match(await page.locator('#fc-diverg').innerText(), /Projetado.*Capacidade.*Gap/is);
  assert.match(await page.locator('#fc-diverg').innerText(), /Aluguel/);

  const fundedBefore = await page.locator('.grade-row--funded .grade-td').allTextContents();
  const gapBefore = await page.locator('.grade-row--funding-gap .grade-td').allTextContents();
  const category = await openCategory(page, 'fixos', 'Moradia', 'aluguel');
  await category.click();
  assert.deepEqual(await page.locator('.grade-row--funded .grade-td').allTextContents(), fundedBefore,
    'desligar uma categoria não altera a capacidade salva do Envelope');
  assert.notDeepEqual(await page.locator('.grade-row--funding-gap .grade-td').allTextContents(), gapBefore,
    'what-if altera a projeção, portanto altera o gap calculado');
});

test('PROJEÇÃO: Receita abre fontes e acompanha a base sem inventar cobertura', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { realCss: true, partialBudget: true });

  const group = page.locator('.grade-income');
  const toggle = group.locator('.grade-row--income .grade-lbl--toggle');
  const sources = group.locator('.fc-income-source');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await sources.first().isHidden(), true, 'detalhe inicia recolhido');

  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  // Em ordem alfabética, como toda a grade.
  assert.deepEqual(await sources.locator('.grade-lbl').allTextContents(), [
    'Renda extra', 'Salário',
  ]);
  assert.equal(await sources.locator('.grade-lbl').first().evaluate(el => el.tagName), 'DIV',
    'fonte de receita é explicação, não toggle do cenário');
  const salario = sources.filter({ has: page.locator('.grade-lbl', { hasText: 'Salário' }) });
  assert.deepEqual((await salario.locator('.grade-td').evaluateAll(cells =>
    cells.map(cell => cell.getAttribute('data-tooltip')))).map(semNbsp), [
    'R$ 10.500,00', 'R$ 10.500,00', 'R$ 10.500,00',
    'R$ 10.500,00', 'R$ 10.500,00', 'R$ 10.500,00',
    'soma de 6 meses: R$ 63.000,00', 'média de 6 meses: R$ 10.500,00',
  ]);

  await page.locator('#fc-base [data-base="orc"]').click();
  const rerendered = page.locator('.grade-income');
  assert.equal(await rerendered.locator('.grade-lbl--toggle').getAttribute('aria-expanded'), 'true',
    'trocar a base preserva Receita aberta');
  assert.deepEqual((await rerendered.locator('.fc-income-source')
    .filter({ has: page.locator('.grade-lbl', { hasText: 'Salário' }) })
    .locator('.grade-td').evaluateAll(cells => cells.map(cell => ({
      text: cell.textContent.trim(),
      tooltip: cell.getAttribute('data-tooltip'),
    })))).map(cell => ({
      ...cell,
      tooltip: cell.tooltip == null ? null : semNbsp(cell.tooltip),
    })), [
    { text: '10.800', tooltip: 'R$ 10.800,00' },
    { text: '10.800', tooltip: 'R$ 10.800,00' },
    { text: '—', tooltip: null },
    { text: '—', tooltip: null },
    { text: '—', tooltip: null },
    { text: '—', tooltip: null },
    { text: '21.600', tooltip: 'soma de 2 meses: R$ 21.600,00' },
    { text: '10.800', tooltip: 'média de 2 meses: R$ 10.800,00' },
  ]);
});

test('PROJEÇÃO: identidade dos pilares usa marca categórica e texto acessível', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { realCss: true });

  for (const bucket of ['fixos', 'guilt', 'inv', 'res']) {
    const aporte = bucket === 'inv' || bucket === 'res';
    const styles = await page.locator(aporte
      ? `.grade-subgrp[data-grp="${bucket}"] > .grade-row.grade-pillar`
      : `.grade-grp[data-grp="${bucket}"] > .grade-row.buck`,
    ).evaluate((row, key) => {
      const root = getComputedStyle(document.documentElement);
      const label = /** @type {HTMLElement} */ (row.querySelector('.grade-lbl'));
      const value = /** @type {HTMLElement} */ (row.querySelector('.grade-td'));
      const resolveColor = valueToResolve => {
        const probe = document.createElement('span');
        probe.style.color = valueToResolve;
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const labelStyle = getComputedStyle(label);
      return {
        labelColor: labelStyle.color,
        valueColor: getComputedStyle(value).color,
        textColor: resolveColor(root.getPropertyValue(
          key === 'inv' || key === 'res' ? '--text2' : '--text')),
        markWidth: parseFloat(labelStyle.borderLeftWidth),
        markColor: labelStyle.borderLeftColor,
        segmentColor: resolveColor(root.getPropertyValue(`--seg-${key}`)),
      };
    }, bucket);

    assert.equal(styles.labelColor, styles.textColor, `${bucket}: rótulo usa cor de texto AA`);
    assert.equal(styles.valueColor, styles.textColor, `${bucket}: valor usa cor de texto AA`);
    assert.ok(styles.markWidth >= 3, `${bucket}: identidade categórica não tem marca visível`);
    assert.equal(styles.markColor, styles.segmentColor, `${bucket}: marca não usa a cor do pilar`);
  }
});

test('PROJEÇÃO: resumo dos pilares acompanha base, cenário e cobertura do período', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { realCss: true, partialBudget: true });

  const allocationText = async () => semNbsp(await page.locator('.grade-alloc').innerText())
    .replace(/\s+/g, ' ');

  assert.equal(await allocationText(),
    'Fixos 27% Gasto livre 2% Reserva 5% Investimentos 11% Outros 2% Não alocado 52%');

  await page.locator('#fc-base [data-base="orc"]').click();
  assert.equal(await allocationText(),
    'Fixos 25% Gasto livre 2% Reserva 5% Investimentos 11% Outros 1% Não alocado 56%',
    'Orçado usa somente Jul/Ago, os meses com cobertura definida');

  await toggle(page, 'aluguel');
  assert.equal(await allocationText(),
    'Fixos 10% Gasto livre 2% Reserva 5% Investimentos 11% Outros 1% Não alocado 71%',
    'what-if recompõe o percentual na base ativa');

  await page.locator('#fc-base [data-base="proj"]').click();
  assert.equal(await allocationText(),
    'Fixos 12% Gasto livre 2% Reserva 5% Investimentos 11% Outros 2% Não alocado 68%',
    'trocar a base preserva o cenário e recalcula todo o período projetado');
});

test('PROJEÇÃO: controles nativos, rótulos e status contam a mesma história financeira', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { realCss: true });

  const first = page.locator('.grade-cat-tog').first();
  assert.equal(await first.evaluate(el => el.tagName), 'BUTTON');
  assert.equal(await first.getAttribute('type'), 'button');
  assert.equal(await first.getAttribute('aria-pressed'), 'false');
  assert.match(await page.locator('#fc-grade').innerText(), /Clique em uma categoria para simular sua retirada\./);

  await page.locator('.grade-grp[data-grp="aportes"] > .grade-row .grade-lbl--toggle').click();
  await page.locator('.grade-subgrp[data-grp="inv"] .grade-lbl--gtoggle').click();
  const gradeText = semNbsp(await page.locator('#fc-grade').innerText());
  assert.equal(gradeText.includes('Xfers'), false, 'wrapper técnico não vira decisão visível');
  assert.match(gradeText, /Investimentos/, 'categoria real do aporte continua visível');
  // A célula imprime reais inteiros sem símbolo — com 12 meses o valor cheio
  // força rolagem horizontal. Os centavos não sumiram: migraram para o
  // `data-tooltip` (floating tooltip, acessível por toque no mobile — o `title`
  // nativo não é). As duas asserções juntas são o contrato — sem a segunda, o
  // formato curto poderia estar escondendo o valor em vez de deslocá-lo.
  assert.match(gradeText, /1\.300/, 'valor do aporte continua visível, em reais inteiros');
  const titulos = await page.locator('#fc-grade .grade-td[data-tooltip]')
    .evaluateAll(els => els.map(e => e.getAttribute('data-tooltip')));
  assert.ok(titulos.some(t => /R\$\s*1\.300,00/.test(t)),
    'valor exato do aporte continua alcançável no data-tooltip');
  // A asserção acima só prova que o valor está em ALGUM data-tooltip — e o
  // buckRow já tinha data-tooltip antes da migração I9, então ela passava
  // mesmo com valCells/signCells revidados para title. Esta fecha a brecha:
  // nenhuma célula da grade pode carregar title nativo (o floating tooltip é
  // o único que funciona por toque no mobile).
  assert.equal(await page.locator('#fc-grade .grade-td[title]').count(), 0,
    'nenhuma célula da grade carrega title nativo');

  // textContent, não innerText: o que este teste guarda é a string que
  // `_syncBaseTitles` escreve, não como o CSS a desenha. innerText devolve o
  // texto JÁ transformado, então a asserção passava a depender do
  // `text-transform` do card — e quebrou quando o Big-4 deixou de ser a única
  // exceção de caixa do app.
  const b4Title = page.locator('#fc-chart-b4 .rpt-title');
  assert.equal(await b4Title.textContent(), 'Alocação da receita · pilares');
  await page.locator('#fc-base [data-base="proj"]').click();
  assert.equal(await b4Title.textContent(), 'Alocação da receita · pilares',
    'variante dinâmica mantém o título canônico');
  // DV8 (PLAN.md de 2026-09-15): a Projeção ESTIMA gasto e receita sem agendamento
  // pela mediana, e o Dashboard soma só o conhecido. O título diz qual é, para que
  // "Receita × Despesa" da Projeção não seja lido como o número do Dashboard.
  assert.equal(await page.locator('#fc-chart-rd .rpt-title').textContent(), 'Receita × Despesa projetadas');

  const projectionText = await page.locator('#fc-projecao').innerText();
  assert.match(projectionText, /Atrasado/, 'linha atrasada tem status textual');
  assert.match(projectionText, /no mesmo dia, a receita entra antes da despesa/i,
    'a ordem do dia (receita primeiro) é visível');

  const cinema = await openCategory(page, 'guilt', 'Lazer', 'cinema');
  const baseState = await snapshot(page);
  await page.keyboard.press('Tab');
  await cinema.focus();
  assert.equal(await cinema.evaluate(el => el.matches(':focus-visible')), true,
    'navegação por teclado preserva foco visível');
  const focusStyle = await cinema.evaluate(el => {
    const s = getComputedStyle(el);
    return { outline: s.outlineStyle, width: s.outlineWidth, shadow: s.boxShadow };
  });
  assert.ok(
    (focusStyle.outline !== 'none' && focusStyle.width !== '0px') || focusStyle.shadow !== 'none',
    `foco sem tratamento visível: ${JSON.stringify(focusStyle)}`,
  );

  await cinema.press('Enter');
  const afterEnter = await snapshot(page);
  assert.equal(await cinema.getAttribute('aria-pressed'), 'true',
    'Enter ativa uma vez, sem emulação duplicada');
  assert.notEqual(afterEnter.despesaTotal, baseState.despesaTotal,
    'Enter recompõe a página inteira');

  await cinema.press('Space');
  assert.equal(await cinema.getAttribute('aria-pressed'), 'false',
    'Espaço ativa uma vez e restaura a categoria');
  assert.deepEqual(await snapshot(page), baseState,
    'Espaço recompõe a página inteira de volta à base');

  await cinema.click();
  assert.equal(await cinema.getAttribute('aria-pressed'), 'true', 'ponteiro alterna aria-pressed');
  await page.locator('#fc-scenario-clear').click();
  assert.equal(await cinema.getAttribute('aria-pressed'), 'false', 'Limpar cenário restaura aria-pressed');
  assert.deepEqual(await snapshot(page), baseState, 'Limpar cenário restaura toda a página');
});

test('PROJEÇÃO: sem orçamento ainda sincroniza o título canônico do Big 4', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { realCss: true, noBudget: true });

  assert.equal(await page.locator('#fc-base').isHidden(), true, 'seletor continua oculto sem cobertura');
  assert.equal(await page.locator('#fc-chart-b4 .rpt-title').textContent(),
    'Alocação da receita · pilares');
});

test('PROJEÇÃO: gráficos expõem nomes e resumos dos mesmos valores visuais', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);
  await page.locator('#fc-base [data-base="proj"]').click();

  const contracts = [
    {
      canvas: 'fc-canvas-acum', summary: 'fc-summary-acum',
      first: 'Jul: saldo +R$ 21.445,00', last: 'Dez: saldo +R$ 52.380,00',
    },
    {
      canvas: 'fc-canvas-rd', summary: 'fc-summary-rd',
      // Despesa é a operacional: o aporte de R$ 1.900,00 não entra nela.
      first: 'Jul: receita R$ 11.850,00 · despesa R$ 3.505,00',
      last: 'Dez: receita R$ 12.000,00 · despesa R$ 4.765,00',
    },
    {
      canvas: 'fc-canvas-b4', summary: 'fc-summary-b4',
      first: 'Jul: Fixos 26%; Gasto livre 2%; Reserva 5%; Investimentos 11%; Outros 1%; Não alocado 55%',
      last: 'Dez: Fixos 30%; Gasto livre 2%; Reserva 5%; Investimentos 11%; Outros 7%; Não alocado 45%',
    },
    {
      canvas: 'fc-canvas-nw', summary: 'fc-summary-nw',
      first: 'Jun: saldo R$ 615.000,00',
      last: 'Dez: saldo R$ 672.780,00',
    },
  ];

  for (const contract of contracts) {
    await t.test(contract.canvas, async () => {
      const canvas = page.locator('#' + contract.canvas);
      const summary = page.locator('#' + contract.summary);
      assert.equal(await canvas.getAttribute('role'), 'img');
      assert.equal(await canvas.getAttribute('aria-describedby'), contract.summary);
      assert.equal(await canvas.evaluate(el => el.nextElementSibling?.id), contract.summary,
        'o resumo semântico vem imediatamente depois do canvas');
      assert.match(await canvas.getAttribute('aria-label'), /Projetado/);
      const text = semNbsp(await summary.innerText());
      assert.match(text, /^Projetado\./);
      assert.ok(text.includes(contract.first), `primeiro valor ausente em ${contract.summary}: ${text}`);
      assert.ok(text.includes(contract.last), `último valor ausente em ${contract.summary}: ${text}`);
    });
  }
});

test('PROJEÇÃO: base e cenário atualizam juntos nome e resumo dos quatro gráficos', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page);
  await page.locator('#fc-base [data-base="proj"]').click();

  const ids = ['acum', 'nw', 'rd', 'b4'];
  const state = async id => ({
    label: await page.locator('#fc-canvas-' + id).getAttribute('aria-label'),
    summary: await page.locator('#fc-summary-' + id).innerText(),
    tooltip: await page.locator('#fc-chart-' + id + ' .rpt-title').getAttribute('data-tooltip'),
  });
  const projetado = Object.fromEntries(await Promise.all(ids.map(async id => [id, await state(id)])));
  for (const id of ids) assert.match(projetado[id].tooltip, /projetad/i);

  await page.locator('#fc-base [data-base="orc"]').click();
  const orcado = Object.fromEntries(await Promise.all(ids.map(async id => [id, await state(id)])));
  for (const id of ids) {
    assert.match(orcado[id].label, /Orçado/);
    assert.match(orcado[id].summary, /^Orçado\./);
    assert.match(orcado[id].tooltip, /orçad/i);
    assert.notEqual(orcado[id].summary, projetado[id].summary, `${id}: resumo não acompanhou a base`);
  }

  // Despesa de verdade, e não o aporte: desligar aporte NÃO move o patrimônio
  // (é o invariante — ver o teste da curva), então ele não serve para provar
  // que o resumo acompanha o cenário.
  await toggle(page, 'aluguel');
  const scenario = Object.fromEntries(await Promise.all(ids.map(async id => [id, await state(id)])));
  for (const id of ids) {
    assert.match(scenario[id].label, /Orçado.*cenário/);
    assert.match(scenario[id].summary, /^Orçado, cenário\./);
    assert.notEqual(scenario[id].summary, orcado[id].summary, `${id}: resumo não acompanhou o what-if`);
  }
});

test('PROJEÇÃO: lacunas orçadas são descritas sem inventar zero e truncam patrimônio', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { partialBudget: true });
  await page.locator('#fc-base [data-base="orc"]').click();

  for (const id of ['acum', 'rd', 'b4']) {
    const text = await page.locator('#fc-summary-' + id).innerText();
    assert.match(text, /Set: sem orçamento/);
    assert.equal(/Set:[^.]*R\$\s*0,00/.test(text), false,
      `${id}: lacuna não pode virar R$ 0,00 — ${text}`);
  }
  const patrimonio = await page.locator('#fc-summary-nw').innerText();
  assert.match(patrimonio, /Set: sem orçamento/);
  assert.equal(/Set:[^.]*R\$\s*0,00/.test(patrimonio), false);
});

test('PROJEÇÃO: Orçado parcial anuncia horizonte incompleto sem alegar liquidez indisponível', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  await renderForecast(page, { partialBudget: true });
  await page.locator('#fc-base [data-base="orc"]').click();

  const head = (await page.locator('#fc-head').innerText()).replace(/\s+/g, ' ');
  assert.match(head, /orçamento incompleto/i);
  assert.match(head, /horizonte incompleto após Ago\/26/i);
  assert.doesNotMatch(head, /liquidez indisponível/i);
  assert.match(head, /—/);
});

test('PROJEÇÃO telefone: ações e Orçado/Projetado em duas faixas alinhadas, sem empilhar à direita', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await renderForecast(page, { realCss: true });
  await page.waitForSelector('#fc-content:not([hidden])');
  await page.waitForSelector('#fc-base:not([hidden])');
  // O harness entrega o partial antes da localização; para medir a largura real
  // dos controles, aplica os mesmos rótulos que a página publicada usa.
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    const setText = (/** @type {string} */ sel, /** @type {string} */ key) => {
      const el = document.querySelector(sel);
      const node = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && (n.textContent || '').trim());
      if (node) node.textContent = w.Locale.t(key);
    };
    setText('#fc-cen-open', 'forecast:toolbar.simulateScenario');
    setText('.fc-toolbar > a.page-jump', 'forecast:toolbar.simulate');
    setText('#fc-base [data-base="orc"]', 'forecast:toolbar.budgeted');
    setText('#fc-base [data-base="proj"]', 'forecast:toolbar.projected');
  });
  const medido = await page.evaluate(() => {
    /** @param {string} sel */
    const rect = sel => {
      const el = document.querySelector(sel);
      return el ? el.getBoundingClientRect() : null;
    };
    const centro = el => (el ? Math.round((el.top + el.height / 2) * 10) / 10 : null);
    const tabs = [...document.querySelectorAll('#fc-base .viewtab')].map(el => centro(el.getBoundingClientRect()));
    const note = document.querySelector('#fc-base-note');
    return {
      toolbar: rect('.fc-toolbar'),
      acaoCenario: centro(rect('.fc-cen-open')),
      acaoGrade: centro(rect('.fc-toolbar > a.page-jump')),
      tabs,
      nota: note && note.textContent.trim() ? centro(note.getBoundingClientRect()) : null,
      chart: rect('#fc-chart-acum')?.top ?? null,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
    };
  });
  const linhas = [...new Set([medido.acaoCenario, medido.acaoGrade, ...medido.tabs, medido.nota]
    .filter(v => v != null).sort((a, b) => a - b))];
  const agrupadas = [];
  for (const top of linhas) {
    if (!agrupadas.length || top - agrupadas[agrupadas.length - 1] > 4) agrupadas.push(top);
  }
  assert.ok(agrupadas.length <= 2, `controles em ${agrupadas.length} faixas: ${agrupadas.join(', ')}`);
  assert.ok(Math.abs(medido.acaoCenario - medido.tabs[0]) <= 2,
    'Simular cenário e Orçado/Projetado deveriam dividir a primeira faixa');
  assert.ok(medido.tabs.every(t => Math.abs(t - medido.tabs[0]) <= 1),
    'Orçado/Projetado empilhados em vez de uma linha');
  assert.ok(medido.nota == null || Math.abs(medido.acaoGrade - medido.nota) <= 2,
    'Ir para a grade e a nota deveriam dividir a segunda faixa');
  assert.ok(medido.chart > medido.toolbar.top, 'gráfico depois dos controles');
  assert.ok(medido.scrollWidth <= medido.innerWidth + 1, 'overflow horizontal');
});

test('PROJEÇÃO: sem leitura de caixa a manchete mostra o resultado real, não o acumulado', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  // `saldoIndisponivel` sem âncora de caixa: o número não pode ser `saldo12m`
  // (que soma transferências e, se a âncora mensal existir, o saldo de partida).
  await renderForecast(page, {
    mutate: data => {
      data.kpis.saldoIndisponivel = true;
      data.kpis.result12m = 123400;
      data.kpis.saldo12m = 999900;
    },
  });

  const head = (await page.locator('#fc-head').innerText()).replace(/\s+/g, ' ');
  assert.match(head, /resultado projetado/i);
  assert.match(head, /R\$ 1\.234,00/);
  assert.doesNotMatch(head, /R\$ 9\.999,00/);
  assert.match(head, /saldo das contas indisponível/i);
});
