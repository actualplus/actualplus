// @ts-check
'use strict';
(function () {

var Charts = window.Charts;
var Model = window.ForecastModel.createForLocale(window.Locale);
// Totais por base: o mesmo módulo que o servidor usa (web/forecast-totais-model.js).
var Totais = window.ForecastTotaisModel;
var t = function (key, params) { return window.Locale.tSafe('forecast:' + key, params || {}); };
var tx = function (key, params) { return esc(t(key, params)); };

// ─── DOM REFS ────────────────────────────────────────────────────────────────
var fcLoading, fcError, fcContent, fcHead, fcPeriod, fcBase, fcScenario, fcCompare, fcCenOpen, fcCanvasAcum,
    fcSummaryAcum, fcChartAcumCard, fcCanvasRd, fcSummaryRd, fcChartRdCard,
    fcCanvasB4, fcSummaryB4, fcChartB4Card,
    fcCanvasNw, fcSummaryNw, fcChartNwCard,
    fcGrade, fcOneoffs, fcDiverg, fcProjecao;
/** @type {HTMLElement|null} */ var fcB4Legend = null;

var _loader = createPageLoader({
  loading: function () { return fcLoading; },
  error: function () { return fcError; },
  content: function () { return fcContent; },
});
var _chartAcum  = null;
var _chartRd    = null;
var _chartB4    = null;
var _chartNw    = null;
/** @typedef {import('./data-contract').DataSuccess<'/api/forecast'>} ForecastData */
/** @type {ForecastData|null} */ var _lastData = null;
// Cenário da última renderização completa: trocar só a visão do quadro de 60
// dias reaproveita este cálculo em vez de refazer a página.
var _lastScenario = null;
// Payload da última renderização das parcelas: a paginação e o "Mostrar
// todas" materializam o resto a partir daqui, sem guardar HTML oculto.
var _instData   = null;
// Visão da tabela de 60 dias: `CASH_VIEW_BANK` = saldo bancário somado (a
// padrão: é a que diz quando o dinheiro falta), `CASH_VIEW_CASH` = caixa (contas
// do orçamento, com cartões), senão o id de uma conta bancária.
var CASH_VIEW_BANK = 'bancos';
var CASH_VIEW_CASH = 'caixa';
var _cashView = CASH_VIEW_BANK;
// Linhas por página do quadro de 60 dias. Até 60 dias de eventos (às vezes dois
// deles no mesmo dia) deixavam a página muito longa: o corte é só de exibição,
// os dados já estão em memória e nenhuma linha sai do DOM.
var PRJ_PAGE_SIZE = 15;
// Parcelas futuras: meses por página e parcelas visíveis de cada mês antes do
// "Mostrar todas". O DOM recebe só a página e os primeiros itens; o restante é
// criado ao paginar ou ao clicar, a partir do payload em memória.
var INST_MONTH_PAGE_SIZE = 12;
var INST_ITEM_PAGE_SIZE = 10;

// Mesmos pilares/cores do Histórico Big-4 do Plano Consciente (plano.js) —
// identidade da entidade não muda de cor entre páginas (padrão dataviz).
var FC_B4_PILLARS = [
  { key: 'fixed',      label: pillarLabel('fixed'),      colorKey: '--seg-fixos', mode: 'cap'   },
  { key: 'guiltFree',  label: pillarLabel('guiltFree'),  colorKey: '--seg-guilt', mode: 'cap'   },
  { key: 'savings',    label: pillarLabel('savings'),    colorKey: '--seg-res',  mode: 'floor' },
  { key: 'investment', label: pillarLabel('investment'), colorKey: '--seg-inv',  mode: 'floor' },
];
var FC_B4_OUTROS_KEY = '--seg-other';
var FC_B4_LIVRE_KEY = '--seg-free-mark';

// Buckets Ramit da grade mês a mês — mesma identidade de cor do Big-4 projetado
// (a entidade não muda de cor entre gráficos). Ordem espelha FC_BUCKET_ORDER do
// backend (actual/forecast.js).
var FC_BUCKETS = [
  { key: 'fixos',  label: pillarLabel('fixos') },
  { key: 'guilt',  label: pillarLabel('guilt') },
  { key: 'res',    label: pillarLabel('res')   },
  { key: 'inv',    label: pillarLabel('inv')   },
  { key: 'outros', label: t('chart.other')     },
];
// Buckets colapsados no 1º render: Investimentos e Reserva são poucas linhas de
// valor estável, e Outros é despesa não classificada — nenhum dos três é o que
// se olha primeiro. Custos fixos e Gasto livre abrem, que é onde a decisão mora.
var FC_BUCKETS_COLAPSADOS = ['inv', 'res', 'outros'];

// Estado inicial de abertura por bucket, para quem não tem escolha salva. Função
// pura para a regra ficar testável fora do DOM.
function _bucketsAbertosInicial(buckets) {
  var out = {};
  (buckets || []).forEach(function (b) {
    if (FC_BUCKETS_COLAPSADOS.indexOf(b.key) < 0) out[b.key] = true;
  });
  return out;
}
// Ids de categoria desativados no toggle what-if da grade (persistem entre
// re-renders na sessão; ids estáveis, toggle recalcula todos os totais).
var _gradeDisabled = new Set();
// Alternativas de cenário (web/cenario-alternativas.js), cada uma com as suas
// operações: o mesmo estado de sessão das categorias desligadas, comuns a
// todas. Não persiste e não vai para a URL. `_cenarioResults` é o resultado das
// operações da ativa na base carregada — o que o painel lista.
var Alternativas = window.CenarioAlternativas;
var _cenario = Alternativas.create();
var _cenarioSeq = 0;
/** @typedef {{stale?: boolean, op: {id: string, type: string}, [key: string]: unknown}} CenResult */
/** @type {CenResult[]} */
var _cenarioResults = [];
var _cenarioOpen = false;
// Tipo do formulário aberto no painel do cenário: Cancelar devolve o foco ao
// botão que o abriu.
var _cenFormType = null;
// Seletor do botão que abriu o formulário: é para ele que "Cancelar" devolve o foco.
var _cenOpener = null;
// Alternativa que estava ativa quando o formulário abriu: é nela que o rascunho é gravado.
/** @type {string|null} */
var _cenDraftAlt = null;
// Último "remover alternativa" ou "limpar", enquanto ainda pode ser desfeito.
/** @type {{before: {state: typeof _cenario, off: string[]}, list: unknown[], off: string,
 *   message: string}|null} */
var _cenUndo = null;
// Dívidas que Insights pediu para abrir no painel (`CenarioModel.handoff`), uma por vez.
var _cenarioQueue = [];

// Base da projeção: 'orc' = orçado do Actual Budget (padrão); 'proj' = híbrido
// do forecast (agendado quando existe, senão mediana histórica). Rege a página
// inteira, não só a grade — as duas séries vêm no mesmo payload
// (`values`/`valuesBgt`). Não persiste entre visitas de propósito: toda visita
// começa na mesma base, sem estado escondido.
var FC_BASE_ORC = Totais.BASE_ORC;
var FC_BASE_PROJ = Totais.BASE_PROJ;
var _fcBase = FC_BASE_ORC;

// ─── BASE DA PROJEÇÃO ────────────────────────────────────────────────────────
function _fundingReasonText(reason, label) {
  return Model.fundingReason(reason, label);
}

function _resolveBase(data) {
  _fcBase = Totais.baseInicial(data);
}

// Enquanto o seletor não foi tocado, cada payload novo re-resolve a base: a
// primeira carga pode vir do cache stale (sem cobertura) e a revalidação em
// background completa a série, promovendo para Orçado. Depois da escolha do
// usuário, revalidações (stale-while-revalidate, pull-to-refresh) não podem
// desfazê-la em silêncio; só caem para Projetado quando o payload novo não
// oferece mais a série orçada.
var _baseChosen = false;
/** @param {ForecastData} data */
function _resolveBaseOnce(data) {
  if (!_baseChosen) {
    _resolveBase(data);
    return;
  }
  if (!Totais.temOrcado(data)) _fcBase = FC_BASE_PROJ;
}

// Base ativa como booleano — o parâmetro `orc` das funções abaixo. A linha de
// referência da grade roda a mesma aritmética na base OPOSTA, então quem lê
// série não pode consultar `_fcBase` direto.
function _baseOrc() { return _fcBase === FC_BASE_ORC; }

function _chartA11yContext(cen) {
  var base = cen.orc ? t('base.orcado') : t('base.projetado');
  if (cen.envelope) base = t('base.envelope');
  return {
    label: base + (cen.ativo ? t('base.scenarioSuffix') : ''),
    summary: base + (cen.ativo ? t('base.scenarioSuffixComma') : '') + '.',
  };
}

// Nome e equivalente textual nascem no mesmo render e dos mesmos arrays que o
// Chart.js recebe. `rows=[]` também é o caminho único que apaga uma descrição
// anterior quando o gráfico fica indisponível.
function _syncChartA11y(canvas, summary, label, rows) {
  if (canvas && typeof canvas.setAttribute === 'function') canvas.setAttribute('aria-label', label);
  if (summary) summary.textContent = rows.join(' ');
}

// ─── CENÁRIO WHAT-IF ─────────────────────────────────────────────────────────
// Bucket da grade → pilar do Big-4. Mesma classificação, nomes diferentes de
// cada lado (FC_BUCKET_ORDER no servidor, FC_B4_PILLARS aqui).
var FC_BUCKET_TO_PILAR = { fixos: 'fixed', guilt: 'guiltFree', inv: 'investment', res: 'savings' };

// Recalcula o Big-4 projetado a partir dos mesmos bucketVals da grade. O
// servidor deriva os pilares de catData.fc por bucket sobre a receita do mês;
// com uma categoria fora, os percentuais mudam — deixar o gráfico na projeção
// cheia mostraria pilar que não corresponde à grade logo abaixo.
function _big4Scenario(base, bucketVals, months) {
  if (!base || !base.months || base.months.length !== months.length) return base;
  var alvo = {};
  (base.pillars || []).forEach(function (p) { alvo[p.key] = p.target; });
  var modo = {};
  FC_B4_PILLARS.forEach(function (p) { modo[p.key] = p.mode; });

  var novos = base.months.map(function (m, i) {
    var inc = months[i].receita;
    if (inc == null) {
      return {
        ym: m.ym, label: m.label, inc: null,
        fixed: null, guiltFree: null, investment: null, savings: null,
        outros: null, livre: null,
      };
    }
    var amt = function (bk) {
      var value = bucketVals[bk] && bucketVals[bk][i];
      return value == null ? 0 : value;
    };
    // Sem receita não há "%" calculável — pct() devolve 0 com denominador
    // não-positivo, que é a mesma regra do servidor (100% livre inverteria o
    // sinal do pior mês).
    var out = { ym: m.ym, label: m.label, inc: inc };
    var soma = 0;
    Object.keys(FC_BUCKET_TO_PILAR).forEach(function (bk) {
      var key = FC_BUCKET_TO_PILAR[bk];
      var a = amt(bk), p = pct(a, inc), target = alvo[key];
      soma += p;
      if (base.notConfigured?.includes(key)) { out[key] = null; return; }
      out[key] = {
        pct: p, amt: a, target: target,
        ok: inc > 0 && target != null
          && (modo[key] === 'floor' ? a / inc >= target / 100 : a / inc <= target / 100),
      };
    });
    var aOutros = amt('outros'), pOutros = pct(aOutros, inc);
    soma += pOutros;
    out.outros = { pct: pOutros, amt: aOutros };
    out.livre = inc > 0 ? Math.max(0, 100 - soma) : 0;
    return out;
  });
  return { ...base, months: novos };
}

// Dispersão mensal do cenário: soma em quadratura das categorias que continuam
// ligadas. Com uma categoria fora da projeção a banda tem que encolher junto —
// manter a largura da projeção cheia afirmaria uma dúvida que o cenário não
// tem. Payload antigo (cache do service worker) não traz `sigmaByCat`: cai no
// sigma cheio do servidor, que é a largura de antes, não um número inventado.
function _sigmaCenario(data, disabled) {
  var k = data.kpis || {};
  if (!k.sigmaByCat) return k.sigmaMes || 0;
  var soma = 0;
  Object.keys(k.sigmaByCat).forEach(function (id) {
    if (disabled.has(id)) return;
    soma += k.sigmaByCat[id] * k.sigmaByCat[id];
  });
  return Math.round(Math.sqrt(soma));
}

// Meia-largura da banda de incerteza em cada mês. A incerteza de um mês compõe
// ao longo do horizonte: k meses de erro independente acumulam em √k, não em k.
// Subestima de propósito (categorias não são independentes) — a banda é um piso
// da dúvida, e é isso que o rótulo diz.
function _banda(sigma, n) {
  if (!sigma || !n) return null;
  var out = [];
  for (var i = 0; i < n; i++) out.push(Math.round(sigma * Math.sqrt(i + 1)));
  return out;
}

// ─── PATRIMÔNIO SOB O CENÁRIO ────────────────────────────────────────────────
// Recompõe `caixa + ancoraOffBudget + (i+1)·drift + Σ aportes` na base ativa,
// sem os aportes das categorias desligadas.
//
// Roda dentro de `_finishScenario`, e não em `extras`, porque depende de
// `scenario.cumulative` — que só existe depois de a base e as desligadas terem
// sido resolvidas. O drift é fato do servidor e NÃO muda com o toggle: desligar
// uma categoria não faz o banco parar de cobrar juros.
//
// Os valores de aporte saem de `data.buckets`, a mesma fonte que a grade usa e
// que o servidor leu para publicar a série. Uma segunda cópia no payload é como
// as duas pontas divergem.
function _netWorthCenario(data, scenario) {
  var nw = data.netWorthProjection;
  if (!nw || !nw.parts) return null;
  var cum = scenario.cumulative || [];
  if (!cum.length) return nw;
  // Base Projetado sem nada desligado: a série publicada vale como veio.
  if (!scenario.orc && !_gradeDisabled.size && !data.scenarioOps) return nw;

  var p = nw.parts;
  var ids = {};
  (p.aporteCatIds || []).forEach(function (id) { ids[id] = true; });
  var aporteAt = function (i) {
    var total = 0;
    (data.buckets || []).forEach(function (b) {
      (b.groups || []).forEach(function (g) {
        (g.cats || []).forEach(function (c) {
          if (!ids[c.id] || _gradeDisabled.has(c.id)) return;
          var vals = Totais.catValues(c, scenario.orc);
          total += (vals && vals[i]) || 0;
        });
      });
    });
    return total;
  };

  var acc = 0;
  var serie = [p.anchorCash + p.anchorOffBudget];
  for (var i = 0; i < cum.length; i++) {
    // `cum[i]` já é null no mês sem cobertura de orçamento (ver web/forecast-totais-model.js) e
    // continua null daí para a frente. Ler a lacuna do próprio acumulado, e não
    // de `budgetCoverage`, mantém as duas séries parando no mesmo mês.
    if (cum[i] == null) {
      while (serie.length <= cum.length) serie.push(null);
      break;
    }
    acc += aporteAt(i);
    // `offBudgetDelta`: dívida que o cenário paga com caixa (web/cenario-model.js).
    serie.push(cum[i] + p.anchorOffBudget + (p.offBudgetDelta ? p.offBudgetDelta[i] : 0) + p.drift * (i + 1) + acc);
  }
  return { labels: nw.labels, serie: serie, parts: p };
}

// ─── DIVERGÊNCIAS SOB O CENÁRIO ──────────────────────────────────────────────
// O servidor manda a lista inteira ordenada por |Δ|; o corte do top 20 é aqui,
// DEPOIS de tirar as desligadas — senão a 21ª maior nunca subiria para o lugar
// que a categoria excluída deixou vago. O total soma todas as ligadas, não só
// as 20 exibidas.
function _divergCenario(data, disabled) {
  var todas = data.divergences || [];
  // Payload antigo (service worker) vinha só com o top 20 e sem `id`: sem a
  // lista completa, recompor o total daria um número menor que o do servidor.
  var comIds = todas.length > 0 && todas.every(function (d) { return !!d.id; });
  if (!comIds) return { rows: todas.slice(0, 20), totals: data.divTotals || null };

  var ligadas = todas.filter(function (d) { return !disabled.has(d.id); });
  var rows = ligadas.slice().sort(function (a, b) {
    return Math.abs(b.delta) - Math.abs(a.delta);
  }).slice(0, 20);
  var totals = data.divTotals ? Object.assign({}, data.divTotals, {
    fcExp: ligadas.reduce(function (s, d) { return s + d.fcTotal; }, 0),
    bgtExp: ligadas.reduce(function (s, d) { return s + d.bgtTotal; }, 0),
  }) : null;
  return { rows: rows, totals: totals };
}

// No Envelope, o financiamento é um snapshot persistido. O what-if só
// altera o lado projetado: nunca reduz capacidade real nem transforma o
// cenário em um novo financiamento salvo.
function _fundingCenario(data, disabled) {
  var all = data.fundingDivergences || [];
  var months = data.fundingDivMonths || [];
  var canRecompose = all.length > 0 && all.every(function (d) { return !!d.id; });
  if (!canRecompose) return {
    rows: all.slice(0, 20), totals: data.fundingDivTotals || null,
  };
  var valuesById = {};
  (data.buckets || []).forEach(function (bucket) {
    (bucket.groups || []).forEach(function (group) {
      (group.cats || []).forEach(function (cat) {
        valuesById[cat.id] = Totais.catValues(cat, false) || [];
      });
    });
  });
  var adjusted = all.map(function (row) {
    if (!disabled.has(row.id)) return row;
    var values = valuesById[row.id] || [];
    var removed = months.reduce(function (sum, ym) {
      var idx = (data.months || []).findIndex(function (month) { return month.ym === ym; });
      return sum + (idx < 0 ? 0 : (values[idx] || 0));
    }, 0);
    return Object.assign({}, row, {
      forecastTotal: row.forecastTotal - removed,
      gap: row.gap - removed,
    });
  });
  var rows = adjusted.filter(function (row) {
    return !disabled.has(row.id) || row.forecastTotal > 0 || row.fundingTotal !== 0;
  }).sort(function (a, b) { return Math.abs(b.gap) - Math.abs(a.gap); }).slice(0, 20);
  var totals = data.fundingDivTotals ? Object.assign({}, data.fundingDivTotals, {
    forecast: adjusted.reduce(function (sum, row) { return sum + row.forecastTotal; }, 0),
    funded: adjusted.reduce(function (sum, row) { return sum + row.fundingTotal; }, 0),
  }) : null;
  if (totals) totals.gap = totals.forecast - totals.funded;
  return { rows: rows, totals: totals };
}

// ─── AVULSOS E PROJEÇÃO DE 60 DIAS SOB O CENÁRIO ─────────────────────────────
// Linha de categoria desligada continua VISÍVEL, marcada com `off` — sumir com
// ela esconderia justamente o que o cenário está tirando.
function _oneoffsCenario(data, disabled) {
  return (data.oneoffs || []).map(function (o) {
    return Object.assign({}, o, { off: !!(o.catId && disabled.has(o.catId)) });
  });
}

// Acumulado recomposto pulando as linhas excluídas. A âncora é a do próprio
// servidor, recuperada da 1ª linha (`cumulative − amount`) — derivá-la de
// `saldoHoje` daria outro corte de data e a coluna deixaria de bater.
// Saldo bancário por conta com as mesmas categorias desligadas. `undefined` é
// payload sem a leitura (cache antigo); `null` é leitura que falhou.
function _contasCenario(data, disabled) {
  var input = data.accountCash;
  if (!input) return input;
  return window.LiquidezModel.accountCash(Object.assign({}, input, {
    events: input.events.map(function (event) { return window.CenarioModel.withoutCategories(event, disabled); }),
  }));
}

function _projecaoCenario(data, disabled) {
  var linhas = data.projecao || [];
  if (!linhas.length) return linhas;
  var run = linhas[0].cumulative - linhas[0].amount;
  return linhas.map(function (linha) {
    var p = window.CenarioModel.withoutCategories(linha, disabled);
    if (!p.off) run += p.amount;
    return Object.assign(p, { cumulative: run });
  });
}

// Onde a projeção fura o fundo. Na janela diária o juízo é o da soma das contas
// bancárias, com as faturas de cartão, passando do limite do cheque especial
// (`LiquidezModel.firstBelow` sobre `accountCash`, web/liquidez-model.js) — a
// mesma regra que o servidor usa para a linha "Crédito acaba em" da Segurança.
// Aqui ela recebe a leitura por conta do cenário ativo (`cen.contas`, com as
// linhas `off` do what-if).
// Fechamentos mensais só continuam a busca a partir do mês que contém o fim
// da janela, na escala do caixa (piso = caixa de hoje − liquidez); sem a
// leitura por conta (payload antigo ou erro) eles viram fallback explícito de
// precisão reduzida.
function _liquiditySnapshot(data) {
  var L = data.liquidez;
  var disponivel = L && Number.isFinite(L.liquidezDisponivel)
    ? L.liquidezDisponivel : L && L.disponivel;
  var hoje = data.kpis && data.kpis.saldoHoje;
  if (!Number.isFinite(disponivel) || !Number.isFinite(hoje)) return null;
  return { disponivel: disponivel, hoje: hoje };
}

function _runway(data, months, contas) {
  var live = _liquiditySnapshot(data);
  if (!live) return null;
  var disponivel = live.disponivel;
  var hoje = live.hoje;
  var piso = hoje - disponivel;
  var fundo = hoje;
  var bank = contas && contas.bank;
  var dailyAvailable = !!(bank && bank.own)
    && /^\d{4}-\d{2}-\d{2}$/.test(data.asOf || '')
    && /^\d{4}-\d{2}-\d{2}$/.test(data.projecaoFim || '');

  if (dailyAvailable) {
    // O fundo segue na escala do caixa: a mesma queda que o saldo bancário teve.
    fundo = hoje + (bank.own.minimum - bank.opening);
    // Sem limite conhecido não há piso para julgar: a soma dos limites não vira zero.
    var crossing = bank.limiteConhecido === false
      ? null : window.LiquidezModel.firstBelow(bank.own, -bank.limite);
    if (crossing) {
      return {
        source: 'daily', date: crossing.date, month: null,
        piso: piso, fundo: fundo, folgaNoFundo: fundo - piso,
        precisionReduced: false,
      };
    }
  }

  // Sem a âncora mensal, os acumulados ainda servem como resultado do período,
  // mas não como posição financeira além da janela diária.
  if (!data.kpis || !Number.isFinite(data.kpis.saldoBase)) return null;
  var precisionReduced = !dailyAvailable;
  var firstYm = dailyAvailable
    ? Number(data.projecaoFim.slice(0, 4) + data.projecaoFim.slice(5, 7))
    : null;
  var endpoints = (months || []).filter(function (month) {
    return firstYm === null || month.ym >= firstYm;
  }).slice().sort(function (a, b) { return a.ym - b.ym; });
  var lastNumericMonth = null;
  for (var j = 0; j < endpoints.length; j++) {
    var month = endpoints[j];
    if (!Number.isFinite(month.acumulado)) {
      var horizonThrough = lastNumericMonth
        ? { date: null, month: lastNumericMonth }
        : (dailyAvailable ? { date: data.projecaoFim, month: null } : null);
      return {
        source: dailyAvailable ? 'daily' : 'monthly', date: null, month: null,
        piso: piso, fundo: fundo, folgaNoFundo: fundo - piso,
        precisionReduced: precisionReduced,
        budgetHorizonIncomplete: true,
        horizonThrough: horizonThrough,
        gapMonth: month,
      };
    }
    lastNumericMonth = month;
    if (month.acumulado < fundo) fundo = month.acumulado;
    if (month.acumulado < piso) {
      return {
        source: 'monthly', date: null, month: month,
        piso: piso, fundo: fundo, folgaNoFundo: fundo - piso,
        precisionReduced: precisionReduced,
      };
    }
  }
  if (!dailyAvailable && !endpoints.length) return null;
  return {
    source: dailyAvailable ? 'daily' : 'monthly', date: null, month: null,
    piso: piso, fundo: fundo, folgaNoFundo: fundo - piso,
    precisionReduced: precisionReduced,
  };
}

// Funil de `_scenario`. Campo derivado que depende do
// cenário já montado (leia-se: de `scenario.cumulative`) entra aqui — em
// `extras` ele seria calculado cedo demais, quando a base e as categorias
// desligadas ainda não foram resolvidas.
function _finishScenario(data, scenario) {
  scenario.liquidityUnavailable = _liquiditySnapshot(data) === null;
  scenario.budgetHorizonIncomplete = !!(
    scenario.runway && scenario.runway.budgetHorizonIncomplete === true);
  scenario.netWorth = _netWorthCenario(data, scenario);
  var reservaAportes = scenario.grade && scenario.grade.bucketVals
    ? scenario.grade.bucketVals.res : null;
  // Um orçamento sem categorias de Reserva ainda tem zero nos meses cobertos.
  if (!reservaAportes) {
    reservaAportes = scenario.orc
      ? Totais.budgetCoverage(data).map(function (covered) { return covered ? 0 : null; })
      : (scenario.months || []).map(function () { return 0; });
  }
  scenario.reservaAcumulada = _reservaAcumulada(
    data && data.kpis ? data.kpis.reservaHoje : null,
    reservaAportes,
    (scenario.months || []).length);
  return scenario;
}

// Fonte única da série exibida. Sem categoria desligada devolve exatamente os
// números do servidor; com alguma desligada, recalcula tudo a partir dos mesmos
// valores por categoria que a grade já usa. Cabeçalho, gráfico de saldo
// acumulado, Receita × Despesa, Plano Consciente projetado e grade leem daqui — antes só a
// grade reagia ao toggle, e a página mostrava dois cenários ao mesmo tempo.
function _scenario(data) {
  var totais = Totais.porBase(data, _gradeDisabled)[_fcBase];
  var months = totais.months;
  // Blocos que dependem só de quais categorias estão fora — valem inclusive
  // quando as séries são as do servidor, intocadas.
  var extras = {
    sigma: _sigmaCenario(data, _gradeDisabled),
    diverg: _divergCenario(data, _gradeDisabled),
    funding: _fundingCenario(data, _gradeDisabled),
    oneoffs: _oneoffsCenario(data, _gradeDisabled),
    projecao: _projecaoCenario(data, _gradeDisabled),
    contas: _contasCenario(data, _gradeDisabled),
  };
  return _finishScenario(data, Object.assign(totais, extras, {
    big4: totais.recalculado
      ? _big4Scenario(data.big4Forecast, totais.grade.bucketVals, months) : data.big4Forecast,
    runway: _runway(data, months, extras.contas),
    banda: _banda(extras.sigma, months.length),
  }));
}

// ─── HERO + GLASSROW (Aurora) ────────────────────────────────────────────────
function _monthWithYear(month) {
  return month && month.ym ? Model.monthWithYear(month.ym) : '';
}

function _horizonThroughLabel(horizon) {
  return Model.horizonThrough(horizon);
}

/** "em 6 meses": a janela vem do payload (`months`), não de um número escrito —
 * a Projeção termina em dezembro ou no fim do horizonte, e o rótulo fixo "12
 * meses" mentia sobre a fixture de Jul–Dez. @param {number} n */
function _windowPhrase(n) {
  return Model.windowPhrase(n);
}

/** @param {Array<{ym: number}>} months @returns {number[]} */
function _yms(months) {
  return months.map(function (m) { return m.ym; });
}

/** Posição do mês em curso na série, ou -1 quando ele entra nos totais (payload
 * antigo ou janela sem mês em curso). @param {Array<number|null>} yms */
function _currentIndex(yms) {
  if (!_lastData || !Totais.inicioTotais(_lastData)) return -1;
  return yms.indexOf(_lastData.currentMo);
}

/** Os mesmos rótulos, com o do mês em curso identificado.
 * @param {string[]} labels @param {Array<number|null>} yms @returns {string[]} */
function _markCurrent(labels, yms) {
  var i = _currentIndex(yms);
  var marked = labels.slice();
  if (i >= 0) marked[i] = t('window.currentLabel', { month: labels[i] });
  return marked;
}

/** Rótulos do eixo dos gráficos: "em curso" vai numa segunda linha.
 * @param {string[]} labels @param {Array<number|null>} yms */
function _axisLabels(labels, yms) {
  var i = _currentIndex(yms);
  return labels.map(function (label, j) {
    return j === i ? [label, t('window.current')] : label;
  });
}

/** Faixa dos meses que entram em totais, médias e comparações.
 * @param {Array<{ym: number}>} months @param {number} start */
function _totalsRange(months, start) {
  return Model.rangeLabel(_yms(months.slice(start)));
}

/** Rótulos das colunas na régua única da página. @param {any[]} months */
function _labels(months) {
  return Model.seriesLabels((months || []).map(function (m) { return m.ym; }));
}

/** O veredito de crédito por extenso, no cabeçalho. @param {any} state */
function _runwayPhrase(state) {
  if (state.kind === 'unavailable') return t('head.liquidityUnavailable');
  if (state.kind === 'incomplete') {
    var through = _horizonThroughLabel(state.through);
    return through ? t('head.incompleteAfter', { through: through }) : t('head.incompleteIndeterminate');
  }
  // Caixa + cheque especial já zerados hoje: não há data por vir.
  if (state.kind === 'exhausted') return t('head.creditExhausted');
  // "Crédito" = caixa + cheque especial, o piso da linha "acaba o crédito" do
  // gráfico. O sinal do caixa de hoje está no número logo depois; dizer
  // "caixa já está negativo" repetia o sinal e escondia esta data.
  if (state.kind === 'date') return t('head.creditEndsMonth', { month: fmtDayMonth(state.date) });
  if (state.kind === 'month') return t('head.creditEndsMonth', { month: _monthWithYear(state.month) });
  return t(state.kind === 'none' ? 'head.creditNotInPeriod' : 'head.horizonUnavailable');
}

function _renderHead(data, cen) {
  if (!fcHead) return;
  var k = data.kpis;
  var meses = cen.months || data.months || [];
  var inicio = Totais.inicioTotais(data);
  var janela = inicio ? _totalsRange(meses, inicio) : _windowPhrase(meses.length);
  var ultimo = meses.length ? meses[meses.length - 1] : null;
  var fim = ultimo && ultimo.ym != null ? Model.monthWithYear(ultimo.ym) : janela;
  // O juízo segue o RUNWAY, não o sinal do saldo. Colorir pelo sinal fazia o
  // topo contradizer o próprio dado: na base Orçado, dezembro fecha negativo
  // enquanto "Caixa acaba" diz "não no período". Sem dado de liquidez não há
  // juízo a codificar, então a borda fica neutra.
  var incomplete = !!(cen.orc && cen.budgetIncomplete);
  var runway = cen.runway;
  // Adapter somente do renderer: o contrato do runway novo usa date/month,
  // enquanto o cabeçalho mantém a decisão visual histórica em `R.estouro`.
  var R = runway ? Object.assign({}, runway, { estouro: runway.date || runway.month }) : null;
  var semAncora = !!k.saldoIndisponivel;
  if (fcPeriod) fcPeriod.textContent = Model.rangeLabel(meses.map(function (m) { return m.ym; }));
  // Receita e despesa do período saíram: são as linhas "💰 Receita" e
  // "Despesa total" da grade logo abaixo. Sobra o que não tem seção dona.
  var partes = [];
  var runwayPhrase = _runwayPhrase(window.CenarioComparacaoModel.creditState(cen, _liquiditySnapshot(data)));
  if (R && !cen.budgetHorizonIncomplete && R.precisionReduced) {
    runwayPhrase += t('head.monthlyPrecision');
  }
  partes.push(runwayPhrase);
  if (semAncora) partes.push(t('head.balanceUnavailable'));
  else if (k.saldoHoje != null) partes.push(t('head.cashToday', { amount: '<b>' + esc(fmtSigned(k.saldoHoje)) + '</b>' }));
  if (cen.ativo) partes.push(esc(_whatIfLabel()));
  var base = cen.orc
    ? t('head.baseOrc')
    : t('head.baseProj');
  if (cen.envelope) {
    partes.unshift('<b>' + tx('toolbar.envelopeName') + '</b> · ' + t('head.envelopeSeparate'));
    base = t('head.envelopeBase');
  }
  // Sem a leitura de caixa, o número exibido é o RESULTADO da janela — nunca o
  // acumulado que soma transferências (e o saldo de abertura, quando ele existe).
  var valor = semAncora ? cen.result12m : cen.saldo12m;
  mountPageHead(fcHead, {
    label: incomplete ? t('head.budgetIncomplete') : (semAncora
      ? t(cen.orc ? 'head.resultOrc' : 'head.resultProj', { window: janela })
      : t(cen.orc ? 'head.balanceOrc' : 'head.balanceProj', { month: fim }))
      + (cen.envelope ? t('head.envelopeSuffix') : '')
      + (cen.ativo ? t('head.scenarioSuffix') : ''),
    value: incomplete || valor == null ? '—' : fmtSigned(valor),
    tooltip: Model.headTip({
      orc: !!cen.orc,
      base: base,
      anchor: semAncora || !Number.isFinite(k.saldoBase) ? null : k.saldoBase,
      semAncora: semAncora || !Number.isFinite(k.saldoBase),
      incomplete: incomplete,
    }),
    ctxHtml: partes.join(' · '),
    judgment: R && !cen.budgetHorizonIncomplete ? (R.estouro ? 'neg' : 'pos') : null,
  });
}



function _whatIfLabel() {
  var n = _gradeDisabled.size;
  var m = Alternativas.activeOps(_cenario).length;
  var partes = [];
  if (m) partes.push(m === 1 ? t('whatIf.changeOne') : t('whatIf.changeOther', { count: m }));
  if (n) partes.push(Model.scenarioCount(n));
  return partes.join(', ');
}

// Seletor de base. Escondido quando nenhum mês da janela tem orçamento — sem
// isso o modo "Orçado" mostraria uma série inteira de zeros como se fosse plano.
function _renderBaseSelector(data, cen) {
  if (!fcBase) return;
  // Título e tooltip valem mesmo quando o seletor fica oculto (Envelope ou
  // janela sem orçamento); por isso sincronizam antes dos retornos.
  _syncBaseTitles(data, cen);
  var badge = fcContent && fcContent.querySelector('#fc-mode-badge');
  var envelope = Totais.isEnvelope(data);
  if (badge) {
    badge.hidden = !envelope;
    badge.textContent = envelope ? t('toolbar.envelopeName') : '';
  }
  if (envelope) { fcBase.hidden = true; return; }
  var coverage = Totais.budgetCoverage(data);
  var n = coverage.filter(Boolean).length;
  var total = coverage.length;
  if (!n || !total) { fcBase.hidden = true; return; }
  fcBase.hidden = false;
  fcBase.querySelectorAll('.viewtab').forEach(function (b) {
    b.setAttribute('aria-pressed', b.getAttribute('data-base') === _fcBase ? 'true' : 'false');
  });
  var el = fcBase.querySelector('#fc-base-note');
  if (el) el.textContent = t('base.note', { n: n, total: total });
}

// Títulos e tooltips que nomeiam a base. Ficam estáticos no partial (o caso
// comum é "projetado"); trocar de base sem trocá-los deixaria o card dizendo
// "projetado" sobre uma série orçada. O tooltip é montado a cada render com os
// fatos do cenário, em três blocos (composição, resultado e notas).
var FC_BASE_TITLES = [
  { sel: '#fc-chart-acum .rpt-title', proj: t('titles.cashProj'), orc: t('titles.cashOrc') },
  { sel: '#fc-chart-rd .rpt-title', proj: t('titles.rdProj'), orc: t('titles.rdOrc') },
  { sel: '#fc-chart-b4 .rpt-title', proj: t('titles.alloc'), orc: t('titles.alloc') },
  { sel: '#fc-chart-nw .rpt-title', proj: t('titles.nw'), orc: t('titles.nw') },
];

/** Soma só valores presentes; `null` em qualquer parcela deixa o total nulo. */
function _sumCompleto(values) {
  return values.every(function (v) { return Number.isFinite(v); })
    ? values.reduce(function (sum, v) { return sum + v; }, 0)
    : null;
}

/** Valor de um pilar no mês; mês sem cobertura (`null`) continua `null`. */
function _big4MonthAmount(month, key) {
  var part = month && month[key];
  return part && Number.isFinite(part.amt) ? part.amt : null;
}

/** Receita, parcelas por pilar (valores) e não alocado do gráfico Big-4. */
/** @param {number} [start] */
function _big4CardTotals(big4, start) {
  var months = ((big4 && big4.months) || []).slice(start || 0);
  var income = _sumCompleto(months.map(function (m) { return m.inc; }));
  var parts = FC_B4_PILLARS.filter(p => !big4?.notConfigured?.includes(p.key)).map(function (p) {
    return {
      label: p.label,
      amount: _sumCompleto(months.map(function (m) { return _big4MonthAmount(m, p.key); })),
    };
  });
  var outros = _sumCompleto(months.map(function (m) { return _big4MonthAmount(m, 'outros'); }));
  // Dinheiro não alocado = receita − alocações reais (incluindo `outros`).
  // O percentual arredondado (`m.livre`) perde os centavos e inventaria saldo.
  var allocated = _sumCompleto(parts.map(function (p) { return p.amount; }).concat([outros]));
  return {
    income: income,
    parts: parts,
    free: income == null || allocated == null ? null : income - allocated,
    incomplete: income == null || allocated == null,
  };
}

/** Primeiro e último pontos da série de patrimônio; fim `null` é indisponível.
 * A série abre no fechamento anterior à janela: `start` a leva ao fim do mês em
 * curso. @param {number} [start] */
function _nwCardTotals(nw, start) {
  var serie = ((nw && nw.serie) || []).slice(start || 0);
  var first = serie.length ? serie[0] : null;
  var last = serie.length ? serie[serie.length - 1] : null;
  var parts = (nw && nw.parts) || {};
  return {
    cash: Number.isFinite(parts.anchorCash) ? parts.anchorCash : null,
    offBudget: Number.isFinite(parts.anchorOffBudget) ? parts.anchorOffBudget : null,
    result: Number.isFinite(last) ? last : null,
    variation: Number.isFinite(first) && Number.isFinite(last) ? last - first : null,
    endUnavailable: serie.length > 0 && !Number.isFinite(last),
  };
}

/** Tooltips dos quatro cards, na ordem de FC_BASE_TITLES. */
function _cardTips(data, cen) {
  var months = cen.months || data.months || [];
  var start = Totais.inicioTotais(data);
  var period = _totalsRange(months, start);
  var currentOut = start > 0;
  var k = data.kpis || {};
  var income = cen.receitaTotal;
  var expense = cen.despesaTotal;
  var result = Number.isFinite(income) && Number.isFinite(expense) ? income - expense : null;
  var sumOf = function (field) {
    var values = months.slice(start).map(
      function (/** @type {Record<string, number>} */ m) { return m[field]; });
    return values.length > 0 && values.every(function (v) { return Number.isFinite(v); })
      ? values.reduce(function (s, v) { return s + v; }, 0) : null;
  };
  var band = null;
  (cen.banda || []).forEach(function (v) { if (Number.isFinite(v)) band = v; });
  var base = Model.baseText(cen.orc);
  // Sem âncora de abertura, `saldo12m` é só o acumulado do período: não é
  // posição de caixa e não pode ser rotulado como fim da janela.
  var temAncora = Number.isFinite(k.saldoBase);
  // Com o mês em curso fora dos totais, a conta parte do caixa no fim dele.
  var opening = currentOut ? (cen.cumulative || [])[start - 1] : k.saldoBase;
  var cash = Model.cashCardTip({
    orc: cen.orc, period: period, base: base, currentOut: currentOut,
    openingMonth: currentOut ? Model.monthWithYear(months[start - 1].ym) : null,
    opening: temAncora && Number.isFinite(opening) ? opening : null,
    income: income, expense: expense, result: result,
    contributions: sumOf('aportes'), transfers: sumOf('transferencias'),
    closing: !temAncora || cen.budgetIncomplete || !Number.isFinite(cen.saldo12m) ? null : cen.saldo12m,
    band: band, incomplete: !!cen.budgetIncomplete, anchorUnavailable: !temAncora,
  });
  var rd = Model.rdCardTip({ orc: cen.orc, period: period, income: income, expense: expense,
    currentOut: currentOut });
  var b4 = _big4CardTotals(cen.big4, start);
  var alloc = Model.allocCardTip({
    period: period, base: base, income: b4.income, parts: b4.parts, currentOut: currentOut,
    free: b4.free, incomplete: b4.incomplete,
  });
  var nw = _nwCardTotals(cen.netWorth, start);
  var nwTip = Model.nwCardTip({
    period: period, base: base, currentOut: currentOut, cash: nw.cash, offBudget: nw.offBudget,
    result: nw.result, variation: nw.variation, endUnavailable: nw.endUnavailable,
  });
  return [cash, rd, alloc, nwTip];
}

function _syncBaseTitles(data, cen) {
  if (!fcContent) return;
  var orc = _fcBase === FC_BASE_ORC;
  var tips = _cardTips(data, cen);
  FC_BASE_TITLES.forEach(function (item, index) {
    var el = fcContent.querySelector(item.sel);
    if (!el) return;
    el.textContent = orc ? item.orc : item.proj;
    el.setAttribute('data-tooltip', tips[index] || '');
  });
}

// ─── PAINEL DO CENÁRIO ───────────────────────────────────────────────────────
// Um estado só: as categorias desligadas na grade e as operações
// (web/cenario-model.js). O painel lista as duas coisas e é onde se acrescenta
// e se remove; quem recalcula a página é `_renderScenarioParts`.
/** @param {ForecastData} data */
function _cenarioView(data) {
  var applied = window.CenarioModel.apply(data, Alternativas.activeOps(_cenario), _gradeDisabled);
  _cenarioResults = applied.results;
  return applied.data;
}

/** A situação atual e cada alternativa, montadas como a página monta a ativa.
 * `computed` é o que a página já calculou para a ativa neste render.
 * @param {object} data
 * @param {{view: object, results: unknown[], cen: unknown}} [computed] */
function _comparisonColumns(data, computed) {
  /** @param {{id: string, letter: string, name: string|null}|null} alt @param {object} view
   * @param {unknown[]} results @param {unknown} [cen] */
  var column = function (alt, view, results, cen) {
    return { id: alt && alt.id, letter: alt && alt.letter, name: alt && _altName(alt), view: view,
      results: results, cen: cen || _scenario(view), live: _liquiditySnapshot(view) };
  };
  var reused = computed ? _cenario.activeId : null;
  var others = _cenario.list.filter(function (alt) { return alt.id !== reused; });
  var compared = window.CenarioModel.compare(data, others, _gradeDisabled).alternatives;
  return [column(null, data, [])].concat(_cenario.list.map(function (alt) {
    if (computed && alt.id === reused) return column(alt, computed.view, computed.results, computed.cen);
    var result = compared.find(function (item) { return item.id === alt.id; });
    if (!result) throw new Error('comparação sem a alternativa ' + alt.id);
    return column(alt, result.data, result.results);
  }));
}

/** O card só compara depois da primeira mudança; antes, com o painel aberto, diz
 * onde a comparação vai aparecer. */
function _renderComparison() {
  if (!fcCompare || !_lastData || !_lastScenario) return;
  var changed = _cenario.list.some(function (alt) { return alt.ops.length > 0; });
  if (!changed && fcScenario.hidden) { window.CenarioComparacao.clear(fcCompare); return; }
  var months = _lastScenario.cen.months;
  window.CenarioComparacao.render(fcCompare, {
    columns: changed ? _comparisonColumns(_lastData, _lastScenario) : null,
    months: months,
    period: Totais.inicioTotais(_lastData)
      ? t('window.withoutCurrent', { period: _totalsRange(months, Totais.inicioTotais(_lastData)) })
      : _totalsRange(months, 0),
    base: Totais.isEnvelope(_lastData) ? t('toolbar.envelopeName')
      : t(_fcBase === FC_BASE_ORC ? 'compare.baseOrc' : 'compare.baseProj'),
  });
}

function _ymLabel(data, ym) {
  var month = (data.months || []).find(function (m) { return m.ym === ym; });
  return month ? _monthWithYear(month) : String(ym);
}

function _cenAccounts(data) {
  return (data.accountCash && data.accountCash.accounts) || [];
}

/** A operação por extenso, como aparece na lista do painel. @param {any} r @param {any} data */
function _opText(r, data) {
  var op = r.op;
  if (op.type === 'event') {
    var quando = op.name + ' de ' + fmtDayMonth(op.baseDate);
    if (op.skip) return quando + ': ' + t('cen.op.skip');
    var partes = [];
    if (op.date && op.date !== op.baseDate) partes.push(t('cen.op.moveTo', { date: fmtDayMonth(op.date) }));
    if (op.amount != null && op.amount !== op.baseAmount) {
      partes.push(fmtBRL(Math.abs(op.baseAmount)) + ' → ' + fmtBRL(Math.abs(op.amount)));
    }
    return quando + ': ' + partes.join(', ');
  }
  if (op.type === 'category') {
    var sinal = op.value < 0 ? '−' : '+';
    var quanto = op.mode === 'percent' ? sinal + Math.abs(op.value) + '%'
      : sinal + fmtBRL(Math.abs(op.value)) + t('cen.op.perMonth');
    var range = op.toYm !== op.fromYm
      ? t('cen.op.rangeFrom', { from: _ymLabel(data, op.fromYm), to: _ymLabel(data, op.toYm) })
      : _ymLabel(data, op.fromYm);
    return op.name + ': ' + quanto + ', ' + range;
  }
  if (op.type === 'payroll') {
    if (op.kind === 'payoff') {
      var consignado = ((data.payroll && data.payroll.consignados) || [])
        .find(function (c) { return c.codigo === op.codigo; });
      var parcela = op.installment || (consignado && consignado.valor) || 0;
      return op.name + ': ' + (op.payoff
        ? t('cen.payroll.op.payoffEarly', { amount: fmtBRL(op.balance), date: fmtDayMonth(op.from) })
        : t('cen.payroll.op.payoffEnd', { amount: fmtBRL(parcela), date: fmtDayMonth(op.from) }));
    }
    if (op.kind === 'gain') {
      return op.name + ': ' + t('cen.payroll.op.gain', { amount: fmtBRL(op.amount), date: fmtDayMonth(op.from) })
        + (op.annual ? t('cen.payroll.op.annual', { amount: fmtBRL(op.annual) }) : '');
    }
    return op.name + ': ' + t(op.kind === 'benefit' ? 'cen.payroll.op.benefit' : 'cen.payroll.op.provento',
      { amount: fmtBRL(op.amount), date: fmtDayMonth(op.from) });
  }
  var conta = _cenAccounts(data).find(function (a) { return a.id === op.accountId; });
  if (op.type === 'debt') {
    var efeito = op.effect === 'payoff'
      ? t('cen.op.payoff', { amount: fmtBRL(op.amount) })
      : t('cen.op.amortize', { amount: fmtBRL(op.amount) });
    return op.name + ': ' + efeito + t('cen.op.at', { date: fmtDayMonth(op.date) })
      + (op.effect === 'term' ? t('cen.op.reduceTerm') : op.effect === 'installment' ? t('cen.op.reduceInstallment') : '')
      + (conta ? ' · ' + conta.name : '');
  }
  var total = op.direction === 'in' ? t('cen.op.entry', { total: fmtBRL(op.total) }) : fmtBRL(op.total);
  var quando2 = op.count > 1 ? t('cen.op.installmentsFirst', { count: op.count, date: fmtDayMonth(op.date) })
    : t('cen.op.at', { date: fmtDayMonth(op.date) });
  return op.name + ': ' + total + quando2
    + (conta ? ' · ' + conta.name : '');
}

/** O que a operação NÃO fez ou não alcança — dito na própria linha. @param {any} r @param {any} cen */
function _opNotes(r, cen) {
  if (r.stale) return [t('cen.note.stale')];
  var op = r.op;
  var notas = [];
  if (r.noEffect) notas.push(t('cen.note.noEffect'));
  if (op.type === 'event' && r.outsideWindow) notas.push(t('cen.note.outsideWindow'));
  if (op.type === 'category') {
    if (!r.months) notas.push(t('cen.note.noMonths'));
    else if (!cen.orc && r.applied !== r.requested) {
      notas.push(t('cen.note.partial', { applied: fmtBRL(Math.abs(r.applied)), requested: fmtBRL(Math.abs(r.requested)) }));
    }
  }
  if (op.type === 'extra') {
    if (r.outsideWindow) {
      notas.push(t('cen.note.outsideWindowCount', { count: r.outsideWindow }));
    }
  }
  if (op.type === 'extra' || op.type === 'event') {
    if (r.billUndated) notas.push(t('cen.note.billUndated'));
    if (r.billOutside) notas.push(t('cen.note.billOutside'));
  }
  if (op.type === 'debt') notas = notas.concat(_debtNotes(r));
  if (op.type === 'payroll') {
    if (r.netDelta) notas.push(t('cen.payroll.note.net', { amount: fmtSigned(r.netDelta, { plus: true }) }));
    if (r.outflow) notas.push(t('cen.payroll.note.outflow', { amount: fmtBRL(r.outflow) }));
    if (!r.months && !r.beyondMonths) notas.push(t('cen.payroll.note.noMonth'));
    if (r.noSalaryEvent) notas.push(t('cen.payroll.note.noEvent'));
  }
  if (r.beyondMonths) notas.push(t('cen.note.beyondMonths'));
  return notas;
}

var DEBT_PARTIAL = {
  payroll: 'cen.debt.payroll',
  'no-schedule': 'cen.debt.noSchedule',
  'no-occurrence': 'cen.debt.noOccurrence',
  'not-computable': 'cen.debt.notComputable',
  'edited-before': 'cen.debt.editedBefore',
};

/** O que a operação de dívida alcançou, e sob quais premissas. @param {any} r */
function _debtNotes(r) {
  if (r.expired) return [t('cen.debt.expired')];
  var notas = [];
  if (r.outsideWindow) notas.push(t('cen.debt.outsideWindow'));
  if (r.internal) notas.push(t('cen.debt.internal'));
  if (r.partial) return notas.concat(t(DEBT_PARTIAL[r.partial]));
  var plan = r.plan;
  if (!plan) return notas.concat(t('cen.debt.noPlan'));
  if (plan.next.length !== plan.base.length) {
    notas.push(t('cen.debt.termChange', { from: plan.base.length, to: plan.next.length }));
  }
  if (plan.next[0] !== plan.base[0]) {
    notas.push(t('cen.debt.installmentChange', { from: fmtBRL(plan.base[0]), to: fmtBRL(plan.next[0]) })
      + (plan.typed ? t('cen.debt.bankInformed') : ''));
  }
  notas.push(t('cen.debt.interestSaved', { amount: fmtBRL(plan.interestSaved) })
    + (r.indexed ? t('cen.debt.indexed') : ''));
  return notas;
}

/** O saldo bancário fica negativo COM o cenário e não ficava sem ele: é conflito
 * a mostrar, não recomendação. @param {any} cen @returns {string} */
function _cenDeficitNote(cen) {
  var own = cen.contas && cen.contas.bank ? cen.contas.bank.own : null;
  var base = _lastData && _lastData.accountCash
    ? window.LiquidezModel.accountCash(_lastData.accountCash).bank.own : null;
  if (!own || !base || own.negativeNow || !own.firstDeficit || base.negativeNow || base.firstDeficit) return '';
  return '<p class="fc-cen-warn text-note">' + esc(t('cen.deficit', { date: fmtDayMonth(own.firstDeficit.date) })) + '</p>';
}

/** Efeito da folha no líquido e na "Dívida na renda", na primeira competência
 * com mudança. Só aparece quando há operação da folha no cenário. */
function _payrollSummaryHtml() {
  var ops = Alternativas.activeOps(_cenario).filter(function (op) { return op.type === 'payroll'; });
  if (!ops.length || !_lastData) return '';
  var impact = window.CenarioModel.payrollImpact(_lastData, ops);
  if (!impact) return '';
  var ratio = function (value) { return value == null ? '—' : fmtPercent(value, 0); };
  var row = function (label, value, note) {
    return '<div class="fc-cen-payroll-row"><dt>' + esc(label) + '</dt><dd>' + esc(value)
      + (note ? '<span class="fc-cen-payroll-note">' + esc(note) + '</span>' : '') + '</dd></div>';
  };
  return '<dl class="fc-cen-payroll">'
    + row(t('cen.payroll.summary.net'), fmtBRL(impact.base.net) + ' → ' + fmtBRL(impact.after.net),
      t('cen.payroll.summary.perMonth', { amount: fmtSigned(impact.deltaNet, { plus: true }),
        date: fmtDayMonth(impact.from) }))
    + row(t('cen.payroll.summary.debt'), ratio(impact.base.ratio) + ' → ' + ratio(impact.after.ratio),
      t('cen.payroll.summary.debtNote', { amount: fmtBRL(impact.after.debt) }))
    + row(t('cen.payroll.summary.projection'),
      t('cen.payroll.summary.perMonth', { amount: fmtSigned(impact.deltaNet, { plus: true }),
        date: fmtDayMonth(impact.from) }), '')
    + '</dl>';
}

function _cenListHtml(data, cen) {
  var linhas = _cenarioResults.map(function (r) {
    var texto = _opText(r, data);
    var notas = _opNotes(r, cen);
    return '<li class="fc-cen-row' + (r.stale ? ' fc-cen-row--stale' : '') + '">'
      + '<span class="fc-cen-txt">' + esc(texto)
      + (notas.length ? '<span class="fc-cen-note">' + esc(notas.join(' · ')) + '</span>' : '') + '</span>'
      + '<button type="button" class="fc-cen-x" data-cen-remove="' + esc(r.op.id) + '" aria-label="'
      + esc(t('cen.remove', { text: texto })) + '">×</button></li>';
  });
  (data.buckets || []).forEach(function (b) {
    b.groups.forEach(function (g) {
      g.cats.forEach(function (c) {
        if (!_gradeDisabled.has(c.id)) return;
        linhas.push('<li class="fc-cen-row"><span class="fc-cen-txt">' + esc(c.cat + ': ' + t('cen.off')) + '</span>'
          + '<button type="button" class="fc-cen-x" data-cen-cat="' + esc(c.id) + '" aria-label="'
          + esc(t('cen.restore', { name: c.cat })) + '">×</button></li>');
      });
    });
  });
  var vazia = _cenarioResults.length ? '' : _cenNote(_cenario.list.length ? 'cen.alt.noChanges' : 'cen.empty');
  if (!linhas.length) return vazia;
  var comuns = _cenario.list.length && _gradeDisabled.size ? _cenNote('cen.alt.offCommon') : '';
  return (_cenario.list.length ? vazia : '') + '<ul class="fc-cen-list">' + linhas.join('') + '</ul>'
    + comuns + _cenDeficitNote(cen)
    + _payrollSummaryHtml()
    + '<p class="fc-cen-empty text-note">' + esc(t('cen.footerNote')) + '</p>';
}

function _cenNote(key) {
  return '<p class="fc-cen-empty text-note">' + esc(t(key)) + '</p>';
}

function _altName(alt) {
  return alt.name || t('cen.alt.name', { letter: alt.letter.toUpperCase() });
}

/** Botão que, com três alternativas, fica desabilitado mas focável: o motivo
 * está no tooltip. */
function _altAddButton(attr, key) {
  var cheio = Alternativas.isFull(_cenario)
    ? ' aria-disabled="true" data-tooltip="' + esc(t('cen.alt.full')) + '"' : '';
  return '<button type="button" class="btn btn--ghost" ' + attr + cheio + '>' + tx(key) + '</button>';
}

function _altTabHtml(alt) {
  var letra = alt.letter.toUpperCase();
  var rotulo = alt.name ? t('cen.alt.option', { letter: letra, name: alt.name }) : _altName(alt);
  return '<button type="button" class="fc-cen-tab" data-alt="' + esc(alt.letter) + '" data-alt-select="'
    + esc(alt.id) + '" aria-pressed="' + (alt.id === _cenario.activeId) + '" aria-label="' + esc(rotulo)
    + '"><span class="fc-cen-dot" aria-hidden="true"></span>' + esc(letra) + '</button>';
}

/** Seletor de alternativas e as ações sobre a ativa. */
function _cenAltsHtml() {
  var atual = Alternativas.active(_cenario);
  if (!atual) return '';
  return '<div class="fc-cen-tabs" role="group" aria-label="' + esc(t('cen.alt.aria')) + '">'
    + _cenario.list.map(_altTabHtml).join('') + _altAddButton('data-alt-new', 'cen.alt.new') + '</div>'
    + '<div class="fc-cen-name"><strong class="fc-cen-title">' + esc(_altName(atual)) + '</strong>'
    + '<button type="button" class="btn btn--ghost" data-alt-rename>' + tx('cen.alt.rename') + '</button>'
    + _altAddButton('data-alt-duplicate', 'cen.alt.duplicate')
    + '<button type="button" class="btn btn--ghost" data-alt-remove>' + tx('cen.alt.remove') + '</button></div>';
}

/** Reescreve só quando muda: uma revalidação em segundo plano não pode apagar o
 * nome que está sendo digitado. */
function _renderCenAlts() {
  var slot = fcScenario.querySelector('.fc-cen-alts');
  var html = _cenAltsHtml();
  if (slot.cenHtml === html) return;
  slot.cenHtml = html;
  slot.innerHTML = html;
}

function _openAltRename() {
  var slot = fcScenario.querySelector('.fc-cen-name');
  slot.outerHTML = '<form class="fc-cen-rename" data-alt-rename-form novalidate>'
    + _cenField(t('cen.alt.field'), '<input class="cfg-input" name="altName" maxlength="' + Alternativas.NAME_MAX
      + '" autocomplete="off" value="' + esc(_altName(Alternativas.active(_cenario))) + '">')
    + '<button type="submit" class="btn btn--primary">' + tx('cen.alt.save') + '</button>'
    + '<button type="button" class="btn btn--ghost" data-alt-cancel>' + tx('cen.cancel') + '</button></form>';
  fcScenario.querySelector('[name="altName"]').select();
}

/** Grava o nome digitado; o nome padrão salvo sem mudança continua padrão (segue o idioma).
 * @param {string|null} name */
function _applyAltName(name) {
  var atual = Alternativas.active(_cenario);
  if (name != null && name !== _altName(atual)) _cenario = Alternativas.rename(_cenario, name);
  fcScenario.querySelector('.fc-cen-alts').cenHtml = null;
}

/** Fecha a edição do nome, gravando ou não, e devolve o foco a "Renomear".
 * @param {string|null} name */
function _closeAltRename(name) {
  _applyAltName(name);
  _renderScenarioParts();
  fcScenario.querySelector('[data-alt-rename]').focus();
}

/** O nome digitado é gravado antes de trocar, duplicar ou remover a alternativa. */
function _commitAltRename() {
  var panel = /** @type {HTMLElement} */ (fcScenario);
  var input = /** @type {HTMLInputElement|null} */ (
    panel.querySelector('[data-alt-rename-form] [name="altName"]'));
  if (input) _applyAltName(input.value);
}

/** Diz onde o formulário aberto vai gravar, quando não é na alternativa à vista. */
function _syncDraftNote() {
  var note = fcScenario && fcScenario.querySelector('.fc-cen-draft');
  if (!note) return;
  var moved = _cenDraftAlt !== _cenario.activeId;
  note.hidden = !moved;
  if (!moved) { note.textContent = ''; return; }
  var origin = _cenario.list.find(function (alt) { return alt.id === _cenDraftAlt; });
  var alvo = origin || Alternativas.active(_cenario);
  if (!alvo) { note.textContent = t('cen.draft.removedNew'); return; }
  var params = { name: _altName(alvo) };
  if (origin) note.textContent = t('cen.draft.other', params);
  else if (_cenDraftAlt) note.textContent = t('cen.draft.removed', params);
  else note.textContent = t('cen.draft.current', params);
}

function _offKey() {
  return Array.from(_gradeDisabled).sort().join('\n');
}

/** Aplica uma remoção guardando o que havia, para o "Desfazer".
 * @param {string} message @param {() => void} change */
function _withUndo(message, change) {
  var before = { state: _cenario, off: Array.from(_gradeDisabled) };
  change();
  _cenUndo = { before: before, list: _cenario.list, off: _offKey(), message: message };
  // O painel fica aberto: é nele que o "Desfazer" mora.
  _cenarioOpen = true;
}

/** O desfazer vale só enquanto nada mais mudou nas alternativas e categorias. */
function _renderCenUndo() {
  var slot = fcScenario.querySelector('.fc-cen-undo');
  var html = _cenUndo && _cenUndo.list === _cenario.list && _cenUndo.off === _offKey()
    ? '<span id="fc-cen-undo-text">' + esc(_cenUndo.message) + '</span><button type="button" '
      + 'class="btn btn--ghost" data-cen-undo aria-describedby="fc-cen-undo-text">'
      + tx('cen.undo.action') + '</button>' : '';
  if (slot.cenHtml === html) return;
  slot.cenHtml = html;
  slot.replaceChildren(document.createRange().createContextualFragment(html));
}

function _undoCen() {
  if (!_cenUndo) return;
  _cenario = _cenUndo.before.state;
  _gradeDisabled.clear();
  _cenUndo.before.off.forEach(function (/** @type {string} */ id) { _gradeDisabled.add(id); });
  _cenUndo = null;
  _renderScenarioParts();
  var next = fcScenario.querySelector('[data-alt][aria-pressed="true"]')
    || fcScenario.querySelector('[data-cen-form]');
  if (next) next.focus();
}

function _onAltClick(hit) {
  if (hit.getAttribute('aria-disabled') === 'true') return;
  if (hit.hasAttribute('data-alt-rename')) { _openAltRename(); return; }
  if (hit.hasAttribute('data-alt-cancel')) { _closeAltRename(null); return; }
  _commitAltRename();
  var removing = false;
  if (hit.hasAttribute('data-alt-select')) {
    _cenario = Alternativas.select(_cenario, hit.getAttribute('data-alt-select'));
  } else if (hit.hasAttribute('data-alt-new')) {
    _cenario = Alternativas.add(_cenario);
  } else if (hit.hasAttribute('data-alt-duplicate')) {
    _cenario = Alternativas.duplicate(_cenario);
  } else {
    removing = true;
    _withUndo(t('cen.undo.removed', { name: _altName(Alternativas.active(_cenario)) }), function () {
      _cenario = Alternativas.remove(_cenario);
    });
  }
  _renderScenarioParts();
  var next = fcScenario.querySelector(removing ? '[data-cen-undo]' : '[data-alt][aria-pressed="true"]')
    || fcScenario.querySelector('[data-cen-form]');
  if (next) next.focus();
}

function _onCenKeydown(e) {
  if (e.key !== 'Escape' || !e.target.closest('[data-alt-rename-form]')) return;
  e.preventDefault();
  _closeAltRename(null);
}

/** "Limpar" esvazia a ativa. As categorias desligadas são comuns: só saem junto
 * enquanto não há outra alternativa que dependa delas. */
function _cenCanClear() {
  return Alternativas.activeOps(_cenario).length > 0
    || (_cenario.list.length < 2 && _gradeDisabled.size > 0);
}

function _clearScenario() {
  if (_cenario.list.length < 2) _gradeDisabled.clear();
  _cenario = Alternativas.setOps(_cenario, []);
}

function _clearWithUndo() {
  _withUndo(t('cen.undo.cleared'), _clearScenario);
}

// Barra de estado do cenário, agora painel: lista o que mudou, dá como sair e
// abre o formulário de cada operação. A lista é reescrita a cada render; o
// formulário mora num contêiner à parte, que só `_openCenForm` reescreve —
// senão um re-render no meio da digitação apagaria o que foi digitado.
function _renderScenarioBar(data, cen) {
  if (!fcScenario) return;
  // Uma única alternativa vazia não prende o painel: "Simular cenário" o recolhe.
  // Com simulação aplicada o painel não recolhe, e o botão que o recolheria sai.
  var preso = cen.ativo || _cenario.list.length > 1
    || _cenario.list.some(function (alt) { return alt.ops.length > 0; });
  var aberto = _cenarioOpen || preso;
  if (fcCenOpen) {
    fcCenOpen.hidden = preso;
    fcCenOpen.setAttribute('aria-expanded', aberto ? 'true' : 'false');
  }
  fcScenario.hidden = !aberto;
  if (!aberto) {
    // Texto ainda não salvo fica guardado no painel recolhido.
    if (!fcScenario.querySelector('.fc-cen-form form, [data-alt-rename-form]')) fcScenario.innerHTML = '';
    return;
  }
  if (!fcScenario.querySelector('.fc-cen-body')) {
    fcScenario.innerHTML = '<div class="fc-cen-alts"></div><div class="fc-cen-undo" role="status"></div>'
      + '<div class="fc-cen-body"></div><div class="fc-cen-actions"></div>'
      + '<div class="fc-cen-examples"></div><div class="fc-cen-form"></div>';
  }
  _renderCenAlts();
  _renderCenUndo();
  _syncDraftNote();
  fcScenario.querySelector('.fc-cen-body').innerHTML = _cenListHtml(data, cen);
  fcScenario.querySelector('.fc-cen-actions').innerHTML =
    '<button type="button" class="btn btn--ghost" data-cen-form="event">' + tx('cen.form.event') + '</button>'
    + '<button type="button" class="btn btn--ghost" data-cen-form="category">' + tx('cen.form.category') + '</button>'
    + '<button type="button" class="btn btn--ghost" data-cen-form="extra">' + tx('cen.form.extra') + '</button>'
    + ((data.debts || []).length
      ? '<button type="button" class="btn btn--ghost" data-cen-form="debt">' + tx('cen.form.debt') + '</button>' : '')
    + (data.payroll
      ? '<button type="button" class="btn btn--ghost" data-cen-form="payroll">' + tx('cen.form.payroll') + '</button>' : '')
    + (_cenCanClear() ? '<button type="button" class="fc-scenario-clear" id="fc-scenario-clear">'
      + tx(_cenario.list.length > 1 ? 'scenario.clearAlternative' : 'scenario.clear') + '</button>' : '');
  fcScenario.querySelector('.fc-cen-examples').innerHTML = _cenExamplesHtml(data);
}

/** Exemplos prontos, só enquanto nenhuma alternativa tem mudança. */
function _cenExamples(data) {
  var changed = _cenario.list.some(function (alt) { return alt.ops.length > 0; });
  return changed ? [] : window.CenarioExemplos.build(data, _gradeDisabled);
}

function _cenExamplesHtml(data) {
  var examples = _cenExamples(data);
  if (!examples.length) return '';
  return '<p class="fc-cen-empty text-note">' + esc(t('cen.example.lead')) + '</p><div class="fc-cen-example-row">'
    + examples.map(function (example) {
      return '<button type="button" class="btn btn--ghost fc-cen-example" data-cen-example="' + example.id + '">'
        + tx('cen.example.' + example.id) + '</button>';
    }).join('') + '</div>';
}

/** Abre o formulário do exemplo; nada entra no cenário antes de confirmar. */
function _openCenExample(id) {
  var example = _cenExamples(_lastData).find(function (candidate) { return candidate.id === id; });
  if (!example) return;
  _openCenForm(example.type, example.fields, example.note);
}

function _cenOptions(list, selected) {
  return list.map(function (item) {
    return '<option value="' + esc(item.value) + '"' + (item.value === selected ? ' selected' : '') + '>'
      + esc(item.label) + '</option>';
  }).join('');
}

function _cenField(label, control, wide) {
  return '<label class="fc-cen-field' + (wide ? ' fc-cen-field--wide' : '') + '"><span>' + esc(label) + '</span>'
    + control + '</label>';
}

function _cenEventOptions(data) {
  return window.CenarioModel.schedulableEvents(data).map(function (event) {
    return { value: window.CenarioModel.eventKey(event),
      label: fmtDayMonth(event.date) + ' · ' + event.name + ' · ' + fmtSigned(event.amount, { plus: true }) };
  });
}

function _cenCategoryOptions(data, direction) {
  var list = direction === 'in'
    ? (data.incomeSources || []).map(function (s) { return { id: s.id, name: s.cat }; })
    : window.CenarioModel.expenseCategories(data);
  return list.map(function (c) { return { value: c.id, label: c.name }; });
}

/** Agendamentos de saída dos 60 dias, um por agendamento, para o usuário apontar
 * qual é a prestação da dívida que o app não identificou. */
function _cenInstallmentOptions(data) {
  var seen = {};
  var list = [{ value: '', label: t('cen.installmentNone') }];
  window.CenarioModel.schedulableEvents(data).forEach(function (event) {
    if (event.amount >= 0 || seen[event.id]) return;
    seen[event.id] = true;
    list.push({ value: event.id, label: event.name + ' · ' + fmtBRL(-event.amount) });
  });
  return list;
}

/** Campos do formulário de dívida que dependem da dívida e do efeito escolhidos:
 * o apontamento do agendamento só aparece quando o app não o identificou (e a
 * dívida não é consignada); a prestação informada e a validade, pelo efeito. */
function _syncDebtForm(form) {
  var debt = ((_lastData && _lastData.debts) || []).find(function (d) { return d.id === form.elements.debt.value; });
  var pick = form.querySelector('[data-cen-pick]');
  if (pick) pick.hidden = !debt || !!debt.scheduleId || !!debt.payroll;
  form.querySelectorAll('[data-cen-only]').forEach(function (field) {
    field.hidden = field.getAttribute('data-cen-only') !== form.elements.effect.value;
  });
}

function _cenAccountOptions(data, direction) {
  return [{ value: '', label: t('cen.noAccount') }].concat(_cenAccounts(data).filter(function (a) {
    return a.tipo === 'caixa' || (a.tipo === 'cartao' && direction !== 'in');
  }).map(function (a) { return { value: a.id, label: a.name }; }));
}

var CEN_SUBMIT = '<p class="fc-cen-error" role="alert" hidden></p><div class="fc-cen-submit">'
  + '<button type="submit" class="btn btn--primary">' + tx('cen.submit') + '</button>'
  + '<button type="button" class="btn btn--ghost" data-cen-cancel>' + tx('cen.cancel') + '</button></div>';

/** Proventos do último mensal, como opções do formulário da folha. @param {any} data */
function _cenPayrollEarnings(data) {
  return ((data.payroll && data.payroll.earnings) || []).map(function (item) {
    return { value: item.codigo, label: item.descricao + ' · ' + fmtBRL(item.valor) };
  });
}

/** Consignados do último mensal, com a data prevista de fim quando o contrato a dá. @param {any} data */
function _cenPayrollConsignados(data) {
  return ((data.payroll && data.payroll.consignados) || []).map(function (item) {
    return { value: item.codigo, label: item.descricao + ' · ' + fmtBRL(item.valor)
      + (item.endDate ? t('cen.payroll.endsAt', { date: fmtDayMonth(item.endDate) }) : '') };
  });
}

/** Campos do cenário da folha: quatro mudanças numa forma só; o que não se
 * aplica fica escondido, e `_syncPayrollForm` preenche data e valor da rubrica. */
function _cenPayrollFormHtml(data) {
  var payroll = data.payroll;
  if (!payroll) return '';
  var kinds = [
    { value: 'payoff', label: t('cen.payroll.kind.payoff') },
    { value: 'provento', label: t('cen.payroll.kind.provento') },
    { value: 'benefit', label: t('cen.payroll.kind.benefit') },
    { value: 'gain', label: t('cen.payroll.kind.gain') },
  ];
  // Sem consignado, abre na perda de provento; sem proventos, no ganho.
  var first = (payroll.consignados || []).length ? 'payoff'
    : (payroll.earnings || []).length ? 'provento' : 'gain';
  var hoje = esc(data.asOf || '');
  return '<form class="fc-cen-fields" data-cen-type="payroll" novalidate>'
    + _cenField(t('cen.payroll.field.kind'),
      '<select class="sel" name="kind">' + _cenOptions(kinds, first) + '</select>', true)
    + '<div class="fc-cen-payroll-group" data-pay="payoff">'
    + _cenField(t('cen.payroll.field.consignado'),
      '<select class="sel" name="consignado">' + _cenOptions(_cenPayrollConsignados(data), '') + '</select>', true)
    + _cenField(t('cen.payroll.field.mode'),
      '<select class="sel" name="payoffMode">' + _cenOptions([
        { value: 'end', label: t('cen.payroll.mode.end') },
        { value: 'early', label: t('cen.payroll.mode.early') }], 'end') + '</select>')
    + '<p class="fc-cen-empty text-note fc-cen-field--wide" data-pay-balance></p>'
    + '</div>'
    + '<div class="fc-cen-payroll-group" data-pay="loss">'
    + _cenField(t('cen.payroll.field.earning'),
      '<select class="sel" name="rubrica">' + _cenOptions(_cenPayrollEarnings(data), '') + '</select>', true)
    + _cenField(t('cen.payroll.field.amount'),
      '<input class="cfg-input" name="lost" data-privacy-value inputmode="decimal" autocomplete="off">')
    + '<p class="fc-cen-empty text-note fc-cen-field--wide" data-pay-current></p>'
    + '</div>'
    + '<div class="fc-cen-payroll-group" data-pay="gain">'
    + _cenField(t('cen.payroll.field.gainAmount'),
      '<input class="cfg-input" name="gain" data-privacy-value inputmode="decimal" autocomplete="off">')
    + _cenField(t('cen.payroll.field.annual'),
      '<input class="cfg-input" name="annual" data-privacy-value inputmode="decimal" autocomplete="off" placeholder="0,00">')
    + '</div>'
    + _cenField(t('cen.payroll.field.date'), '<input class="cfg-input" type="date" name="date" min="' + hoje + '">')
    + '<p class="fc-cen-empty text-note fc-cen-field--wide">' + esc(t('cen.payroll.formNote')) + '</p>'
    + CEN_SUBMIT + '</form>';
}

/** Mostra só o grupo da mudança escolhida e parte do valor/data do holerite. */
function _syncPayrollForm(form, reset) {
  var data = _lastData;
  var payroll = data && data.payroll;
  if (!payroll) return;
  var kind = form.elements.kind.value;
  form.querySelectorAll('[data-pay]').forEach(function (group) {
    var own = group.getAttribute('data-pay');
    group.hidden = kind === 'payoff' ? own !== 'payoff'
      : kind === 'gain' ? own !== 'gain' : own !== 'loss';
  });
  var date = form.elements.date;
  if (kind === 'payoff') {
    var item = (payroll.consignados || []).find(function (c) { return c.codigo === form.elements.consignado.value; });
    var early = form.elements.payoffMode.value === 'early';
    var balance = form.querySelector('[data-pay-balance]');
    if (balance) {
      balance.textContent = !item ? ''
        : item.balance != null ? t('cen.payroll.payoffEarly', { amount: fmtBRL(item.balance) })
          : t('cen.payroll.noBalance');
    }
    if (reset) date.value = early ? (data.asOf || '') : (item && item.endDate) || data.asOf || '';
    return;
  }
  if (kind === 'gain') {
    if (reset) date.value = data.asOf || '';
    return;
  }
  var earning = (payroll.earnings || []).find(function (e) { return e.codigo === form.elements.rubrica.value; });
  var current = form.querySelector('[data-pay-current]');
  if (current) current.textContent = earning ? t('cen.payroll.current', { amount: fmtBRL(earning.valor) }) : '';
  if (reset && earning) form.elements.lost.value = window.CenarioModel.amountText(earning.valor);
  if (reset) date.value = data.asOf || '';
}

/** Campos de cada operação. Vazio quando a base não tem o que a operação muda. */
function _cenFormHtml(type, data) {
  var hoje = esc(data.asOf || '');
  if (type === 'event') {
    var eventos = _cenEventOptions(data);
    if (!eventos.length) return '<p class="fc-cen-empty text-note">' + esc(t('cen.form.emptyEvents')) + '</p>';
    return '<form class="fc-cen-fields" data-cen-type="event" novalidate>'
      + _cenField(t('cen.field.event'), '<select class="sel" name="event">' + _cenOptions(eventos, '') + '</select>', true)
      + _cenField(t('cen.field.date'), '<input class="cfg-input" type="date" name="date" min="' + hoje + '">')
      + _cenField(t('cen.field.amount'), '<input class="cfg-input" name="amount" data-privacy-value inputmode="decimal" autocomplete="off">')
      + '<label class="fc-cen-check"><input type="checkbox" name="skip"> ' + esc(t('cen.field.skip')) + '</label>'
      + CEN_SUBMIT + '</form>';
  }
  if (type === 'payroll') return _cenPayrollFormHtml(data);
  var meses = (data.months || []).map(function (m) { return { value: String(m.ym), label: _monthWithYear(m) }; });
  if (type === 'category') {
    var cats = window.CenarioModel.adjustableCategories(data).map(function (c) { return { value: c.id, label: c.name }; });
    if (!cats.length || !meses.length) return '<p class="fc-cen-empty text-note">' + esc(t('cen.form.emptyCategories')) + '</p>';
    return '<form class="fc-cen-fields" data-cen-type="category" novalidate>'
      + _cenField(t('cen.field.category'), '<select class="sel" name="cat">' + _cenOptions(cats, '') + '</select>', true)
      + _cenField(t('cen.field.change'), '<select class="sel" name="direction">'
        + _cenOptions([{ value: '-1', label: t('cen.option.decrease') }, { value: '1', label: t('cen.option.increase') }], '-1') + '</select>')
      + _cenField(t('cen.field.howMuch'), '<input class="cfg-input" name="value" data-privacy-value inputmode="decimal" autocomplete="off">')
      + _cenField(t('cen.field.in'), '<select class="sel" name="mode">'
        + _cenOptions([{ value: 'amount', label: t('cen.option.perMonth') }, { value: 'percent', label: t('cen.option.percentMonth') }], 'amount') + '</select>')
      + _cenField(t('cen.field.from'), '<select class="sel" name="from">' + _cenOptions(meses, meses[0].value) + '</select>')
      + _cenField(t('cen.field.to'), '<select class="sel" name="to">' + _cenOptions(meses, meses[meses.length - 1].value) + '</select>')
      + '<p class="fc-cen-empty text-note">' + esc(t('cen.form.categoryNote')) + '</p>'
      + CEN_SUBMIT + '</form>';
  }
  if (type === 'debt') {
    var dividas = (data.debts || []).map(function (d) { return { value: d.id, label: d.name + ' · ' + fmtBRL(d.balance) }; });
    var bancos = [{ value: '', label: t('cen.noAccount') }].concat(_cenAccounts(data).filter(function (a) {
      return a.tipo === 'caixa';
    }).map(function (a) { return { value: a.id, label: a.name }; }));
    return '<form class="fc-cen-fields" data-cen-type="debt" novalidate>'
      + _cenField(t('cen.field.debt'), '<select class="sel" name="debt">' + _cenOptions(dividas, '') + '</select>', true)
      + _cenField(t('cen.field.effect'), '<select class="sel" name="effect">' + _cenOptions([
        { value: 'term', label: t('cen.option.term') },
        { value: 'installment', label: t('cen.option.installment') },
        { value: 'payoff', label: t('cen.option.payoff') }], 'term') + '</select>', true)
      + _cenField(t('cen.field.value'), '<input class="cfg-input" name="amount" data-privacy-value inputmode="decimal" autocomplete="off">')
      + _cenField(t('cen.field.payDate'), '<input class="cfg-input" type="date" name="date" min="' + hoje + '" value="' + hoje + '">')
      + _cenField(t('cen.field.payAccount'), '<select class="sel" name="account">' + _cenOptions(bancos, '') + '</select>')
      + '<label class="fc-cen-field fc-cen-field--wide" data-cen-pick hidden><span>' + esc(t('cen.field.installmentPick')) + '</span>'
      + '<select class="sel" name="schedule">' + _cenOptions(_cenInstallmentOptions(data), '') + '</select></label>'
      + '<label class="fc-cen-field" data-cen-only="installment" hidden><span>' + esc(t('cen.field.newInstallment')) + '</span>'
      + '<input class="cfg-input" name="installment" data-privacy-value inputmode="decimal" autocomplete="off"></label>'
      + '<label class="fc-cen-field" data-cen-only="payoff" hidden><span>' + esc(t('cen.field.validUntil')) + '</span>'
      + '<input class="cfg-input" type="date" name="validUntil"></label>'
      + '<p class="fc-cen-empty text-prose">' + esc(t('cen.form.debtNote')) + '</p>'
      + CEN_SUBMIT + '</form>';
  }
  return '<form class="fc-cen-fields" data-cen-type="extra" novalidate>'
    + _cenField(t('cen.field.type'), '<select class="sel" name="direction">'
      + _cenOptions([{ value: 'out', label: t('cen.option.out') }, { value: 'in', label: t('cen.option.in') }], 'out') + '</select>')
    + _cenField(t('cen.field.description'), '<input class="cfg-input" name="name" maxlength="60" autocomplete="off">', true)
    + _cenField(t('cen.field.total'), '<input class="cfg-input" name="total" data-privacy-value inputmode="decimal" autocomplete="off">')
    + _cenField(t('cen.field.firstCharge'), '<input class="cfg-input" type="date" name="date" min="' + hoje + '" value="' + hoje + '">')
    + _cenField(t('cen.field.installments'), '<input class="cfg-input" type="number" name="count" min="1" max="48" step="1" value="1" inputmode="numeric">')
    + _cenField(t('cen.field.account'), '<select class="sel" name="account">' + _cenOptions(_cenAccountOptions(data, 'out'), '') + '</select>')
    + _cenField(t('cen.field.category'), '<select class="sel" name="cat">' + _cenOptions(_cenCategoryOptions(data, 'out'), '') + '</select>')
    + CEN_SUBMIT + '</form>';
}

/** @param {Object<string, string>} fields campos do formulário, pelo nome */
function _prefillCenForm(form, fields) {
  Object.keys(fields).forEach(function (name) { form.elements[name].value = fields[name]; });
}

/** @param {string|null} type
 * @param {Object<string, string>} [prefill] valores vindos de um exemplo ou de Insights
 * @param {string|null} [note] ressalva do exemplo */
function _openCenForm(type, prefill, note) {
  var slot = fcScenario && fcScenario.querySelector('.fc-cen-form');
  if (!slot || !_lastData) return;
  _cenFormType = type || null;
  _cenDraftAlt = _cenario.activeId;
  slot.innerHTML = type ? _cenFormHtml(type, _lastData) : '';
  var form = slot.querySelector('form');
  if (!form) return;
  if (prefill) _prefillCenForm(form, prefill);
  if (type === 'event') {
    _fillCenEvent(form);
    // O preenchimento do agendamento traz a data atual; a do exemplo prevalece.
    if (prefill) _prefillCenForm(form, prefill);
  }
  if (type === 'debt') _syncDebtForm(form);
  if (type === 'payroll') _syncPayrollForm(form, true);
  form.querySelector('.fc-cen-error').insertAdjacentHTML('beforebegin',
    '<p class="fc-cen-draft fc-cen-empty fc-cen-field--wide text-note" role="status" hidden></p>');
  if (note) {
    form.querySelector('.fc-cen-error').insertAdjacentHTML('beforebegin',
      '<p class="fc-cen-empty text-prose">' + esc(t('cen.example.' + note + 'Note')) + '</p>');
  }
  var first = form.querySelector('select, input');
  if (first) first.focus();
}

/** Data e valor do agendamento escolhido, como ponto de partida da mudança. */
function _fillCenEvent(form) {
  var key = form.elements.event.value;
  var event = window.CenarioModel.schedulableEvents(_lastData).find(function (candidate) {
    return window.CenarioModel.eventKey(candidate) === key;
  });
  if (!event) return;
  form.elements.date.value = event.date;
  form.elements.amount.value = window.CenarioModel.amountText(event.amount);
}

/** Lê o formulário e devolve a operação, ou a frase do que falta. */
function _readCenForm(form, data) {
  var M = window.CenarioModel;
  var el = form.elements;
  var type = form.getAttribute('data-cen-type');
  if (type === 'event') {
    var event = M.schedulableEvents(data).find(function (c) { return M.eventKey(c) === el.event.value; });
    if (!event) return { error: t('cen.error.eventGone') };
    var base = { type: 'event', scheduleId: event.id, originalDueDate: event.originalDueDate || event.date,
      baseDate: event.date, baseAmount: event.amount, name: event.name };
    if (el.skip.checked) return { op: Object.assign(base, { skip: true }) };
    var cents = M.parseAmount(el.amount.value);
    if (cents == null) return { error: t('cen.error.amount') };
    var date = el.date.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < data.asOf) return { error: t('cen.error.date') };
    var amount = event.amount < 0 ? -cents : cents;
    if (date === event.date && amount === event.amount) {
      return { error: t('cen.error.noChange', { skip: t('cen.field.skip') }) };
    }
    return { op: Object.assign(base, { date: date, amount: amount }) };
  }
  if (type === 'category') {
    var cat = M.adjustableCategories(data).find(function (c) { return c.id === el.cat.value; });
    if (!cat) return { error: t('cen.error.category') };
    var percent = el.mode.value === 'percent';
    var value = percent ? Number(String(el.value.value).replace(',', '.')) : M.parseAmount(el.value.value);
    if (value == null || !Number.isFinite(value) || value <= 0 || (percent && value > 100 && el.direction.value === '-1')) {
      return { error: percent ? t('cen.error.percent') : t('cen.error.amount') };
    }
    var from = Number(el.from.value), to = Number(el.to.value);
    if (to < from) return { error: t('cen.error.monthOrder') };
    return { op: { type: 'category', catId: cat.id, name: cat.name, mode: percent ? 'percent' : 'amount',
      value: Number(el.direction.value) * value, fromYm: from, toYm: to } };
  }
  if (type === 'debt') return _readDebtForm(el, data);
  if (type === 'payroll') return _readPayrollForm(el, data);
  var direction = el.direction.value === 'in' ? 'in' : 'out';
  var name = String(el.name.value).trim();
  if (!name) return { error: t(direction === 'in' ? 'cen.error.nameIn' : 'cen.error.nameOut') };
  var total = M.parseAmount(el.total.value);
  if (total == null) return { error: t('cen.error.amount') };
  var first = el.date.value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || first < data.asOf) return { error: t('cen.error.date') };
  var count = Number(el.count.value);
  if (!Number.isInteger(count) || count < 1 || count > 48) return { error: t('cen.error.count') };
  if (count > total) return { error: t('cen.error.tooSmall') };
  var category = _cenCategoryOptions(data, direction).find(function (c) { return c.value === el.cat.value; });
  if (!category) return { error: t('cen.error.category') };
  return { op: { type: 'extra', name: name, total: total, direction: direction, date: first,
    accountId: el.account.value || null, catId: category.value, count: count } };
}

