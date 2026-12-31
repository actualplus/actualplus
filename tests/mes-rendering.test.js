'use strict';
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Os renderers dos blocos do mês corrente (fluxo, calendário, destino)
// saíram de relatorios.js para mes.js quando o Dashboard virou a página do
// mês (PLAN.md §3.1). A análise preditiva saiu do Dashboard na revisão 3 —
// segue sendo enviada por Pushover. Este arquivo é o irmão de
// relatorios-rendering.test.js, sobre um harness clonado.
const { loadMes } = require('./_mes-harness.js');
const { semNbsp } = require('./_web-harness.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

function parseAttributes(source) {
  return Object.fromEntries([...source.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)]
    .map(([, name, value]) => [name, value ?? '']));
}

class TestNode {
  constructor(attributes = {}, tagName = 'DIV') {
    this.attributes = attributes;
    this.tagName = tagName;
    this.hidden = Object.hasOwn(attributes, 'hidden');
    this._innerHTML = '';
    this.listeners = new Map();
  }

  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) { this._innerHTML = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  querySelectorAll(_selector) { return []; }
  querySelector(_selector) { return null; }
  addEventListener(type, listener) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), listener]);
  }
  listenerCount(type) { return (this.listeners.get(type) || []).length; }
  click() { (this.listeners.get('click') || []).forEach(listener => listener()); }
  pressKey(key) {
    if (this.tagName === 'BUTTON' && (key === 'Enter' || key === ' ')) this.click();
  }
  focus() { this.focused = true; }
}

class DestinoHost extends TestNode {
  set innerHTML(html) {
    this._innerHTML = html;
    // Escopado ao CONTEÚDO da `.destino-bar` (a legenda é uma <nav> de links).
    const barBlock = html.match(/<nav class="destino-bar"([^>]*)>([\s\S]*?)<\/nav>/);
    this.canvas = /destino-canvas/.test(html) ? {} : null;
    this.bar = barBlock ? new TestNode(parseAttributes(barBlock[1]), 'NAV') : null;
    this.segs = barBlock
      ? [...barBlock[2].matchAll(/<a\b([^>]*)>/g)].map(([, attrs]) => new TestNode(parseAttributes(attrs), 'A'))
      : [];
    if (this.bar) this.bar.querySelectorAll = selector => selector === '.destino-seg' ? this.segs : [];
    this.legend = this.bar;
    this.legs = this.segs;
  }

  get innerHTML() { return this._innerHTML; }
  querySelector(selector) {
    if (selector === '.destino-bar') return this.bar;
    if (selector === '.destino-legend') return this.legend;
    if (selector === '.destino-canvas') return this.canvas;
    return null;
  }
  querySelectorAll(selector) {
    if (selector === '.destino-seg, .destino-leg') return this.segs;
    return [];
  }
}

test('mes.js: só o emoji inicial do nome do grupo é removido', () => {
  const { api } = loadMes();
  assert.equal(api._stripEmojiPrefix('Alimentação fora'), 'Alimentação fora');
  assert.equal(api._stripEmojiPrefix('🏠 Moradia'), 'Moradia');
  assert.equal(api._stripEmojiPrefix('🇧🇷 Brasil'), 'Brasil');
  assert.equal(api._stripEmojiPrefix('1️⃣ Contas'), 'Contas');
  assert.equal(api._stripEmojiPrefix('👩🏽‍⚕️ Saúde'), 'Saúde');
  assert.equal(api._groupEmojiPrefix('Alimentação fora'), '');
  assert.equal(api._groupEmojiPrefix('🏠 Moradia'), '🏠');
  assert.equal(api._groupEmojiPrefix('🇧🇷 Brasil'), '🇧🇷');
  assert.equal(api._groupEmojiPrefix('1️⃣ Contas'), '1️⃣');
  assert.equal(api._groupEmojiPrefix('👩🏽‍⚕️ Saúde'), '👩🏽‍⚕️');
});

