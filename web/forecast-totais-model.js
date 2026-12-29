// @ts-check
'use strict';

/* UMD — totais da grade da Projeção por mês e por base, e a base em que a página
   abre. Sem DOM e sem rede: o mesmo arquivo roda no navegador (web/forecast.js)
   e no servidor, sobre o payload de /api/forecast. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).ForecastTotaisModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const BASE_ORC = 'orc';
  const BASE_PROJ = 'proj';
  /** Buckets que somam em "Total de despesas" e em "Aportes líquidos". */
  const DAILY_KEYS = ['fixos', 'guilt', 'outros'];
  const FUTURE_KEYS = ['res', 'inv'];

  /** @typedef {Array<number|null>} Serie um valor por mês; `null` é lacuna */

  // A cobertura é a única evidência de que uma série orçada existe. Payload
  // antigo não pode inventar essa série a partir da contagem agregada.
  /** @param {any} data @returns {boolean[]} */
  function budgetCoverage(data) {
    const months = (data && data.months) || [];
    const coverage = data && data.budgetCoverage;
    if (!Array.isArray(coverage) || coverage.length !== months.length) {
      return months.map(() => false);
    }
    return coverage.map(value => value === true);
  }

  /** @param {any} data */
  function isEnvelope(data) {
    return !!(data && data.budgetMode === 'envelope');
  }

  /** A base Orçado é oferecida: Tracking com ao menos um mês orçado. @param {any} data */
  function temOrcado(data) {
    return !isEnvelope(data) && budgetCoverage(data).some(Boolean);
  }

  /** Orçado abre somente com cobertura completa; a parcial fica à escolha do
   * usuário. Julga o mês em curso e os 11 seguintes: o último mês da janela,
   * que costuma ainda não ter orçamento, aparece como lacuna sem trocar a base.
   * @param {any} data */
  function baseInicial(data) {
    const all = budgetCoverage(data);
    const coverage = all.slice(0, all.length - inicioTotais(data));
    return !isEnvelope(data) && coverage.length > 0 && coverage.every(Boolean)
      ? BASE_ORC : BASE_PROJ;
  }

  /** Quantos meses do começo ficam fora de totais, médias e comparações (o mês
   * em curso). Payload antigo (cache) não traz o campo e soma tudo.
   * @param {{inicioTotais?: number}|null|undefined} data @returns {number} */
  function inicioTotais(data) {
    return (data && data.inicioTotais) || 0;
  }

  // Série de uma categoria/grupo/bucket na base pedida. Payloads antigos (cache
  // do service worker de uma versão anterior) não trazem `valuesBgt` — cair para
  // `values` mantém a página funcionando em vez de zerar tudo silenciosamente.
  /** @param {any} c @param {boolean} orc */
  function catValues(c, orc) {
    if (orc && c.valuesBgt) return c.valuesBgt;
    return c.values;
  }

  // Receita da base pedida. Lacuna orçada continua null; zero é um valor coberto.
  /** @param {any} m @param {boolean} orc */
  function receitaBase(m, orc) {
    if (orc) return m.receitaOrcada == null ? null : m.receitaOrcada;
    return m.receita;
  }

  /** Soma de uma série só quando TODOS os pontos existem; lacuna nunca vira
   * zero. @param {Serie} values */
  function sumComplete(values) {
    return values.every(v => v != null)
      ? values.reduce((/** @type {number} */ s, v) => s + Number(v), 0)
      : null;
  }

  /** Soma `values` em `target`, preservando as lacunas do destino.
   * @param {Serie} target @param {Serie} values */
  function _add(target, values) {
    for (let i = 0; i < target.length; i++) {
      const current = target[i];
      if (current != null) target[i] = current + (values[i] ?? 0);
    }
  }

  /** Grupo, bucket, despesa e aportes a partir dos valores por categoria, sem os
   * ids desligados. @param {any} data @param {boolean} orc
   * @param {Set<string>} disabled @param {() => Serie} zeros */
  function _somaCategorias(data, orc, disabled, zeros) {
    const aporteIds = new Set(data.aporteCatIds || []);
    const soma = { despesa: zeros(), aportes: zeros(),
      bucketVals: /** @type {Record<string, Serie>} */ ({}),
      bucketOff: /** @type {Record<string, Serie>} */ ({}),
      grpVals: /** @type {Record<string, Serie>} */ ({}) };
    for (const b of data.buckets || []) {
      const bucket = zeros(), fora = zeros();
      for (const g of b.groups) {
        const grupo = zeros();
        for (const c of g.cats) {
          const values = catValues(c, orc);
          // O que saiu é somado à parte: sem esse número o tooltip do bucket só
          // teria um percentual inteiro, que a maioria das categorias não move.
          if (disabled.has(c.id)) { _add(fora, values); continue; }
          _add(grupo, values);
          // Aporte é transferência: entra na coluna de caixa, nunca na despesa.
          // Quem decide é a identidade da categoria (a mesma lista que o servidor
          // usa), não o balde: uma tarifa num grupo "Investimentos" é despesa.
          _add(aporteIds.has(c.id) ? soma.aportes : soma.despesa, values);
        }
        soma.grpVals[b.key + '::' + g.grp] = grupo;
        _add(bucket, grupo);
      }
      soma.bucketVals[b.key] = bucket;
      soma.bucketOff[b.key] = fora;
    }
    return soma;
  }

  // `kpis.saldoBase` (fechamento do mês anterior) ancora o acumulado no mesmo
  // número do cabeçalho e do gráfico. A grade recalcula por causa do toggle
  // what-if, então a correção tem que estar na âncora, não num ajuste no
  // servidor: qualquer conserto pós-hoc lá volta a divergir daqui.
  /** @param {any} data @param {{receita: Serie, despesa: Serie, aportes: Serie,
   *   coberto: (i: number) => boolean}} series */
  function _fecho(data, { receita, despesa, aportes, coberto }) {
    const saldo = /** @type {Serie} */ ([]);
    const naoAlocado = /** @type {Serie} */ ([]);
    const acumulado = /** @type {Serie} */ ([]);
    let run = (data.kpis || {}).saldoBase || 0;
    let broken = false;
    (data.months || []).forEach((/** @type {any} */ month, /** @type {number} */ i) => {
      if (!coberto(i)) {
        saldo.push(null); naoAlocado.push(null); acumulado.push(null); broken = true;
        return;
      }
      // Resultado (receita − despesa operacional) e Não alocado (resultado
      // menos aportes) são números diferentes; o Caixa desconta os dois e soma
      // a transferência com o sinal dela.
      const monthSaldo = Number(receita[i]) - Number(despesa[i]);
      const monthNaoAlocado = monthSaldo - Number(aportes[i]);
      saldo.push(monthSaldo);
      naoAlocado.push(monthNaoAlocado);
      if (broken) { acumulado.push(null); return; }
      run += monthNaoAlocado + (month.transferencias || 0);
      acumulado.push(run);
    });
    return { saldo, naoAlocado, acumulado };
  }

  /** Séries mensais de todas as linhas calculadas da grade numa base.
   * @param {any} data payload de /api/forecast @param {boolean} orc
   * @param {Set<string>} disabled categorias fora da projeção */
  function gradeTotals(data, orc, disabled) {
    const months = data.months || [];
    const coverage = budgetCoverage(data);
    const coberto = (/** @type {number} */ i) => !orc || coverage[i];
    const zeros = () => /** @type {Serie} */ (
      months.map((/** @type {any} */ _, /** @type {number} */ i) => (coberto(i) ? 0 : null)));
    const receita = /** @type {Serie} */ (months.map((/** @type {any} */ m) => receitaBase(m, orc)));
    const soma = _somaCategorias(data, orc, disabled, zeros);
    const { despesa, aportes } = soma;
    const despesaTotal = despesa.map((value, i) => {
      const aporte = aportes[i];
      return value == null || aporte == null ? null : value + aporte;
    });
    const somaBuckets = (/** @type {string[]} */ keys) => despesa.map((value, i) => (value == null
      ? null : keys.reduce((sum, key) => sum + ((soma.bucketVals[key] || [])[i] || 0), 0)));
    return {
      ...soma, receita, despesaTotal,
      ..._fecho(data, { receita, despesa, aportes, coberto }),
      despesasFamiliares: somaBuckets(DAILY_KEYS),
      aportesFuturos: somaBuckets(FUTURE_KEYS),
      /** Envelope: despesa projetada menos a capacidade já financiada. */
      gapCobertura: months.map((/** @type {any} */ m, /** @type {number} */ i) => (
        m.fundedExpenses == null ? null : Number(despesaTotal[i]) - m.fundedExpenses)),
    };
  }

  /** Os números do servidor, intocados.
   * @param {any} data @param {ReturnType<typeof gradeTotals>} grade */
  function _publicados(data, grade) {
    const k = data.kpis;
    return {
      months: data.months || [],
      cumulative: data.cumulative || [],
      saldoFimAno: k.saldoFimAno,
      saldo12m: k.saldo12m,
      result12m: Number.isFinite(k.result12m)
        ? k.result12m : sumComplete(grade.saldo.slice(inicioTotais(data))),
      despesaTotal: k.despesaTotal,
      receitaTotal: k.receitaTotal,
    };
  }

  /** @param {any} data @param {{orc: boolean, disabled: Set<string>,
   *   grade: ReturnType<typeof gradeTotals>}} estado */
  function _recalculados(data, { orc, disabled, grade }) {
    const coverage = budgetCoverage(data);
    // Linha de referência da grade: a MESMA aritmética na base oposta, sob o
    // mesmo cenário — comparar um cenário contra a projeção cheia é comparar
    // duas coisas diferentes sob o mesmo rótulo.
    const referencia = gradeTotals(data, !orc, disabled).naoAlocado;
    const months = data.months.map((/** @type {any} */ m, /** @type {number} */ i) => ({
      ym: m.ym, label: m.label,
      receita: grade.receita[i], despesa: grade.despesa[i], aportes: grade.aportes[i],
      saldo: grade.saldo[i], transferencias: m.transferencias || 0, acumulado: grade.acumulado[i],
      // Mês sem nenhuma linha de orçamento não tem referência orçada: `null`
      // vira "—" na grade, e não pode virar "orçou zero".
      saldoOrcado: (!orc && !coverage[i]) ? null : referencia[i],
    }));
    // Mesma regra do servidor: dezembro do ano do primeiro mês somado; sem
    // dezembro na janela (shapes legadas), cai no fim da série.
    const inicio = inicioTotais(data);
    const primeiro = months[inicio] || months[0];
    const alvoDez = Math.floor(primeiro.ym / 100) * 100 + 12;
    const decIdx = months.findLastIndex((/** @type {any} */ m) => m.ym === alvoDez);
    const ultimo = grade.acumulado[grade.acumulado.length - 1];
    return {
      budgetIncomplete: orc && coverage.some(covered => !covered),
      months,
      cumulative: grade.acumulado,
      saldoFimAno: decIdx >= 0 ? grade.acumulado[decIdx] : ultimo,
      saldo12m: ultimo,
      result12m: sumComplete(grade.saldo.slice(inicio)),
      despesaTotal: sumComplete(grade.despesa.slice(inicio)),
      receitaTotal: sumComplete(grade.receita.slice(inicio)),
    };
  }

  /** Totais que a página mostra numa base. Só "Projetado sem categoria desligada
   * e sem cenário" devolve os números do servidor; trocar a base é sempre
   * recálculo, por definição.
   * @param {any} data @param {boolean} orc @param {Set<string>} disabled */
  function totais(data, orc, disabled) {
    const months = data.months || [];
    const grade = gradeTotals(data, orc, disabled);
    const comum = { grade, orc, envelope: isEnvelope(data), inicioTotais: inicioTotais(data),
      ativo: false, recalculado: false };
    if (!orc && !data.scenarioOps && (!disabled.size || !months.length)) {
      return { ...comum, ..._publicados(data, grade) };
    }
    if (!months.length) {
      return { ...comum, months, cumulative: [],
        saldoFimAno: 0, saldo12m: 0, result12m: 0, despesaTotal: 0, receitaTotal: 0 };
    }
    return { ...comum, recalculado: true, ativo: disabled.size > 0 || !!data.scenarioOps,
      ..._recalculados(data, { orc, disabled, grade }) };
  }

  /** Totais das duas bases e a base em que a página abre. Para um cenário, passe
   * o payload devolvido por `CenarioModel.apply`.
   * @param {any} data payload de /api/forecast
   * @param {Iterable<string>} [off] categorias fora da projeção
   * @returns {{baseInicial: string, orcadoDisponivel: boolean,
   *   proj: ReturnType<typeof totais>, orc: ReturnType<typeof totais>}} sem
   *   `orcadoDisponivel` a página não oferece a base Orçado, e `orc` não é leitura */
  function porBase(data, off = []) {
    const disabled = new Set(off);
    return {
      baseInicial: baseInicial(data),
      orcadoDisponivel: temOrcado(data),
      proj: totais(data, false, disabled),
      orc: totais(data, true, disabled),
    };
  }

  return { BASE_ORC, BASE_PROJ, DAILY_KEYS, FUTURE_KEYS, budgetCoverage, isEnvelope, temOrcado,
    baseInicial, catValues, porBase, inicioTotais };
}));