function _readDebtForm(el, data) {
  var M = window.CenarioModel;
  var debt = (data.debts || []).find(function (d) { return d.id === el.debt.value; });
  if (!debt) return { error: t('cen.error.debt') };
  var effect = el.effect.value;
  var amount = M.parseAmount(el.amount.value);
  if (amount == null) return { error: t('cen.error.amount') };
  if (effect !== 'payoff' && amount >= debt.balance) {
    return { error: t('cen.error.coversBalance', { payoff: t('cen.option.payoff') }) };
  }
  var date = el.date.value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < data.asOf) return { error: t('cen.error.date') };
  var op = { type: 'debt', debtId: debt.id, name: debt.name, amount: amount, date: date,
    accountId: el.account.value || null, effect: effect };
  if (!debt.scheduleId && !debt.payroll && el.schedule.value) op.scheduleId = el.schedule.value;
  if (effect === 'installment' && String(el.installment.value).trim()) {
    op.installment = M.parseAmount(el.installment.value);
    if (op.installment == null) return { error: t('cen.error.installment') };
  }
  if (effect === 'payoff') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(el.validUntil.value)) return { error: t('cen.error.validUntil') };
    op.validUntil = el.validUntil.value;
  }
  return { op: op };
}

/** Lê a mudança da folha. A data é o início do efeito; no consignado é a data
 * prevista de fim ou a da quitação antecipada. */