test('resultado negativo é "Déficit do mês" no fechado e "Resultado até agora" no corrente', () => {
  const { api } = loadMes();
  const totals = { income: 0, expense: 511189 };

  const corrente = semNbsp(api._renderDestinoHeader({ totals, partial: true }));
  assert.match(corrente, /Resultado até agora/);
  assert.match(corrente, /destino-hd-val neg">−R\$ 5\.111,89</, 'resultado negativo sai com "−" e no vermelho; nunca vermelho sem sinal');
  assert.match(corrente, /destino-hd-val neg/, 'resultado no vermelho recebe o juízo');

  const fechado = semNbsp(api._renderDestinoHeader({ totals, partial: false }));
  assert.match(fechado, /Déficit do mês/);
  assert.match(fechado, /destino-hd-val neg">−R\$ 5\.111,89</, 'o déficit leva o menos canônico');
  assert.match(fechado, /destino-hd-val neg/, 'resultado no vermelho recebe o juízo');

  const positivo = semNbsp(api._renderDestinoHeader({ totals: { income: 511189, expense: 0 }, partial: false }));
  assert.match(positivo, /Superávit do mês/);
  assert.match(positivo, /destino-hd-val pos/);
});

test('cabeçalho do Destino: resultado, poupança e caixa na mesma regra do Dashboard', () => {
  const { api } = loadMes();
  const summary = {
    income: 1800000, expense: 1000000, result: 800000, savings: 1150000, cash: -200000, aportes: 1000000,
    payroll: { patrocinadora: 100000, fgts: 50000, total: 150000 },
    savingsRate: 59,
  };
  const html = semNbsp(api._renderDestinoHeader(
    { totals: { income: 1800000, expense: 1000000 } }, summary));

  assert.match(html, /Superávit do mês/);
  assert.match(html, /destino-hd-val pos">R\$ 8\.000,00</, 'superávit sem o +');
  assert.doesNotMatch(html, /destino-hd-val[^>]*>\+R\$/);
  assert.doesNotMatch(html, /destino-hd-lines/);
  const details = semNbsp(api._renderDestinoDetails(summary));
  assert.match(details, /Investimentos \+ patrocinadora e FGTS/);
  assert.match(details, /R\$ 11\.500,00/);
  assert.doesNotMatch(details, /<details|Além das despesas|não é saldo bancário/, 'só a linha compacta, sem expansor');
  assert.match(html, /data-tooltip="Receita menos despesa do mês, só com o que passou/);

  const semHolerite = semNbsp(api._renderDestinoHeader(
    { totals: { income: 1000000, expense: 500000 } },
    { result: 500000, savings: 200000, cash: 300000, aportes: 200000, payroll: null, savingsRate: null }));
  assert.doesNotMatch(semHolerite, /folha|FGTS|% da receita/i);
  assert.doesNotMatch(semHolerite, /data-tooltip="[^"]*folha/i);
});

test('Destino com folha: colunas na base do resultado e nota vira ícone ao lado de Resumo', () => {
  // Exemplo do achado: banco R$ 6.500 de receita e R$ 4.000 de despesa, mais
  // R$ 1.000 de descontos e R$ 500 de previdência na folha. O resultado é
  // R$ 3.000 (8.000 − 5.000), então as colunas do cabeçalho têm de mostrar a
  // MESMA base; a barra continua sendo só o movimento do banco. A explicação
  // dessa base não ocupa mais três linhas: vira o ⓘ do título do Resumo.
  const { api } = loadMes();
  const destino = new DestinoHost();
  const resumo = { innerHTML: '', hidden: true };
  const summary = {
    income: 800000, expense: 500000, result: 300000,
    savings: 300000, cash: 50000, aportes: 250000,
    payroll: { patrocinadora: 0, fgts: 0, total: 0 }, savingsRate: 60,
  };
  api.render({ destino, resumo }, {
    expenseFlow: {
      income: [{ source: 'Salário', account: 'Banco', value: 650000 }],
      spending: [{ account: 'Banco', group: 'Moradia', value: 400000 }],
      category: [{ group: 'Moradia', category: 'Aluguel', value: 400000 }],
      buckets: { Moradia: 'fixed' },
      totals: { income: 650000, expense: 400000 },
    },
  }, { month: '2026-09', regime: 'closed', monthResult: summary });

  const html = semNbsp(destino.innerHTML);
  const resumoHtml = semNbsp(resumo.innerHTML);
  // Mês encerrado: os rótulos dizem que os números são do mês inteiro.
  assert.match(resumoHtml, /Receita do mês<\/span><span class="destino-hd-lbl-short">Receita<\/span><\/div><div class="destino-hd-val pos">R\$ 8\.000,00/);
  assert.match(resumoHtml, /Despesa do mês<\/span><span class="destino-hd-lbl-short">Despesa<\/span><\/div><div class="destino-hd-val">R\$ 5\.000,00/);
  assert.match(resumoHtml, /Superávit do mês/);
  assert.match(resumoHtml, /destino-hd-val pos">R\$ 3\.000,00</);
  const nota = 'Base do resultado com o holerite: receita \\+R\\$ 1\\.500,00 \\(bruto − impostos\\) · despesa \\+R\\$ 1\\.000,00 \\(descontos\\)\\. Os descontos estão incluídos na rosca\\.';
  assert.doesNotMatch(resumoHtml, /<p class="dtable-note[^"]*destino-note"/, 'a nota não é mais parágrafo');
  assert.doesNotMatch(html, /Base do resultado com o holerite/, 'o card do Destino não repete a nota');
  assert.match(resumoHtml, new RegExp(
    '<h2 class="rpt-title dash-summary-title"[^>]*>Resumo</h2>'
    + '<span class="dash-sum-info"><span class="rpt-info" role="img" data-tooltip="' + nota + '" aria-label="Base do resultado com o holerite">'),
  'o ⓘ fica logo após o título no cabeçalho (e vai ao canto direito no telefone)');
});

test('Destino por grupos abate do grupo o consignado que a folha já conta', () => {
  const { api } = loadMes();
  const destino = new DestinoHost();
  api.render({ destino, resumo: { innerHTML: '', hidden: true } }, {
    expenseFlow: {
      income: [{ source: 'Salário', account: 'Banco', value: 650000 }],
      spending: [{ account: 'Banco', group: 'Moradia', groupId: 'g-fix', value: 400000 }],
      totals: { income: 650000, expense: 400000 },
    },
  }, { month: '2026-09', regime: 'closed', monthResult: {
    income: 750000, expense: 300000, result: 450000, savings: 0, cash: 350000, aportes: 0,
    payroll: { patrocinadora: 0, fgts: 0, total: 0 },
    expenseOffsets: [{ groupId: 'g-fix', amount: 100000 }],
  } });

  const html = semNbsp(destino.innerHTML);
  assert.match(html, /R\$ 3\.000,00/);
  assert.doesNotMatch(html, /Voltou mais do que se gastou/);
  assert.doesNotMatch(html, /R\$ 4\.000,00/);
});

test('Resumo sem ajuste da folha não mostra o ícone de informação', () => {
  const { api } = loadMes();
  const destino = new DestinoHost();
  const resumo = { innerHTML: '', hidden: true };
  api.render({ destino, resumo }, {
    expenseFlow: {
      income: [{ source: 'Salário', account: 'Banco', value: 650000 }],
      spending: [{ account: 'Banco', group: 'Moradia', value: 400000 }],
      category: [{ group: 'Moradia', category: 'Aluguel', value: 400000 }],
      buckets: { Moradia: 'fixed' },
      totals: { income: 650000, expense: 400000 },
    },
  }, {
    month: '2026-09', regime: 'closed',
    monthResult: {
      income: 800000, expense: 500000, result: 300000,
      savings: 300000, cash: 50000, aportes: 250000, payroll: null, savingsRate: null,
    },
  });

  assert.doesNotMatch(resumo.innerHTML, /rpt-info/, 'sem folha o título fica sem ícone');
  assert.match(semNbsp(resumo.innerHTML), /<h2 class="rpt-title dash-summary-title"[^>]*>Resumo<\/h2>/);
});

test('cabeçalho do Destino: despesa é magnitude sem cor, igual em toda tela; reembolso líquido leva o menos', () => {
  const { api } = loadMes();
  const destino = new DestinoHost();
  /** @param {number} income @param {number} expense */
  const header = (income, expense) => {
    api.render({ destino }, {
      expenseFlow: { income: [{ value: income }], spending: [], category: [], buckets: {}, totals: { income, expense } },
    }, {
      month: '2026-09', regime: 'closed',
      monthResult: { income, expense, result: income - expense },
    });
    return semNbsp(destino.innerHTML);
  };

  // Despesa é magnitude por definição (`signedValue('magnitude')`): sem sinal e
  // sem cor. Reembolso líquido (negativo) sai com o menos canônico.
  assert.match(header(800000, 500000),
    /Despesa do mês<\/span><span class="destino-hd-lbl-short">Despesa<\/span><\/div><div class="destino-hd-val">R\$ 5\.000,00/);
  assert.match(header(800000, 0),
    /Despesa do mês<\/span><span class="destino-hd-lbl-short">Despesa<\/span><\/div><div class="destino-hd-val">R\$ 0,00/);
  assert.match(header(800000, -60000),
    /Despesa do mês<\/span><span class="destino-hd-lbl-short">Despesa<\/span><\/div><div class="destino-hd-val">−R\$ 600,00/);
});

test('gasto e resultado previsto vivem nas seções, não num card no topo (lei 2)', () => {
  // Os glass cards "Gasto no mês" e "Resultado previsto do mês" eram duplicata
  // pura: o primeiro já era a coluna Despesa do header do Destino, o segundo já
  // era a linha "Resultado com agendamentos" do card de Fluxo. Removê-los não custou
  // informação nenhuma — e este teste é quem impede que voltem.
  const { api, host } = loadMes();

  const destinoHtml = semNbsp(api._renderDestinoHeader({ totals: { income: 100000, expense: 62000 } }));
  assert.match(destinoHtml, /Despesa/);
  assert.match(destinoHtml, /R\$ 620,00/, 'a despesa do mês tem de aparecer no header do Destino');
  assert.match(destinoHtml, /Superávit do mês|Resultado do mês|Déficit do mês/);

  const mes = fs.readFileSync(path.join(__dirname, '..', 'web', 'mes.js'), 'utf8');
  api.renderTimeline({ month: '2026-10', days: [{ day: 1, income: 10000, expense: 2000, cash: 8000 }] });
  assert.doesNotMatch(host.innerHTML, /Resultado dos agendamentos|Resultado com agendamentos|tl-fcast|tl-flow-summary/,
    'o card de Fluxo mostra saldos, não o resultado (receita − despesa) dos agendamentos');
  assert.ok(!/renderGlassRowEl|glass-row/.test(mes),
    'mes.js não pode montar glassrow');
});

test('timeline híbrida separa realizado e agendado no resumo e tooltip', () => {
  const { api, charts, host } = loadMes();
  api.renderTimeline({
    month: '2026-08', todayIndex: 0,
    days: [{
      day: 10, date: '2026-08-10', income: 100000, expense: 25000, cash: 75000,
      actual: { income: 100000, expense: 5000 },
      forecast: { income: 0, expense: 20000 },
      isForecast: false, isHybrid: true,
    }],
  });

  assert.match(semNbsp(host.innerHTML), /Dia 10 realizado: receita R\$ 1\.000,00; despesa R\$ 50,00; agendado: receita R\$ 0,00; despesa R\$ 200,00/);
  assert.doesNotMatch(host.innerHTML, /Dia 10 agendado; receita R\$ 1\.000,00/);
  const tooltip = charts[0].config.options.plugins.tooltip.callbacks;
  assert.equal(tooltip.title([{ dataIndex: 0 }]), 'Dia 10 · realizado + agendado');
  assert.deepEqual(Array.from(tooltip.label({ dataIndex: 0 })).map(semNbsp), [
    'Receita recebida  +R$ 1.000,00',
    'Despesa realizada  −R$ 50,00',
    'Despesa agendada  −R$ 200,00',
    'Resultado do dia  +R$ 750,00',
    'Caixa do dia  +R$ 750,00',
    // O saldo realizado até hoje não soma a previsão do dia híbrido (100000 − 5000);
    // com o agendado, o dia fecha em +R$ 750,00.
    'Acumulado no mês  +R$ 950,00',
    'Projetado ao fim do dia (com agendado): +R$ 750,00',
  ]);
});

test('último dia do mês: projetado inclui o agendado pendente do próprio dia', () => {
  const { api, charts, host } = loadMes();
  // Hoje é o último dia: o realizado até hoje é R$ 1.000 (sem o agendado) e o
  // fechamento projetado é R$ 800, porque ainda há R$ 200 agendados no dia.
  const FIM_DO_MES = {
    month: '2026-10', todayIndex: 1, saldoInicial: 100000,
    days: [
      {
        day: 30, date: '2026-10-30', income: 0, expense: 0, cash: 0,
        actual: { income: 0, expense: 0 }, forecast: { income: 0, expense: 0 },
        isForecast: false, isHybrid: false,
      },
      {
        day: 31, date: '2026-10-31', income: 0, expense: 0, cash: -20000,
        actual: { income: 0, expense: 0 }, forecast: { income: 0, expense: 20000 },
        isForecast: false, isHybrid: true,
      },
    ],
  };
  api.renderTimeline(FIM_DO_MES);

  const html = semNbsp(host.innerHTML);
  assert.match(html, /Saldo realizado até 31\/10<\/span><b class="prv val-pos">R\$ 1\.000,00<\/b>/,
    'o realizado de hoje continua sem a previsão do dia');
  assert.match(html, /Projetado para 31\/10<\/span><b class="prv val-pos">R\$ 800,00<\/b>/,
    'sem dia seguinte, o fechamento projetado é o projetado de hoje');

  const real = charts[0].config.data.datasets[0].data;
  const proj = charts[0].config.data.datasets[1].data;
  assert.equal(real[real.length - 1], 1000, 'a linha sólida termina no realizado');
  assert.equal(proj[proj.length - 1], 800, 'a linha tracejada termina no projetado');
  assert.equal(charts[0].config.plugins[1].opts.data.at(-1), 800,
    'o rótulo do fim da linha mostra o fechamento projetado');
});

// Caso: PIX de R$ 600 do rateio do plano de saúde num dia
// com R$ 903,45 de compras. O dia chega com despesa LÍQUIDA; o texto mostra a
// saída bruta e o reembolso, e o atraso trazido para hoje ganha nome.
const REEMBOLSO_E_ATRASO = {
  month: '2026-09', todayIndex: 1,
  days: [
    {
      day: 14, date: '2026-09-14', income: 0, expense: 30345, cash: -30345,
      actual: { income: 0, expense: 30345, refund: 60000 },
      forecast: { income: 0, expense: 0, refund: 0, overdue: 0 },
      isForecast: false, isHybrid: false,
    },
    {
      day: 15, date: '2026-09-15', income: 0, expense: 190000, cash: -190000,
      actual: { income: 0, expense: 0, refund: 0 },
      forecast: { income: 0, expense: 190000, refund: 60000, overdue: 250000 },
      isForecast: true, isHybrid: false,
    },
  ],
};

test('Calendário mostra abatimento e atraso no tooltip sem despesa negativa', () => {
  const { api } = loadMes();
  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  api.renderCalendario(REEMBOLSO_E_ATRASO);

  const html = semNbsp(calendario.innerHTML);
  assert.match(html, /Dia 14\nRealizado \+R\$ 0,00 \/ −R\$ 903,45 \/ abatimento \+R\$ 600,00\nAgendado \+R\$ 0,00 \/ −R\$ 0,00\n\nCaixa do dia −R\$ 303,45/);
  assert.match(html, /Dia 15\nRealizado \+R\$ 0,00 \/ −R\$ 0,00\nAgendado \+R\$ 0,00 \/ −R\$ 2\.500,00 \/ abatimento \+R\$ 600,00\n\nCaixa do dia −R\$ 1\.900,00\n\nOrigem: agendado\nAtrasado: R\$ 2\.500,00/);
  assert.doesNotMatch(html, /−-/);
});

test('Calendário marca o feriado: número sublinhado, nome no tooltip e legenda só no mês que tem', () => {
  const { api } = loadMes();
  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  const day = (n, holiday = null) => ({
    day: n, date: `2026-12-${String(n).padStart(2, '0')}`, income: 0, expense: 0, cash: 0,
    actual: { income: 0, expense: 0 }, forecast: { income: 0, expense: 0 },
    isForecast: false, isHybrid: false, holiday,
  });
  api.renderCalendario({ month: '2026-12', todayIndex: null, days: [day(24), day(25, 'Natal & <Família>'), day(26)] });
  const html = semNbsp(calendario.innerHTML);
  assert.match(html, /data-tooltip="Dia 25\nRealizado[^"]*Feriado: Natal &amp; &lt;Família&gt;"/, 'nome escapado');
  assert.match(html, /<span class="rcal-d rcal-hol"[^>]*>25<\/span>/);
  assert.equal((html.match(/rcal-hol/g) || []).length, 1, 'só o dia do feriado');
  assert.match(html, /<i class="tl-leg-sw tl-leg-sw--dot"[^>]*><\/i>Feriado<\/span>/);

  api.renderCalendario({ month: '2026-12', todayIndex: null, days: [day(24), day(26)] });
  assert.doesNotMatch(calendario.innerHTML, /Feriado/, 'mês sem feriado não ganha item de legenda');
});

// Sem Chart.js o Dashboard não monta a linha do tempo (host nulo): o Calendário
// é a única leitura do Fluxo e não pode oferecer uma aba que a apaga.
const UM_DIA = {
  month: '2026-09', todayIndex: null,
  days: [{
    day: 1, date: '2026-09-01', income: 0, expense: 0, cash: 0,
    actual: { income: 0, expense: 0 }, forecast: { income: 0, expense: 0 },
    isForecast: false, isHybrid: false,
  }],
};

function hostComClasses() {
  const classes = new Set();
  return {
    innerHTML: '',
    classes,
    classList: {
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
  };
}

test('Sem timeline, o calendário não oferece a aba Gráfico', () => {
  const { api } = loadMes();
  const calendario = { innerHTML: '' };
  api.render({ calendario }, { timeline: UM_DIA }, { regime: 'current' });

  const html = semNbsp(calendario.innerHTML);
  assert.match(html, /data-flow-view="calendar"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(html, /data-flow-view="chart"/, 'sem desenho não há para onde alternar');
  assert.doesNotMatch(html, /Gráfico/);
});

test('Sem timeline, pedir a vista Gráfico mantém o calendário visível', () => {
  const { api } = loadMes();
  const calendario = hostComClasses();
  api.render({ calendario }, { timeline: UM_DIA }, { regime: 'current' });

  api._setFlowView('chart');
  assert.equal(calendario.classes.has('mes-view--off'), false, 'a única leitura não some');
  assert.match(semNbsp(calendario.innerHTML), /data-flow-view="calendar"[^>]*aria-pressed="true"/);
});

test('Com timeline, as duas abas do Fluxo continuam disponíveis', () => {
  const { api } = loadMes();
  const timeline = { innerHTML: '' };
  const calendario = { innerHTML: '' };
  api.render({ timeline, calendario }, { timeline: UM_DIA }, { regime: 'current' });

  assert.match(semNbsp(timeline.innerHTML), /data-flow-view="chart"[^>]*aria-pressed="true"/);
  assert.match(semNbsp(calendario.innerHTML), /data-flow-view="calendar"[^>]*aria-pressed="false"/);
});

test('Fluxo lista abatimento e atraso no tooltip e no resumo textual', () => {
  const { api, charts, host } = loadMes();
  api.renderTimeline(REEMBOLSO_E_ATRASO);

  const tooltip = charts[0].config.options.plugins.tooltip.callbacks;
  assert.deepEqual(Array.from(tooltip.label({ dataIndex: 0 })).map(semNbsp), [
    'Despesa realizada  −R$ 903,45',
    'Abatimento realizado  +R$ 600,00',
    'Resultado do dia  −R$ 303,45',
    'Caixa do dia  −R$ 303,45',
    'Acumulado no mês  −R$ 303,45',
  ]);
  assert.deepEqual(Array.from(tooltip.label({ dataIndex: 1 })).map(semNbsp).slice(0, 3), [
    'Despesa agendada  −R$ 2.500,00',
    'dos quais atrasados  R$ 2.500,00',
    'Abatimento agendado  +R$ 600,00',
  ]);
  assert.match(semNbsp(host.innerHTML), /Dia 14 realizado: receita R\$ 0,00; despesa R\$ 903,45; abatimento R\$ 600,00/);
  assert.match(semNbsp(host.innerHTML), /Dia 15 agendado: receita R\$ 0,00; despesa R\$ 2\.500,00; abatimento R\$ 600,00; atrasado R\$ 2\.500,00/);
});

// Caso: PIX de R$ 10.000 de empréstimo em Xfers, sem
// vínculo. O saldo andou, receita × despesa não: a linha, a cor, as barras e o
// resultado do dia seguem o caixa (`cash`), e o tooltip dá nome à diferença.
const EMPRESTIMO = {
  month: '2026-09', todayIndex: 1, saldoInicial: -4057133,
  days: [
    {
      day: 1, date: '2026-09-01', income: 0, expense: 20000, cash: 980000,
      actual: { income: 0, expense: 20000, refund: 0, technical: 1000000 },
      forecast: { income: 0, expense: 0, refund: 0, overdue: 0, technical: 0 },
      isForecast: false, isHybrid: false,
    },
    {
      day: 2, date: '2026-09-02', income: 0, expense: 0, cash: -30000,
      actual: { income: 0, expense: 0, refund: 0, technical: 0 },
      forecast: { income: 0, expense: 0, refund: 0, overdue: 0, technical: -30000 },
      isForecast: true, isHybrid: false,
    },
  ],
};

test('Fluxo acumula o caixa medido e mantém o resultado do dia separado', () => {
  const { api, charts, host } = loadMes();
  api.renderTimeline(EMPRESTIMO);

  const lineData = charts[0].config.data.datasets[0].data;
  assert.equal(lineData[0], (-4057133 + 980000) / 100, 'a linha soma o caixa do dia, não receita − despesa');
  const bars = charts[0].config.data.datasets.find(d => d.type === 'bar').data;
  assert.ok(bars[0] < 0, 'a barra de ritmo segue o resultado do dia, sem o empréstimo recebido');

  const tooltip = charts[0].config.options.plugins.tooltip.callbacks;
  assert.deepEqual(Array.from(tooltip.label({ dataIndex: 0 })).map(semNbsp), [
    'Despesa realizada  −R$ 200,00',
    'Transferências (empréstimos, aportes, resgates e movimentos internos)  +R$ 10.000,00',
    'Resultado do dia  −R$ 200,00',
    'Caixa do dia  +R$ 9.800,00',
    'Acumulado no mês  −R$ 30.771,33',
  ]);
  assert.ok(Array.from(tooltip.label({ dataIndex: 1 })).map(semNbsp)
    .includes('Transferências agendadas (empréstimos, aportes, resgates e movimentos internos)  −R$ 300,00'));
  assert.match(semNbsp(host.innerHTML), /Dia 1 realizado: receita R\$ 0,00; despesa R\$ 200,00; transferências \+R\$ 10\.000,00/);
});

test('Calendário pinta o caixa do dia e cita as transferências em linha própria', () => {
  const { api } = loadMes();
  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  api.renderCalendario(EMPRESTIMO);

  const html = semNbsp(calendario.innerHTML);
  assert.match(html, /Dia 1\nRealizado \+R\$ 0,00 \/ −R\$ 200,00\nTransferências \(empréstimos, aportes, resgates e movimentos internos\) \+R\$ 10\.000,00/);
  assert.match(html, /Caixa do dia \+R\$ 9\.800,00/,
    'o número do calendário é caixa, não resultado');
  assert.match(html, /<span class="rcal-v prv"[^>]*>\+9,8k<\/span>/,
    'o valor impresso também é o caixa do dia');
});

// Saída de empréstimo agendada (`📥 Empréstimos`): o caixa diminui sem virar
// despesa. Célula e "resultado do dia" têm de descontar o valor, como a linha
// de saldo acumulado já faz — só a composição continua separando receita,
// despesa e transferências.
const EMPRESTIMO_SAIDA = {
  month: '2026-11', todayIndex: 2, saldoInicial: 0,
  days: [{
    day: 25, date: '2026-11-25', income: 0, expense: 0, cash: -500000,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
    forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: -500000 },
    isForecast: true, isHybrid: false,
  }],
};

test('Calendário: saída de empréstimo entra no caixa do dia e não vira despesa', () => {
  const { api } = loadMes();
  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  api.renderCalendario(EMPRESTIMO_SAIDA);

  const html = semNbsp(calendario.innerHTML);
  assert.match(html, /Agendado \+R\$ 0,00 \/ −R\$ 0,00\nTransferências agendadas \(empréstimos, aportes, resgates e movimentos internos\) −R\$ 5\.000,00/,
    'a transferência é uma linha própria, sem virar despesa');
  assert.match(html, /Caixa do dia −R\$ 5\.000,00/,
    'o número do calendário é caixa, não resultado');
  assert.match(html, /<span class="rcal-v prv"[^>]*>−5k<\/span>/,
    'a célula imprime o caixa do dia com a transferência descontada');
});

// Aporte agendado para Investimentos: o dinheiro sai da conta corrente (a linha
// acumulada e a linha "Transferências" mostram), mas o líquido do dia NÃO
// desconta — aporte não é dívida. Só a despesa operacional de R$ 100,00 sobra.
const APORTE_SAIDA = {
  month: '2026-11', todayIndex: 2, saldoInicial: 0,
  days: [{
    day: 20, date: '2026-11-20', income: 0, expense: 10000, cash: -310000,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
    forecast: { income: 0, expense: 10000, refund: 0, estorno: 0, overdue: 0, technical: -300000 },
    isForecast: true, isHybrid: false,
  }],
};

test('Calendário: aporte agendado aparece nas transferências e desconta o caixa, não o resultado', () => {
  const { api } = loadMes();
  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  api.renderCalendario(APORTE_SAIDA);

  const html = semNbsp(calendario.innerHTML);
  assert.match(html, /Agendado \+R\$ 0,00 \/ −R\$ 100,00\nTransferências agendadas \(empréstimos, aportes, resgates e movimentos internos\) −R\$ 3\.000,00/,
    'o aporte é uma linha própria, sem virar despesa');
  assert.match(html, /Caixa do dia −R\$ 3\.100,00/,
    'o caixa do dia desconta o aporte e a despesa');
  assert.match(html, /<span class="rcal-v prv"[^>]*>−3,1k<\/span>/,
    'a célula imprime o caixa do dia com o aporte descontado');
});

// Tinta sobre marca: a intensidade da célula codifica o tamanho do saldo, mas o
// número do dia e o valor são a codificação secundária obrigatória — têm de
// passar AA sobre a tinta que efetivamente pinta a célula. Um dia de entrada
// grande chegava a 1,4:1 (texto claro sobre verde a 70%).
test('Calendário: todo texto sobre célula pintada passa 4,5:1', () => {
  const { api, ink } = loadMes();
  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  const day = (n, income, expense, extra = {}) => ({
    day: n, date: `2026-06-${String(n).padStart(2, '0')}`, income, expense, cash: income - expense,
    actual: { income, expense }, forecast: { income: 0, expense: 0 },
    isForecast: false, isHybrid: false, ...extra,
  });
  api.renderCalendario({
    month: '2026-06', todayIndex: 4,
    days: [
      day(1, 1100000, 0),                        // entrada máxima: tinta verde cheia
      day(2, 300000, 0),                          // entrada média: faixa onde nenhuma tinta passava
      day(3, 0, 900000),                          // saída grande: vermelho forte
      day(4, 0, 15000),                           // saída pequena: tinta fraca
      day(5, 0, 400000),                          // hoje
      day(6, 0, 500000, { isForecast: true }),    // agendado
      day(7, 0, 50),                              // < R$ 1: sem tinta
    ],
  });

  const cells = [...calendario.innerHTML.matchAll(
    /<span class="(rcal-c[^"]*)"( style="background:(#[0-9a-f]{6})")?[^>]*><span class="rcal-d"(?: style="color:(#[0-9a-f]{6})")?>(\d+)<\/span>(?:<span class="rcal-v prv"(?: style="color:(#[0-9a-f]{6})")?>)?/g,
  )].map(([, cls, , bg, dayInk, n, valInk]) => ({ cls, bg, dayInk, n: Number(n), valInk }));
  assert.equal(cells.filter(c => !c.cls.includes('rcal-e')).length, 7);

  for (const c of cells.filter(x => x.bg)) {
    assert.ok(c.dayInk, `dia ${c.n}: célula pintada declara a tinta do número`);
    assert.ok(ink.contrast(c.bg, c.dayInk) >= 4.5,
      `dia ${c.n}: número ${ink.contrast(c.bg, c.dayInk).toFixed(2)}:1 sobre ${c.bg}`);
    if (c.valInk) {
      assert.ok(ink.contrast(c.bg, c.valInk) >= 4.5,
        `dia ${c.n}: valor ${ink.contrast(c.bg, c.valInk).toFixed(2)}:1 sobre ${c.bg}`);
    }
  }
  const byDay = Object.fromEntries(cells.map(c => [c.n, c]));
  assert.equal(byDay[1].dayInk, ink.token('--bg'), 'verde cheio pede tinta escura, não texto claro');
  assert.ok(byDay[1].bg && byDay[3].bg && byDay[4].bg, 'dias com saldo continuam pintados');
  assert.equal(byDay[7].bg, undefined, 'dia sem saldo relevante não recebe tinta nem cor inline');
  assert.equal(byDay[7].dayInk, undefined);
});

test('Destino: legenda usa texto legível em fundo neutro, independente da cor', () => {
  const { api, ink } = loadMes();
  const destino = new DestinoHost();
  api.setElements({ host: destino, hosts: { destino } });
  api.renderDestino({
    income: [{ value: 1200000 }],
    spending: [
      { group: 'Moradia', value: 300000 },
      { group: 'Lazer', value: 200000 },
      { group: 'Diversos', value: 150000 },
    ],
    category: [],
    buckets: { Moradia: 'fixed', Lazer: 'guiltFree', Diversos: 'other' },
    totals: { income: 1200000, expense: 650000 },
  });

  assert.equal(destino.segs.length, 3);
  assert.ok(ink.contrast(ink.token('--text'), ink.token('--surface2')) >= 4.5);
  assert.match(destino.innerHTML, /destino-leg-lbl">Moradia/);
  // O percentual fica FORA de .prv: o escopo do modo privacidade é dinheiro puro.
  assert.match(destino.innerHTML, /destino-leg-value"><b class="prv">/);
  assert.doesNotMatch(destino.innerHTML, /style="[^"]*;color:/,
    'nomes e valores usam tinta canônica sobre o fundo neutro, fora das fatias');
});

// Abril/2026 em fixture sintético: estorno de R$ 46,79 em categoria de receita. A receita do
// dia chega LÍQUIDA (`actual/fluxo.js`, DV2); o texto mostra a bruta e o estorno
// ao lado, como já faz com o reembolso na despesa.
const ESTORNO = {
  month: '2026-04', todayIndex: null, saldoInicial: 0,
  days: [{
    day: 6, date: '2026-04-06', income: 495321, expense: 0, cash: 495321,
    actual: { income: 495321, expense: 0, refund: 0, estorno: 4679, technical: 0 },
    forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    isForecast: false, isHybrid: false,
  }],
};

test('Fluxo e Calendário mostram receita bruta e o estorno ao lado', () => {
  const { api, charts, host } = loadMes();
  api.renderTimeline(ESTORNO);
  const tooltip = charts[0].config.options.plugins.tooltip.callbacks;
  assert.deepEqual(Array.from(tooltip.label({ dataIndex: 0 })).map(semNbsp).slice(0, 3), [
    'Receita recebida  +R$ 5.000,00',
    'Estorno de receita  −R$ 46,79',
    'Resultado do dia  +R$ 4.953,21',
  ]);
  assert.match(semNbsp(host.innerHTML), /Dia 6 realizado: receita R\$ 5\.000,00; despesa R\$ 0,00; estorno R\$ 46,79/);

  const calendario = { innerHTML: '' };
  api.setElements({ hosts: { calendario } });
  api.renderCalendario(ESTORNO);
  assert.match(semNbsp(calendario.innerHTML), /Dia 6\nRealizado \+R\$ 5\.000,00 \/ −R\$ 0,00 \/ estorno −R\$ 46,79\nAgendado/);
  assert.match(semNbsp(calendario.innerHTML), /Caixa do dia \+R\$ 4\.953,21/);
});

// Achado de revisão automatizada no PR: o guarda de renderTimeline checava
// `!tlCanvas`, e um mês sem timeline zera `mTimeline.innerHTML` — no render
// seguinte, `setElements` reconsulta esse host (ainda vazio no instante da
// consulta, antes deste render reconstruir o canvas) e `tlCanvas` vira `null`
// PARA SEMPRE, mesmo que o `tl` do mês seguinte seja válido.
test('Fluxo do mês volta a desenhar depois de um mês sem timeline (guarda por mTimeline, não por tlCanvas)', () => {
  const { api } = loadMes();
  class TimelineHost {
    constructor() {
      // Estado inicial real: o partial já traz <canvas id="tl-canvas"> antes
      // de qualquer render em JS.
      this._html = '<div class="card chart-card"><canvas id="tl-canvas"></canvas></div>';
    }
    get innerHTML() { return this._html; }
    set innerHTML(html) { this._html = html; }
    querySelector(sel) {
      return sel === 'canvas' && this._html.includes('<canvas') ? {} : null;
    }
  }
  const timelineHost = new TimelineHost();
  const validTl = { month: '2026-08', days: [{ day: 1, income: 100000, expense: 0, cash: 100000 }] };

  // `api.render` — não `api.setElements` + `api.renderTimeline` separados —
  // porque o wrapper de teste de `setElements` sempre injeta um canvas de
  // fallback (`canvas: elements.canvas || canvas`), o que mascararia
  // exatamente o caminho de produção (`_renderMes` em dashboard.js chama
  // `window.MesView.render({...}, json, opts)` sem `canvas` nenhum). `render`
  // usa o `setElements` INTERNO de mes.js, sem esse fallback.
  const renderMonth = tl => api.render({ timeline: timelineHost }, { timeline: tl });

  // 1) Mês com timeline válida — como no primeiro render real da página.
  renderMonth(validTl);
  assert.match(timelineHost.innerHTML, /tl-canvas/, 'primeiro render deveria montar o canvas');

  // 2) Mês seguinte sem timeline (fetchDailyTimeline falhou no backend) — o
  // host é esvaziado.
  renderMonth(null);
  assert.equal(timelineHost.innerHTML, '', 'mês sem timeline deveria limpar o host');

  // 3) Mês seguinte com timeline válida de novo. `setElements` roda ANTES
  // deste render, sobre o host ainda vazio do passo 2.
  renderMonth(validTl);
  assert.match(timelineHost.innerHTML, /tl-canvas/,
    'o gráfico não voltou depois de um mês sem timeline — guard preso em tlCanvas nulo');
});

test('o canvas de Fluxo recebe resumo textual adjacente com valores', () => {
  const { api, host } = loadMes();
  api.renderTimeline({ month: '2026-08', days: [{ day: 1, income: 100000, expense: 25000, cash: 75000, isForecast: true }] });
  assert.match(host.innerHTML, /<canvas[\s\S]*?<p class="sr-only chart-summary">[\s\S]*?<\/p>/,
    'canvas sem resumo textual adjacente');
  assert.match(semNbsp(host.innerHTML), /Dia 1 agendado: receita R\$ 1\.000,00/);
});

// Setembro/2026 em fixture sintético: 🩺 Plano de Saúde Exemplo ficou −R$ 600,00 (o reembolso chegou
// antes do pagamento). A despesa é líquida (`actual/fluxo.js`), então um grupo
// pode ser negativo — e segmento negativo não se desenha. A barra reparte só o
// que é positivo (larguras somam 100%) e uma nota dá nome ao resto, para que a
// barra − a nota feche na Despesa do cabeçalho.
test('Destino com grupo negativo: barra reparte o positivo e a nota nomeia o abatimento', () => {
  const { api } = loadMes();
  const destino = new DestinoHost();
  api.setElements({ host: destino, hosts: { destino } });
  api.renderDestino({
    income: [{ value: 1000000 }],
    spending: [
      { group: '🏠 Moradia', value: 300000 },
      { group: '🍽️ Alimentação', value: 100000 },
      { group: '❤️ Saúde', value: -60000 },
    ],
    category: [
      { group: '🏠 Moradia', category: 'Aluguel', value: 300000 },
      { group: '🍽️ Alimentação', category: 'Mercado', value: 100000 },
      { group: '❤️ Saúde', category: '🩺 Plano de Saúde Exemplo', value: -60000 },
    ],
    buckets: { '🏠 Moradia': 'fixed', '🍽️ Alimentação': 'fixed', '❤️ Saúde': 'fixed' },
    totals: { income: 1000000, expense: 340000 },
  });

  const html = semNbsp(destino.innerHTML);
  assert.match(html, /Despesa<\/span><span class="destino-hd-lbl-short">Despesa<\/span><\/div><div class="destino-hd-val">R\$ 3\.400,00/);
  const segs = destino.bar.querySelectorAll('.destino-seg');
  assert.equal(segs.length, 2, 'grupo negativo não vira segmento');
  assert.match(segs[0].getAttribute('aria-label'), /75,0%/);
  assert.match(segs[1].getAttribute('aria-label'), /25,0%/);
  assert.match(html, /class="dtable-note [^"]*destino-note"[^>]*>[^<]*Voltou mais do que se gastou no mês em ❤️ Saúde \(\+R\$ 600,00\)/);
  // O percentual é da barra (R$ 4.000,00), não da Despesa do cabeçalho: o texto
  // diz qual é a base, e o leitor de tela recebe a conta que fecha no cabeçalho.
  assert.match(html, /aria-label="Despesa de R\$ 3\.400,00: R\$ 4\.000,00 na rosca menos R\$ 600,00 de abatimento maior que o gasto, dividida por grupo"/);
  assert.match(segs[0].getAttribute('data-tooltip'), /\(75,0% dos grupos com gasto\)$/);
  assert.doesNotMatch(html, /% da despesa/);
});

test('Destino sem grupo negativo: percentual da despesa, com vírgula, por grupo', () => {
  const { api } = loadMes();
  const destino = new DestinoHost();
  api.setElements({ host: destino, hosts: { destino } });
  api.renderDestino({
    income: [{ value: 1000000 }],
    spending: [{ group: '🏠 Moradia', value: 300000 }, { group: '🍽️ Alimentação', value: 100000 }],
    category: [
      { group: '🏠 Moradia', category: 'Aluguel', value: 300000 },
      { group: '🍽️ Alimentação', category: 'Mercado', value: 100000 },
    ],
    buckets: { '🏠 Moradia': 'fixed', '🍽️ Alimentação': 'guiltFree' },
    totals: { income: 1000000, expense: 400000 },
  });
  const html = semNbsp(destino.innerHTML);
  assert.match(html, /aria-label="Despesa de R\$ 4\.000,00 dividida por grupo"/);
  assert.match(destino.bar.querySelectorAll('.destino-seg')[0].getAttribute('data-tooltip'),
    /\(75,0% da despesa\)$/);
});

test('Destino: cada grupo é um link para as Transações do mês exibido, sem expansor nem drill', () => {
  const { api } = loadMes();
  const destino = new DestinoHost();
  api.setElements({ host: destino, hosts: { destino } });
  const flow = {
    income: [{ value: 1000000 }],
    spending: [
      { group: 'Moradia', groupId: 'g-casa', value: 249000 },
      { group: 'Livre', groupId: 'g livre', value: 581000 },
      { group: null, groupKind: 'uncategorized', groupId: null, value: 10000 },
    ],
    category: [],
    buckets: {},
    totals: { income: 1000000, expense: 840000 },
  };
  api.renderDestino(flow);
  const links = destino.legs;
  assert.equal(destino.bar.tagName, 'NAV');
  assert.equal(links.length, 3);
  assert.deepEqual(links.map(link => link.getAttribute('href')),
    ['/transacoes?grupo=g%20livre', '/transacoes?grupo=g-casa', '/transacoes?grupo=sem-grupo']);
  assert.match(semNbsp(links[1].getAttribute('aria-label')), /Moradia.*R\$ 2\.490,00.*29,6% da despesa/);
  assert.equal(links[1].getAttribute('aria-expanded'), null);
  assert.doesNotMatch(destino.innerHTML, /destino-expand|destino-more|destino-drill|<details|aria-expanded|aria-controls/);
});

test('Destino: mês passado leva o recorte de datas; Outros e folha vão sem filtro de grupo', () => {
  const { api } = loadMes();
  const destino = new DestinoHost();
  api.setElements({ host: destino, hosts: { destino } });
  const spending = Array.from({ length: 7 }, (_, i) => ({ group: `G${i + 1}`, groupId: `id${i + 1}`, value: (9 - i) * 10000 }));
  api.render({ destino }, { expenseFlow: { income: [{ value: 5000000 }], spending, category: [], buckets: {},
    totals: { income: 5000000, expense: spending.reduce((sum, r) => sum + r.value, 0) } } },
  { regime: 'closed', month: '2026-02' });
  const hrefs = destino.legs.map(link => link.getAttribute('href').replaceAll('&amp;', '&'));
  assert.equal(hrefs.length, 6);
  assert.equal(hrefs[0], '/transacoes?grupo=id1&de=2026-02-01&ate=2026-02-28');
  assert.equal(hrefs[5], '/transacoes?de=2026-02-01&ate=2026-02-28', 'Outros: sem filtro de grupo');
});

test('Destino: legenda sempre inclui valores e nomes de todas as fatias', () => {
  // Antes da medição (e sem layout, como aqui) vale o corte por percentual: a
  // fatia de até 8% não tem espaço para o nome e já nasce na legenda.
  const { api } = loadMes();
  const destino = new DestinoHost();
  api.setElements({ host: destino, hosts: { destino } });
  api.renderDestino({
    income: [{ value: 1000000 }],
    spending: [{ group: 'Moradia', value: 930000 }, { group: 'Farmácia', value: 70000 }],
    category: [],
    buckets: { Moradia: 'fixed', 'Farmácia': 'fixed' },
    totals: { income: 1000000, expense: 1000000 },
  });
  assert.deepEqual(destino.legs.map(leg => leg.hidden), [false, false]);
  assert.match(destino.innerHTML, /Farmácia/);
  assert.match(semNbsp(destino.innerHTML), /R\$ 700,00/);
  assert.equal(destino.legend.hidden, false);
});

test('Fluxo identifica resultado e caixa do dia separadamente quando há empréstimo', () => {
  const { api, charts, host } = loadMes();
  api.renderTimeline(EMPRESTIMO);
  assert.match(host.innerHTML, /Resultado do dia/);
  const lines = Array.from(charts[0].config.options.plugins.tooltip.callbacks.label({ dataIndex: 0 })).map(semNbsp);
  assert.ok(lines.includes('Caixa do dia  +R$ 9.800,00'));
  assert.ok(lines.includes('Resultado do dia  −R$ 200,00'));
});

test('Destino: sem corte por pilar, cores estáveis por grupo e independentes do pilar', () => {
  const { api } = loadMes();
  const flow = pillar => ({
    income: [{ value: 1000000 }],
    spending: [{ group: 'Moradia', value: 300000 }, { group: 'Lazer', value: 200000 }],
    category: [], buckets: { Moradia: pillar, Lazer: pillar }, totals: { income: 1000000, expense: 500000 },
  });
  const bar = html => html.match(/<nav class="destino-bar"[\s\S]*?<\/nav>/)[0];
  const cores = html => [...bar(html).matchAll(/rpt-dot" style="background:([^"]+)"/g)].map(m => m[1]);
  const a = new DestinoHost(); api.setElements({ host: a, hosts: { destino: a } }); api.renderDestino(flow('fixed'));
  const b = new DestinoHost(); api.setElements({ host: b, hosts: { destino: b } }); api.renderDestino(flow('guiltFree'));
  assert.doesNotMatch(a.innerHTML, /chip-tog|Por pilar|destino-chips/);
  assert.deepEqual(cores(a.innerHTML), cores(b.innerHTML), 'a cor segue o grupo, não o pilar');
  assert.equal(new Set(cores(a.innerHTML)).size, 2, 'cores distintas por grupo');
  const colors = api._assignColors(['["name","Moradia"]', '["name","Lazer"]']);
  assert.notEqual(colors['["name","Moradia"]'], colors['["name","Lazer"]']);
  assert.deepEqual(api._assignColors(['["name","Lazer"]', '["name","Moradia"]']), colors, 'independe da ordem');
});

test('Destino: cinco maiores grupos + Outros, sem expansão e com altura estável', () => {
  const { api, charts } = loadMes();
  const destino = new DestinoHost();
  api.setElements({ host: destino, hosts: { destino } });
  const spending = Array.from({ length: 11 }, (_, i) => ({ group: `G${i + 1}`, value: (12 - i) * 10000 }));
  api.renderDestino({
    income: [{ value: 5000000 }], spending, category: spending.map(r => ({ group: r.group, category: 'C', value: r.value })),
    buckets: {}, totals: { income: 5000000, expense: spending.reduce((sum, r) => sum + r.value, 0) },
  });
  assert.equal(destino.segs.length, 6, 'cinco grupos + Outros; nada escondido');
  assert.equal(charts[0].config.data.datasets[0].data.length, 6, 'cinco fatias + Outros');
  assert.match(semNbsp(destino.innerHTML), /destino-leg-lbl">Outros</);
  assert.doesNotMatch(semNbsp(destino.innerHTML), /Ver os 11 grupos|Outros · \d+ grupos/);
  assert.doesNotMatch(destino.innerHTML, /destino-more|destino-expand/);
  // Seis grupos: o sexto também vira "Outros" (a regra é 5 + o resto).
  const six = spending.slice(0, 6);
  api.renderDestino({ income: [{ value: 5000000 }], spending: six, category: [], buckets: {},
    totals: { income: 5000000, expense: six.reduce((sum, r) => sum + r.value, 0) } });
  assert.equal(destino.segs.length, 6);
  assert.match(destino.innerHTML, /destino-leg-lbl">Outros</);
});

test('resumo: rótulos curtos de uma palavra acompanham os longos no mesmo cabeçalho', () => {
  const { api } = loadMes();
  const cell = (html, cls) => html.match(new RegExp(`${cls}[^>]*>([^<]*)<`))?.[1];

  const superavit = semNbsp(api._renderDestinoHeader({ totals: { income: 800000, expense: 500000 }, partial: false }));
  assert.equal(cell(superavit, 'destino-hd-lbl-short'), 'Receita');
  assert.match(superavit, /destino-hd-lbl-short">Despesa</);
  assert.match(superavit, /destino-hd-lbl-short">Superávit</);
  assert.match(superavit, /destino-hd-lbl-full">Superávit do mês</, 'o desktop segue com o rótulo longo');

  const deficit = semNbsp(api._renderDestinoHeader({ totals: { income: 0, expense: 100 }, partial: false }));
  assert.match(deficit, /destino-hd-lbl-short">Déficit</);

  const neutro = semNbsp(api._renderDestinoHeader({ totals: { income: 0, expense: 100 }, partial: true }));
  assert.match(neutro, /destino-hd-lbl-short">Resultado</, 'regime em andamento usa o rótulo neutro');
});

test('resumo: título visível "Resumo" e o mês só no nome acessível, nos dois idiomas', () => {
  for (const [locale, visible, aria] of [
    ['pt-BR', 'Resumo', 'Resumo de setembro'],
    ['en', 'Summary', 'Summary for september'],
  ]) {
    const { api, host } = loadMes(locale);
    const resumo = { innerHTML: '', hidden: true };
    api.render({ resumo, destino: host }, { expenseFlow: { income: [], spending: [], totals: { income: 10, expense: 5 } } },
      { regime: 'closed', month: '2026-09' });
    assert.match(resumo.innerHTML,
      new RegExp(`<h2 class="rpt-title dash-summary-title" aria-label="${aria}">${visible}</h2>`));
    assert.doesNotMatch(resumo.innerHTML, /sec-title/);
  }
});

test('timeline vazia depois de um gráfico válido destrói a instância anterior', () => {
  const { api, charts, host } = loadMes();
  api.renderTimeline({ month: '2026-10', days: [{ day: 1, income: 10000, expense: 2000, cash: 8000 }] });
  assert.equal(charts.length, 1);
  assert.equal(charts[0].destroyed, false);

  api.renderTimeline({ month: '2026-11', days: [] });
  assert.equal(charts[0].destroyed, true, 'o gráfico do render anterior não fica vivo com o host vazio');
  assert.equal(host.innerHTML, '');

  api.renderTimeline(null);
  assert.equal(charts.length, 1, 'sem dados não nasce gráfico novo');
});

/** Monta o host do card de Despesas e renderiza a vista (o Sankey agora vive
 * no MESMO card da rosca, atrás do alternador Grupos | Fluxo). */
function renderDestinoFlow(api, flow, opts) {
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, opts);
  return host;
}

test('Fluxo do dinheiro: Sankey em SVG com legenda, valor e percentual em cada destino', () => {
  const { api } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [{ group: 'Receitas', value: 900000 }],
    spending: [
      { group: '🏠 Moradia', groupKind: 'name', value: 300000 },
      { group: '🍽️ Alimentação', groupKind: 'name', value: 200000 },
      { group: '🚗 Transporte', groupKind: 'name', value: 100000 },
      { group: '❤️ Saúde', groupKind: 'name', value: 50000 },
      { group: '🎮 Lazer', groupKind: 'name', value: 40000 },
      { group: '🛍️ Compras', groupKind: 'name', value: 30000 },
      { group: 'Outros', groupKind: 'name', value: 10000 },
    ],
    totals: { income: 900000, expense: 730000 },
  };
  api.render({ destino: host }, { expenseFlow: flow }, {
    monthResult: { income: 900000, expense: 730000, result: 170000 },
    allocation: { parcels: { investment: 90000, savings: 30000 } },
  });
  assert.match(host.innerHTML, /mf-svg/);
  assert.match(host.innerHTML, /Fluxo do dinheiro/);
  assert.equal((host.innerHTML.match(/class="mf-leg mf-leg--group"/g) || []).length, 6,
    '5 grupos + Outros');
  assert.equal((host.innerHTML.match(/mf-lbl-name">Outros</g) || []).length, 1, 'Outros não duplica no Sankey');
  assert.match(semNbsp(host.innerHTML), /Moradia: R\$ 3\.000,00 · 33,3% do fluxo/);
  assert.match(semNbsp(host.innerHTML), /Investimento: R\$ 900,00 · 10,0% do fluxo/);
  assert.match(semNbsp(host.innerHTML), /Ficou no saldo/);
  assert.equal((host.innerHTML.match(/mf-lbl--group mf-lbl--dst/g) || []).length, 6,
    'os destinos têm rótulo direto na ponta direita');
  assert.match(semNbsp(host.innerHTML), /<small class="mf-lbl-pct">33,3%<\/small>/);

  api.render({ destino: host }, { expenseFlow: null }, {});
  assert.match(host.innerHTML, /Sem dados neste período/);
});

test('Fluxo do dinheiro: todo token de cor das fontes e destinos existe em app.css', () => {
  const { api, ink } = loadMes();
  const tokens = api._moneyFlowColorTokens;
  assert.ok(tokens, 'os tokens do Sankey ficam expostos à superfície de teste');
  for (const [key, token] of Object.entries(tokens)) {
    assert.notEqual(ink.token(token), '', `${key}: ${token} precisa existir em web/app.css`);
  }
  assert.notEqual(tokens.deficit, tokens.income, 'o déficit não veste a mesma variável da receita');
});

test('Fluxo do dinheiro: déficit usa o vermelho negativo, não o azul da receita', () => {
  const { api, ink } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [{ group: 'Receitas', value: 100000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 150000 }],
    totals: { income: 100000, expense: 150000 },
  };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, {
    regime: 'current',
    monthResult: { income: 100000, expense: 150000 },
  });

  const colorOf = pattern => (host.innerHTML.match(pattern) || [])[1];
  const income = colorOf(/mf-leg--income[\s\S]*?background:(#[0-9a-fA-F]{6})/);
  const deficit = colorOf(/mf-leg--deficit[\s\S]*?background:(#[0-9a-fA-F]{6})/);
  assert.equal(deficit, ink.token('--red-h'), 'a legenda do déficit usa o vermelho negativo do app');
  assert.notEqual(deficit, income, 'déficit e receita não podem ter a mesma cor');
  assert.equal(colorOf(/mf-node--deficit[^>]*fill="(#[0-9a-fA-F]{6})"/), deficit,
    'o nó do déficit no Sankey repete a cor da legenda');
});

test('Fluxo do dinheiro: nota do déficit avisa que o mês está em andamento só no mês corrente', () => {
  const { api } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [{ group: 'Receitas', value: 100000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 150000 }],
    totals: { income: 100000, expense: 150000 },
  };
  const opts = { monthResult: { income: 100000, expense: 150000 } };

  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, { ...opts, regime: 'current' });
  assert.match(semNbsp(host.innerHTML),
    /O mês está em andamento; até agora a despesa passou a receita em R\$ 500,00, e a diferença saiu do saldo\./);

  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, { ...opts, regime: 'closed' });
  assert.match(semNbsp(host.innerHTML),
    /A despesa passou a receita em R\$ 500,00; a diferença saiu do saldo\./);
  assert.doesNotMatch(semNbsp(host.innerHTML), /em andamento/, 'mês fechado mantém a nota atual');
});

test('Fluxo do dinheiro: fontes de receita em três colunas com nó central', () => {
  const { api, ink } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [
      { source: 'Salário', account: 'Conta', value: 600000 },
      { source: 'Freelance', account: 'Conta', value: 200000 },
      { source: 'Freelance', account: 'Outra conta', value: 100000 },
    ],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 400000 }],
    totals: { income: 900000, expense: 400000 },
  };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, {
    monthResult: { income: 900000, expense: 400000 },
  });

  const html = host.innerHTML;
  assert.match(html, /mf-center-lbl/, 'há um rótulo no nó central');
  assert.match(semNbsp(html), /Receitas[\s\S]*?R\$ 9\.000,00/, 'o total fica no rótulo do centro');
  assert.equal((html.match(/mf-leg--src/g) || []).length, 2, 'as contas de Freelance viram uma fonte só');
  assert.match(html, /mf-sec-hd">De onde veio</);
  assert.match(html, /mf-sec-hd">Para onde foi</);
  assert.match(semNbsp(html), /Salário: R\$ 6\.000,00 · 66,7% do fluxo/, 'faixa e legenda dão valor e percentual');

  const fills = [...html.matchAll(/mf-node--source[^>]*fill="(#[0-9a-fA-F]{6})"/g)].map(match => match[1]);
  assert.equal(fills.length, 2);
  assert.equal(new Set(fills).size, 2, 'cada fonte de receita tem cor própria');
  assert.notEqual(fills[0], ink.token('--red-h'), 'fonte de receita não usa o vermelho do déficit');
});

test('Fluxo do dinheiro: uma única fonte mantém o desenho de duas colunas', () => {
  const { api } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 500000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 200000 }],
    totals: { income: 500000, expense: 200000 },
  };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, {
    monthResult: { income: 500000, expense: 200000 },
  });

  assert.match(host.innerHTML, /mf-svg/);
  assert.doesNotMatch(host.innerHTML, /mf-node--center/, 'sem nó central quando há uma fonte só');
  assert.doesNotMatch(host.innerHTML, /mf-center-lbl/);
  assert.equal((host.innerHTML.match(/mf-leg--src/g) || []).length, 1);
});

test('Fluxo do dinheiro: déficit é fonte vermelha que entra no nó central', () => {
  const { api, ink } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 100000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 150000 }],
    totals: { income: 100000, expense: 150000 },
  };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, {
    monthResult: { income: 100000, expense: 150000 },
  });

  assert.match(host.innerHTML, /mf-node--center/);
  const band = host.innerHTML.match(/mf-band--deficit[^>]*fill="(#[0-9a-fA-F]{6})"/);
  assert.ok(band, 'a faixa do déficit sai da fonte para o centro');
  assert.equal(band[1], ink.token('--red-h'));
});

/** Rótulo do nó central isolado: o valor entre o nome e o fim do rótulo. */
function centerLabel(html) {
  return semNbsp(html).match(/<span class="mf-center-lbl"[\s\S]*?<\/b><\/span>/)[0];
}

test('Fluxo do dinheiro: rótulo central mostra a receita, não o déficit somado às fontes', () => {
  const { api } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [
      { source: 'Salário', account: 'Conta', value: 100000 },
      { source: 'Freelance', account: 'Conta', value: 20000 },
    ],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 150000 }],
    totals: { income: 120000, expense: 150000 },
  };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, {
    monthResult: { income: 120000, expense: 150000 },
  });

  const label = centerLabel(host.innerHTML);
  assert.match(label, /R\$ 1\.200,00/, 'o rótulo é a receita do mês');
  assert.doesNotMatch(label, /R\$ 1\.500,00/, 'o déficit não é receita');
  assert.match(host.innerHTML, /mf-band--deficit/, 'o déficit continua como fonte para o desenho fechar');
});

