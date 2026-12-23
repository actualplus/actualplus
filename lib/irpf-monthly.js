/* irpf-monthly.js — IRRF e INSS mensais, sem I/O.
 *
 * Módulo UMD puro (require no Node, `globalThis.IrpfMonthly` no navegador),
 * como lib/format-shared.js e lib/tooltip-blocks.js. `actual/irpf.js` usa as
 * mesmas funções no ajuste anual e no servidor; o cenário da Projeção as usa no
 * navegador para converter variação de bruto em variação de líquido.
 *
 * Tabelas em DADO (`TABLES`, `INSS`), por ano-calendário. Fontes:
 *  - Tabela progressiva mensal: Receita Federal (Lei 14.848/2024 até abr/2025; MP 1.206/2025 convertida na
 *    Lei 15.191/2025 a partir de mai/2025). Dedução por dependente: `DEPENDENT_MONTHLY`/`DEPENDENT_YEARLY`.
 *  - 2026: Lei 15.270/2025 — redução do imposto em `REDUCTION_2026`, mensal e anual: isenta até
 *    `exempt`; entre `exempt` e `ceiling`, o redutor é `a − b × rendimentos tributáveis`, limitado ao imposto.
 *  - INSS do empregado (Portarias Interministeriais MPS/MF de 2025 e 2026): alíquotas progressivas
 *    7,5% / 9% / 12% / 14% sobre faixas do teto de contribuição.
 * Tudo em centavos inteiros; arredondamento ao centavo (meio para cima) sobre o produto base × alíquota.
 */