function _readPayrollForm(el, data) {
  var M = window.CenarioModel;
  var payroll = data.payroll;
  if (!payroll) return { error: t('cen.payroll.error.noPayroll') };
  var date = el.date.value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < data.asOf) return { error: t('cen.error.date') };
  var kind = el.kind.value;
  if (kind === 'payoff') {
    var item = (payroll.consignados || []).find(function (c) { return c.codigo === el.consignado.value; });
    if (!item) return { error: t('cen.payroll.error.consignado') };
    var early = el.payoffMode.value === 'early';
    if (early && !(item.balance > 0)) return { error: t('cen.payroll.error.noBalance') };
    return { op: { type: 'payroll', kind: 'payoff', codigo: item.codigo, name: item.descricao,
      from: date, payoff: early, balance: early ? item.balance : null, installment: item.valor } };
  }
  if (kind === 'gain') {
    var amount = M.parseAmount(el.gain.value);
    if (amount == null) return { error: t('cen.error.amount') };
    var annual = String(el.annual.value || '').trim() ? M.parseAmount(el.annual.value) : 0;
    if (annual == null) return { error: t('cen.payroll.error.annual') };
    return { op: { type: 'payroll', kind: 'gain', name: t('cen.payroll.gainName'), from: date,
      amount: amount, annual: annual } };
  }
  var earning = (payroll.earnings || []).find(function (e) { return e.codigo === el.rubrica.value; });
  if (!earning) return { error: t('cen.payroll.error.earning') };
  var value = M.parseAmount(el.lost.value);
  if (value == null) return { error: t('cen.error.amount') };
  return { op: { type: 'payroll', kind: kind === 'benefit' ? 'benefit' : 'provento',
    codigo: earning.codigo, name: earning.descricao, amount: value, from: date } };
}