test('Fluxo do dinheiro: rótulo central ignora estornos de grupo', () => {
  const { api } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 100000 }],
    spending: [
      { group: '🏠 Moradia', groupKind: 'name', value: 40000 },
      { group: '🎮 Lazer', groupKind: 'name', value: -20000 },
    ],
    totals: { income: 100000, expense: 20000 },
  };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, {
    monthResult: { income: 100000, expense: 20000 },
  });

  const label = centerLabel(host.innerHTML);
  assert.match(label, /R\$ 1\.000,00/, 'o rótulo é a receita do mês');
  assert.doesNotMatch(label, /R\$ 1\.200,00/, 'o estorno devolvido não é receita');
  assert.match(host.innerHTML, /mf-band--refunds/, 'o estorno continua como fonte');
});

test('Fluxo do dinheiro: tons das fontes de receita são distintos e o ajuste da folha tem cor própria', () => {
  const { api, ink } = loadMes();
  const host = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const flow = {
    income: [['Salário', 500000], ['Freelance', 200000], ['Aluguel', 150000],
      ['Dividendos', 100000], ['Bônus', 50000]].map(([source, value]) => ({ source, account: 'Conta', value })),
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 300000 }],
    totals: { income: 1000000, expense: 300000 },
  };
  api.setElements({ hosts: { destino: host } });
  api.renderDestino(flow, {
    monthResult: { income: 1020000, expense: 300000 },
  });

  const html = host.innerHTML;
  const fills = pattern => [...html.matchAll(pattern)].map(match => match[1]);
  const categories = fills(/mf-node--source mf-node--income[^>]*fill="(#[0-9a-fA-F]{6})"/g);
  const payroll = fills(/mf-node--source mf-node--payroll[^>]*fill="(#[0-9a-fA-F]{6})"/g);

  assert.equal(categories.length, 5, '4 categorias + Outras receitas');
  assert.equal(new Set(categories).size, 5, 'cada categoria tem um tom próprio');
  assert.equal(categories.at(-1), ink.token('--muted'), 'Outras receitas fica no neutro');
  assert.deepEqual(payroll, [ink.token('--income-adjust')], 'o ajuste da folha tem cor própria');
  assert.equal(categories.includes(ink.token('--red-h')), false, 'nenhuma fonte de receita usa o vermelho do déficit');
});