(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).IrpfMonthly = api;
}(function () {
  'use strict';

  /** Faixa: [limite superior, alíquota em ‰, parcela a deduzir]; centavos. */
  const OLD_MONTHLY = [[225920, 0, 0], [282665, 75, 16944], [375105, 150, 38144], [466468, 225, 66277], [Infinity, 275, 89600]];
  const NEW_MONTHLY = [[242880, 0, 0], [282665, 75, 18216], [375105, 150, 39416], [466468, 225, 67549], [Infinity, 275, 90873]];
  /** Tabelas anuais oficiais; faixa [limite superior, alíquota em ‰, parcela a deduzir]; centavos. */
  const YEARLY_2025 = [[2846720, 0, 0], [3391980, 75, 213504], [4501260, 150, 467903], [5597616, 225, 805497], [Infinity, 275, 1085378]];
  const YEARLY_2026 = [[2914560, 0, 0], [3391980, 75, 218592], [4501260, 150, 472991], [5597616, 225, 810585], [Infinity, 275, 1090466]];

  const DEPENDENT_MONTHLY = 18959;
  const DEPENDENT_YEARLY = DEPENDENT_MONTHLY * 12;
  const EDUCATION_LIMIT = 356150;
  const PENSION_LIMIT_PERCENT = 12;

  /** Redução da Lei 15.270/2025: `exempt` até o qual o imposto é zerado, `ceiling` acima do qual não há redutor. */
  const REDUCTION_2026 = {
    monthly: { exempt: 500000, ceiling: 735000, a: 97862, b: 0.133145 },
    yearly: { exempt: 6000000, ceiling: 8820000, a: 842973, b: 0.095575 },
  };

  /** Regras do ajuste anual publicadas por ano: versão, desconto simplificado (substitui todas as
   * deduções legais; Lei 9.250/1995, art. 10) e as fontes conferidas. */
  const LAW_9250 = 'https://www.planalto.gov.br/ccivil_03/leis/l9250.htm';
  const RFB_TABLES = 'https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/tabelas/';
  /** @param {number} year @param {number} limit teto do desconto simplificado, em centavos */
  const yearRules = (year, limit) => ({
    version: `${year}.1`,
    simplified: { permille: 200, limit },
    sources: [`${RFB_TABLES}${year}`, LAW_9250].map(url =>
      ({ url, effective: `ano-calendário ${year}`, verifiedAt: '2026-12-14' })),
  });

  const TABLES = {
    2025: {
      ...yearRules(2025, 1675434),
      monthly: [{ since: '2025-01', brackets: OLD_MONTHLY }, { since: '2025-05', brackets: NEW_MONTHLY }],
      yearly: YEARLY_2025, reduction: null,
    },
    2026: {
      ...yearRules(2026, 1764000),
      monthly: [{ since: '2026-01', brackets: NEW_MONTHLY }], yearly: YEARLY_2026, reduction: REDUCTION_2026,
    },
  };

  /** INSS: [limite superior da faixa, alíquota em ‰]; o último limite é o teto de contribuição. */
  const INSS = {
    2025: [[151800, 75], [279388, 90], [419083, 120], [815741, 140]],
    2026: [[162100, 75], [290284, 90], [435427, 120], [847555, 140]],
  };

  const SUPPORTED = Object.keys(TABLES).map(Number);
  /** Ano da tabela usada e se é aproximação. @param {number} year */
  function tableYear(year) {
    const exact = SUPPORTED.includes(year);
    return { year: exact ? year : Math.min(Math.max(year, SUPPORTED[0]), SUPPORTED.at(-1) ?? year), approximate: !exact };
  }

  /** @param {number} cents @param {number} permille */
  const permille = (cents, permille) => Math.round(cents * permille / 1000);

  /** Faixa da base: [limite superior, alíquota em ‰, parcela a deduzir]. @param {number} base @param {number[][]} brackets */
  function bracketOf(base, brackets) {
    return brackets.find(([limit]) => base <= limit) ?? brackets.at(-1) ?? [0, 0, 0];
  }

  /** Imposto pela tabela progressiva. @param {number} base @param {number[][]} brackets */
  function bracketTax(base, brackets) {
    const [, rate, deduction] = bracketOf(base, brackets);
    return Math.max(0, permille(base, rate) - deduction);
  }

  /** Redutor da Lei 15.270/2025 (0 antes de 2026). @param {number} tax @param {number} income @param {{exempt: number, ceiling: number, a: number, b: number}|null} rule */
  function reductionFor(tax, income, rule) {
    if (!rule || income > rule.ceiling) return 0;
    if (income <= rule.exempt) return tax;
    return Math.min(tax, Math.max(0, Math.round(rule.a - rule.b * income)));
  }

  /** INSS do mês sobre o bruto (progressivo, com teto). @param {string} month AAAA-MM @param {number} gross */
  function monthlyInss(month, gross) {
    const rows = INSS[/** @type {2025|2026} */ (tableYear(Number(month.slice(0, 4))).year)];
    let previous = 0;
    let total = 0;
    for (const [limit, rate] of rows) {
      if (gross > previous) total += (Math.min(gross, limit) - previous) * rate / 1000;
      previous = limit;
    }
    return Math.round(total);
  }

  /**
   * IRRF do mês. `taxable`: rendimento tributável do mês (também é a base do redutor); a base do imposto é
   * `taxable − inss − pension − dependentes − other`.
   * @param {{month: string, taxable: number, inss?: number, pension?: number, dependents?: number, other?: number}} input
   */
  function monthlyIrrf({ month, taxable, inss = 0, pension = 0, dependents = 0, other = 0 }) {
    const table = TABLES[/** @type {2025|2026} */ (tableYear(Number(month.slice(0, 4))).year)];
    const brackets = [...table.monthly].reverse().find(t => month >= t.since)?.brackets ?? table.monthly[0].brackets;
    const base = Math.max(0, taxable - inss - pension - dependents * DEPENDENT_MONTHLY - other);
    const tax = bracketTax(base, brackets);
    const reducer = reductionFor(tax, taxable, table.reduction?.monthly ?? null);
    const [, rate, deduction] = bracketOf(base, brackets);
    return { base, tax, reducer, irrf: tax - reducer, rate, deduction };
  }

  /**
   * Função mensal reutilizável (cenários): INSS e IRRF do mês a partir do bruto tributável e das deduções.
   * @param {{month: string, gross: number, pension?: number, dependents?: number, other?: number}} input
   */
  function monthlyTax({ month, gross, pension = 0, dependents = 0, other = 0 }) {
    const inss = monthlyInss(month, gross);
    const { base, tax, reducer, irrf } = monthlyIrrf({ month, taxable: gross, inss, pension, dependents, other });
    return { inss, base, tax, reducer, irrf, net: gross - inss - pension - irrf };
  }

  /**
   * IRRF, INSS e líquido de um mês para uma base tributável, com a previdência proporcional à base
   * (a contribuição do holerite acompanha o salário) e a previdência fora da base só no líquido.
   * Usada pelo cenário da Projeção e pela simulação do IRPF no MCP.
   * @param {{month: string, taxable: number, original?: number, pension?: number, pensionOutside?: number,
   *   dependents?: number, healthDeducted?: number}} input
   */
  function monthlyFor({ month, taxable, original = 0, pension = 0, pensionOutside = 0, dependents = 0, healthDeducted = 0 }) {
    const factor = original > 0 ? taxable / original : 0;
    /** @param {number} value */
    const scale = value => original > 0 ? Math.round(value * factor) : value;
    // Só a previdência que o holerite abate reduz a base do IRRF; a de fora só sai do líquido.
    const insidePension = scale(Math.max(0, pension - pensionOutside));
    const result = monthlyTax({ month, gross: Math.max(0, taxable), pension: insidePension, dependents,
      // Saúde abatida no holerite: fixa, não acompanha o ganho nem a previdência proporcional.
      other: healthDeducted });
    return { ...result, net: result.net - scale(pensionOutside), pension: insidePension };
  }

  return {
    TABLES, INSS, DEPENDENT_MONTHLY, DEPENDENT_YEARLY, EDUCATION_LIMIT, PENSION_LIMIT_PERCENT,
    tableYear, permille, bracketOf, bracketTax, reductionFor, monthlyInss, monthlyIrrf, monthlyTax, monthlyFor,
  };
}));