function _onCenSubmit(e) {
  var form = e.target;
  if (form && form.hasAttribute && form.hasAttribute('data-alt-rename-form')) {
    e.preventDefault();
    _closeAltRename(form.elements.altName.value);
    return;
  }
  if (!form || !form.getAttribute || !form.getAttribute('data-cen-type')) return;
  e.preventDefault();
  var read = _readCenForm(form, _lastData);
  var erro = form.querySelector('.fc-cen-error');
  if (read.error) { erro.textContent = read.error; erro.hidden = false; return; }
  var op = read.op;
  if (_cenDraftAlt) _cenario = Alternativas.select(_cenario, _cenDraftAlt);
  op.id = 'op' + (++_cenarioSeq);
  _cenario = Alternativas.setOps(_cenario, Alternativas.withOperation(Alternativas.activeOps(_cenario), op));
  _openCenForm(null);
  _renderScenarioParts();
  if (op.type === 'debt' && _cenarioQueue.length) { _openCenDebt(_cenarioQueue.shift()); return; }
  var again = fcScenario.querySelector('[data-cen-form="' + op.type + '"]');
  if (again) again.focus();
}

function _onCenClick(e) {
  var t = e.target;
  if (!t || !t.closest) return;
  var alt = t.closest('[data-alt-select], [data-alt-new], [data-alt-rename], [data-alt-cancel], '
    + '[data-alt-duplicate], [data-alt-remove]');
  if (alt) { _onAltClick(alt); return; }
  var hit = t.closest('[data-cen-form], [data-cen-example], [data-cen-remove], [data-cen-cat], [data-cen-cancel], [data-cen-undo], #fc-scenario-clear');
  if (!hit) return;
  if (hit.hasAttribute('data-cen-undo')) { _undoCen(); return; }
  if (hit.hasAttribute('data-cen-form') || hit.hasAttribute('data-cen-example')) {
    var example = hit.getAttribute('data-cen-example');
    _cenOpener = example ? '[data-cen-example="' + example + '"]'
      : '[data-cen-form="' + hit.getAttribute('data-cen-form') + '"]';
    if (example) _openCenExample(example);
    else _openCenForm(hit.getAttribute('data-cen-form'));
    return;
  }
  if (hit.hasAttribute('data-cen-cancel')) {
    _openCenForm(null);
    // Cancelar não é apagar: o foco volta ao botão que abriu o formulário,
    // como acontece ao salvar.
    var abridor = _cenOpener && fcScenario.querySelector(_cenOpener);
    if (abridor) abridor.focus();
    return;
  }
  if (hit.hasAttribute('data-cen-remove')) {
    var id = hit.getAttribute('data-cen-remove');
    _cenario = Alternativas.setOps(_cenario,
      Alternativas.activeOps(_cenario).filter(function (op) { return op.id !== id; }));
  } else if (hit.hasAttribute('data-cen-cat')) {
    _gradeDisabled['delete'](hit.getAttribute('data-cen-cat'));
  } else {
    _clearWithUndo();
  }
  _renderScenarioParts();
  var next = fcScenario.querySelector('[data-cen-undo]')
    || fcScenario.querySelector('.fc-cen-x, [data-cen-form]') || fcCenOpen;
  if (next) next.focus();
}