test('Fluxo do dinheiro: botão ⇄ alterna Grupos | Fluxo no cabeçalho do card', () => {
  const { api } = loadMes();
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 900000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 300000 }],
    totals: { income: 900000, expense: 300000 },
  };
  const opts = { monthResult: { income: 900000, expense: 300000 } };
  const groups = renderDestinoFlow(api, flow, opts);
  assert.match(groups.innerHTML, /data-dest-view="groups"/);
  assert.match(groups.innerHTML, /class="dash-dest-toggle" aria-pressed="false" aria-label="Ver fluxo do dinheiro"/);
  assert.match(groups.innerHTML, /dash-dest-toggle[\s\S]*<svg[\s\S]*<\/svg><\/button>/);
  assert.doesNotMatch(groups.innerHTML, /dash-dest-tab|flow-tabs[^>]*aria-label="Visões/,
    'o segundo seletor de texto não existe mais');
  assert.match(groups.innerHTML, /dash-dest-title--groups/);
  assert.match(groups.innerHTML, /dash-dest-title--flow/);

  const flowView = renderDestinoFlow(api, flow, { ...opts, view: 'flow' });
  assert.match(flowView.innerHTML, /data-dest-view="flow"/);
  assert.match(flowView.innerHTML, /class="dash-dest-toggle" aria-pressed="true" aria-label="Ver despesas por grupo"/);
});

