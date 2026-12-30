'use strict';
// Payload e helpers comuns aos testes da Projeção no navegador
// (tests/forecast-*browser.test.js).
const path = require('node:path');
const { addAppCss, ROOT, installSharedFormatters, installDomStubs, loadWebScripts } = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { shapeForecastForWeb, computeNetWorthProjection } = require('../actual/forecast.js');

const SALDO_BASE = 1500000;

/**
 * Payload de /api/forecast. A dispersão por categoria entra aqui (e não no
 * fixture compartilhado) de propósito: o fixture alimenta os screenshots, e
 * ligar a banda lá mudaria imagens que não têm relação com este teste.
 */
// Insumos MEDIDOS do patrimônio, os mesmos dois que
// `fetchOffBudgetProjectionInputs` produz: imóvel − financiamento (âncora) e a
// amortização mensal mediana (deriva).
const OFF_BUDGET = { anchor: 60000000, drift: 150000 };

function payload() {
  const raw = JSON.parse(JSON.stringify(fixtures.forecast));
  // Só categorias não-agendadas entram na banda — as agendadas são valor
  // conhecido, não estimativa (mesma regra do servidor).
  const sigmas = { condominio: 30000, combustivel: 20000, cinema: 40000, presentes: 50000 };
  for (const [id, sigma] of Object.entries(sigmas)) raw.catData[id].sigma = sigma;
  raw.oneoffs = raw.oneoffs.concat([
    { name: 'Festival de inverno', occ: [202608], amt: -90000, catId: 'cinema' },
  ]);

  const shaped = shapeForecastForWeb(raw, fixtures.forecastBig4Cfg, SALDO_BASE, raw.saldoHoje);
  return {
    ok: true,
    ...shaped,
    kpis: { ...shaped.kpis, reservaHoje: raw.reservaHoje },
    liquidez: raw.liquidez,
    asOf: raw.asOf,
    projecaoFim: raw.projecaoFim,
    projecaoIndisponivel: false,
    // Série calculada pela função real sobre o payload já moldado — um objeto
    // fixado à mão aqui deixaria o teste de browser validar uma aritmética que
    // o servidor não roda.
    netWorthProjection: computeNetWorthProjection(shaped, raw, OFF_BUDGET),
    projecao: [
      { date: '2026-07-05', name: 'Aluguel', catId: 'aluguel', category: 'Aluguel', group: 'Moradia', amount: -180000, cumulative: SALDO_BASE - 180000, overdue: true },
      { date: '2026-07-10', name: 'Salário', catId: null, category: null, group: null, amount: 1185000, cumulative: SALDO_BASE - 180000 + 1185000 },
      { date: '2026-07-20', name: 'Cinema/Shows', catId: 'cinema', category: 'Cinema/Shows', group: 'Lazer', amount: -22000, cumulative: SALDO_BASE - 180000 + 1185000 - 22000 },
    ],
  };
}

/** Nomes de categoria do orçamento real, aplicados sobre o payload sintético.
 *
 * As categorias do fixture são curtas ("Aluguel", "Cinema/Shows") e cabem em
 * qualquer largura — um teste de truncamento em cima delas passa sem exercitar
 * nada. Foi o que aconteceu na primeira versão do teste de aperto no desktop:
 * ele passava igual com a correção desligada. Os nomes abaixo são os que
 * realmente circulam em produção, e são eles que estouram os tracks. */
// 180–182px a 12px (Chromium e WebKit): 3px acima do maior nome de categoria
// medido num orçamento real.
const CATEGORIA_LONGA = '🎓 Cursos, livros e treinamentos';