function _onCenChange(e) {
  var t = e.target;
  var form = t && t.form;
  if (!form || !form.getAttribute('data-cen-type')) return;
  if (t.name === 'event') _fillCenEvent(form);
  if (form.getAttribute('data-cen-type') === 'debt' && (t.name === 'effect' || t.name === 'debt')) _syncDebtForm(form);
  if (form.getAttribute('data-cen-type') === 'payroll'
    && ['kind', 'consignado', 'payoffMode', 'rubrica'].includes(t.name)) {
    _syncPayrollForm(form, true);
  }
  // Entrada não parcela nem cai em cartão, e leva categoria de receita.
  if (t.name === 'direction' && form.getAttribute('data-cen-type') === 'extra') {
    form.elements.account.innerHTML = _cenOptions(_cenAccountOptions(_lastData, t.value), '');
    form.elements.cat.innerHTML = _cenOptions(_cenCategoryOptions(_lastData, t.value), '');
  }
}

// ─── YEAR BOUNDARY MARKER ────────────────────────────────────────────────────
// O plugin mora em Charts (o Histórico de Relatórios desenha a mesma marca);
// aqui fica só a extração do ano, que na Projeção vem em `ym` numérico.
function _yearBoundary(data) {
  return Charts.yearBoundaryPlugin((data.months || []).map(function (m) {
    return Math.floor(m.ym / 100);
  }));
}

// Linha do piso de liquidez: nível em que caixa e cheque especial acabam. É
// limiar de estado (perigo), não série — por isso vermelho e tracejado, com
// rótulo próprio. Sem o rótulo a linha seria cor sozinha carregando significado.
function _pisoPlugin(runway, values) {
  return {
    id: 'fcPisoLiquidez',
    afterDraw: function (chart) {
      if (!runway || typeof runway.piso !== 'number' || !chart.scales.y) return;
      var y = chart.scales.y.getPixelForValue(runway.piso / 100);
      var area = chart.chartArea;
      if (y < area.top || y > area.bottom) return; // fora da escala: não desenha
      var ctx = chart.ctx;
      ctx.save();
      ctx.strokeStyle = Charts.cssVar('--red-h');
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(area.left, y);
      ctx.lineTo(area.right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = Charts.cssVar('--red-h');
      var cf = Charts.chartFont();
      ctx.font = cf.size + 'px ' + cf.family;
      var spot = _pisoLabelSpot(chart, y, t('piso.creditEnds'), values);
      ctx.textAlign = spot.align;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(t('piso.creditEnds'), spot.x, spot.baseline);
      ctx.restore();
    },
  };
}

/** Canto do rótulo do piso que a série e o valor do último ponto deixam livre:
 * acima ou abaixo do piso, à esquerda, no meio ou à direita. */
function _pisoLabelSpot(chart, y, text, values) {
  var area = chart.chartArea;
  var size = Charts.chartFont().size;
  var width = chart.ctx.measureText(text).width;
  var places = [['left', area.left + 4], ['center', (area.left + area.right) / 2], ['right', area.right - 4]];
  var spots = [];
  [y - 6, y + size + 3].forEach(function (baseline) {
    places.forEach(function (place) {
      var box = Charts.textBox(place[1], baseline, width, size, place[0]);
      if (!spots.length || box.bottom <= area.bottom) {
        spots.push({ align: place[0], x: place[1], baseline: baseline, box: box });
      }
    });
  });
  var lines = [Charts.linePoints(chart, values)];
  var end = chart.$endLabelBox;
  // As diagonais da caixa do outro rótulo entram como obstáculo.
  if (end) {
    lines.push([{ x: end.left, y: end.top }, { x: end.right, y: end.bottom }],
      [{ x: end.left, y: end.bottom }, { x: end.right, y: end.top }]);
  }
  return Charts.clearSpot(spots, lines);
}

// Banda de incerteza: dois datasets sem linha, o de cima preenchendo até o de
// baixo. Cinza de propósito — incerteza não é entidade nem status, e pintá-la de
// verde/vermelho competiria com o sinal da própria curva. Fica atrás da linha
// (order alto) e fora do tooltip.
function _bandaDatasets(cen, values) {
  if (!cen.banda || cen.banda.length !== values.length) return [];
  var cor = Charts.cssVar('--border3') || '#314060';
  var base = {
    borderWidth: 0, pointRadius: 0, pointHitRadius: 0, pointHoverRadius: 0,
    tension: 0.25, order: 9,
  };
  return [
    Object.assign({
      label: '__banda_sup', data: values.map(function (v, i) {
        return v == null ? null : v + cen.banda[i] / 100;
      }),
      fill: '+1', backgroundColor: Charts.alpha(cor, 0.45),
    }, base),
    Object.assign({
      label: '__banda_inf', data: values.map(function (v, i) {
        return v == null ? null : v - cen.banda[i] / 100;
      }),
      fill: false,
    }, base),
  ];
}

// ─── CHART: CAIXA ─────────────────────────────────────────────────────────────
function _renderChartAcum(data, cen) {
  Charts.destroyChart(_chartAcum);
  _chartAcum = null;
  var a11y = _chartA11yContext(cen);
  if (!data.months.length) {
    if (fcChartAcumCard) fcChartAcumCard.hidden = true;
    _syncChartA11y(fcCanvasAcum, fcSummaryAcum,
      t('a11y.cash') + ' · ' + a11y.label, []);
    return;
  }
  if (fcChartAcumCard) fcChartAcumCard.hidden = false;
  var yms = _yms(data.months);
  var labels = _markCurrent(_labels(data.months), yms);
  var values = cen.cumulative.map(function (v) { return v == null ? null : v / 100; });
  var c      = Charts.chartColors();
  var zeroCol = Charts.cssVar('--border3') || c.muted;
  var segColor = function (ctx) { return ctx.p1.parsed.y >= 0 ? c.green : c.red; };
  var lastValue = values[values.length - 1];
  var plugins = [_yearBoundary(data), _pisoPlugin(cen.runway, values)];
  if (lastValue != null) {
    plugins.push(Charts.endLabelPlugin({
      data: values,
      color: function (v) { return v >= 0 ? c.green : c.red; },
    }));
  }
  _syncChartA11y(fcCanvasAcum, fcSummaryAcum,
    t('a11y.cash') + ' · ' + a11y.label,
    [a11y.summary].concat(labels.map(function (label, i) {
      return values[i] == null
        ? t('chart.noBudgetMonth', { label: label })
        : t('chart.balance', { label: label, amount: Charts.moneyText(values[i], { plus: true }) });
    })));

  _chartAcum = new window.Chart(fcCanvasAcum, {
    type: 'line',
    plugins: plugins,
    data: {
      labels: _axisLabels(_labels(data.months), yms),
      datasets: [{
        data: values,
        borderColor: lastValue == null ? c.muted : (lastValue >= 0 ? c.green : c.red),
        segment: { borderColor: segColor },
        fill: Charts.originFill(values, Charts.alpha(c.green, 0.15), Charts.alpha(c.red, 0.13)),
        tension: 0.25,
        borderJoinStyle: 'round',
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHitRadius: 12,
        borderWidth: 2,
        order: 0,
      }].concat(_bandaDatasets(cen, values)),
    },
    options: Charts.defaultOptions({
      layout: { padding: { top: 14 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          // A banda não é série: aparecer no tooltip com nome interno seria ruído.
          filter: function (ctx) { return ctx.dataset.label !== '__banda_sup' && ctx.dataset.label !== '__banda_inf'; },
          callbacks: {
            label: function (ctx) {
              if (ctx.raw == null) return '—';
              var txt = Charts.money(ctx.raw, { plus: true });
              if (!cen.banda) return txt;
              var meia = cen.banda[ctx.dataIndex] / 100;
              return txt + '  ± ' + Charts.maskMoney(Math.round(meia).toLocaleString(window.Locale.formatLocale));
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 },
        },
        y: {
          grid: {
            color: function (g) { return g.tick.value === 0 ? zeroCol : c.border; },
            lineWidth: function (g) { return g.tick.value === 0 ? 1.5 : 1; },
          },
          ticks: { color: c.muted, font: Charts.chartFont(), callback: Charts.brlTick() },
        },
      },
    }),
  });
}

// ─── CHART: RECEITA vs DESPESA ────────────────────────────────────────────────
function _renderChartRd(data, cen) {
  Charts.destroyChart(_chartRd);
  _chartRd = null;
  var a11y = _chartA11yContext(cen);
  if (!data.months.length) {
    if (fcChartRdCard) fcChartRdCard.hidden = true;
    _syncChartA11y(fcCanvasRd, fcSummaryRd,
      t('a11y.rd') + ' · ' + a11y.label, []);
    return;
  }
  if (fcChartRdCard) fcChartRdCard.hidden = false;
  var yms      = _yms(data.months);
  var labels   = _markCurrent(_labels(data.months), yms);
  var receitas = cen.months.map(function (m) { return m.receita == null ? null : m.receita / 100; });
  var despesas = cen.months.map(function (m) { return m.despesa == null ? null : m.despesa / 100; });
  var c        = Charts.chartColors();
  _syncChartA11y(fcCanvasRd, fcSummaryRd,
    t('a11y.rd') + ' · ' + a11y.label,
    [a11y.summary].concat(labels.map(function (label, i) {
      if (receitas[i] == null || despesas[i] == null) return t('chart.noBudgetMonth', { label: label });
      return t('chart.rd', { label: label, income: Charts.moneyText(receitas[i]), expense: Charts.moneyText(despesas[i]) });
    })));

  _chartRd = new window.Chart(fcCanvasRd, {
    type: 'bar',
    plugins: [_yearBoundary(data)],
    data: {
      labels: _axisLabels(_labels(data.months), yms),
      datasets: [
        {
          label: t('chart.income'),
          data: receitas,
          backgroundColor: Charts.alpha(c.green, 0.7),
          borderRadius: 4,
          categoryPercentage: 0.7,
          barPercentage: 0.85,
        },
        {
          label: t('chart.expense'),
          data: despesas,
          backgroundColor: Charts.alpha(c.red, 0.7),
          borderRadius: 4,
          categoryPercentage: 0.7,
          barPercentage: 0.85,
        },
      ],
    },
    options: Charts.defaultOptions({
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              if (ctx.raw == null) return ctx.dataset.label + ': —';
              return ctx.dataset.label + ': ' + Charts.money(ctx.raw);
            },
            footer: function (items) {
              if (!items.length) return '';
              var i = items[0].dataIndex;
              if (receitas[i] == null || despesas[i] == null) return t('chart.netEmpty');
              var net = Math.round((receitas[i] - despesas[i]) * 100);
              return Charts.maskMoney(t('chart.net', { amount: fmtSigned(net, { plus: true }) }));
            },
          },
        },
      },
    }),
  });
}

// ─── CHART: BIG-4 PROJETADO ───────────────────────────────────────────────────
// Mesma barra empilhada 100% do Histórico Big-4 (plano.js renderBig4History),
// mas projetando os próximos 12 meses a partir do forecast híbrido por categoria
// — alocando cada mês em Fixos / G. livre / Invest. / Reserva / Não alocado.
function _renderChartB4(big4, cen) {
  Charts.destroyChart(_chartB4);
  _chartB4 = null;
  // O renderer tem chamadores puros legados que só exercitam o Chart.js e não
  // possuem contexto/refs DOM. Na página, os dois caminhos reais sempre passam
  // `cen`, e portanto continuam sincronizando nome e resumo.
  var a11y = cen ? _chartA11yContext(cen) : null;
  if (fcB4Legend) fcB4Legend.innerHTML = '';
  if (!big4 || !big4.months || !big4.months.length) {
    if (fcChartB4Card) fcChartB4Card.hidden = true;
    if (a11y) {
      _syncChartA11y(fcCanvasB4, fcSummaryB4,
        t('a11y.alloc') + ' · ' + a11y.label, []);
    }
    return;
  }
  if (fcChartB4Card) fcChartB4Card.hidden = false;
  var months  = big4.months;
  var yms = _yms(months);
  var labels  = _markCurrent(Model.seriesLabels(yms), yms);
  var c = Charts.chartColors(), surface = Charts.cssVar('--surface2');

  // Cada pilar vira um dataset empilhado; Outros (despesa fora dos 4 pilares,
  // mesma classificação da grade abaixo) fica logo antes de Não alocado (nome do
  // Plano e da grade) no topo — sem isso essa despesa superestimava a folga real.
  var configured = FC_B4_PILLARS.filter(p => !big4.notConfigured?.includes(p.key));
  var datasets = configured.map(function (p) {
    return {
      label: p.label,
      data: months.map(function (m) { return m[p.key] == null ? null : m[p.key].pct; }),
      backgroundColor: Charts.cssVar(p.colorKey),
      borderColor: surface,
      borderWidth: 2,
      borderRadius: 0,
    };
  });
  datasets.push({
    label: t('chart.other'),
    data: months.map(function (m) { return m.outros == null ? null : m.outros.pct; }),
    backgroundColor: Charts.cssVar(FC_B4_OUTROS_KEY),
    borderColor: surface,
    borderWidth: 2,
    borderRadius: 0,
  });
  datasets.push({
    label: t('chart.notAllocated'),
    data: months.map(function (m) { return m.livre == null ? null : m.livre; }),
    backgroundColor: Charts.cssVar(FC_B4_LIVRE_KEY),
    borderColor: surface,
    borderWidth: 2,
    borderRadius: { topLeft: 2, topRight: 2 },
  });
  if (a11y) {
    _syncChartA11y(fcCanvasB4, fcSummaryB4,
      t('a11y.alloc') + ' · ' + a11y.label,
      [a11y.summary].concat(labels.map(function (label, i) {
        if (datasets.some(function (dataset) { return dataset.data[i] == null; })) {
          return t('chart.noBudgetMonth', { label: label });
        }
        return label + ': ' + datasets.map(function (dataset) {
          return dataset.label + ' ' + dataset.data[i] + '%';
        }).join('; ') + '.';
      })));
  }

  // Eixo dinâmico (mesma régua do Histórico Big-4, web/plano-model.js): nunca
  // corta silenciosamente um mês que passa de 100% da receita.
  var perMonthPct = months.map(function (m) {
    var vals = configured.map(function (p) { return m[p.key] == null ? null : m[p.key].pct; });
    vals.push(m.outros == null ? null : m.outros.pct, m.livre == null ? null : m.livre);
    return vals;
  });
  var axis = window.PlanoModel.stackedAxis(perMonthPct);

  _chartB4 = new window.Chart(fcCanvasB4, {
    type: 'bar',
    data: { labels: _axisLabels(Model.seriesLabels(yms), yms), datasets: datasets },
    options: Charts.defaultOptions({
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) {
              var m = months[ctx.dataIndex];
              var def = FC_B4_PILLARS.find(function (p) { return p.label === ctx.dataset.label; });
              if (!def) {
                // segmentos "Outros"/"Não alocado" — sem meta, mode 'free'
                if (ctx.raw == null) return ctx.dataset.label + ': —';
                return ctx.dataset.label + ': ' + ctx.raw + '%' + t('chart.ofIncome');
              }
              var pillar = m[def.key];
              if (!pillar) return ctx.dataset.label + ': —';
              var dir = (def.mode === 'cap') ? '≤' : '≥';
              return ctx.dataset.label + ': ' + pillar.pct + '% · ' + t('chart.target') + ' ' + dir + pillar.target + '% '
                + (pillar.ok ? '✓' : '✗') + (m.inc === 0 ? t('chart.noIncome') : '');
            },
          },
        },
      },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 } },
        y: { stacked: true, min: axis.min, max: axis.max, grid: { color: c.border }, ticks: { color: c.muted, callback: function (v) { return v + '%'; } } },
      },
    }),
  });

  _renderB4Legend(configured, big4.notConfigured || []);
}

/** @param {typeof FC_B4_PILLARS} configured @param {string[]} notConfigured */
function _renderB4Legend(configured, notConfigured) {
  if (fcB4Legend) {
    fcB4Legend.innerHTML = legendHtml(configured
      .map(function (p) { return { label: p.label, color: Charts.cssVar(p.colorKey) }; })
      .concat([
        { label: t('chart.other'), color: Charts.cssVar(FC_B4_OUTROS_KEY) },
        { label: t('chart.notAllocated'), color: Charts.cssVar(FC_B4_LIVRE_KEY) },
      ]));
    for (const key of notConfigured) {
      fcB4Legend.insertAdjacentHTML('beforeend', `<a href="/configuracao?aba=contas">${esc(pillarLabel(key))} · ${esc(Locale.t('pillars.notConfigured'))}</a>`);
    }
  }
}

// ─── CHART: PROJEÇÃO DE PATRIMÔNIO ──────────────────────────────────────────
// Uma linha só (1 série ⇒ sem legenda, padrão dataviz), do fechamento do mês
// anterior projetando 12 meses à frente. Segue o padrão #441 das linhas
// temporais: cor por sinal no segmento e fill até a origem, porque patrimônio
// negativo é uma leitura possível e o zero é o divisor que importa.
function _renderChartNw(cen) {
  Charts.destroyChart(_chartNw);
  _chartNw = null;
  var a11y = _chartA11yContext(cen);
  var nw = cen.netWorth;
  var serie = nw && nw.serie ? nw.serie : null;
  if (!serie || !serie.some(function (v) { return v != null; })) {
    if (fcChartNwCard) fcChartNwCard.hidden = true;
    _syncChartA11y(fcCanvasNw, fcSummaryNw,
      t('a11y.nw') + ' · ' + a11y.label, []);
    return;
  }
  if (fcChartNwCard) fcChartNwCard.hidden = false;

  var c = Charts.chartColors();
  var reais = serie.map(function (v) { return v == null ? null : v / 100; });
  var nwYms = Array.isArray(nw.months) && nw.months.length ? nw.months : null;
  if (!nwYms && cen.months && cen.months.length) {
    var firstYm = cen.months[0].ym;
    var anchorYm = firstYm % 100 === 1
      ? (Math.floor(firstYm / 100) - 1) * 100 + 12 : firstYm - 1;
    nwYms = [anchorYm].concat(cen.months.map(function (m) { return m.ym; }));
  }
  var labels = (nwYms ? Model.seriesLabels(nwYms) : (nw.labels || [])).slice();
  // O primeiro ponto é anterior à janela: sem dizer o que é, o gráfico parece começar no mês errado.
  if (labels.length) labels[0] = t('chart.nwAnchor', { label: labels[0] });
  // O ponto 0 é a âncora, anterior à janela.
  var pontos = [/** @type {number|null} */ (null)].concat((nwYms || []).slice(1));
  var rows = _markCurrent(labels, pontos).map(function (label, i) {
    return reais[i] == null
      ? t('chart.noBudgetMonth', { label: label })
      : t('chart.balance', { label: label, amount: Charts.moneyText(reais[i]) });
  });
  var primeiro = reais[Totais.inicioTotais(_lastData)];
  var ultimo = null;
  for (var k = reais.length - 1; k >= 0; k--) {
    if (reais[k] != null) { ultimo = reais[k]; break; }
  }
  if (primeiro != null && ultimo != null) {
    rows.push(t('chart.nwVariation', { amount: Charts.moneyText(ultimo - primeiro) }));
  }
  _syncChartA11y(fcCanvasNw, fcSummaryNw,
    t('a11y.nw') + ' · ' + a11y.label, [a11y.summary].concat(rows));

  _chartNw = new window.Chart(fcCanvasNw, {
    type: 'line',
    plugins: ultimo == null ? [] : [Charts.endLabelPlugin({
      data: reais,
      color: function (v) { return Charts.netWorthColor(v, c); },
    })],
    data: {
      labels: _axisLabels(labels, pontos),
      datasets: [{
        label: t('chart.netWorth'),
        data: reais,
        borderColor: ultimo == null ? c.muted : Charts.netWorthColor(ultimo, c),
        segment: { borderColor: function (ctx) { return Charts.netWorthColor(ctx.p1.parsed.y, c); } },
        fill: Charts.originFill(reais, Charts.alpha(c.blue, 0.10), Charts.alpha(c.red, 0.10)),
        tension: 0.25,
        borderJoinStyle: 'round',
        pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 12, borderWidth: 2,
      }],
    },
    options: Charts.defaultOptions({
      layout: { padding: { top: 14 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function (ctx) { return Charts.money(ctx.raw); },
          },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: c.muted, font: Charts.chartFont(), maxRotation: 0, autoSkipPadding: 8 } },
        y: { grid: { color: c.border }, ticks: { color: c.muted, font: Charts.chartFont(), maxTicksLimit: 6, callback: Charts.brlTick() } },
      },
    }),
  });
}

/** Tela de toque, pela mesma regra do app (`any-pointer: coarse`). */
function _coarsePointer() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(any-pointer: coarse)').matches;
}

// ─── GRADE MÊS A MÊS ─────────────────────────────────────────────────────────
// Re-renderiza tudo que depende do cenário — que é a página inteira. Antes esta
// lista parava no Big-4, e patrimônio, avulsos, divergências e a tabela de 60
// dias seguiam mostrando a projeção cheia ao lado de números que já respeitavam
// o toggle. Não chama _renderAll só para não repetir o reveal/pull-to-refresh.
function _renderScenarioParts() {
  if (!_lastData) return;
  // `view` é o payload com as operações do cenário; sem nenhuma, é o próprio.
  var view = _cenarioView(_lastData);
  var cen = _scenario(view);
  _lastScenario = { view: view, cen: cen, results: _cenarioResults };
  _renderHead(view, cen);
  _renderBaseSelector(view, cen);
  _renderScenarioBar(view, cen);
  _renderComparison();
  _renderChartAcum(view, cen);
  _renderChartNw(cen);
  _renderChartRd(view, cen);
  _renderChartB4(cen.big4, cen);
  _renderGrade(view, cen);
  _renderOneoffs(cen);
  _renderDiverg(view, cen);
  _renderProjecao(cen.projecao, view.projecaoIndisponivel === true, _cashContext(view, cen));
  prepareTooltipTargets(fcContent);
}