test('Fluxo do dinheiro: mesma cor por grupo na rosca, nas barras e no Sankey', () => {
  const { api } = loadMes();
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 900000 }],
    spending: [
      { group: '🏠 Moradia', groupKind: 'name', value: 300000 },
      { group: '🍽️ Alimentação', groupKind: 'name', value: 200000 },
      { group: '🛍️ Compras', groupKind: 'name', value: 100000 },
    ],
    totals: { income: 900000, expense: 600000 },
  };
  const host = renderDestinoFlow(api, flow, { monthResult: { income: 900000, expense: 600000 } });
  const html = host.innerHTML;
  const barBlock = html.match(/<nav class="destino-bar"[\s\S]*?<\/nav>/)[0];
  // Com emoji, o nome vem em duas partes (coluna de ícone e texto).
  const bar = Object.fromEntries([...barBlock.matchAll(
    /rpt-dot" style="background:([^"]+)"[\s\S]*?destino-leg-lbl">([\s\S]*?)<span class="destino-leg-track/g)]
    .map(m => [m[2].replace(/<[^>]+>/g, '').trim(), m[1]]));
  const sankey = Object.fromEntries([...html.matchAll(
    /mf-lbl--group mf-lbl--dst"[^>]*>[\s\S]*?mf-lbl-dot" style="background:([^"]+)"[\s\S]*?mf-lbl-name">([^<]+)</g)]
    .map(m => [m[2], m[1]]));
  for (const label of ['🏠 Moradia', '🍽️ Alimentação', '🛍️ Compras']) {
    assert.ok(bar[label], `o grupo ${label} está na rosca`);
    assert.equal(sankey[label], bar[label], `${label} tem a MESMA cor nos dois modos`);
  }
  assert.equal(new Set(Object.values(sankey)).size, 3, 'cada grupo mantém uma cor própria');
});

