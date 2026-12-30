// @ts-check
'use strict';
/**
 * charts.js — Shared Chart.js utilities for the web frontend.
 *
 * Provides lazy-loading, theme-aware colors, default options,
 * plugin helpers (endLabelPlugin), and safe Chart.js instance destruction.
 *
 * Consumers call ensureChartJs() before creating charts and
 * destroyChart() when charts are no longer needed.
 */
(function () {

  'use strict';

  // ─── LAZY-LOAD CHART.JS ─────────────────────────────────────────────────────

  /**
   * Aplica defaults globais uma única vez após o load do Chart.js:
   * tooltip tematizado (surface3/border2, fonte do app) e interação
   * touch-friendly (um tap na coluna abre o tooltip do índice inteiro).
   */
  function _applyGlobalDefaults() {
    var C = window.Chart;
    if (!C || C.__apDefaults) return;
    C.__apDefaults = true;
    var c = chartColors();
    C.defaults.font.family = FONT_STACK;
    C.defaults.font.size = CHART_FONT_SIZE;
    C.defaults.interaction = { mode: 'index', intersect: false };
    // O canvas não obedece ao prefers-reduced-motion do CSS: a animação de
    // entrada do Chart.js é desligada aqui (WCAG 2.3.3).
    if (typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      C.defaults.animation = false;
    }
    var tt = C.defaults.plugins.tooltip;
    tt.backgroundColor = cssVar('--surface3') || '#1a2338';
    tt.borderColor = cssVar('--border2') || '#263450';
    tt.borderWidth = 1;
    tt.titleColor = c.text;
    tt.bodyColor = c.text;
    tt.footerColor = c.muted;
    tt.padding = 10;
    tt.cornerRadius = 8;
  }

  /**
   * Ensures Chart.js UMD bundle is loaded.
   * @returns {Promise<void>}
   */
  var _chartLoad = null;
  function ensureChartJs() {
    if (window.Chart) { _applyGlobalDefaults(); return _fontsReady(); }
    if (_chartLoad) return _chartLoad;
    _chartLoad = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      var build = /** @type {HTMLMetaElement|null} */ (document.querySelector('meta[name="app-build"]'));
      var version = /** @type {HTMLMetaElement|null} */ (document.querySelector('meta[name="app-version"]'));
      var token = build?.content || version?.content;
      s.src = '/static/chart.umd.min.js' + (token ? '?v=' + encodeURIComponent(token) : '');
      s.onload = function () { _applyGlobalDefaults(); resolve(); };
      s.onerror = reject;
      document.head.appendChild(s);
    }).then(_fontsReady).catch(function (error) { _chartLoad = null; throw error; });
    return _chartLoad;
  }

  // ─── CSS VAR HELPERS ────────────────────────────────────────────────────────

  /**
   * Read a CSS custom property value.
   * @param {string} name — e.g. '--green-l'
   * @returns {string}
   */
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  /**
   * Current theme colors from CSS custom properties.
   * @returns {{green:string, red:string, blue:string, border:string, muted:string, text:string}}
   */
  function chartColors() {
    return {
      green:  cssVar('--green-l') || '#4ade80',
      red:    cssVar('--red-h')   || '#f87171',
      blue:   cssVar('--accent')  || '#6f8bfa',
      border: cssVar('--border')  || '#1e293e',
      muted:  cssVar('--muted')   || '#899fbe',
      text:   cssVar('--text')    || '#dde6f2',
    };
  }

  /**
   * Cor do patrimônio, igual em Projeção e Relatórios: índigo (accent) quando
   * não negativo, vermelho abaixo de zero. Segue o sinal do estoque, não a
   * direção da variação.
   * @param {number} v
   * @param {{blue:string, red:string}} c — de chartColors()
   * @returns {string}
   */
  function netWorthColor(v, c) {
    return v >= 0 ? c.blue : c.red;
  }

  /**
   * Cor hex de 6 dígitos + fração de alpha → hex de 8 dígitos.
   * Ex.: alpha('#4ade80', 0.7) → '#4ade80b3'. Tokens do tema são sempre
   * hex de 6 dígitos (dark-only).
   * @param {string} hex
   * @param {number} a — 0..1
   * @returns {string}
   */
  function alpha(hex, a) {
    var b = Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16);
    return hex + (b.length === 1 ? '0' + b : b);
  }

  // ─── TINTA SOBRE MARCA (contraste WCAG) ─────────────────────────────────────

  /** Contraste mínimo de texto (WCAG 1.4.3 AA, texto normal). */
  var INK_MIN_CONTRAST = 4.5;

  /** @param {string} hex — '#rrggbb' @returns {number[]} */
  function _rgb(hex) {
    var n = parseInt(hex.slice(1, 7), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  /** @param {string} hex @returns {number} luminância relativa (WCAG) */
  function _luminance(hex) {
    var c = _rgb(hex).map(function (v) {
      var s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  /**
   * Razão de contraste WCAG entre duas cores hex de 6 dígitos (1..21).
   * @param {string} a
   * @param {string} b
   * @returns {number}
   */
  function contrast(a, b) {
    var la = _luminance(a), lb = _luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  /**
   * Cor efetiva de `hex` com opacidade `a` pintada sobre `base` — o que o olho
   * vê numa célula `background: alpha(hex, a)` em cima de uma superfície opaca.
   * @param {string} hex
   * @param {number} a — 0..1
   * @param {string} base
   * @returns {string} '#rrggbb'
   */
  function blend(hex, a, base) {
    var f = _rgb(hex), b = _rgb(base);
    return '#' + f.map(function (v, i) {
      var mixed = Math.round(v * a + b[i] * (1 - a));
      return (mixed < 16 ? '0' : '') + mixed.toString(16);
    }).join('');
  }

  /**
   * Tinta de texto para um fundo pintado: a PRIMEIRA de `inks` que passa AA
   * sobre `bg`. A ordem é a preferência de desenho (ex.: `--muted` antes de
   * `--text` para um metadado). Nenhuma passa → a de maior contraste.
   * É a regra que os e-mails já seguem (`theme.chart.labelInk*`): tinta escura
   * sobre cor cheia, clara sobre marca escura.
   * @param {string} bg — '#rrggbb'
   * @param {string[]} inks — candidatas '#rrggbb', em ordem de preferência
   * @returns {string}
   */
  function inkOn(bg, inks) {
    for (var i = 0; i < inks.length; i++) {
      if (contrast(bg, inks[i]) >= INK_MIN_CONTRAST) return inks[i];
    }
    return inks.slice().sort(function (x, y) { return contrast(bg, y) - contrast(bg, x); })[0];
  }

  /**
   * Opacidade de tinta de célula que ainda deixa cada texto dela legível.
   * Numa tinta de meia-intensidade nem o texto claro nem o escuro passam AA
   * (luminância do meio); a tinta cede ao texto — desce de 0,02 em 0,02 até a
   * opacidade em que toda lista de `inkLists` tem uma tinta ≥ 4,5:1.
   * @param {string} color — cor cheia da tinta
   * @param {number} a — opacidade pedida
   * @param {string} base — superfície opaca embaixo
   * @param {string[][]} inkLists — uma lista de candidatas por texto da célula
   * @returns {{alpha:number, bg:string, inks:string[]}}
   */
  function legibleTint(color, a, base, inkLists) {
    for (var step = a; step > 0; step = Math.round((step - 0.02) * 100) / 100) {
      var bg = blend(color, step, base);
      var inks = inkLists.map(function (list) { return inkOn(bg, list); });
      var ok = inks.every(function (ink) { return contrast(bg, ink) >= INK_MIN_CONTRAST; });
      if (ok) return { alpha: step, bg: bg, inks: inks };
    }
    return { alpha: 0, bg: base, inks: inkLists.map(function (list) { return inkOn(base, list); }) };
  }

  // ─── HACHURA (fonte × uso) ──────────────────────────────────────────────────

  /** Cache por cor: `createPattern` a cada frame de desenho custa um canvas
   * novo por barra, e o Chart.js redesenha em todo resize e hover. */
  var _hatchCache = {};

  /**
   * Padrão hachurado a 45° na COR DA ENTIDADE sobre `--surface2`, para marks que
   * são fonte (resgate) em vez de uso. Textura diz a direção, cor diz quem é —
   * trocar a cor faria a parcela mudar de identidade entre gráficos.
   *
   * Espelha a hachura CSS de `.pl-composition-segment--source`: sem isso a mesma
   * entidade, no mesmo mês, aparece hachurada na composição e lisa no histórico
   * logo abaixo, na mesma tela.
   *
   * O tile desenha três diagonais — a do meio e as duas metades de canto — senão
   * o padrão não fecha na borda e a repetição mostra costura.
   *
   * @param {string} color — cor da entidade (hex resolvido de `--seg-*`)
   * @returns {CanvasPattern|string} o padrão, ou a cor sólida onde não há canvas
   */
  function hatch(color) {
    if (_hatchCache[color]) return _hatchCache[color];
    var tile = document.createElement('canvas');
    var size = 7;
    tile.width = size;
    tile.height = size;
    var g = tile.getContext('2d');
    if (!g) return color;
    g.fillStyle = cssVar('--surface2');
    g.fillRect(0, 0, size, size);
    g.strokeStyle = color;
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(0, size); g.lineTo(size, 0);
    g.moveTo(-size, size); g.lineTo(size, -size);
    g.moveTo(0, size * 2); g.lineTo(size * 2, 0);
    g.stroke();
    var pattern = g.createPattern(tile, 'repeat');
    if (!pattern) return color;
    _hatchCache[color] = pattern;
    return pattern;
  }

  /**
   * `backgroundColor` scriptable para série empilhada que pode ir abaixo de zero:
   * valor negativo é fonte (hachurado), positivo é uso (sólido). O padrão de
   * dataviz exige codificação secundária SEMPRE em pos/neg — só a posição em
   * relação ao zero deixa um resgate idêntico a um aporte.
   * @param {string} color @returns {(ctx: any) => CanvasPattern|string}
   */
  function signedFill(color) {
    return function (ctx) {
      return Number(ctx.raw) < 0 ? hatch(color) : color;
    };
  }

  /**
   * Área até o zero só quando o eixo y inclui o zero (T8 da revisão de design
   * de 09/2026). Com a base truncada — patrimônio numa faixa estreita e alta —
   * a área exagera a variação (pouco por cento desenhado como subida íngreme); aí fica
   * a linha pura. Quando a série cruza o zero, a área acima/abaixo é a própria
   * informação e continua. O eixo automático do Chart.js só inclui o zero se
   * algum valor chega nele, então o teste é sobre os dados.
   * @param {Array<number|null|undefined>} values
   * @param {string} above cor da área acima do zero (já com alpha)
   * @param {string} below cor da área abaixo do zero (já com alpha)
   * @returns {false | {target: string, above: string, below: string}}
   */
  function originFill(values, above, below) {
    var nums = values.filter(function (v) { return typeof v === 'number' && isFinite(v); });
    if (!nums.length) return false;
    var min = Math.min.apply(null, nums);
    var max = Math.max.apply(null, nums);
    return min <= 0 && max >= 0 ? { target: 'origin', above: above, below: below } : false;
  }

  // ─── DEFAULT CHART OPTIONS ──────────────────────────────────────────────────

  // Fonte única de tipografia para Chart.js/D3 — consumida de
  // lib/format-shared.js (window.Fmt), nunca redeclarada aqui.
  // FONT_NAME é o nome bare (o que document.fonts.load() precisa para
  // resolver o @font-face abaixo). FONT_STACK é a cadeia com fallback de
  // sistema — usada em todo `ctx.font`/`font.family` do Chart.js, porque
  // canvas não participa da cascata do DOM e, sem cauda, cai no serif
  // default do UA enquanto a face não carrega (ver
  // tests/frontend-tipografia.test.js). Espelha var(--font) de web/app.css;
  // o tamanho é o padrão de eixos/legendas (--type-chart).
  var _F = window.Locale?.fmt || window.Fmt || {};
  var FONT_NAME  = _F.FONT_FAMILY || "'Plus Jakarta Sans'";
  var FONT_STACK = _F.FONT_STACK  || FONT_NAME;
  var CHART_FONT_SIZE = 12;
  var CHART_VALUE_SIZE = 14;

  /**
   * Config de fonte para Chart.js (`font:`) e rótulos D3.
   * @returns {{family: string, size: number}}
   */
  function chartFont() {
    return { family: FONT_STACK, size: CHART_FONT_SIZE };
  }

  /**
   * Espera as faces da marca carregarem antes de qualquer gráfico desenhar.
   * Canvas não dispara font-display:swap como o DOM: medir/desenhar texto
   * antes da face chegar fica preso na primeira resolução (serif) até o
   * próximo re-render do gráfico. Pesos: os três realmente desenhados em
   * canvas — 400 (ticks/legendas via Chart.js), 600 e 700 (endpoint labels,
   * `ctx.font` em charts.js/relatorios.js). Espelha `_fontReadyJs` em
   * email/charts.js, que resolve o mesmo problema no pipeline server-side.
   * @returns {Promise<void>}
   */
  function _fontsReady() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.all([400, 600, 700].map(function (w) {
      return document.fonts.load(w + ' 13px ' + FONT_NAME).catch(function () {});
    })).then(function () {});
  }

  /**
   * Formatação BRL com fallback inline caso window.Fmt não exista.
   * @param {number} v
   * @param {{decimals?: number, sep?: string}} [opts]
   * @returns {string}
   */
  function _formatBRL(v, opts) {
    if (_F.formatBRL) return _F.formatBRL(v, opts);
    opts = opts || {};
    var decimals = opts.decimals != null ? opts.decimals : 2;
    var sep = opts.sep != null ? opts.sep : ' ';
    return 'R$' + sep + v.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  }

  /**
   * Máscara de privacidade para texto desenhado em `<canvas>` (ticks, tooltips,
   * endpoint labels). Chart.js pinta fora do DOM, então a máscara de texto de
   * web/privacy.js não alcança essas strings — os formatadores daqui checam
   * body.privacy-mode via Charts.maskMoney. Mesma semântica (dígito → "•"),
   * idempotente. Não usar em fmtBRL/fmtSigned: eles alimentam o DOM, onde o
   * motor (web/privacy.js) é dono da máscara e da restauração.
   * @param {string} s
   * @returns {string}
   */
  function maskMoney(s) {
    return document.body.classList.contains('privacy-mode') ? String(s).replace(/\d/g, '•') : s;
  }

  /**
   * Dinheiro desenhado no canvas — o formatador ÚNICO de tooltip/rótulo de
   * gráfico. Recebe reais (a unidade em que o Chart.js entrega `ctx.raw`;
   * as séries dividem os centavos por 100) e delega à mesma regra que o DOM
   * usa, já com a máscara de privacidade aplicada.
   *
   * Existe porque cada callback de tooltip reescrevia
   * `(v < 0 ? '−R$ ' : 'R$ ') + Math.abs(v).toLocaleString('pt-BR', {
   * minimumFractionDigits: 2 })` — 13 cópias, e sem `maximumFractionDigits` o
   * default é 3: onde o valor é uma média (a linha de "média recorrente" do
   * card de receita) o gráfico imprimia R$ 1.333,333 enquanto o resto do app
   * imprimia R$ 1.333,33.
   *
   * @param {number} reais
   * @param {{plus?: boolean}} [opts] - `plus: true` imprime '+' em positivo
   * @returns {string}
   */
  function money(reais, opts) {
    return maskMoney(moneyText(reais, opts));
  }

  /** O mesmo formato sem a máscara, para texto que vai ao DOM: quem mascara e
   * restaura é `web/privacy.js`, que não desfaz o "•" escrito por aqui.
   * @param {number} reais @param {{plus?: boolean}} [opts] */
  function moneyText(reais, opts) {
    var F = _F;
    if (!F || !F.fmtMoneyReais) return _formatBRL(reais, { decimals: 2 });
    return F.fmtMoneyReais(reais, opts);
  }

  /**
   * BRL-formatted tooltip label callback.
   * @returns {function(import('chart.js').TooltipItem): string}
   */
  function brlTooltip() {
    return function (ctx) {
      return money(/** @type {number} */ (ctx.raw));
    };
  }

  /**
   * BRL-formatted y-axis tick callback, escala compacta (mil/mi/bi) para caber
   * no espaco apertado do eixo.
   * @returns {function(number): string}
   */
  function brlTick() {
    return function (v, _index, ticks) {
      // Eixo: valor redondo abaixo de mil sai sem centavos ("R$ 0" ao lado de "R$ 10 mil").
      if (Number.isInteger(v) && Math.abs(v) < 1000) {
        return maskMoney(_F.fmtMoneyReais(v).replace(/[.,]00$/, ''));
      }
      if (!ticks || !_F.formatBRLCompact) return compactMoney()(v);
      return maskMoney(_F.formatBRLCompact(v, { decimals: _tickDecimals(v, ticks) }));
    };
  }

  /** Divisor da escala compacta (mil/mi/bi). @param {number} v */
  function _compactScale(v) {
    var abs = Math.abs(v);
    return abs >= 1e9 ? 1e9 : abs >= 1e6 ? 1e6 : abs >= 1e3 ? 1e3 : 1;
  }

  /** Casas do eixo: as mesmas em todas as marcas da mesma escala, o bastante
   * para a mais fina delas ("R$ 2,10 mi" ao lado de "R$ 2,12 mi").
   * @param {number} v @param {{value: number}[]} ticks @returns {number} */
  function _tickDecimals(v, ticks) {
    var scale = _compactScale(v);
    return ticks.reduce(function (most, tick) {
      if (_compactScale(tick.value) !== scale) return most;
      var hundredths = Math.round(Math.abs(tick.value) / scale * 100);
      return Math.max(most, hundredths % 100 === 0 ? 0 : hundredths % 10 === 0 ? 1 : 2);
    }, 0);
  }

  /** Valor compacto com centavos abaixo de mil (rótulo de ponto, não de eixo). */
  function compactMoney() {
    return function (v) {
      if (_F.formatBRLCompact) return maskMoney(_F.formatBRLCompact(v));
      return maskMoney(_formatBRL(v, { decimals: 0 }));
    };
  }

  // ─── RÓTULO FORA DA LINHA ───────────────────────────────────────────────────

  /** Folga entre o texto e a linha da série. */
  var LABEL_CLEARANCE = 2;

  /** Caixa de um texto pela linha de base. `align` é o `ctx.textAlign`.
   * @param {number} x @param {number} baseline @param {number} width
   * @param {number} size @param {string} align */
  function textBox(x, baseline, width, size, align) {
    var left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
    return { left: left, right: left + width, top: baseline - size * 0.8, bottom: baseline + size * 0.2 };
  }

  /** Pixels de uma série; ponto sem valor vira `null` e interrompe a linha.
   * @param {any} chart @param {Array<number|null>} data @param {string} [scaleId] */
  function linePoints(chart, data, scaleId) {
    var y = chart.scales[scaleId || 'y'];
    return data.map(function (v, i) {
      return v == null ? null : { x: chart.scales.x.getPixelForValue(i), y: y.getPixelForValue(v) };
    });
  }

  /** O trecho a–b passa por dentro da caixa? (recorte de Liang-Barsky)
   * @param {{x:number,y:number}} a @param {{x:number,y:number}} b @param {any} box */
  function _segmentHits(a, b, box) {
    var from = 0, to = 1;
    var dx = b.x - a.x, dy = b.y - a.y;
    var edges = [
      [-dx, a.x - box.left + LABEL_CLEARANCE], [dx, box.right + LABEL_CLEARANCE - a.x],
      [-dy, a.y - box.top + LABEL_CLEARANCE], [dy, box.bottom + LABEL_CLEARANCE - a.y],
    ];
    return edges.every(function (edge) {
      var p = edge[0], q = edge[1];
      if (p === 0) return q >= 0;
      if (p < 0) from = Math.max(from, q / p);
      else to = Math.min(to, q / p);
      return from <= to;
    });
  }

  /** Quantos trechos das linhas cruzam a caixa.
   * @param {any} box @param {Array<Array<{x:number,y:number}|null>>} lines */
  function _lineHits(box, lines) {
    return lines.reduce(function (total, points) {
      return total + points.filter(function (point, i) {
        var previous = points[i - 1] || point;
        return point != null && _segmentHits(previous, point, box);
      }).length;
    }, 0);
  }

  /** Primeira posição candidata que nenhuma linha cruza; sem nenhuma livre, a
   * menos cruzada (o rótulo nunca some).
   * @template {{box: any}} T
   * @param {T[]} candidates em ordem de preferência
   * @param {Array<Array<{x:number,y:number}|null>>} lines @returns {T} */
  function clearSpot(candidates, lines) {
    var best = candidates[0], fewest = Infinity;
    for (var i = 0; i < candidates.length && fewest > 0; i++) {
      var hits = _lineHits(candidates[i].box, lines);
      if (hits < fewest) { best = candidates[i]; fewest = hits; }
    }
    return /** @type {T} */ (best);
  }

  /**
   * Rótulo direto no último ponto de uma série (endpoint label) — padrão
   * PR #441, generalizado para reuso (timeline, patrimônio, forecast).
   * @param {{data: number[], scaleId?: string, color?: (string|function(number): string), fmt?: function(number): string}} opts
   * @returns {object} plugin inline Chart.js
   */
  function endLabelPlugin(opts) {
    return {
      id: 'apEndLabel',
      afterDatasetsDraw: function (chart) {
        var data = opts.data || [];
        var scale = chart.scales[opts.scaleId || 'y'];
        if (!scale || !chart.scales.x || !data.length) return;
        var i = data.length - 1;
        var v = data[i];
        var x = chart.scales.x.getPixelForValue(i);
        var y = scale.getPixelForValue(v);
        var ctx = chart.ctx;
        ctx.save();
        ctx.font = '700 ' + CHART_VALUE_SIZE + 'px ' + FONT_STACK;
        var col = typeof opts.color === 'function' ? opts.color(v) : opts.color;
        ctx.fillStyle = col || chartColors().text;
        ctx.textAlign = 'right';
        // Último ponto no topo da escala jogaria o rótulo para fora do canvas.
        var text = maskMoney((opts.fmt || compactMoney())(v));
        var width = ctx.measureText(text).width;
        var above = Math.max(y - 8, CHART_VALUE_SIZE);
        var below = y + 14;
        var baselines = v >= 0 ? [above, below] : [below, above];
        [1, 2, 3].forEach(function (step) { baselines.push(above - step * 14, below + step * 14); });
        var spots = baselines
          .filter(function (b, n) { return n === 0 || (b >= CHART_VALUE_SIZE && b <= chart.height - 4); })
          .map(function (b) { return { baseline: b, box: textBox(x, b, width, CHART_VALUE_SIZE, 'right') }; });
        var spot = clearSpot(spots, [linePoints(chart, data, opts.scaleId)]);
        ctx.fillText(text, x, spot.baseline);
        chart.$endLabelBox = spot.box;
        ctx.restore();
      },
    };
  }

  /**
   * Linha vertical tracejada entre Dez e Jan, quando a janela cruza o ano —
   * plugin inline porque chartjs-plugin-annotation não é servido ao bundle web.
   *
   * Recebe a lista de ANOS já resolvida, e não o payload da página: a Projeção
   * carrega `ym` numérico (202601) e o Histórico de Relatórios carrega
   * `'YYYY-MM'`. Converter no call site é mais honesto que adivinhar o formato
   * aqui dentro — quem chama sabe qual tem.
   *
   * @param {number[]} years um ano por ponto do eixo x, na ordem do gráfico
   * @returns {object} plugin inline Chart.js
   */
  function yearBoundaryPlugin(years) {
    var list = years || [];
    var idx = -1;
    for (var i = 1; i < list.length; i++) {
      if (list[i] !== list[i - 1]) { idx = i; break; }
    }
    return {
      id: 'apYearBoundary',
      afterDraw: function (chart) {
        if (idx < 1 || !chart.scales.x) return;
        var x = (chart.scales.x.getPixelForValue(idx - 1) + chart.scales.x.getPixelForValue(idx)) / 2;
        var area = chart.chartArea;
        var ctx = chart.ctx;
        ctx.save();
        ctx.strokeStyle = chartColors().muted;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, area.top);
        ctx.lineTo(x, area.bottom);
        ctx.stroke();
        ctx.restore();
      },
    };
  }

  /**
   * Build default Chart.js options, merged with consumer overrides.
   * @param {object} [overrides] - partial options to merge on top
   * @returns {import('chart.js').ChartConfiguration['options']}
   */
  function defaultOptions(overrides) {
    var c = chartColors();
    var base = {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: c.text,
            font: chartFont(),
          },
        },
        tooltip: {
          callbacks: {
            label: brlTooltip(),
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          // Eixo de tempo: pula rótulo em vez de inclinar.
          ticks: { color: c.muted, font: chartFont(), maxRotation: 0, autoSkipPadding: 8 },
        },
        y: {
          grid: { color: c.border },
          ticks: {
            color: c.muted,
            font: chartFont(),
            callback: brlTick(),
          },
        },
      },
    };
    // Deep merge overrides
    return mergeDeep(base, overrides || {});
  }

  // ─── DEEP MERGE (simple, 2-level) ──────────────────────────────────────────

  /**
   * Shallow-deep merge: merges own properties, recursing one level.
   * @param {object} target
   * @param {object} source
   * @returns {object}
   */
  function mergeDeep(target, source) {
    var out = Object.assign({}, target);
    var keys = Object.keys(source);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (source[k] && typeof source[k] === 'object' && !Array.isArray(source[k]) &&
          target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
        out[k] = Object.assign({}, target[k], source[k]);
      } else {
        out[k] = source[k];
      }
    }
    return out;
  }

  // ─── DESTROY HELPER ─────────────────────────────────────────────────────────

  /**
   * Safely destroy a Chart.js instance.
   * @param {import('chart.js').Chart | null} chart
   */
  function destroyChart(chart) {
    if (chart) { chart.destroy(); }
  }

  /** Dinheiro curto para rótulo sobre barra estreita: sem símbolo e sem
   * centavos (`420`, `1,2 mil`). O eixo e o card já dizem que é real.
   * @param {number} reais @returns {string} */
  function moneyShort(reais) {
    var F = _F;
    var abs = Math.abs(reais);
    var sign = reais < 0 ? '−' : '';
    if (abs < 1000 || !F || !F.formatBRLCompact) return maskMoney(sign + Math.round(abs));
    return maskMoney(F.formatBRLCompact(reais, { symbol: '', sep: '' }));
  }

  /** Abaixo desta largura por barra o gráfico de períodos entra no modo
   * estreito: eixo x curto e valores sem centavos. */
  var PERIOD_SLOT_WIDE = 64;

  var _measureCtx = null;
  /** Largura do texto na fonte dos rótulos de valor. @param {string} text */
  function _labelWidth(text) {
    _measureCtx = _measureCtx || document.createElement('canvas').getContext('2d');
    _measureCtx.font = '600 ' + CHART_FONT_SIZE + 'px ' + FONT_STACK;
    return _measureCtx.measureText(text).width;
  }

  /** Gráfico de períodos com menos de `PERIOD_SLOT_WIDE` por barra: o eixo x
   * pede rótulo curto, senão o Chart.js gira os rótulos em 45°.
   * @param {number} width @param {number} count @returns {boolean} */
  function isNarrowPeriod(width, count) {
    return count > 0 && width / count < PERIOD_SLOT_WIDE;
  }

  /** Densidade do gráfico de períodos pela largura do PRÓPRIO gráfico, não da
   * viewport: a sidebar colapsa de 220px para 52px e a mesma janela dá duas
   * larguras. O eixo y só sai quando TODO valor cabe impresso sobre a própria
   * barra; se algum não couber, o eixo volta, porque um gráfico sem nenhum
   * número visível não responde nada.
   * @param {number} width @param {number[]} values
   * @returns {{narrow: boolean, showYAxis: boolean}} */
  function periodChartLayout(width, values) {
    var count = values.length;
    if (!isNarrowPeriod(width, count)) return { narrow: false, showYAxis: true };
    var slot = width / count - 4;
    var fits = values.every(function (value) { return _labelWidth(moneyShort(value)) <= slot; });
    return { narrow: true, showYAxis: !fits };
  }

  /** Rótulos de barras monetárias e contorno tracejado de períodos parciais.
   *
   * O formato é um só por gráfico: cheio se TODOS couberem na largura da
   * barra, curto se todos couberem, nenhum se nem assim — nesse caso o eixo y
   * está ligado (`periodChartLayout`). Decidir rótulo a rótulo misturava
   * `R$ 900,00` com `1,28 mil` na mesma série. As caixas desenhadas ficam em
   * `chart.$periodLabels` para o teste de layout provar que nada se sobrepõe.
   * @param {boolean[]} partial */
  function weekendLabelsPlugin(partial) {
    return {
      id: 'weekendLabels',
      afterDatasetsDraw: function (chart) {
        var ctx = chart.ctx;
        var bars = chart.getDatasetMeta(0).data;
        var color = cssVar('--seg-guilt');
        var drawn = [];
        ctx.save();
        ctx.font = '600 ' + CHART_FONT_SIZE + 'px ' + FONT_STACK;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        var values = chart.data.datasets[0].data;
        var slot = chart.chartArea.width / Math.max(bars.length, 1) - 4;
        // Formato cheio sem ",00" quando a série inteira é de reais redondos
        // ("R$ 280"); basta um valor com centavos para todos os levarem — o
        // formato continua um só por gráfico.
        var whole = values.every(function (value) { return Math.round(value * 100) % 100 === 0; });
        var full = whole ? function (value) { return money(value).replace(/,00$/, ''); } : money;
        var format = [full, moneyShort].find(function (candidate) {
          return values.every(function (value) { return ctx.measureText(candidate(value)).width <= slot; });
        });
        bars.forEach(function (bar, i) {
          var point = bar.getProps(['x', 'y', 'base', 'width'], true);
          if (partial[i]) {
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 4]);
            ctx.strokeRect(point.x - point.width / 2, point.y, point.width, point.base - point.y);
            ctx.setLineDash([]);
          }
          if (!format) return;
          var text = format(chart.data.datasets[0].data[i]);
          var width = ctx.measureText(text).width;
          ctx.fillStyle = chartColors().text;
          ctx.fillText(text, point.x, point.y - 8);
          drawn.push({ text: text, left: point.x - width / 2, right: point.x + width / 2 });
        });
        ctx.restore();
        chart.$periodLabels = drawn;
      },
    };
  }

  // ─── EXPORTS ────────────────────────────────────────────────────────────────

  const api = {
    ensureChartJs:    ensureChartJs,
    cssVar:            cssVar,
    chartColors:      chartColors,
    alpha:            alpha,
    contrast:         contrast,
    blend:            blend,
    inkOn:            inkOn,
    netWorthColor:    netWorthColor,
    legibleTint:      legibleTint,
    signedFill:       signedFill,
    originFill:       originFill,
    fontFamily:       FONT_STACK,
    chartFont:        chartFont,
    defaultOptions:   defaultOptions,
    brlTick:          brlTick,
    money:            money,
    moneyText:        moneyText,
    maskMoney:        maskMoney,
    endLabelPlugin:   endLabelPlugin,
    textBox:          textBox,
    linePoints:       linePoints,
    clearSpot:        clearSpot,
    yearBoundaryPlugin: yearBoundaryPlugin,
    weekendLabelsPlugin: weekendLabelsPlugin,
    periodChartLayout: periodChartLayout,
    isNarrowPeriod: isNarrowPeriod,
    moneyShort:       moneyShort,
    destroyChart:     destroyChart,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Charts = api;
})();