// Trocar a visão do quadro de 60 dias (saldo bancário, uma conta ou caixa) não
// muda o cenário: reaproveita o cálculo da última renderização e redesenha só a
// tabela afetada. Sem o cache, cai no render completo — nunca numa tabela com o
// cenário de outra carga.
function _renderCashView() {
  if (!_lastData) return;
  if (!_lastScenario) { _renderScenarioParts(); return; }
  _renderProjecao(_lastScenario.cen.projecao, _lastScenario.view.projecaoIndisponivel === true,
    _cashContext(_lastScenario.view, _lastScenario.cen));
  prepareTooltipTargets(fcProjecao);
}

// Toggle what-if de categoria (liga/desliga da projeção). Não é colapsável: é
// estado de dado, sinalizado com aria-pressed. O expandir/recolher de bucket e
// grupo vem de initCollapsibles, ligado em initForecast.
function _onCatToggle(e) {
  var t = e.target;
  if (!t || !t.closest) return false;
  var cat = t.closest('.grade-cat-tog');
  if (!cat) return false;
  var id = cat.getAttribute('data-cat-id');
  if (!id) return true;
  if (_gradeDisabled.has(id)) _gradeDisabled['delete'](id);
  else _gradeDisabled.add(id);
  _renderScenarioParts();
  // _renderGrade recria o DOM da grade — o elemento focado (este toggle) foi
  // destruído e o foco volta pro <body>. Reaponta pro mesmo id, já que o
  // toggle de teclado (Enter/Espaço) é o caso onde isso mais importa.
  var refocused = fcGrade.querySelector('.grade-cat-tog[data-cat-id="' + CSS.escape(id) + '"]');
  if (refocused) refocused.focus();
  return true;
}

// Estoque futuro da Reserva. O primeiro mês é o saldo vivo puro: o aporte do
// mês em andamento pode já estar dentro dele e somá-lo novamente seria dupla
// contagem. A partir do segundo mês, acumula a mesma série do bucket Reserva
// que a grade e o cenário what-if usam. Uma lacuna interrompe a projeção.
function _reservaAcumulada(saldoAtual, aportes, n) {
  var out = [];
  if (!Number.isFinite(saldoAtual)) {
    for (var missing = 0; missing < n; missing++) out.push(null);
    return out;
  }
  var run = saldoAtual;
  var broken = false;
  for (var i = 0; i < n; i++) {
    if (i > 0 && aportes) {
      if (aportes[i] == null) broken = true;
      else if (!broken) run += aportes[i];
    }
    out.push(broken ? null : run);
  }
  return out;
}

/** @typedef {Array<number|null>} GradeCells */
/** @typedef {{id: string, cat: string, fundingValues?: GradeCells}} GradeCategory */
/** @typedef {{key: string, groups: Array<{grp: string, cats: GradeCategory[]}>}} GradeBucket */
/** @typedef {{type: string, label: string, cells: GradeCells, children?: GradeDetailRow[],
 *   key?: string, level?: string, cellCls?: string, rowCls?: string,
 *   cellTips?: Array<string|null>|null, toggle?: {id: string, off: boolean}, tooltip?: string}} GradeDetailRow */

/**
 * Linha de bucket da grade. Reserva e Investimentos são filhos de Aportes
 * líquidos, com as categorias direto abaixo do pilar.
 * @param {string} key @param {string} label @param {Array<number|null>} cells
 * @param {Array<string|null>} cellTips @param {GradeDetailRow[]} children
 * @returns {GradeDetailRow}
 */
function _gradeBucketRow(key, label, cells, cellTips, children) {
  if (key !== 'inv' && key !== 'res') {
    return { type: 'group', key: key, level: 'bucket', label: label,
             cells: cells, cellTips: cellTips, children: children };
  }
  return {
    type: 'group', key: key, level: 'group', label: label,
    cells: cells, cellTips: cellTips, cellCls: 'grade-g-td',
    rowCls: 'grade-row grade-sub grade-pillar grade-pillar--' + key,
    children: children,
  };
}

/**
 * Não alocado, o resultado do mês e o destaque do fecho. A referência (o Não
 * alocado na outra base) era uma linha própria; hoje é o sufixo do tooltip de
 * cada célula, sob o mesmo cenário. Envelope não tem referência de Tracking.
 * @param {Array<number|null>} saldo @param {any[]} months @param {any} cen
 * @returns {any}
 */
function _gradeFreeRow(saldo, months, cen, labels) {
  var refText = cen.orc
    ? { label: t('grade.referenceProj'), missing: t('grade.missingProj') }
    : { label: t('grade.referenceOrc'), missing: t('grade.missingOrc') };
  return { type: 'row', label: t('grade.notAllocated'),
    tooltip: t('grade.notAllocatedTip'),
    cells: saldo, kind: 'signed',
    cellTips: cen.envelope ? null : saldo.map(function (v, i) {
      return gradeFreeTip(v, (cen.months[i] || months[i]).saldoOrcado, refText, labels[i]);
    }),
    rowCls: 'grade-row grade-row--bold grade-row--total' };
}

/** Tooltip da célula de capacidade por categoria no Envelope: saldo trazido e
 * alocado antes da capacidade; valor ausente leva o motivo, nunca zero. */
function _fundingCellTips(c, months, labels) {
  var fundingValues = c.fundingValues || [];
  var carried = c.fundingCarriedInValues || [];
  var allocated = c.fundingAllocatedValues || [];
  return fundingValues.map(function (value, i) {
    return Model.fundingCellTip({
      month: labels[i], capacity: value, carried: carried[i], allocated: allocated[i],
      reason: value == null ? _fundingReasonText(months[i].fundingReason, labels[i]) : null,
    });
  });
}

/** Tooltip da célula de pilar: valor e base antes do percentual; o que saiu do
 * cenário e o saldo da Reserva entram no mesmo tooltip. */
function _bucketCellTips(b, bv, bOff, labels, despesas, receita, cen) {
  return bv.map(function (v, i) {
    return gradeShareTip(b.key, v,
      { label: labels[i], despesa: despesas[i], receita: receita[i] }, {
        notes: bOff[i] ? [t('grade.outOfScenario', { amount: fmtBRL(bOff[i]) })] : [],
        reserve: b.key === 'res',
        reservaSaldo: b.key === 'res' ? cen.reservaAcumulada[i] : null,
      });
  });
}

/** Segunda linha do cabeçalho da coluna do mês em curso.
 * @param {Array<{ym: number}>} months */
function _currentNotes(months) {
  var notes = /** @type {Record<number, string>} */ ({});
  var i = _currentIndex(_yms(months));
  if (i >= 0) notes[i] = t('window.current');
  return notes;
}

/** Monta os detalhes visíveis com subtotais de todas as categorias.
 * @param {{months: Array<{fundingReason?: string|null}>, buckets?: GradeBucket[]}} data
 * @param {{envelope: boolean, grade: {
 *   bucketVals: Record<string, GradeCells>, bucketOff: Record<string, GradeCells>,
 *   grpVals: Record<string, GradeCells>, despesasFamiliares: GradeCells, receita: GradeCells
 * }}} cen @param {string[]} labels
 * @param {(category: GradeCategory) => GradeCells} categoryCells
 * @param {(category: GradeCategory, cells: GradeCells) => boolean} include
 */
function _gradeBucketRows(data, cen, labels, categoryCells, include) {
  var T = cen.grade;
  var months = data.months;
  var meta = /** @type {Record<string, {label: string}>} */ ({});
  FC_BUCKETS.forEach(function (b) { meta[b.key] = b; });

  var despesasFamiliares = T.despesasFamiliares;
  var receita = T.receita;

  var buckRowsByKey = /** @type {Record<string, GradeDetailRow>} */ ({});
  (data.buckets || []).forEach(function (b) {
    var m0 = meta[b.key] || { label: b.key };
    var bv = T.bucketVals[b.key];
    var bOff = T.bucketOff[b.key] || [];

    // Reserva e Investimentos são filhos de Aportes líquidos, com as categorias
    // direto abaixo do pilar: a grade tem dois níveis de colapso, e o grupo do
    // Actual (em geral o técnico de transferências) não é decisão de ninguém.
    var isAporte = b.key === 'inv' || b.key === 'res';

    /** @param {GradeCategory} c @returns {GradeDetailRow|null} */
    function catRow(c) {
      var off = _gradeDisabled.has(c.id);
      var cells = categoryCells(c);
      if (!off && !include(c, cells)) return null;
      return {
        type: 'row',
        label: c.cat,
        rowCls: 'grade-row grade-sub grade-sub-cat grade-cat-row' + (off ? ' grade-cat-off' : ''),
        cells: cells,
        cellTips: cen.envelope ? _fundingCellTips(c, months, labels) : null,
        toggle: { id: c.id, off: off },
        tooltip: t('grade.catToggle', { action: t(off ? 'grade.include' : 'grade.exclude') }),
      };
    }

    var children = /** @type {GradeDetailRow[]} */ ([]);
    b.groups.forEach(function (g) {
      var gkey = b.key + '::' + g.grp;
      var cRows = g.cats.map(catRow).filter(function (row) { return row !== null; });
      if (!cRows.length) return;
      if (isAporte) { children = children.concat(cRows); return; }
      children.push({
        type: 'group', key: gkey, level: 'group', label: g.grp,
        cells: T.grpVals[gkey], cellCls: 'grade-g-td', children: cRows,
      });
    });

    if (!children.length) return;

    // O percentual é inteiro, e a maioria das categorias é pequena demais para
    // mover um ponto: sem dizer o valor que saiu, o tooltip parece não ter
    // ouvido o toggle. Só aparece quando há algo fora neste bucket.
    var cellTips = _bucketCellTips(b, bv, bOff, labels, despesasFamiliares, receita, cen);

    buckRowsByKey[b.key] = _gradeBucketRow(b.key, m0.label, bv, cellTips, children);
  });

  return buckRowsByKey;
}

/** @param {string[]} names */
function _hiddenGradeNote(names) {
  if (!names.length) return '';
  return '<details class="fc-grade-hidden dtable-note"><summary>'
    + tx('grade.hiddenCategories', { count: names.length }) + '</summary><ul>'
    + names.map(function (name) { return '<li>' + esc(name) + '</li>'; }).join('')
    + '</ul></details>';
}

function _renderGrade(data, cen) {
  if (!data.months.length) {
    fcGrade.innerHTML = emptyState(t('grade.noMonths'));
    return;
  }
  var months  = data.months;
  var labels  = _labels(months);
  var buckets = data.buckets || [];
  var incomeSources = data.incomeSources || [];
  var T = cen.grade;
  var receita = T.receita;

  var hiddenNames = /** @type {string[]} */ ([]);
  var coverage = cen.orc ? Totais.budgetCoverage(data) : null;
  /** @param {GradeCategory} category */
  function categoryCells(category) {
    var cells = /** @type {GradeCells} */ (Totais.catValues(category, cen.orc));
    if (!coverage) return cells;
    var covered = coverage;
    return cells.map(function (v, i) { return covered[i] ? v : null; });
  }
  /** @param {GradeCategory} category @param {GradeCells} cells */
  function include(category, cells) {
    if (gradeHasValue(cells) || (cen.envelope && category.fundingValues?.some(function (v) { return v != null && v > 0; }))) {
      return true;
    }
    hiddenNames.push(category.cat);
    return false;
  }
  var buckRowsByKey = _gradeBucketRows(data, cen, labels, categoryCells, include);

  /** @param {string[]} keys */
  function rowsFor(keys) {
    return keys.map(function (key) { return buckRowsByKey[key]; })
      .filter(function (r) { return !!r; });
  }

  var inicio = Totais.inicioTotais(data);
  var somadas = /** @type {Record<string, Array<number|null>>} */ ({});
  Object.keys(T.bucketVals).concat('livre').forEach(function (key) {
    somadas[key] = ((key === 'livre' ? T.naoAlocado : T.bucketVals[key]) || []).slice(inicio);
  });
  var allocSummary = gradeAllocHtml(receita.slice(inicio), somadas, inicio
    ? { note: t('window.totalsTip', { period: _totalsRange(months, inicio) }) } : undefined);

  var incomeChildren = incomeSources.map(function (source) {
    var cells = categoryCells(source);
    if (!include(source, cells)) return null;
    return { type: 'row', label: source.cat, cells: cells,
             rowCls: 'grade-row grade-sub fc-income-source',
             labelCls: 'grade-g-lbl', cellCls: 'grade-g-td' };
  }).filter(Boolean);
  var recTip = t(cen.orc ? 'grade.incomeBudgeted' : 'grade.incomeProjected');
  var incomeBlock = incomeChildren.length
    ? { type: 'group', key: 'receita', level: 'bucket', label: t('grade.income'),
        tooltip: recTip, cells: receita, cellCls: 'val-pos',
        containerCls: 'grade-income', rowCls: 'grade-row grade-row--bold grade-row--income',
        children: incomeChildren }
    : { type: 'row', label: t('grade.income'), tooltip: recTip, cells: receita,
        cellCls: 'val-pos', rowCls: 'grade-row grade-row--bold grade-row--income' };

  var familyRow = { type: 'row', label: t('grade.totalExpenses'),
    tooltip: t('grade.totalExpensesTip'),
    cells: T.despesasFamiliares, cellCls: 'val-neg',
    rowCls: 'grade-row grade-row--bold grade-row--subtotal' };

  var aporteChildren = rowsFor(Totais.FUTURE_KEYS);
  var aportesGroup = { type: aporteChildren.length ? 'group' : 'row', key: 'aportes', level: 'bucket', label: t('grade.contributions'),
    tooltip: t('grade.contributionsTip'),
    cells: T.aportesFuturos, kind: 'signed',
    rowCls: 'grade-row grade-row--bold grade-row--subtotal',
    children: aporteChildren };

  // Só no Envelope: o Gap de cobertura é Projetado − Capacidade e precisa da
  // linha à vista. No Tracking a conta mora no tooltip do Não alocado.
  var totRow = { type: 'row', label: t('grade.projected'),
    tooltip: t('grade.projectedTip'),
    cells: T.despesaTotal, cellCls: 'val-neg',
    rowCls: 'grade-row grade-row--bold grade-row--subtotal' };

  var fundedRow = { type: 'row', label: t('grade.capacityRow'),
    tooltip: Model.capacityRowTip(), noSum: true,
    cells: months.map(function (m) { return m.fundedExpenses; }), cellCls: 'val-pos',
    cellTips: months.map(function (m, i) {
      return Model.capacityCellTip({ month: labels[i], capacity: m.fundedExpenses,
        reason: m.fundedExpenses == null ? _fundingReasonText(m.fundingReason, labels[i]) : null });
    }),
    rowCls: 'grade-row grade-row--bold grade-row--funded' };
  var toBudgetRow = { type: 'row', label: t('grade.toBudget'),
    tooltip: Model.toBudgetRowTip(), noSum: true,
    cells: months.map(function (m) { return m.toBudget; }), kind: 'signed',
    cellTips: months.map(function (m, i) {
      return Model.toBudgetCellTip({ month: labels[i], amount: m.toBudget,
        reason: m.toBudget == null ? _fundingReasonText(m.fundingReason, labels[i]) : null });
    }),
    rowCls: 'grade-row grade-row--bold grade-row--to-budget' };
  var fundingGapRow = { type: 'row', label: t('grade.gap'),
    tooltip: Model.gapRowTip(), noSum: true,
    cells: T.gapCobertura, kind: 'gap',
    cellTips: months.map(function (m, i) {
      return Model.gapCellTip({ month: labels[i],
        amount: T.gapCobertura[i],
        reason: m.fundedExpenses == null ? _fundingReasonText(m.fundingReason, labels[i]) : null });
    }),
    rowCls: 'grade-row grade-row--bold grade-row--funding-gap' };

  var sldRow = _gradeFreeRow(T.naoAlocado, months, cen, labels);

  var transfRow = { type: 'row', label: t('grade.otherTransfers'),
    tooltip: t('grade.otherTransfersTip'),
    cells: months.map(function (m) { return m.transferencias || 0; }), kind: 'transfer',
    cellTips: months.map(function (m, i) {
      return Model.transfersCellTip({ month: labels[i], total: m.transferencias || 0,
        items: m.transferenciasItens });
    }),
    rowCls: 'grade-row' };

  var acumRow = { type: 'row', label: t('grade.cashClosing'),
    tooltip: t('grade.cashClosingTip'), noSum: true,
    cells: T.acumulado, kind: 'signed', rowCls: 'grade-row grade-row--bold' };

  var rows = /** @type {any[]} */ ([incomeBlock])
    .concat({ type: 'section', label: t('grade.dailySection') })
    .concat(rowsFor(Totais.DAILY_KEYS), familyRow)
    .concat(aportesGroup)
    .concat(cen.envelope
      ? [totRow, fundedRow, toBudgetRow, fundingGapRow, sldRow, transfRow, acumRow]
      : [sldRow, transfRow, acumRow]);

  var inactivePlan = cen.envelope ? data.inactiveTrackingPlan : null;
  var transitionNote = inactivePlan
    ? '<p class="fc-transition-note text-note"><strong>' + tx('grade.transitionTitle') + '</strong> '
      + esc(t('grade.transition', { count: inactivePlan.months,
        first: monthLabel(inactivePlan.firstMonth, 'short'), last: monthLabel(inactivePlan.lastMonth, 'short') })) + '</p>'
    : '';

  // Sem escolha salva abrem só os buckets de despesa operacional; os grupos nascem
  // colapsados (senão a tabela fica grande demais). O que o usuário abriu ou fechou
  // vive em web/dobras.js e sobrevive a re-render, troca de base e recarga.
  var openGrps = _bucketsAbertosInicial(buckets);
  var totalsNote = inicio ? t('grade.totalsNote', { count: months.length - inicio }) : null;

  fcGrade.innerHTML = '<div class="card grade-card">' +
    '<div class="grade-head"><div>' +
    '<p class="sec-label">' + tx(cen.envelope ? 'grade.titleEnvelope' : (cen.orc ? 'grade.titleBudget' : 'grade.titleProjection'))
    + esc(Model.rangeLabel(months.map(function (m) { return m.ym; }))) + '</p>' +
    '<p class="dtable-note ' + (cen.envelope ? 'text-prose' : 'text-note') + '">' + (cen.envelope
      ? tx('grade.noteEnvelope')
      : tx('grade.noteTracking'))
    + tx(_coarsePointer() ? 'grade.noteToggle' : 'grade.noteToggleClick') + '</p>' + transitionNote + '</div>' +
    allocSummary + '</div>' +
    // --stick fica no valor estreito de propósito — só importa quando a grade
    // rola, e no ramo largo ela cabe; +12 meses é coberto pelo
    // scroll-padding-left do próprio @container.
    '<div class="tscroll" style="--stick:140px">' +
    gradeTable({
      columns: labels,
      columnNotes: _currentNotes(months),
      labelHead: t('grade.labelHead'),
      labelVar: '--grade-lbl',
      rows: rows,
      from: inicio,
      // Acumulado e Média somam os meses depois do mês em curso (o `from`);
      // o cabeçalho diz isso sem depender do tooltip.
      total: { label: t('grade.total'), note: totalsNote },
      avg: { label: t('grade.average'), note: totalsNote },
      dobra: { prefix: 'projecao.grade', abertos: openGrps },
    }) +
    '</div>' + _hiddenGradeNote(hiddenNames) + '</div>';

  // O toggle what-if re-renderiza só a grade (fora de _renderAll) — sem isso,
  // os data-tooltip das células recriadas ficam inacessíveis por teclado.
  prepareTooltipTargets(fcGrade);
}

/** Faixa localizada de uma janela de divergências; o label do servidor é só
 * compatibilidade com payload antigo. @param {number[]|undefined} yms @param {string|undefined} legacy */
function _windowSuffix(yms, legacy) {
  if (yms && yms.length) return ' · ' + esc(Model.rangeLabel(yms));
  return legacy ? ' · ' + esc(legacy) : '';
}

// ─── AVULSOS ──────────────────────────────────────────────────────────────────
function _renderOneoffs(cen) {
  if (!cen.oneoffs.length) { fcOneoffs.innerHTML = emptyState(t('oneoffs.empty')); return; }
  var allYms = (cen.months || []).map(function (m) { return m.ym; });
  var rows = cen.oneoffs.map(function (o) {
    var pos  = o.amt > 0;
    var neg  = o.amt < 0;
    var cls  = pos ? 'val-pos' : (neg ? 'val-neg' : 'cell-mut');
    var sign = pos ? '+' : (neg ? '−' : '');
    return '<div class="dtable-row' + (o.off ? ' row-off' : '') + '"' +
      (o.off ? ' data-tooltip="' + tx('oneoffs.offTip') + '"' : '') + '>' +
      '<span class="trunc">' + esc(o.occ ? Model.oneoffMonths(o.occ, allYms) : o.months.join(', ')) + '</span>' +
      '<span class="trunc">' + esc(o.name) + (o.scenario ? tx('base.scenarioSuffix') : '') +
        (o.divergence ? ' <span class="sched-label sched-label--divergence">' + tx('oneoffs.divergence') + '</span>' : '') + '</span>' +
      '<span class="trunc cell-mut">' + esc(o.category ?? '—') + '</span>' +
      '<span class="num prv ' + cls + '">' + sign + fmtBRL(Math.abs(o.amt)) + '</span>' +
      '</div>';
  }).join('');
  fcOneoffs.innerHTML = chartCard({
    title: t('oneoffs.title'),
    // Gramática: TEMPORAL = Mês(es) (abre a tabela, `max-content` e texto
    // alinhado à esquerda — não é `.num`, como a Data dos 60 dias) · PRIMARY =
    // Agendamento (único `1fr`) · SECONDARY = Categoria (largura estável) · MONEY
    // = Valor. No telefone, o CSS recompõe as quatro células em duas linhas para
    // manter Agendamento/Categoria legíveis e o valor inteiro, sem rolagem.
    body: '<div class="dtable fc-oneoffs-table" style="--cols:minmax(56px,max-content) minmax(120px,1fr) 180px minmax(84px,var(--dt-money)); '
      + '--cols-lg:minmax(64px,max-content) minmax(180px,1fr) 180px minmax(84px,var(--dt-money))">'
      + '<div class="dtable-hd"><span class="trunc">' + tx('oneoffs.months') + '</span>'
      + '<span class="trunc">' + tx('oneoffs.schedule') + '</span><span class="trunc">' + tx('oneoffs.category') + '</span>'
      + '<span class="num">' + tx('oneoffs.amount') + '</span></div>'
      + rows + '</div>',
  });
}

// ─── DIVERGÊNCIAS ─────────────────────────────────────────────────────────────

// Emoji sozinho não tem nome acessível — um leitor de tela anuncia "relógio
// despertador" ao lado do nome da categoria, o que não diz nada. O `role="img"`
// + `aria-label` dão o significado a quem usa leitor de tela; o `data-tooltip`
// dá o MESMO significado a quem enxerga, ao toque/hover no próprio ⏰ — sem
// gastar uma cláusula da nota da tabela.
var DRIVEN_LABEL = t('driven.label');
var DRIVEN_MARK = '<span role="img" aria-label="' + esc(DRIVEN_LABEL) + '" data-tooltip="' + esc(DRIVEN_LABEL) + '">⏰</span>';

/** Tooltip do Δ: o sentido em palavra ("acima do orçado"), já que a célula leva só a magnitude.
 * @param {{dir: string, text: string}} value @param {number} cents @param {string} overKey @param {string} underKey */