function _aplicarNomesReais(data) {
  const nomes = [
    '🔧 Manutenção Residencial',
    '🎁 Aniversário / Presentes',
    '👚 Vestuário e Acessórios',
    '🚕 Transporte Urbano e Apps',
    '🇵🇾 Compras no Paraguai',
  ];
  const grupos = [
    '🏠 Moradia e Contas Fixas',
    '🚗 Transporte e Veículos',
    '🎉 Lazer e Entretenimento',
  ];
  let i = 0;
  let g = 0;
  const proximo = () => nomes[i++ % nomes.length];
  for (const row of data.divergences || []) row.cat = proximo();
  for (const evento of data.projecao || []) {
    if (evento.category) evento.category = proximo();
    evento.name = `${proximo()} — parcela 12/12`;
  }
  // O nome mais longo entra na coluna Categoria dos 60 dias por atribuição, não
  // pela rotação: a tabela tem poucas linhas e a rotação pode nunca chegar nele.
  const comCategoria = (data.projecao || []).find(evento => evento.category);
  if (comCategoria) comCategoria.category = CATEGORIA_LONGA;
  for (const avulso of data.oneoffs || []) {
    avulso.name = `${proximo()} — parcela 12/12`;
    avulso.category = proximo();
  }
  // A GRADE ficou de fora daqui por muito tempo, e o fixture a alimenta com
  // nomes curtos ("Aluguel", "Cinema/Shows") que cabem em qualquer largura —
  // exatamente a armadilha que o CLAUDE.md registra. Foi por isso que o
  // vazamento do rótulo (nome de 194px num track de 140px, em TODAS as
  // larguras) sobreviveu a uma suíte inteira de testes de layout.
  for (const bucket of data.buckets || []) {
    for (const grupo of bucket.groups || []) {
      grupo.grp = grupos[g++ % grupos.length];
      for (const cat of grupo.cats || []) cat.cat = proximo();
    }
  }
  // Mesma razão dos 60 dias: o nome mais longo entra na grade por atribuição.
  const primeiraDaGrade = (data.buckets || []).flatMap(b => b.groups || []).flatMap(grupo => grupo.cats || [])[0];
  if (primeiraDaGrade) primeiraDaGrade.cat = CATEGORIA_LONGA;
}

/**
 * @param {import('playwright').Page} page
 * @param {{realCss?: boolean, noBudget?: boolean, partialBudget?: boolean, noDriven?: boolean,
 *   envelope?: boolean, longNames?: boolean, sidebar?: number, reservaHoje?: number,
 *   piso?: number, semLiquidez?: boolean, projecaoRows?: number,
 *   parcelas?: {months: number, perMonth: number}, mutate?: (data: any) => void,
 *   banco?: {balance: number, limite: number|null}, localize?: boolean, ano?: any}} [opts]
 *   `ano`: o payload de /api/forecast/ano. Com `realCss`, injeta
 *   web/app.css e OMITE o <style> que finge os colapsáveis — os dois juntos
 *   brigam (`display:flex` de mentira contra o `display:contents` real da
 *   grade) e o teste de layout precisa medir o CSS de produção, não o do teste.
 *
 *   `sidebar` reserva os N px que a barra lateral ocupa. Não é detalhe: a
 *   grade dimensiona a coluna de rótulo por `@container`, e a sidebar colapsa
 *   de 220px para 52px — a MESMA janela produz duas larguras disponíveis, que
 *   é justamente o motivo de o degrau não poder ser `@media`.
 */
