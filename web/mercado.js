/* mercado.js — página Mercado (indicadores do Brasil). Depende de app.js. */
(function () {
'use strict';
// @ts-check

/* global createPageLoader, revealContent, mountPageHead, MercadoModel, Fmt, esc, initPullToRefresh, Locale, emptyState */

window.Pages = window.Pages || {};

var Model = window.MercadoModel.createForLocale(window.Locale);
var t = function (key, params) { return window.Locale.t('mercado:' + key, params || {}); };

/** @type {HTMLElement|null} */ let mktLoading = null;
/** @type {HTMLElement|null} */ let mktError   = null;
/** @type {HTMLElement|null} */ let mktContent = null;
/** @type {HTMLElement|null} */ let mktHead    = null;
/** @type {HTMLElement|null} */ let mktBoard   = null;
/** @type {HTMLElement|null} */ let mktFoot    = null;

// Catálogo de apresentação VEM DO PAYLOAD (fonte única em
// `integrations/bcb/series.js`): o browser não lê o módulo Node. Sem payload,
// os mapas ficam vazios e o rótulo cai na própria chave.
/** @type {Record<string, any>} */ let CATALOG = {};

/** @param {Array<{key:string,label:string,unit:string,money:boolean}>|undefined} list */
function _setCatalog(list) {
  CATALOG = Object.fromEntries((list ?? []).map(item => [item.key, item]));
}

// Cotação lida ao contrário (guaranis por real em vez de reais por mil
// guaranis): escolha de exibição por aparelho. Sem storage vale só a sessão.
const FLIP_KEY = 'actualplus-mercado-invertidos';
/** @type {Set<string>} */ let _flipped = new Set();
/** @typedef {import('./data-contract').DataSuccess<'/api/mercado'>} MercadoData */
/** @type {MercadoData|null} */ let _lastPayload = null;
// HTML de cada cartão na última renderização: a revalidação em segundo plano
// só substitui o nó cujo conteúdo mudou, preservando foco e <details> abertos.
/** @type {Map<string,string>} */ const _tileHtml = new Map();

/** @returns {Set<string>} */
function _readFlipped() {
  try { return new Set(JSON.parse(localStorage.getItem(FLIP_KEY) || '[]')); } catch { return new Set(); }
}

/** @param {string} key */
function _toggleFlipped(key) {
  if (_flipped.has(key)) _flipped.delete(key); else _flipped.add(key);
  try { localStorage.setItem(FLIP_KEY, JSON.stringify([..._flipped])); } catch { /* sem storage, só a sessão */ }
}

/**
 * Botão que troca a leitura do cartão. O texto diz a leitura que o clique
 * mostra; o cartão inteiro responde ao clique, e o botão é o caminho do teclado.
 * @param {string} key @param {any} meta @param {boolean} flipped
 */
function _flipButtonHtml(key, meta, flipped) {
  const unit = t('series.' + key + '.unit');
  const inverso = t('series.' + key + '.inverso');
  const target = flipped ? t('flip.reais', { unit }) : inverso;
  return `<button type="button" class="mkt-flip" data-flip="${esc(key)}">${esc(t('flip.view', { target }))}</button>`;
}

/**
 * Um ponto por leitura, cada um na sua faixa de toque. `data-tooltip-scrub`
 * deixa o dedo arrastar de um ponto ao outro (tooltip do app).
 * @param {Array<{left:number, width:number, dotX:number, dotY:number, text:string}>} marks
 * @returns {string}
 */
function _sparkMarksHtml(marks, masked) {
  // `prv` no alvo do tooltip: o valor em unidades (leitura invertida) não tem
  // "R$" para o motor de privacidade detectar, mas continua sendo dinheiro.
  const cls = masked ? 'mkt-spark-hit prv' : 'mkt-spark-hit';
  const hits = marks.map(m => `<span class="${cls}" data-tooltip="${esc(m.text)}"`
    + ` style="--spark-l:${m.left};--spark-w:${m.width};--spark-dx:${m.dotX};--spark-dy:${m.dotY}"><i class="mkt-spark-dot"></i></span>`);
  return `<div class="mkt-spark-marks" data-tooltip-scrub aria-hidden="true">${hits.join('')}</div>`;
}

/**
 * @param {{key:string, serie:any, unavailable:boolean}} card
 * @param {{businessDay:boolean, today?:string}} when
 * @returns {string}
 */
function _tile(card, when) {
  const base = CATALOG[card.key] ?? {};
  const flippable = !!base.inverso && !card.unavailable;
  const flipped = flippable && _flipped.has(card.key);
  const { serie, meta } = flipped ? Model.inverse(card.serie, base) : { serie: card.serie, meta: base };
  const view = Model.presentIndicator(card.key, serie, meta, when);
  const delta = view.delta.text
    ? `<span class="mkt-dt ${view.delta.dir}">${esc(view.delta.text)}</span>`
      + (view.deltaPeriod ? `<span class="mkt-dt-when">${esc(view.deltaPeriod)}</span>` : '') : '';
  const spark = Model.sparkMarks(card.key, serie.history, meta, 100, 20);
  const period = Model.sparkPeriod(serie.history);
  // `.prv` é SÓ dinheiro (contrato do motor de privacidade): percentual fica
  // visível e não leva a classe. A leitura invertida não tem "R$", mas é a
  // mesma cotação: continua dinheiro para a máscara.
  const isMoney = !!(meta.money || meta.plain);
  const money = isMoney ? ' prv' : '';
  // As pontas do eixo dizem a janela desenhada; o nome acessível diz o mesmo
  // por extenso, então as pontas e os pontos ficam fora da árvore de
  // acessibilidade.
  const sparkHtml = spark && period
    ? `<div class="mkt-spark-wrap"><svg class="mkt-spark" viewBox="0 0 100 20" preserveAspectRatio="none" role="img"`
      + ` aria-label="${esc(t('spark.history', { period: period.text, label: view.label }))}"><polyline points="${spark.line}"/></svg>`
      + _sparkMarksHtml(spark.marks, isMoney) + '</div>'
      + `<div class="mkt-spark-axis" aria-hidden="true"><span>${esc(period.fromLabel)}</span>`
      + `<span>${esc(period.toLabel)}</span></div>`
    : '';
  // Alternativa acessível ao gráfico: os pontos existem como texto, com data e
  // valor, atrás de um <details> (teclado e leitor de tela dão conta dele).
  const rows = Model.pointRows(card.key, serie.history, meta);
  const pointsHtml = rows.length
    ? `<details class="mkt-points"><summary>${esc(t('points.summary'))}</summary>`
      + `<table class="mkt-points-table"><caption class="sr-only">${esc(t('points.caption', { label: view.label }))}</caption>`
      + `<thead><tr><th scope="col">${esc(t('points.date'))}</th><th scope="col">${esc(t('points.value'))}</th></tr></thead><tbody>`
      + rows.map(row => `<tr><th scope="row">${esc(row.date)}</th><td class="num">`
        + (isMoney ? `<span class="prv">${esc(row.value)}</span>` : esc(row.value))
        + '</td></tr>').join('')
      + '</tbody></table></details>'
    : '';
  // Sem leitura, o travessão não diz o que houve: o cartão nomeia o estado.
  const ref = view.unavailable ? t('unavailable') : (view.ref ? view.ref.long : '');
  const unitHtml = view.unit ? `<small>${esc(view.unit)}</small>` : '';
  // Unidade longa ("por mil guaranis") não cabe ao lado do valor num tile de
  // meia largura no telefone: o tile passa a ocupar a linha inteira e o texto
  // fica inteiro, sem invadir o padding de 16px. A 760px+ a grade já é larga.
  const wideUnit = view.unit && view.unit.length > 12 ? ' mkt-tile--wide-unit' : '';
  const label = view.label;
  const value = view.value;
  const flip = flippable ? _flipButtonHtml(card.key, base, flipped) : '';
  // A fonte é dado de auditoria, não informação de leitura: fica no tooltip do
  // "i" e no nome acessível, em vez de repetir "BCB SGS 432" em todo cartão.
  const fonteLabel = meta.fonte ? t('source.tooltip', { source: meta.fonte }) : '';
  const fonte = meta.fonte
    ? `<span class="mkt-src rpt-info" role="img" tabindex="0" data-tooltip="${esc(fonteLabel)}" aria-label="${esc(fonteLabel)}">i</span>`
    : '';
  return `<article class="card mkt-tile${wideUnit}" id="indicador-${esc(card.key)}" data-indicator="${esc(card.key)}"${flippable ? ' data-flippable' : ''}>
    <div class="mkt-lbl">${esc(label)}</div>
    <div class="mkt-vrow"><span class="mkt-val${money}">${esc(value)}${unitHtml}</span>${delta}</div>
    ${sparkHtml}
    <div class="mkt-meta"><span>${esc(ref)}</span>${view.next ? `<span>${esc(view.next)}</span>` : ''}${fonte}</div>
    ${pointsHtml}
    ${flip}
  </article>`;
}

/** @param {{key:string, serie:any, unavailable:boolean}} card @param {any} when @returns {string} */
function _tileFor(card, when) {
  const html = _tile(card, when);
  _tileHtml.set(card.key, html);
  return html;
}

/** @param {any} group @param {Record<string, any>} byKey @param {any} when @returns {string} */
function _groupHtml(group, byKey, when) {
  const tiles = group.keys.map(/** @param {string} key */ key => byKey[key]).filter(Boolean)
    .map(/** @param {any} card */ card => _tileFor(card, when)).join('');
  const source = group.source
    ? ' ' + t('groups.sourcePrefix', {
      label: `<a href="${esc(group.source.url)}" target="_blank" rel="noopener">${esc(group.source.label)}</a>`,
    }) : '';
  const note = group.note ? `<p class="mkt-note text-note">${esc(group.note)}${source}</p>` : '';
  return `<section class="mkt-group" id="mkt-group-${esc(group.key)}">`
    + `<h2 class="sec-title">${esc(group.label)}</h2>${note}<div class="mkt-board">${tiles}</div></section>`;
}

/**
 * Sincroniza UM cartão com o HTML que ele deveria ter agora. Conteúdo igual
 * não toca no nó (foco e listeners ficam); diferente substitui só ele e
 * devolve o foco ao controle equivalente — o botão de inversão da mesma chave
 * ou o summary da tabela de pontos.
 * @param {HTMLElement} board @param {{key:string, serie:any, unavailable:boolean}} card @param {any} when
 */
function _syncCard(board, card, when) {
  const html = _tile(card, when);
  const existing = /** @type {HTMLElement|null} */ (board.querySelector(`[data-indicator="${CSS.escape(card.key)}"]`));
  if (existing && _tileHtml.get(card.key) === html) return;
  const active = document.activeElement;
  /** @type {string} */ let focusSelector = '';
  if (existing && active && existing.contains(active)) {
    if (/** @type {HTMLElement} */ (active).matches('[data-flip]')) focusSelector = `[data-flip="${CSS.escape(card.key)}"]`;
    else if (active.tagName === 'SUMMARY') focusSelector = 'summary';
  }
  const open = !!(existing && existing.querySelector('details')?.open);
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const fresh = /** @type {HTMLElement} */ (holder.firstElementChild);
  if (!fresh) return;
  const details = /** @type {HTMLDetailsElement|null} */ (fresh.querySelector('details'));
  if (details && open) details.open = true;
  if (existing) existing.replaceWith(fresh); else board.appendChild(fresh);
  _tileHtml.set(card.key, html);
  prepareTooltipTargets(fresh);
  if (focusSelector) /** @type {HTMLElement|null} */ (fresh.querySelector(focusSelector))?.focus();
}

/** @param {MercadoData} json */
function _render(json) {
  _lastPayload = json;
  _setCatalog(json.catalog);
  const model = Model;
  const cards = model.cardList(json);
  const when = Fmt.fmtDateTime(json.updatedAt);
  if (mktHead) {
    mountPageHead(mktHead, {
      // Sem rótulo nem manchete: o título "Mercado" já vive no slot esquerdo do
      // .phead, e o eyebrow repetiria a palavra. A manchete "Indicadores" era
      // uma segunda palavra-título, não um valor — o cabeçalho lia como dois
      // títulos (revisão de design de 09/2026). Nenhum indicador resume os dez.
      label: '',
      value: '',
      // Sem hora de atualização o carimbo não tem o que dizer — "Atualizado"
      // solto lia como leitura recente que não existe.
      ctxHtml: when ? esc(t('header.updated', { when })) : '',
    });
  }

  if (mktBoard) {
    const byKey = Object.fromEntries(cards.map(card => [card.key, card]));
    // `today` vem do servidor, como `businessDay`: o dia da leitura nova é o dele.
    const when = { businessDay: json.businessDay !== false, ...(json.today ? { today: json.today } : {}) };
    // Sem nenhuma leitura, dezoito cartões de travessão pareciam dados que
    // falharam um a um; o estado vazio diz o que aconteceu de uma vez.
    if (cards.every(card => card.unavailable)) {
      _tileHtml.clear();
      mktBoard.innerHTML = emptyState(t('empty'));
    } else {
      const estruturaEsperada = model.GROUPS.map(group => `mkt-group-${group.key}`).join(',');
      const estruturaAtual = [...mktBoard.querySelectorAll('.mkt-group')].map(section => section.id).join(',');
      const completa = estruturaEsperada === estruturaAtual
        && model.SERIES_ORDER.every(key => !byKey[key] || mktBoard.querySelector(`[data-indicator="${CSS.escape(key)}"]`));
      if (completa) {
        // Revalidação: cada cartão é comparado com o HTML já exibido; só o que
        // mudou é substituído. Os demais mantêm nó, foco e <details> aberto.
        for (const group of model.GROUPS) {
          const room = /** @type {HTMLElement|null} */ (document.getElementById(`mkt-group-${group.key}`)?.querySelector('.mkt-board'));
          if (!room) continue;
          for (const key of group.keys) {
            const card = byKey[key];
            if (card) _syncCard(room, card, when);
          }
        }
      } else {
        _tileHtml.clear();
        mktBoard.innerHTML = model.GROUPS.map(group => _groupHtml(group, byKey, when)).join('');
        prepareTooltipTargets(mktBoard);
      }
    }
  }
  if (mktFoot) {
    mktFoot.innerHTML = esc(t('footer'));
  }
}

const _loader = createPageLoader({
  loading: () => mktLoading,
  error:   () => mktError,
  content: () => mktContent,
});

function _load() {
  return _loader.load('/api/mercado', {
    onData: json => {
      _render(json);
      revealContent({ loading: mktLoading, error: mktError, content: mktContent, head: mktHead });
    },
    retry: _load,
  });
}

/**
 * Clique num cartão de cotação invertível troca a leitura dele. O gráfico fica
 * de fora (tocar num ponto é pedir o tooltip), assim como o ícone de fonte e a
 * tabela de pontos: os dois têm ação própria e não podem inverter a cotação.
 * @param {Event} event
 */
function _onBoardClick(event) {
  const target = /** @type {HTMLElement} */ (event.target);
  const tile = /** @type {HTMLElement|null} */ (target.closest('.mkt-tile[data-flippable]'));
  if (!tile || !_lastPayload || target.closest('.mkt-spark-wrap, .mkt-src, .mkt-points')) return;
  const key = tile.dataset.indicator || '';
  const card = Model.cardList(_lastPayload).find(item => item.key === key);
  if (!card) return;
  _toggleFlipped(key);
  // Só este cartão é refeito: os outros, o cabeçalho e a posição de leitura ficam como estão.
  const when = { businessDay: _lastPayload.businessDay !== false, ...(_lastPayload.today ? { today: _lastPayload.today } : {}) };
  const open = !!tile.querySelector('details')?.open;
  const html = _tile(card, when);
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const fresh = /** @type {HTMLElement} */ (holder.firstElementChild);
  const details = /** @type {HTMLDetailsElement|null} */ (fresh.querySelector('details'));
  if (details && open) details.open = true;
  tile.replaceWith(fresh);
  _tileHtml.set(key, html);
  prepareTooltipTargets(fresh);
  // O cartão foi substituído: o foco vai ao botão equivalente, venha o clique de onde vier.
  /** @type {HTMLElement|null} */ (fresh.querySelector(`[data-flip="${CSS.escape(key)}"]`))?.focus();
}

/** @param {HTMLElement} _root */
function initMercado(_root) {
  mktLoading  = document.getElementById('mkt-loading');
  mktError    = document.getElementById('mkt-error');
  mktContent  = document.getElementById('mkt-content');
  mktHead     = document.getElementById('mkt-head');
  mktBoard    = document.getElementById('mkt-board');
  mktFoot     = document.getElementById('mkt-foot');
  _flipped = _readFlipped();
  mktBoard?.addEventListener('click', _onBoardClick);
  initTooltip();
  initPullToRefresh(document.getElementById('mkt-scroll'), _load);
  return _load();
}

function teardownMercado() {
  _loader.invalidate();
  _lastPayload = null;
  _tileHtml.clear();
  mktLoading = mktError = mktContent = mktHead = mktBoard = mktFoot = null;
}

window.Pages['mercado'] = {
  init: initMercado,
  teardown: teardownMercado,
  prefetch: function () { return cachedFetch('/api/mercado'); },
};
})();