function _deltaTip(value, cents, overKey, underKey) {
  if (value.dir === 'even') return '';
  return ' data-tooltip="' + esc(t(value.dir === 'over' ? overKey : underKey, { amount: value.text })) + '"';
}

function _renderDiverg(data, cen) {
  if (cen.envelope) {
    var funding = cen.funding || { rows: [], totals: null };
    if (!funding.rows.length) {
      var reference = (data.months || []).find(function (month) {
        return month.ym === data.fundingReferenceMonth;
      });
      if (reference && reference.fundingReason === 'envelope_overallocated') {
        fcDiverg.innerHTML = chartCard({
          title: t('diverg.fundingCurrent'),
          body: emptyState(t('diverg.overallocated', { amount: fmtBRL(Math.abs(reference.toBudget || 0)) })),
        });
      } else if (reference && reference.fundingAvailable) {
        fcDiverg.innerHTML = emptyState(t('diverg.noFundingGaps'));
      } else {
        fcDiverg.innerHTML = emptyState(reference
          ? _fundingReasonText(reference.fundingReason, _monthWithYear(reference))
          : t('diverg.fundingUnavailable'));
      }
      return;
    }
    var fundingRows = funding.rows.map(function (d) {
      var gv = window.Locale.fmt.signedValue('delta', d.gap);
      return '<div class="dtable-row">'
        + '<span class="trunc">' + esc(d.cat) + (d.isDriven ? ' ' + DRIVEN_MARK : '') + '</span>'
        + '<span class="num prv">' + fmtBRL(d.forecastTotal) + '</span>'
        + '<span class="num prv">' + fmtBRL(d.fundingTotal) + '</span>'
        + '<span class="num prv ' + gv.cls + '"' + _deltaTip(gv, d.gap, 'diverg.gapOver', 'diverg.gapUnder') + '>' + gv.text + '</span>'
        + '</div>';
    }).join('');
    var fundingTotalRow = '';
    if (funding.totals) {
      var gap = funding.totals.gap;
      var tgv = window.Locale.fmt.signedValue('delta', gap);
      fundingTotalRow = '<div class="dtable-row dtable-row--total">'
        + '<span class="trunc">' + tx('diverg.total') + '</span>'
        + '<span class="num prv">' + fmtBRL(funding.totals.forecast) + '</span>'
        + '<span class="num prv">' + fmtBRL(funding.totals.funded) + '</span>'
        + '<span class="num prv ' + tgv.cls + '"' + _deltaTip(tgv, gap, 'diverg.gapOver', 'diverg.gapUnder') + '>' + tgv.text + '</span>'
        + '</div>';
    }
    var fundingWindow = _windowSuffix(data.fundingDivMonths, data.fundingDivergLabel);
    var fundingNote = [t('diverg.fundingNote'), t('diverg.fundingFactPositive'), t('diverg.fundingFactNegative')];
    fcDiverg.innerHTML = chartCard({
      title: t('diverg.fundingTitle', { window: fundingWindow }),
      body: noteFactsHtml(fundingNote)
        + '<div class="tscroll" style="--stick:130px; --stick-lg:240px">'
        + '<div class="dtable fc-diverg-table" style="--cols:130px repeat(3, var(--dt-money)); --cols-lg:minmax(240px,1fr) repeat(3,var(--dt-money))">'
        + '<div class="dtable-hd"><span class="trunc">' + tx('oneoffs.category') + '</span>'
        + '<span class="num">' + tx('diverg.projected') + '</span><span class="num">' + tx('diverg.fundingCapacity') + '</span><span class="num">' + tx('diverg.gap') + '</span></div>'
        + fundingRows + fundingTotalRow + '</div></div>',
    });
    return;
  }
  var diverg = cen.diverg || { rows: [], totals: null };
  if (!diverg.rows.length) { fcDiverg.innerHTML = emptyState(t('diverg.noRelevant')); return; }
  var rows = diverg.rows.map(function (d) {
    // delta === 0 é neutro — nem risco (val-neg) nem folga (val-pos), e sem "+"
    // (não há o que celebrar em "projeção bateu exatamente o orçado").
    var dv = window.Locale.fmt.signedValue('delta', d.delta);
    return '<div class="dtable-row">' +
      '<span class="trunc">' + esc(d.cat) + (d.isDriven ? ' ' + DRIVEN_MARK : '') + '</span>' +
      '<span class="num prv">'  + fmtBRL(d.fcTotal)  + '</span>' +
      '<span class="num prv">' + fmtBRL(d.bgtTotal) + '</span>' +
      '<span class="num prv ' + dv.cls + '"' + _deltaTip(dv, d.delta, 'diverg.deltaOver', 'diverg.deltaUnder') + '>' + dv.text + '</span>' +
      '</div>';
  }).join('');
  var janela = _windowSuffix(data.divMonths, data.divergLabel);
  var totRow = '';
  if (diverg.totals) {
    var tDelta = diverg.totals.fcExp - diverg.totals.bgtExp;
    var tdv = window.Locale.fmt.signedValue('delta', tDelta);
    totRow = '<div class="dtable-row dtable-row--total">' +
      '<span class="trunc">' + tx('diverg.total') + '</span>' +
      '<span class="num prv">' + fmtBRL(diverg.totals.fcExp) + '</span>' +
      '<span class="num prv">' + fmtBRL(diverg.totals.bgtExp) + '</span>' +
      '<span class="num prv ' + tdv.cls + '"' + _deltaTip(tdv, tDelta, 'diverg.deltaOver', 'diverg.deltaUnder') + '>' + tdv.text + '</span>' +
      '</div>';
  }
  // Com cenário, as desligadas saem da lista E do total — e o top 20 é
  // reordenado entre as que ficaram, senão a 21ª nunca ocuparia a vaga aberta.
  var notaCen = cen.ativo ? t('diverg.scenarioNote') : '';
  fcDiverg.innerHTML = chartCard({
    title: t('diverg.title', { window: janela }),
    body: noteFactsHtml([t('diverg.factPositive'), t('diverg.factNegative'), t('diverg.factWindow') + notaCen])
      // Grupo foi suprimido (metadado redundante com a categoria). No mobile,
      // três colunas de dinheiro + nome não cabem em 313px: a Categoria fica
      // fixa e o dinheiro rola com snap. No desktop, `.fc-diverg-table` deixa
      // de resolver por max-content e ocupa o card inteiro; Categoria absorve
      // a sobra e as três medidas preservam a mesma largura estável.
      + '<div class="tscroll" style="--stick:130px; --stick-lg:240px">'
      + '<div class="dtable fc-diverg-table" style="--cols:130px repeat(3, var(--dt-money)); '
      + '--cols-lg:minmax(240px,1fr) repeat(3,var(--dt-money))">'
      + '<div class="dtable-hd"><span class="trunc">' + tx('oneoffs.category') + '</span>'
      + '<span class="num">' + tx('diverg.projection') + '</span><span class="num">' + tx('diverg.budgeted') + '</span><span class="num">' + tx('diverg.delta') + '</span></div>'
      + rows + totRow + '</div></div>',
  });
}

// ─── SALDO NOS PRÓXIMOS 60 DIAS ───────────────────────────────────────────────

/** Saldo de partida da coluna: o acumulado da 1ª linha menos o próprio evento.
 * Linha fora do cenário ou de receita atrasada não mexe no acumulado.
 * @param {any[]} rows */
function _projecaoAnchor(rows) {
  var first = rows && rows[0];
  if (!first || !Number.isFinite(first.cumulative) || !Number.isFinite(first.amount)) return null;
  return first.cumulative - (first.off || first.late ? 0 : first.amount);
}

/** Tooltip do título: visão, saldo inicial e eventos; o acumulado no resultado
 * e a dupla contagem das transações futuras nas notas.
 * @param {string} view @param {string} subject @param {string} events @param {any[]} rows */
function _projecaoTip(view, subject, events, rows) {
  return Model.projecaoCardTip({ view: view, subject: subject, events: events, anchor: _projecaoAnchor(rows) });
}

// Só com o seletor na página: sem a leitura por conta não há outra visão a indicar.
var PRJ_CASH_NOTE = '<p class="dtable-note text-prose">' + esc(t('cash.note')) + '</p>';

var PRJ_CARD = {
  title: t('proj.title'),
  info: Model.projecaoInfoTip(),
};

/**
 * Linha abaixo do piso da visão de saldo bancário: o limite do cheque especial
 * (da conta, ou a soma deles — aí é o "crédito acaba em" do cabeçalho). A linha
 * fora do cenário ou de receita atrasada não entra no acumulado, então não é
 * julgada; sem limite conhecido não há juízo.
 * @param {any} p linha da tabela @param {number|null} piso
 * @returns {number|null} quanto passou do limite, em centavos
 */
function _semCredito(p, piso) {
  if (piso == null || p.off || p.late || !(p.cumulative <= piso)) return null;
  return piso - p.cumulative;
}

/** O que a tabela de 60 dias precisa da visão por conta: o cenário, o salário
 * do payload e a janela.
 * @param {any} data @param {any} cen */
function _cashContext(data, cen) {
  return { contas: cen.contas, salary: data.accountCash ? data.accountCash.salary : null };
}

/** Seletor da visão. Sem a leitura por conta (payload antigo) não há seletor;
 * com a leitura falha, só o aviso. @param {any} contas */
function _cashViewControl(contas) {
  if (contas === undefined) return '';
  if (contas === null) {
    return '<p class="dtable-note text-note">' + esc(t('cash.unavailable')) + '</p>';
  }
  var option = function (value, label) {
    return '<option value="' + esc(value) + '"' + (value === _cashView ? ' selected' : '') + '>'
      + esc(label) + '</option>';
  };
  // As contas são partes da soma e vêm logo depois dela; o caixa é outra medida.
  var views = [{ id: CASH_VIEW_BANK, name: t('cash.viewBank') }]
    .concat(contas.accounts, [{ id: CASH_VIEW_CASH, name: t('cash.viewCash') }]);
  var current = views.find(function (view) { return view.id === _cashView; }) || views[0];
  return '<label class="fc-prj-view"><span>' + esc(t('cash.viewLabel')) + '</span>' + compactSelect('<select class="sel" id="fc-cash-view">'
    + views.map(function (view) { return option(view.id, view.name); }).join('') + '</select>', current.name)
    + '</label>';
}

/** Visão escolhida, ou `null` na de caixa — que é também a única sem a leitura
 * por conta. Id que não existe mais volta ao saldo bancário somado.
 * @param {any} contas */
function _cashViewSelected(contas) {
  if (!contas || _cashView === CASH_VIEW_CASH) return null;
  var account = contas.accounts.find(function (candidate) { return candidate.id === _cashView; });
  if (account) return { own: account.own, limite: account.limite, account: account };
  _cashView = CASH_VIEW_BANK;
  return { own: contas.bank.own, limite: contas.bank.limite, account: null };
}

/** Fatura sem conta pagadora, por extenso. @param {any} bill */
function _billLabel(bill) {
  return t('cash.billLabel', { name: bill.name, date: fmtDayMonth(bill.date), amount: fmtBRL(-bill.amount) })
    + (bill.estimated ? t('cash.estimated') : '');
}

/** Notas da visão de saldo bancário: o estado, o menor saldo e o que ficou de
 * fora. A conta não leva fatura sem pagador; a soma leva.
 * @param {any} selected @param {any} context */
function _cashViewNotes(selected, context) {
  var own = selected.own;
  var contas = context.contas;
  var first = own.firstDeficit;
  var state = own.negativeNow ? t('cash.negativeNow')
    : first ? t('cash.firstDeficit', { date: fmtDayMonth(first.date), name: _cashRowName(first.event) })
      : t('cash.noDeficit');
  var lowest = t('cash.lowest', { value: fmtSigned(own.minimum, { plus: true }) })
    + (own.minimumEvent ? t('cash.lowestAt', { date: fmtDayMonth(own.minimumEvent.date) }) : t('cash.lowestToday')) + '.';
  var beyond = selected.limite > 0 ? window.LiquidezModel.firstBelow(own, -selected.limite) : null;
  var limit = !(selected.limite > 0) ? ''
    : t('cash.limit', { value: fmtBRL(selected.limite) })
      + (own.opening < -selected.limite ? t('cash.limitExceededToday')
        : beyond ? t('cash.limitExceededAt', { date: fmtDayMonth(beyond.date) }) : '.');
  var notes = [noteFactsHtml([state, lowest, limit])];
  var bills = contas.unassigned.filter(function (row) { return row.kind === 'card-bill'; });
  var loose = contas.unassigned.length - bills.length;
  if (selected.account && bills.length) {
    notes.push('<p class="dtable-note text-note">'
      + esc(t('cash.unassignedBills', { bills: bills.map(_billLabel).join('; ') })) + '</p>');
  }
  if (selected.account && loose) {
    notes.push('<p class="dtable-note text-note">'
      + esc(t('cash.unassignedSchedule', { count: loose })) + '</p>');
  }
  if (contas.undatedCards.length) {
    notes.push('<p class="dtable-note text-note">'
      + esc(t('cash.undatedCards', { cards: contas.undatedCards.map(function (card) { return card.name; }).join(', ') })) + '</p>');
  }
  var salary = context.salary;
  notes.push('<p class="dtable-note text-note">' + esc(!salary ? t('cash.noSalary', { date: fmtDayMonth(contas.end) })
    : salary.overdue ? t('cash.salaryOverdue', { date: fmtDayMonth(salary.adjustedDueDate || salary.originalDueDate) })
      : t('cash.nextSalary', { date: fmtDayMonth(salary.date) }))
    + ' ' + esc(t('cash.expensesOutside')) + '</p>');
  return notes.join('');
}

/** @param {any} row linha da tabela de 60 dias */
function _cashRowName(row) {
  return row.kind === 'card-bill' ? t('cash.billRow', { name: row.name }) : row.name;
}

function _renderProjecao(projecao, indisponivel, context) {
  if (!fcProjecao) return;
  var contas = context ? context.contas : undefined;
  var selected = _cashViewSelected(contas);
  var head = _cashViewControl(contas);
  if (!selected) {
    // A visão de caixa soma cartão e empréstimo: quem diz quando o crédito
    // acaba é a de saldo bancário, que marca a linha além do limite.
    _renderProjecaoTable({ rows: projecao, unavailable: indisponivel, piso: null, head: head,
      card: { ...PRJ_CARD, tooltip: _projecaoTip(t('cash.viewCash'), t('cash.subjectCash'),
        t('cash.eventsCash'), projecao) },
      order: t('proj.orderNote'), beyond: '', notes: contas ? PRJ_CASH_NOTE : '',
      empty: t('cash.emptyCash') });
    return;
  }
  _renderProjecaoTable({ rows: selected.own ? selected.own.points : [], unavailable: !selected.own,
    piso: selected.limite > 0 ? -selected.limite : null, head: head,
    card: { ...PRJ_CARD, tooltip: _projecaoTip(
      selected.account ? selected.account.name : t('cash.viewBank'),
      selected.account ? t('cash.subjectAccount') : t('cash.subjectBank'),
      selected.account ? t('cash.eventsAccount') : t('cash.eventsBank'),
      selected.own ? selected.own.points : []) },
    order: t('proj.orderNote'),
    beyond: selected.account ? t('cash.beyondAccount') : t('cash.beyondBank'),
    notes: selected.own ? _cashViewNotes(selected, context) : '',
    empty: selected.account ? t('cash.emptyAccount') : t('cash.emptyBank') });
}

/** Selo `cenário` de uma linha alterada: original e alterado com data e
 * origem; o efeito no saldo vai no resultado. Cache antigo sem a data/valor
 * originais mantém a frase curta, sem inventar zero.
 * @param {any} p linha da tabela */
function _scenarioChangeTip(p) {
  if (!p.baseDate || !Number.isFinite(p.baseAmount)) return t('cash.badge.extra');
  return Model.scenarioChangedTip({
    fromDate: p.baseDate, fromAmount: p.baseAmount,
    toDate: p.date, toAmount: p.amount,
  });
}

/** Linhas do quadro dos 60 dias (HTML), com o cabeçalho do dia quando ele muda.
 * @param {object[]} projecao @param {object} view @param {number|null} piso */
function _projecaoRowsHtml(projecao, view, piso) {
  // No telefone a Data sai da linha e vira cabeçalho do dia (`.fc-prj-day`,
  // só ≤480px): com ela a Descrição ficava com 36px e a linha quebrava em duas
  // — cada linha ia a duas faixas. Fora do telefone o cabeçalho some e a
  // coluna Data continua.
  var lastDate = '';
  return projecao.map(function (p, index) {
    var dayStart = p.date !== lastDate;
    var dayLabel = fmtDayHeader(p.date);
    lastDate = p.date;
    // A paginação corta por LINHAS, não por dia: a página que abre no meio de um
    // dia precisa reimprimir o cabeçalho dele (no telefone ele é a única data da
    // linha). Cada linha guarda o rótulo do próprio dia para isso, e cada
    // cabeçalho sabe de qual linha é (`data-prj-day-for`).
    var dayHd = dayStart
      ? '<div class="fc-prj-day" data-prj-day-for="' + index + '"' + (index >= PRJ_PAGE_SIZE ? ' hidden' : '') + '>'
        + esc(dayLabel) + '</div>'
      : '';
    // Receita atrasada fica legível (é informação, não linha desligada): o valor
    // perde a cor do sinal, porque não entra no acumulado, e o tooltip diz por quê.
    var aCls = p.late ? 'cell-mut' : window.TransacoesModel.signedValueClass(p.amount);
    var cCls = window.TransacoesModel.signedValueClass(p.cumulative);
    var aStr = (p.amount >= 0 ? '+' : '−') + fmtBRL(Math.abs(p.amount));
    var cStr = (p.cumulative >= 0 ? '+' : '−') + fmtBRL(Math.abs(p.cumulative));
    var alemDoLimite = _semCredito(p, piso);
    var rowTip = p.scenario === 'skip' ? t('cash.tip.skip')
      : p.scenario === 'out' ? t('cash.tip.out', { date: fmtDayMonth(p.movedTo) })
      : p.off ? t('cash.tip.off')
      : p.late ? t('cash.tip.late')
        : alemDoLimite != null ? t('proj.semCreditTip', { beyond: view.beyond, amount: fmtBRL(alemDoLimite) })
          : null;
    return dayHd + '<div class="dtable-row' + (p.off ? ' row-off' : '') + (p.late ? ' fc-prj-late' : '')
      + (alemDoLimite != null ? ' fc-prj-semcredito' : '') + '"'
      + ' data-prj-index="' + index + '" data-prj-day="' + esc(dayLabel) + '"'
      + (dayStart ? ' data-prj-day-start="1"' : '')
      + (index >= PRJ_PAGE_SIZE ? ' hidden' : '')
      + (rowTip ? ' data-tooltip="' + esc(rowTip) + '"' : '') + '>' +
      dateCellHtml(p.date, 'cell-mut') +
      '<span class="txn-desc"><span class="txn-desc-text trunc">' + esc(_cashRowName(p)) + '</span>'
        + installmentChipHtml(p, { readOnly: true })
        + (p.estimated ? '<span class="pill pill--sm pill--warn fc-estimate-badge" data-tooltip="'
          + esc(window.LiquidezModel.estimatedBillText(p, window.Locale)) + '">' + tx('cash.estimatedBadge') + '</span>' : '')
        + (p.scenario === 'changed' ? '<span class="pill pill--sm pill--warn fc-estimate-badge" data-tooltip="' + esc(_scenarioChangeTip(p)) + '">' + tx('cash.badge.label') + '</span>' : '')
        + (p.scenario === 'extra' ? '<span class="pill pill--sm pill--warn fc-estimate-badge" data-tooltip="' + esc(t('cash.badge.extra')) + '">'
          + tx('cash.badge.label') + '</span>' : '')
        + (p.overdue ? '<span class="pill pill--sm pill--bad fc-overdue-badge">' + tx('proj.overdue') + '</span>' : '') + '</span>' +
      '<span class="trunc cell-drop cell-mut">' + esc(p.category ?? '—') + '</span>' +
      '<span class="num prv ' + aCls + '">' + aStr + '</span>' +
      '<span class="num prv ' + cCls + '">' + cStr + '</span>' +
      '</div>';
  }).join('');
}

/** Tabela dos 60 dias, na visão de caixa ou numa de saldo bancário.
 * @param {{rows: Array<any>, unavailable: boolean, piso: number|null, head: string, card: any,
 *   order: string, beyond: string, notes: string, empty: string}} view */
function _renderProjecaoTable(view) {
  var projecao = view.rows;
  var piso = view.piso;
  if (view.unavailable || !projecao || !projecao.length) {
    var msg = view.unavailable ? t('proj.error') : view.empty;
    // Com o seletor, o card vazio precisa continuar oferecendo as outras visões.
    fcProjecao.innerHTML = view.head
      ? chartCard({ ...view.card, body: view.head + view.notes + emptyState(msg) })
      : chartCardEmpty({ ...view.card, msg: msg, ...(view.unavailable ? { state: 'error' } : {}) });
    return;
  }
  // A âncora impressa é a que a COLUNA usa, recuperada da 1ª linha. Antes a nota
  // imprimia `kpis.saldoHoje`, que é outro corte de data (inclui as transações de
  // data futura já lançadas, que a coluna lista como evento): a nota anunciava um
  // saldo inicial e a coluna começava de outro, com uma diferença visível.
  var first = projecao[0];
  var ancora = first.cumulative - (first.off || first.late ? 0 : first.amount);
  projecao = window.LiquidezModel.agendaPoints(projecao);
  // A cor nunca carrega o significado sozinha: a nota dá a legenda e cada linha
  // marcada diz no tooltip quanto passou do limite.
  var algumaSemCredito = projecao.some(function (p) { return _semCredito(p, piso) != null; });
  var saldoNote = noteFactsHtml([t('proj.anchor', { amount: fmtSigned(ancora, { plus: true }) }),
    view.order, algumaSemCredito ? t('proj.semCreditNote', { beyond: view.beyond }) : '']);
  var rows = _projecaoRowsHtml(projecao, view, piso);
  // Paginação do quadro: 60 dias de eventos em sequência deixavam a página muito
  // longa. Os controles ficam ACIMA da tabela (também no telefone, onde 15 linhas
  // já passam de uma tela) e somem quando tudo cabe numa página.
  var pagina = paginationWindow(projecao.length, 0, PRJ_PAGE_SIZE);
  var pageNav = paginationControls({
    count: projecao.length,
    size: PRJ_PAGE_SIZE,
    attr: 'prj-go',
    controls: 'fc-prj-table',
    label: t('table.pagesAria'),
    previous: t('table.previous'),
    next: t('table.next'),
    status: t('table.pageStatus', { from: pagina.from, to: pagina.to, count: projecao.length }),
  });
  fcProjecao.innerHTML = chartCard({
    ...view.card,
    body: view.head + saldoNote + view.notes + pageNav
      // Grupo foi suprimido (metadado redundante com a categoria). No mobile os
      // valores cabem em 78px ("−R$ 12.345,67") e o que sobra vai para a
      // Descrição, que é o identificador da linha e estava em 79px.
      // Gramática de distribuição: ID = Data (42px fixo, cola no conteúdo — a
      // Data não é `.num`; a data mais larga, "Sep 30" em inglês, mede ~42px) ·
      // PRIMARY = Descrição (a ÚNICA `1fr` — a sobra vira respiro depois do
      // texto) · SECONDARY = Categoria (track determinístico pela viewport para
      // todas as linhas começarem no mesmo x; cai no mobile) · MONEY = Valor e
      // Acumulado, mesma largura (`minmax(88px, var(--dt-money))`).
      // No desktop a Categoria tem os 190px de Transações: o nome mais longo
      // medido pede 178px a 12px, e a 160px ele quebrava em duas linhas.
      + '<div class="dtable" id="fc-prj-table" data-prj-page="0" '
      + 'style="--cols:42px minmax(95px,1fr) clamp(96px,20vw,160px) repeat(2, minmax(88px,var(--dt-money))); '
      + '--cols-sm:minmax(0,1fr) repeat(2, minmax(84px,92px)); '
      + '--cols-lg:42px minmax(95px,1fr) 190px repeat(2, minmax(88px,var(--dt-money)))">'
      + '<div class="dtable-hd"><span>' + tx('proj.date') + '</span><span class="trunc">' + tx('proj.description') + '</span>'
      + '<span class="trunc cell-drop">' + tx('proj.category') + '</span>'
      + '<span class="num">' + tx('proj.amount') + '</span><span class="num">' + tx('proj.cumulative') + '</span></div>'
      + rows + '</div>',
  });
}