async function renderForecast(page, opts = {}) {
  // forecast.js chama document.fonts.load(), que em about:blank rejeita com a
  // url('/static/fonts/…') de produção; `addAppCss` embute a fonte real — é a
  // métrica dela que decide onde o texto trunca, que é o que estes testes medem.
  const fakeCollapse = opts.realCss ? '' : `
    <style>
      .grade-subgrp > .grade-row:not(:first-child),
      .grade-grp > .grade-subgrp { display: none; }
      .grade-grp.open > .grade-subgrp { display: block; }
      .grade-subgrp.open > .grade-row { display: flex; }
    </style>`;
  let partial = require('node:fs')
    .readFileSync(path.join(ROOT, 'web', 'partials', 'forecast.html'), 'utf8');
  // `localize` resolve os `{{forecast:chave}}` do partial como o shell de
  // produção faz. Os testes de comportamento não precisam disso; as capturas,
  // sim — placeholder cru numa imagem de revisão não se avalia.
  if (opts.localize) {
    const context = require('../lib/i18n.js').createLocaleContext('pt-BR');
    partial = partial.replace(/\{\{([\w.:-]+)\}\}/g, (_match, key) => context.t(key));
  }
  const conteudo = opts.sidebar
    ? `<div style="display:flex;height:100vh">
         <aside style="width:${opts.sidebar}px;flex:none"></aside>
         <main class="db-main" id="root">${partial}</main>
       </div>`
    : `<main id="root">${partial}</main>`;
  await page.setContent(`${fakeCollapse}${conteudo}`);
  if (opts.realCss) await addAppCss(page);
  await installSharedFormatters(page);
  await installDomStubs(page);
  const data = /** @type {any} */ (payload());
  if (opts.reservaHoje != null) data.kpis.reservaHoje = opts.reservaHoje;
  // Piso de liquidez = saldo de hoje − liquidez disponível (`_runway`): fixar o
  // piso é escolher a liquidez que o produz.
  if (opts.piso != null) {
    data.liquidez.liquidezDisponivel = data.kpis.saldoHoje - opts.piso;
    data.liquidez.disponivel = data.liquidez.liquidezDisponivel;
  }
  if (opts.semLiquidez) data.liquidez = null;
  // Série sintética dos 60 dias, só para os testes de paginação: dois eventos
  // por dia fazem o corte de 15 linhas cair no MEIO de um dia (15 é ímpar), que
  // é o caso em que o cabeçalho do dia precisa ser reimpresso.
  if (opts.projecaoRows) {
    let cumulative = 1500000;
    data.projecao = Array.from({ length: opts.projecaoRows }, (_, i) => {
      const day = String(1 + Math.floor(i / 2)).padStart(2, '0');
      const amount = i % 3 === 0 ? 250000 : -30000;
      cumulative += amount;
      return {
        date: `2026-07-${day}`, name: `Evento ${i + 1}`, catId: null, category: null,
        group: null, amount, cumulative, off: i === 5, late: i === 7,
      };
    });
  }
  // Parcelas futuras sintéticas: meses × parcelas por mês, para a paginação.
  if (opts.parcelas) {
    const { months, perMonth } = opts.parcelas;
    data.futureInstallments = {
      count: months * perMonth, amount: months * perMonth * 10000,
      months: Array.from({ length: months }, (_, m) => ({
        month: `${2026 + Math.floor((6 + m) / 12)}-${String((6 + m) % 12 + 1).padStart(2, '0')}`,
        count: perMonth, amount: perMonth * 10000,
        items: Array.from({ length: perMonth }, (_, i) => ({
          date: `${2026 + Math.floor((6 + m) / 12)}-${String((6 + m) % 12 + 1).padStart(2, '0')}-${String(1 + i % 27).padStart(2, '0')}`,
          name: `Parcela ${m + 1}.${i + 1}`, number: i + 1, total: perMonth, amount: 10000,
        })),
      })),
    };
  }
  // Leitura por conta: uma conta bancária só, com as linhas da tabela como
  // eventos dela. O limite é o piso da visão de saldo bancário.
  if (opts.banco) {
    data.accountCash = {
      asOf: data.asOf, end: data.projecaoFim,
      accounts: [{ id: 'conta', name: 'Conta Sintética', tipo: 'caixa', ...opts.banco }],
      events: data.projecao.map(({ cumulative: _cumulative, ...row }, i) => ({ id: `e${i}`, kind: 'schedule', account: 'conta', ...row })),
      cardBills: [], undatedCards: [], salary: null,
    };
  }
  if (opts.longNames) _aplicarNomesReais(data);
  if (opts.noDriven) data.divergences.forEach(row => { row.isDriven = false; });
  if (opts.noBudget) data.budgetCoverage = data.months.map(() => false);
  if (opts.partialBudget) {
    data.budgetCoverage = data.months.map((_, i) => i < 2);
    data.months.forEach((month, i) => {
      if (data.budgetCoverage[i]) return;
      month.receitaOrcada = null;
      month.saldoOrcado = null;
    });
    data.buckets.forEach(bucket => bucket.groups.forEach(group => group.cats.forEach(cat => {
      cat.valuesBgt = cat.valuesBgt.map((value, i) => data.budgetCoverage[i] ? value : null);
    })));
    data.incomeSources.forEach(source => {
      source.valuesBgt = source.valuesBgt.map((value, i) => data.budgetCoverage[i] ? value : null);
    });
    data.netWorthProjection.parts.budgetCoverage = data.budgetCoverage;
  }
  if (opts.envelope) {
    data.budgetMode = 'envelope';
    const months = data.months.map(month => month.ym);
    data.fundingReferenceMonth = months[0];
    data.fundingDivMonths = [months[0]];
    data.fundingDivergLabel = 'Jul';
    data.fundedExpenses = Object.fromEntries(months.map((month, i) => [month, i === 0 ? 300000 : null]));
    data.fundingGap = Object.fromEntries(months.map((month, i) => [month, i === 0 ? 100000 : null]));
    data.toBudget = Object.fromEntries(months.map((month, i) => [month, i === 0 ? 50000 : null]));
    data.fundingAvailable = Object.fromEntries(months.map((month, i) => [month, i === 0]));
    data.fundingReason = Object.fromEntries(months.map((month, i) => [
      month, i === 0 ? null : 'future_funding_not_defined',
    ]));
    data.fundingDivergences = [
      { id: 'aluguel', cat: 'Aluguel', grp: 'Moradia', forecastTotal: 180000, fundingTotal: 150000, gap: 30000, isDriven: false },
      { id: 'cinema', cat: 'Cinema/Shows', grp: 'Lazer', forecastTotal: 22000, fundingTotal: 30000, gap: -8000, isDriven: false },
    ];
    data.fundingDivTotals = { forecast: 400000, funded: 300000, gap: 100000 };
    data.buckets.forEach(bucket => bucket.groups.forEach(group => group.cats.forEach(cat => {
      const allocation = cat.id === 'aluguel' ? 150000 : 30000;
      cat.fundingValues = months.map((_, i) => i === 0 ? allocation : null);
      cat.fundingCarriedInValues = months.map((_, i) => i === 0 ? Math.round(allocation * 2 / 3) : null);
      cat.fundingAllocatedValues = months.map((_, i) => i === 0 ? Math.round(allocation / 3) : null);
      cat.fundingTotal = allocation;
    })));
    data.months.forEach((month, i) => {
      month.fundedExpenses = i === 0 ? 300000 : null;
      month.fundingGap = i === 0 ? 100000 : null;
      month.toBudget = i === 0 ? 50000 : null;
      month.fundingAvailable = i === 0;
      month.fundingReason = i === 0 ? null : 'future_funding_not_defined';
    });
  }
  if (opts.ano) data.anoCivil = opts.ano.ano;
  if (opts.mutate) opts.mutate(data);
  await page.evaluate(([data, ano]) => {
    const w = /** @type {any} */ (window);
    w.__fcPayload = data;
    w.__fcUrls = [];
    w.cachedFetch = async url => {
      w.__fcUrls.push(url);
      return { data: url === '/api/forecast/ano' ? ano : w.__fcPayload, ok: true };
    };
  }, [data, opts.ano ?? null]);
  // Chart.js real: o teste lê as séries publicadas nos charts, e um stub de
  // Chart deixaria de provar que o renderer foi chamado com o dado do cenário.
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'irpf-monthly.js') });
  await loadWebScripts(page, ['plano-model.js', 'charts.js', 'liquidez-model.js', 'cenario-model.js', 'cenario-alternativas.js', 'cenario-comparacao-model.js', 'cenario-exemplos.js', 'forecast-model.js', 'forecast-totais-model.js']);
  await page.addScriptTag({ path: path.join(ROOT, 'lib', 'installments-text.js') });
  await page.addScriptTag({ path: path.join(ROOT, 'vendor', 'chart.umd.min.js') });
  await loadWebScripts(page, ['cenario-comparacao.js', 'forecast-ano-model.js', 'forecast-ano.js', 'forecast.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.forecast.init(document.getElementById('root')));
  const view = new URL(page.url()).searchParams.get('visao') === 'ano' ? '#fc-ano' : '#fc-content';
  await page.locator(view).waitFor({ state: 'visible', timeout: 15000 });
}

/** Estado observável da página inteira, um campo por bloco. */
function snapshot(page) {
  return page.evaluate(() => {
    const w = /** @type {any} */ (window);
    const text = sel => (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
    const serie = (id, ds = 0) => {
      const chart = w.Chart.getChart(id);
      return chart ? chart.data.datasets[ds].data.map(v => Math.round(v)).join(',') : null;
    };
    const acum = w.Chart.getChart('fc-canvas-acum');
    const rows = sel => document.querySelectorAll(sel).length;
    const cells = sel => [...document.querySelectorAll(sel)].map(e => e.textContent.trim()).join(' ');
    const linhaGrade = rotulo => {
      const row = [...document.querySelectorAll('.grade-row--bold')]
        .find(r => r.textContent.includes(rotulo));
      return row ? [...row.querySelectorAll('.grade-td')].map(e => e.textContent.trim()).join(' ') : null;
    };
    return {
      despesaTotal: linhaGrade('Total de despesas'),
      // A referência da outra base é o sufixo do tooltip de cada célula do Não alocado.
      referencia: [...([...document.querySelectorAll('.grade-row--total')]
        .find(r => r.textContent.includes('Não alocado'))?.querySelectorAll('.grade-td') || [])]
        .map(e => (e.getAttribute('data-tooltip') || '').split('\n\n')[1]).join(' | '),
      // Tooltip do 1º mês de cada bucket — o sufixo "fora do cenário" só aparece
      // no bucket que perdeu alguma categoria, não em todos.
      bucketTooltips: [...document.querySelectorAll('.grade-row.buck, .grade-row.grade-pillar')]
        .map(r => r.querySelector('.grade-td')?.getAttribute('data-tooltip')),
      acumulado: serie('fc-canvas-acum'),
      // Meia-largura da banda no 1º mês: dataset 1 (superior) menos a linha.
      banda: acum && acum.data.datasets[1]
        ? Math.round(acum.data.datasets[1].data[0] - acum.data.datasets[0].data[0]) : null,
      despesaChart: serie('fc-canvas-rd', 1),
      big4Livre: serie('fc-canvas-b4', 5),
      patrimonio: serie('fc-canvas-nw'),
      divergTotal: text('#fc-diverg .dtable-row--total'),
      divergTemCinema: text('#fc-diverg').includes('Cinema/Shows'),
      avulsosOff: rows('#fc-oneoffs .row-off'),
      projecaoOff: rows('#fc-projecao .row-off'),
      projecaoAcumulado: cells('#fc-projecao .dtable-row span:last-child'),
    };
  });
}

const toggle = (page, id) => page.evaluate(catId => {
  const el = document.querySelector(`.grade-cat-tog[data-cat-id="${catId}"]`);
  if (!el) throw new Error(`toggle da categoria ${catId} não encontrado`);
  /** @type {any} */ (el).click();
}, id);

// Reserva e Investimentos moram dentro de Aportes líquidos, com as categorias
// direto no pilar: o subgrupo é o próprio pilar, e o `group` não é usado.
async function openCategory(page, bucket, group, catId) {
  const aporte = bucket === 'res' || bucket === 'inv';
  const top = aporte ? 'aportes' : bucket;
  const bucketToggle = page.locator(`.grade-grp[data-grp="${top}"] > .grade-row .grade-lbl--toggle`);
  if (await bucketToggle.getAttribute('aria-expanded') !== 'true') await bucketToggle.click();
  const groupToggle = page.locator(
    `.grade-subgrp[data-grp="${aporte ? bucket : bucket + '::' + group}"] .grade-lbl--gtoggle`);
  if (await groupToggle.count() && await groupToggle.getAttribute('aria-expanded') !== 'true') {
    await groupToggle.click();
  }
  return page.locator(`.grade-cat-tog[data-cat-id="${catId}"]`);
}

module.exports = { SALDO_BASE, OFF_BUDGET, payload, CATEGORIA_LONGA, _aplicarNomesReais, renderForecast, snapshot, toggle, openCategory };