test('Fluxo do dinheiro: sobra vira destino "Ficou no saldo" no verde', () => {
  const { api, ink } = loadMes();
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 900000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 300000 }],
    totals: { income: 900000, expense: 300000 },
  };
  const host = renderDestinoFlow(api, flow, { monthResult: { income: 900000, expense: 300000 } });
  const html = host.innerHTML;
  assert.match(html, /mf-lbl--unspent mf-lbl--dst/);
  assert.match(html, /mf-lbl--unspent[\s\S]*?mf-lbl-name">Ficou no saldo</);
  assert.ok(html.includes(ink.token('--green-txt')), 'o rótulo e o nó usam o verde de texto');
  assert.match(semNbsp(html), /Ficou no saldo<[\s\S]*?R\$ 6\.000,00/);
});

test('Fluxo do dinheiro: déficit mantém "Saiu do saldo" como fonte vermelha', () => {
  const { api } = loadMes();
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 100000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 150000 }],
    totals: { income: 100000, expense: 150000 },
  };
  const host = renderDestinoFlow(api, flow, { regime: 'current', monthResult: { income: 100000, expense: 150000 } });
  assert.match(host.innerHTML, /mf-lbl--deficit mf-lbl--src/);
  assert.match(host.innerHTML, /mf-lbl--deficit[\s\S]*?mf-lbl-name">Saiu do saldo</);
  assert.match(host.innerHTML, /mf-note[\s\S]*?O mês está em andamento/);
});

test('Fluxo do dinheiro: telefone tem listas compactas com nome e valor, sem percentual', () => {
  const { api } = loadMes();
  const flow = {
    income: [{ source: 'Salário', account: 'Conta', value: 900000 }],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 300000 }],
    totals: { income: 900000, expense: 300000 },
  };
  const host = renderDestinoFlow(api, flow, { monthResult: { income: 900000, expense: 300000 } });
  const lists = host.innerHTML.match(/<div class="mf-legends mf-legends--mobile">[\s\S]*<\/section><\/div>/);
  assert.ok(lists, 'as duas listas do telefone existem no modo Fluxo');
  assert.match(lists[0], /De onde veio/);
  assert.match(lists[0], /Para onde foi/);
  assert.match(lists[0], /mf-leg-lbl">🏠 Moradia</);
  assert.match(semNbsp(lists[0]), /R\$ 3\.000,00/);
  assert.doesNotMatch(lists[0], /mf-leg-pct/, 'no telefone a lista é só nome + valor');
});