// ─── PAGINAÇÃO DOS 60 DIAS ───────────────────────────────────────────────────
/** Troca de página do quadro "Saldo nos próximos 60 dias". Só liga/desliga
 * `hidden`: nenhuma linha é reconstruída, então tooltips, `row-off`/late/
 * semcrédito e o cenário continuam os do render. Visão e cenário re-renderizam
 * o card (`_renderCashView`/`_renderScenarioParts`) e por isso voltam à página 1.
 * @param {HTMLButtonElement} button */
function _changeProjecaoPage(button) {
  var card = button.closest('#fc-projecao');
  var table = card && /** @type {HTMLElement|null} */ (card.querySelector('#fc-prj-table'));
  if (!table) return;
  var rows = Array.from(/** @type {NodeListOf<HTMLElement>} */ (
    table.querySelectorAll('.dtable-row[data-prj-index]')));
  var requested = Number(table.getAttribute('data-prj-page') || 0)
    + Number(button.getAttribute('data-prj-go'));
  var win = paginationWindow(rows.length, requested, PRJ_PAGE_SIZE);
  if (button.disabled || win.page !== requested) return;
  table.setAttribute('data-prj-page', String(win.page));
  var first = win.page * PRJ_PAGE_SIZE;
  rows.forEach(function (row, index) { row.hidden = index < first || index >= win.to; });
  // Cabeçalho do dia: o original pertence à linha que abre o dia e só aparece
  // com ela. A página que começa no meio de um dia ganha uma cópia do cabeçalho
  // antes da primeira linha visível — o render de novo a descarta junto.
  var ghost = table.querySelector('.fc-prj-day[data-prj-ghost]');
  if (ghost) ghost.remove();
  Array.from(/** @type {NodeListOf<HTMLElement>} */ (
    table.querySelectorAll('.fc-prj-day[data-prj-day-for]'))).forEach(function (head) {
    var owner = rows[Number(head.getAttribute('data-prj-day-for'))];
    head.hidden = !owner || owner.hidden;
  });
  var firstRow = rows[first];
  if (firstRow && firstRow.getAttribute('data-prj-day-start') !== '1') {
    var copy = document.createElement('div');
    copy.className = 'fc-prj-day';
    copy.setAttribute('data-prj-ghost', '');
    copy.textContent = firstRow.getAttribute('data-prj-day') || '';
    firstRow.parentNode.insertBefore(copy, firstRow);
  }
  var status = card.querySelector('.ins-page-status');
  if (status) {
    status.textContent = t('table.pageStatus', { from: win.from, to: win.to, count: rows.length });
  }
  var previous = /** @type {HTMLButtonElement|null} */ (card.querySelector('[data-prj-go="-1"]'));
  var next = /** @type {HTMLButtonElement|null} */ (card.querySelector('[data-prj-go="1"]'));
  if (previous) previous.disabled = !win.hasPrevious;
  if (next) next.disabled = !win.hasNext;
  // Quem navega pelo teclado não pode ficar com o foco num botão que acabou de
  // ser desabilitado (o navegador o descarta e o foco cai no <body>).
  if (button.disabled) {
    var fallback = button.getAttribute('data-prj-go') === '1' ? previous : next;
    if (fallback) fallback.focus({ preventScroll: true });
  }
}

/** @param {MouseEvent} event */
function _onProjecaoPageClick(event) {
  var target = /** @type {HTMLElement|null} */ (event.target);
  var hit = target && target.closest ? target.closest('[data-prj-go]') : null;
  if (!hit) return;
  _changeProjecaoPage(/** @type {HTMLButtonElement} */ (hit));
}

/** Texto das parcelas no idioma ativo da página (catálogo `installments`).
 * @param {string} key @param {Record<string, any>} [values] */
function _instText(key, values) { return window.Locale.t('installments:' + key, values || {}); }

/** Troca de página dos meses das parcelas futuras: materializa só a página
 * pedida (antes, todos os meses já estavam no DOM, apenas ocultos).
 * @param {HTMLButtonElement} button */
function _changeInstallmentPage(button) {
  var card = button.closest('#fc-installments');
  var table = card && /** @type {HTMLElement|null} */ (card.querySelector('#fc-inst-table'));
  if (!table || button.disabled || !_instData) return;
  var requested = Number(table.getAttribute('data-inst-page') || 0) + Number(button.getAttribute('data-inst-go'));
  var win = paginationWindow(_instData.summary.months.length, requested, INST_MONTH_PAGE_SIZE);
  if (win.page !== requested) return;
  var rendered = _instPageHtml(_instData.summary, win.page);
  table.querySelectorAll('[data-inst-index]').forEach(function (month) { month.remove(); });
  var total = table.querySelector('.dtable-row--total');
  if (total) total.insertAdjacentHTML('beforebegin', rendered.html);
  table.setAttribute('data-inst-page', String(win.page));
  _refreshInstNodes(table);
  var status = card.querySelector('.ins-page-status');
  if (status) {
    status.textContent = _instText('pageStatus', { from: win.from, to: win.to, total: _instData.summary.months.length });
  }
  var previous = /** @type {HTMLButtonElement|null} */ (card.querySelector('[data-inst-go="-1"]'));
  var next = /** @type {HTMLButtonElement|null} */ (card.querySelector('[data-inst-go="1"]'));
  if (previous) previous.disabled = !win.hasPrevious;
  if (next) next.disabled = !win.hasNext;
  // O botão recém-desabilitado perde o foco no navegador: passa ao outro.
  if (button.disabled) {
    var fallback = button.getAttribute('data-inst-go') === '1' ? previous : next;
    if (fallback) fallback.focus({ preventScroll: true });
  }
}

/** @param {MouseEvent} event */
function _onInstallmentClick(event) {
  var target = /** @type {HTMLElement|null} */ (event.target);
  var go = target && target.closest ? target.closest('[data-inst-go]') : null;
  if (go) { _changeInstallmentPage(/** @type {HTMLButtonElement} */ (go)); return; }
  var more = target && target.closest ? target.closest('[data-inst-more]') : null;
  if (!more || !_instData) return;
  // Mostra as parcelas restantes do mês, criadas a partir do payload, e leva o
  // foco à primeira nova.
  var month = more.closest('.fc-inst-month');
  var index = month ? Number(month.getAttribute('data-inst-index')) : NaN;
  var payload = _instData.summary.months[index];
  var list = month ? month.querySelector('.fc-inst-items') : null;
  var items = payload && Array.isArray(payload.items) ? payload.items : [];
  var firstNew = list ? list.children.length : 0;
  if (list && items.length > firstNew) {
    list.insertAdjacentHTML('beforeend', items.slice(firstNew).map(_instItemHtml).join(''));
  }
  more.remove();
  _refreshInstNodes(list);
  var extras = list ? Array.from(/** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll('li'))).slice(firstNew) : [];
  if (extras[0]) { extras[0].tabIndex = -1; extras[0].focus({ preventScroll: true }); }
}

// ─── RENDER ALL ───────────────────────────────────────────────────────────────
/** Saída de uma parcela, no mesmo "−" vermelho do resto da tabela. */
function _instOutflow(cents) { return '<span class="num prv val-neg">−' + fmtBRL(cents) + '</span>'; }

/** Mês, contagem e valor: a linha de Total e o cabeçalho de cada mês somam o
 * payload inteiro, não a página. */
function _instCells(label, count, amount) {
  return '<span class="trunc">' + esc(label) + '</span><span class="num">' + count + '</span>' + _instOutflow(amount);
}

/** @param {any} parcel */
function _instItemHtml(parcel) {
  return '<li>' + dateCellHtml(parcel.date, 'cell-mut')
    + '<span class="fc-inst-name"><span class="trunc">' + esc(parcel.name || '—') + '</span>'
    + '<span class="chip chip--sm txn-installment-chip">' + esc((parcel.number ?? '?') + '/' + (parcel.total ?? '?')) + '</span></span>'
    + _instOutflow(parcel.amount) + '</li>';
}

/** Um mês da tabela. Só os primeiros itens entram no HTML; o restante é criado
 * quando o usuário pede em "Mostrar todas". @param {any} item @param {number} monthIndex */
function _instMonthHtml(item, monthIndex) {
  var label = monthLabel(item.month);
  // Payload anterior às parcelas por mês (cache do navegador): linha simples.
  if (!Array.isArray(item.items)) {
    return '<div class="dtable-row" data-inst-index="' + monthIndex + '"><span></span>'
      + _instCells(label, item.count, item.amount) + '</div>';
  }
  var parcels = item.items.slice(0, INST_ITEM_PAGE_SIZE).map(_instItemHtml).join('');
  var rest = item.items.length - INST_ITEM_PAGE_SIZE;
  var more = rest > 0
    ? '<button type="button" class="btn btn--ghost fc-inst-more" data-inst-more>'
      + esc(_instText('showAll', { rest: rest })) + '</button>'
    : '';
  return '<details class="fc-inst-month" data-inst-index="' + monthIndex + '"'
    + ' data-dobra="projecao.parcelas.' + esc(item.month) + '" data-dobra-padrao="fechado">'
    + '<summary class="dtable-row">' + _instCells(label, item.count, item.amount) + '</summary>'
    + '<ul class="fc-inst-items">' + parcels + '</ul>' + more + '</details>';
}

/** HTML e janela de uma página de meses; o índice no DOM é absoluto no payload. */
function _instPageHtml(summary, page) {
  var win = paginationWindow(summary.months.length, page, INST_MONTH_PAGE_SIZE);
  var html = '';
  for (var index = win.page * INST_MONTH_PAGE_SIZE; index < win.to; index++) {
    html += _instMonthHtml(summary.months[index], index);
  }
  return { html: html, win: win };
}

/** Tooltips e privacidade também nos nós criados depois do render inicial. */
function _refreshInstNodes(root) {
  if (!root) return;
  prepareTooltipTargets(root);
  var privacy = /** @type {any} */ (window).Privacy;
  if (privacy && typeof privacy.isOn === 'function' && privacy.isOn() && typeof privacy.apply === 'function') {
    privacy.apply(root);
  }
}

/** Mesmo card e tabela de Avulsos/Divergências; parcela é saída, com o mesmo
 * "−" vermelho. Cada mês abre ali mesmo as parcelas que o compõem, recolhido
 * por padrão (linha de Agendamentos). Sem parcela futura, o card não aparece.
 * Só a página visível e os primeiros itens de cada mês viram DOM. */
function _renderFutureInstallments(summary) {
  var element = document.getElementById('fc-installments');
  if (!element) return;
  _instData = null;
  element.hidden = summary === undefined || summary?.count === 0;
  if (element.hidden) { element.innerHTML = ''; return; }
  var t = _instText;
  if (!summary) { element.innerHTML = chartCardEmpty({ title: t('futureTitle'), msg: t('unavailable') }); return; }
  _instData = { summary: summary };
  var rendered = _instPageHtml(summary, 0);
  var monthWindow = rendered.win;
  // Meses em páginas; a linha de Total e a contagem/valor de cada mês seguem
  // sempre visíveis e somam o payload inteiro, não só a página.
  var monthNav = paginationControls({
    count: summary.months.length,
    size: INST_MONTH_PAGE_SIZE,
    attr: 'inst-go',
    controls: 'fc-inst-table',
    label: t('pagesAria'),
    previous: t('previous'),
    next: t('next'),
    status: t('pageStatus', { from: monthWindow.from, to: monthWindow.to, total: summary.months.length }),
  });
  element.innerHTML = chartCard({
    title: t('futureTitle'),
    body: noteFactsHtml(['futureNote', 'futureTimingNote', 'futureMonthNote', 'futureMissingNote'].map(function (key) { return t(key); }))
      + monthNav
      // No telefone, os tracks da Projeção 60 dias: com o --dt-money do
      // telefone sobravam 64px ao mês e "Julho 2026" quebrava em duas linhas.
      + '<div class="dtable fc-installments-table" id="fc-inst-table" data-inst-page="0" style="--cols:12px minmax(0,1fr) repeat(2,minmax(84px,var(--dt-money))); '
      + '--cols-sm:12px minmax(0,1fr) repeat(2,minmax(84px,92px))">'
      + '<div class="dtable-hd"><span></span><span class="trunc">' + esc(t('billMonthHeader')) + '</span>'
      + '<span class="num">' + esc(t('countHeader')) + '</span><span class="num">' + esc(t('amountHeader')) + '</span></div>'
      + rendered.html
      + '<div class="dtable-row dtable-row--total"><span></span>' + _instCells(t('total'), summary.count, summary.amount) + '</div></div>',
  });
  _refreshInstNodes(element);
}

/** @param {ForecastData} data */
function _renderAll(data) {
  _resolveBaseOnce(data);
  // As operações do cenário sobrevivem à recarga: a que não casa mais com a
  // base fica para rever no painel, sem ser aplicada.
  var view = _cenarioView(data);
  var cen = _scenario(view);
  _lastScenario = { view: view, cen: cen, results: _cenarioResults };
  _renderHead(view, cen);
  _renderBaseSelector(view, cen);
  _renderScenarioBar(view, cen);
  _renderComparison();
  // Ordem de render = ordem de exibição da grade: Caixa · Patrimônio ·
  // Receita×Despesa · Pilares (Patrimônio é o 2º card do DOM, não o 4º).
  _renderChartAcum(view, cen);
  _renderChartNw(cen);
  _renderChartRd(view, cen);
  _renderChartB4(cen.big4, cen);
  _renderGrade(view, cen);
  // Parcelas futuras são lançamentos que já estão no razão: o cenário não entra.
  _renderFutureInstallments(data.futureInstallments);
  _renderOneoffs(cen);
  _renderDiverg(view, cen);
  _renderProjecao(cen.projecao, view.projecaoIndisponivel === true, _cashContext(view, cen));
  revealContent({ loading: fcLoading, content: fcContent, head: fcHead });
  // O conteúdo nasce oculto: preparar antes do reveal não enxerga a caixa dos
  // alvos e os deixa fora do Tab. Depois de visível, eles recebem o foco (e a
  // região rolável da Projeção ganha conteúdo focável).
  prepareTooltipTargets(fcContent);
}

/** @param {{debtId: string, amount: number}} asked */
function _openCenDebt(asked) {
  _openCenForm('debt', { debt: asked.debtId, amount: window.CenarioModel.amountText(asked.amount) });
}

/** Insights ("Ver impacto no caixa") deixa em memória a dívida e o valor da
 * simulação; a Projeção abre o painel com o formulário preenchido, uma dívida por vez. */
/** @param {ForecastData} data */
function _takeCenHandoff(data) {
  var asked = window.CenarioModel.handoff;
  window.CenarioModel.handoff = null;
  if (!asked || !asked.length || !fcScenario) return;
  _cenarioQueue = asked.filter(function (item) {
    return (data.debts || []).some(function (d) { return d.id === item.debtId; });
  });
  if (!_cenarioQueue.length) return;
  _cenarioOpen = true;
  _renderScenarioParts();
  _openCenDebt(_cenarioQueue.shift());
}

// ─── LOAD ─────────────────────────────────────────────────────────────────────
function loadForecast() {
  // Chart.js e dados são pedidos juntos; o primeiro render espera os dois,
  // porque os gráficos nascem nele e medir texto sem a fonte carregada
  // desalinha os rótulos (a espera de fonte é de Charts.ensureChartJs()).
  return _loader.load('/api/forecast', {
    ready: Charts.ensureChartJs(),
    readyError: t('state.chartsError'),
    onData: function (json) {
      _lastData = json;
      window.ForecastAno.offer(json.anoCivil);
      _renderAll(json);   // revela o conteúdo ao fim
      _takeCenHandoff(json);
      // Os charts nascem com o container ainda `hidden`: o Chart.js mede
      // largura 0 nesse instante e o inline style resultante não se
      // autocorrige quando o container aparece. Resize explícito no reveal.
      if (_chartAcum) _chartAcum.resize();
      if (_chartRd)   _chartRd.resize();
      if (_chartB4)   _chartB4.resize();
      if (_chartNw) _chartNw.resize();
    },
    retry: loadForecast,
  });
}

// ─── INIT / TEARDOWN ──────────────────────────────────────────────────────────
function initForecast(root) {
  _cashView = new URLSearchParams(location.search).get('conta') || CASH_VIEW_BANK;
  // Nova montagem, nova resolução da base: enquanto o usuário não escolhe no
  // seletor, cada payload re-resolve (cache stale pode ser promovido).
  _baseChosen = false;
  fcLoading    = root.querySelector('#fc-loading');
  fcError      = root.querySelector('#fc-error');
  fcContent    = root.querySelector('#fc-content');
  fcHead       = root.querySelector('#fc-head');
  fcPeriod     = root.querySelector('#fc-period');
  initScrollShadow(fcContent);
  fcBase       = root.querySelector('#fc-base');
  if (fcBase) {
    fcBase.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('.viewtab');
      if (!b) return;
      var novo = b.getAttribute('data-base');
      if (!novo) return;
      _baseChosen = true;
      if (novo === _fcBase) return;
      _fcBase = novo;
      _renderScenarioParts();
    });
  }
  fcScenario   = root.querySelector('#fc-scenario');
  fcCenOpen    = root.querySelector('#fc-cen-open');
  fcCompare    = root.querySelector('#fc-compare');
  if (fcCompare) fcCompare.addEventListener('click', window.CenarioComparacao.onClick);
  if (fcScenario) {
    fcScenario.addEventListener('click', _onCenClick);
    fcScenario.addEventListener('submit', _onCenSubmit);
    fcScenario.addEventListener('change', _onCenChange);
    fcScenario.addEventListener('keydown', _onCenKeydown);
  }
  if (fcCenOpen) {
    fcCenOpen.addEventListener('click', function () {
      _cenarioOpen = fcScenario.hidden;
      _renderScenarioParts();
      var first = fcScenario.querySelector('[data-cen-form]');
      if (_cenarioOpen && first) first.focus();
    });
  }
  fcCanvasAcum = root.querySelector('#fc-canvas-acum');
  fcSummaryAcum = root.querySelector('#fc-summary-acum');
  fcChartAcumCard = root.querySelector('#fc-chart-acum');
  fcCanvasRd   = root.querySelector('#fc-canvas-rd');
  fcSummaryRd  = root.querySelector('#fc-summary-rd');
  fcChartRdCard = root.querySelector('#fc-chart-rd');
  fcCanvasB4   = root.querySelector('#fc-canvas-b4');
  fcSummaryB4  = root.querySelector('#fc-summary-b4');
  fcB4Legend   = root.querySelector('#fc-b4-legend');
  fcChartB4Card = root.querySelector('#fc-chart-b4');
  fcCanvasNw   = root.querySelector('#fc-canvas-nw');
  fcSummaryNw  = root.querySelector('#fc-summary-nw');
  fcChartNwCard = root.querySelector('#fc-chart-nw');
  fcGrade      = root.querySelector('#fc-grade');
  fcGrade.addEventListener('click', _onCatToggle);
  // Subgrupo antes do bucket: o subgrupo vive dentro do wrapper do bucket, e a
  // primeira regra que casar vence.
  initCollapsibles(fcGrade, {
    once: 'gradeDelegated',
    toggles: [
      { header: '.grade-lbl--gtoggle', container: '.grade-subgrp' },
      { header: '.grade-lbl--toggle', container: '.grade-grp' },
    ],
  });
  fcOneoffs    = root.querySelector('#fc-oneoffs');
  fcDiverg     = root.querySelector('#fc-diverg');
  fcProjecao   = root.querySelector('#fc-projecao');
  // O card é reescrito a cada render: o evento fica no contêiner, e o foco
  // volta ao seletor recriado para quem navega pelo teclado.
  fcProjecao.addEventListener('change', function (e) {
    if (!e.target || e.target.id !== 'fc-cash-view') return;
    _cashView = e.target.value;
    _renderCashView();
    var control = fcProjecao.querySelector('#fc-cash-view');
    if (control) control.focus();
  });
  fcProjecao.addEventListener('click', _onProjecaoPageClick);
  var fcInstallments = root.querySelector('#fc-installments');
  if (fcInstallments) fcInstallments.addEventListener('click', _onInstallmentClick);

  initTooltip();
  window.ForecastAno.init(root, {
    load: loadForecast, cancel: function () { _loader.invalidate(); },
  });
  var readyPromise = window.ForecastAno.load();
  initPullToRefresh(root.querySelector('#fc-scroll'), window.ForecastAno.load);

  return readyPromise;
}

function teardownForecast() {
  _loader.invalidate();
  window.ForecastAno.teardown();
  Charts.destroyChart(_chartAcum); _chartAcum = null;
  Charts.destroyChart(_chartRd);   _chartRd   = null;
  Charts.destroyChart(_chartB4);   _chartB4   = null;
  Charts.destroyChart(_chartNw);   _chartNw   = null;
  if (fcCompare) window.CenarioComparacao.clear(fcCompare);
  fcCompare = null;
  _lastData = null;
  _lastScenario = null;
  fcLoading = fcError = fcContent = fcHead = fcPeriod = fcBase = fcScenario = fcCenOpen = null;
  fcCanvasAcum = fcSummaryAcum = fcCanvasRd = fcSummaryRd = fcCanvasB4 = fcSummaryB4 = null;
  fcChartAcumCard = fcChartRdCard = null;
  fcB4Legend = fcChartB4Card = null;
  fcCanvasNw = fcSummaryNw = fcChartNwCard = null;
  fcGrade = fcOneoffs = fcDiverg = fcProjecao = null;
}

// ─── PAGES REGISTRY ──────────────────────────────────────────────────────────
window.Pages = window.Pages || {};
window.Pages['forecast'] = {
  init:     initForecast,
  teardown: teardownForecast,
  prefetch: function () { return cachedFetch('/api/forecast'); },
};
})();
