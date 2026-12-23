'use strict';
// @ts-check
//
// Backtest do forecast: reprojeta o passado e compara com o que aconteceu.
//
// O forecast é uma pilha de seis estimadores (agenda, cadência ligada, mediana,
// sazonal, run rate, orçado-preenche-vazio), cada um adicionado em resposta a um
// erro observado. Sem medir, não há como saber qual deles paga o próprio custo —
// e a decisão de podar vira chute. Este módulo produz esse número.
//
// Não precisa esperar meses: `_compute` aceita `endMonth`, então dá para
// projetar "como se fosse" o fim de um mês passado e comparar com o realizado
// daquele mês seguinte, que já está na base.

const { withDb, SAFE_TXN, _budgetTxnSql, _transferExclusionSql } = require('./db.js');
const { fetchBudgetForecastData } = require('./forecast.js');

/** Mês YYYYMM → string 'YYYY-MM' que `endMonth` consome. */
function _moStr(/** @type {number} */ ym) {
  return `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;
}

/** Mês anterior a YYYYMM. */
function _moAntes(/** @type {number} */ ym) {
  const m = ym % 100;
  return m === 1 ? (Math.floor(ym / 100) - 1) * 100 + 12 : ym - 1;
}

/**
 * Realizado por categoria num mês, no mesmo perímetro de `histActual` do
 * forecast — se as duas metades não usarem o mesmo filtro, o erro medido é
 * artefato de query, não do estimador.
 * @param {object} db
 * @param {number} ym
 * @returns {Record<string, number>}
 */
function _realizadoDoMes(db, ym) {
  const rows = db.prepare(`
    SELECT COALESCE(cm.transferId, t.category) AS cat_id, SUM(t.amount) AS total
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN category_mapping cm ON cm.id = t.category
    WHERE ${_budgetTxnSql(db)}
      AND a.tombstone = 0 AND a.offbudget = 0
      AND (t.starting_balance_flag IS NULL OR t.starting_balance_flag = 0)
      AND (t.date / 100) = ?
    GROUP BY cat_id
  `).all(ym);
  const out = /** @type {Record<string, number>} */ ({});
  for (const r of rows) out[r.cat_id] = r.total;
  return out;
}

/** Meses (YYYYMM) com transação, do mais antigo ao mais recente. */
function _mesesComDados(db) {
  const xfer = _transferExclusionSql('g');
  return db.prepare(`
    SELECT DISTINCT (t.date / 100) AS ym
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    LEFT JOIN categories c ON c.id = t.category
    LEFT JOIN category_groups g ON g.id = c.cat_group
    WHERE ${SAFE_TXN} AND a.tombstone = 0 AND a.offbudget = 0
      AND (g.id IS NULL OR ${xfer})
    ORDER BY ym
  `).all().map(r => r.ym);
}

/**
 * Erro percentual absoluto com piso: categoria de valor pequeno gera percentual
 * explosivo (R$ 5 projetado contra R$ 1 realizado = 400%) que domina qualquer
 * mediana e não diz nada sobre a qualidade do estimador. Abaixo do piso, o caso
 * entra como acerto ou erro em reais, nunca em percentual.
 */
const PISO_RELEVANCIA = 5000; // R$ 50,00

/** Meses de histórico mínimos atrás de um alvo para o backtest valer alguma coisa. */
const MIN_HIST = 3;

/**
 * @param {object} [opts]
 * @param {number} [opts.meses]  quantos meses fechados avaliar (default 6)
 * @param {Date} [opts.now]  "hoje" — testes injetam para fixar o mês corrente
 * @param {'tracking'|'envelope'} [opts.budgetMode]  modo a auditar; Envelope
 *   mede forecast contra realizado e nunca pontua alocação como estimador
 * @param {object} [opts.config]  overrides do estimador repassados a _compute
 *   (`minJanelaRegular`, `minDensidadeRegular`, `semSazonalidade`) — é o que
 *   permite pontuar uma configuração alternativa antes de adotá-la
 * @param {object} [db]
 * @returns {object}
 */
function backtestForecast(opts = {}, db) {
  const compute = (_db) => {
    const nAval = typeof opts.meses === 'number' && opts.meses > 0 ? opts.meses : 6;
    const agora = opts.now instanceof Date ? opts.now : new Date();
    const mesCorrente = agora.getFullYear() * 100 + (agora.getMonth() + 1);
    // Mês corrente (e qualquer coisa depois dele) está incompleto — usar como
    // alvo faria todo estimador parecer que superestima.
    const fechados = _mesesComDados(_db).filter(ym => ym < mesCorrente);
    // Nenhum estimador diz algo com menos de MIN_HIST meses atrás dele.
    const elegiveis = fechados.filter((_, i) => i >= MIN_HIST);
    if (elegiveis.length === 0) {
      return {
        ok: false,
        motivo: `histórico insuficiente: ${fechados.length} meses fechados, mínimo ${MIN_HIST + 1}`,
        meses: [], ramos: [],
      };
    }
    const alvos = elegiveis.slice(-nAval);

    const porRamo = /** @type {Record<string, number[]>} */ ({});
    const meses = [];
    let modo = opts.budgetMode || null;

    for (const alvo of alvos) {
      const asOf = _moAntes(alvo);
      // Janela de histórico limitada ao que a base realmente cobre antes do
      // alvo. Pedir 12 meses num base de 10 injetaria meses vazios como se
      // fossem meses de gasto zero — o mesmo viés que o forecast vivo tinha.
      const disponiveis = fechados.filter(ym => ym < alvo).length;
      const nMonths = Math.min(12, disponiveis);
      let data;
      try {
        data = fetchBudgetForecastData(
          { ...opts.config, budgetMode: opts.budgetMode || opts.config?.budgetMode,
            endMonth: _moStr(asOf), nMonths, horizonMonths: 1 }, _db);
      } catch { continue; }
      if (!data.fcMonths.includes(alvo)) continue;
      modo = modo || data.budgetMode || 'tracking';

      const real = _realizadoDoMes(_db, alvo);
      const cats = (data.expCats || []).concat(data.investSavCats || []);
      let projTot = 0, realTot = 0;
      const linhas = [];

      for (const c of cats) {
        const cd = data.catData[c.id];
        if (!cd) continue;
        const proj = cd.fc[alvo] || 0;
        const realizado = -(real[c.id] || 0); // despesa positiva, como no forecast
        const fonte = (cd.fcFonte || {})[alvo] || 'desconhecida';
        projTot += proj;
        realTot += realizado;
        if (Math.max(Math.abs(proj), Math.abs(realizado)) < PISO_RELEVANCIA) continue;
      const erro = Math.abs(proj - realizado) / Math.max(Math.abs(realizado), PISO_RELEVANCIA);
        // Envelope has no category-plan estimator. This guard makes that
        // contract explicit if a legacy fixture ever leaks an `orcado` label.
        if (!(modo === 'envelope' && fonte === 'orcado')) {
          (porRamo[fonte] = porRamo[fonte] || []).push(erro);
        }
        linhas.push({ cat: c.cat, fonte, proj, realizado, erro });
      }

      linhas.sort((a, b) => Math.abs(b.proj - b.realizado) - Math.abs(a.proj - a.realizado));
      meses.push({
        alvo,
        histMeses: nMonths,
        projetado: projTot,
        realizado: realTot,
        erroTotal: realTot !== 0 ? (projTot - realTot) / Math.abs(realTot) : null,
        budgetMode: modo,
        fundingAvailable: data.fundingAvailable?.[alvo] === true,
        fundingGap: data.fundingGap?.[alvo] ?? null,
        piores: linhas.slice(0, 5),
      });
    }

    const ramos = Object.entries(porRamo)
      .map(([fonte, erros]) => ({
        fonte, n: erros.length,
        erroMediano: _mediana(erros),
        erroMedio: erros.reduce((s, v) => s + v, 0) / erros.length,
      }))
      .sort((a, b) => a.erroMediano - b.erroMediano);

    const errosTotais = meses.map(m => m.erroTotal).filter(v => v != null);
    return {
      ok: meses.length > 0,
      budgetMode: modo || opts.budgetMode || 'tracking',
      meses,
      ramos,
      // Viés: mediana do erro COM sinal do total. Positivo = superestima
      // despesa. Um forecast pode ter erro absoluto baixo e viés alto (erra
      // sempre para o mesmo lado), que é o defeito mais perigoso dos dois.
      viesMediano: errosTotais.length ? _mediana(errosTotais) : null,
      erroTotalMediano: errosTotais.length ? _mediana(errosTotais.map(Math.abs)) : null,
    };
  };
  return db ? compute(db) : withDb(compute);
}

/** @param {number[]} arr */
function _mediana(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Categoria cujo ano projetado passa de `fator`× o ano realizado. */
const INFLACAO_FATOR = 2;
const INFLACAO_PISO = 50000; // R$ 500/ano — abaixo disso o múltiplo é ruído

/**
 * Categorias que o estimador infla no ANO. Existe porque o erro mensal do total
 * — a métrica principal — não vê esse defeito: uma categoria pequena inflada 4×
 * quase não move o total do mês, e é exatamente a queixa que originou metade
 * deste trabalho ("não gasto isso todo mês"). Otimizar só a métrica principal
 * reintroduz o defeito enquanto o número melhora.
 * @param {object} data  retorno de fetchBudgetForecastData
 * @returns {{n: number, piores: Array<{cat: string, real: number, proj: number, fator: number}>}}
 */
function inflacaoAnual(data) {
  const piores = [];
  for (const c of (data.expCats || [])) {
    const cd = data.catData[c.id];
    if (!cd) continue;
    const real = cd.histVals.reduce((s, v) => s + v, 0);
    if (real < INFLACAO_PISO) continue;
    const proj = data.fcMonths.reduce((s, mo) => s + (cd.fc[mo] || 0), 0);
    if (proj > real * INFLACAO_FATOR) {
      piores.push({ cat: c.cat, real, proj, fator: proj / real });
    }
  }
  piores.sort((a, b) => b.fator - a.fator);
  return { n: piores.length, piores };
}

/**
 * Pontua configurações alternativas do estimador lado a lado. É o que torna a
 * poda uma medição em vez de uma troca de opinião: rodar antes de mexer, e só
 * mexer se o número melhorar.
 * @param {Array<{nome: string, config?: object}>} variantes
 * @param {object} [opts]
 * @param {object} [db]
 * @returns {Array<{nome: string, ok: boolean, erroTotalMediano: number|null,
 *   viesMediano: number|null, inflacao: {n: number|null, piores: object[]}, ramos: object[]}>}
 */
function compararVariantes(variantes, opts = {}, db) {
  const run = (_db) => (variantes || []).map((v) => {
    const cfg = v.config || {};
    const r = backtestForecast({ ...opts, config: cfg }, _db);
    // Segunda métrica, do forecast vivo: uma configuração pode melhorar o erro
    // mensal e piorar a inflação anual de categoria. As duas juntas, sempre.
    let inflacao = { n: null, piores: [] };
    try {
      inflacao = inflacaoAnual(
        fetchBudgetForecastData({ ...cfg, budgetMode: opts.budgetMode || cfg.budgetMode,
          horizonMonths: 12, nMonths: 12 }, _db));
    } catch { /* base sem histórico suficiente — métrica fica nula */ }
    return {
      nome: v.nome,
      ok: r.ok,
      budgetMode: r.budgetMode,
      erroTotalMediano: r.ok ? r.erroTotalMediano : null,
      viesMediano: r.ok ? r.viesMediano : null,
      inflacao,
      ramos: r.ramos || [],
    };
  });
  return db ? run(db) : withDb(run);
}

module.exports = { backtestForecast, compararVariantes, inflacaoAnual, _moAntes, _moStr, _mediana, PISO_RELEVANCIA, MIN_HIST };
