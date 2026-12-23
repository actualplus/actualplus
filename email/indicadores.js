'use strict';

// Indicadores do mercado nos e-mails (Resumo diário e Executivo mensal). Lê
// `data.mercado` (documento do store) e apresenta cada série pela MESMA regra
// da página Mercado (`presentIndicator`): rótulo, unidade, variação e
// referência idênticos nas superfícies. É tabela, não faixa de KPI: a faixa é o
// segundo degrau de manchete dos outros e-mails, e estes são o dado menos
// urgente da folha. Sem linha, a seção não existe — nunca imprime "—".
//
// Dois recortes, uma regra:
//  - `daily`: só entra o indicador cujo valor do dia do e-mail difere da leitura
//    anterior (dólar em dia útil com cotação nova; Selic/CDI no dia em que a
//    taxa muda; IPCA 12m no dia em que a competência nova foi lida e o valor
//    mudou). O resto sai, inclusive o "sem novidade".
//  - `monthly`: os quatro sempre; a variação é a da leitura vigente no
//    fechamento (dia útil, competência mais recente lida), sem o filtro.

const dates = require('../lib/dates.js');
const { esc } = require('./theme.js');
const MercadoModel = require('../web/mercado-model.js');

const MERCADO_CATALOG = Object.fromEntries(require('../integrations/bcb/series.js').catalog()
  .map(entry => [entry.key, entry]));
const MERCADO_KEYS = ['dolar', 'selic', 'cdi', 'ipca12'];

/** A linha mudou de valor no dia? Variação nula (sem leitura anterior) ou estável não conta.
 * @param {{delta:{pct:number|null, dir:string}}} view */
const _changed = view => view.delta.pct != null && view.delta.dir !== 'flat';

/**
 * @param {any} data  `{mercado, date?}`
 * @param {{context?:any, scope?:'daily'|'monthly'}} [opts]
 */
function mercadoRows(data, { context = null, scope = 'daily' } = {}) {
  const monthly = scope === 'monthly';
  const businessDay = monthly || !data.date || dates.isBusinessDay(dates.parseIso(data.date));
  const model = context ? MercadoModel.createForLocale(context) : MercadoModel;
  const views = MERCADO_KEYS.map(key => {
    const serie = data.mercado?.series?.[key];
    // No fechamento a série mensal mostra a variação da competência vigente: o
    // "dia" da comparação é o da leitura dela, não o do envio.
    const today = monthly ? (serie?.firstSeen || data.date) : data.date;
    return model.presentIndicator(key, serie, MERCADO_CATALOG[key], { businessDay, ...(today ? { today } : {}) });
  }).filter(view => !view.unavailable);
  return monthly ? views : views.filter(_changed);
}

/** @param {any} r @param {any} t @param {any} data @param {(key:string, fallback:string)=>string} tr tradutor do namespace `period` @param {{context?:any, scope?:'daily'|'monthly'}} [opts] @returns {string} */
function mercadoHtml(r, t, data, tr, opts = {}) {
  const rows = mercadoRows(data, opts);
  if (rows.length === 0) return '';
  const muted = text => ({ html: `<span style="color:${t.text.secondary}">${esc(text)}</span>` });
  return r.sectionCard({
    title: tr('mercado.title', 'Indicadores'),
    content: r.renderDataTable({
      columns: [
        { label: tr('mercado.indicator', 'Indicador') },
        { label: tr('mercado.value', 'Valor'), align: 'right' },
        { label: tr('mercado.change', 'Variação'), align: 'right', width: 64 },
        { label: tr('mercado.reference', 'Referência'), align: 'right', width: 76 },
      ],
      // Variação sem cor de juízo: dólar subir não é bom nem ruim por si. A
      // seta é a codificação; sem leitura anterior, travessão.
      rows: rows.map(view => [
        view.label,
        view.valueWithUnit,
        muted(view.delta.text || '—'),
        muted(view.ref ? view.ref.short : '—'),
      ]),
      // No telefone a Referência sai, como a Categoria em Maiores transações.
      mobileColumns: [0, 1, 2],
    }),
  });
}

/** @param {any} data @param {{context?:any, scope?:'daily'|'monthly'}} [opts] @returns {string[]} */
function mercadoTextLines(data, opts = {}) {
  return mercadoRows(data, opts).map(view => {
    const extra = [view.delta.text, view.ref?.short].filter(Boolean).join(', ');
    return `${view.label}: ${view.valueWithUnit}${extra ? ` (${extra})` : ''}`;
  });
}

module.exports = { mercadoRows, mercadoHtml, mercadoTextLines };
