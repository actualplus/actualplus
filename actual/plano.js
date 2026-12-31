'use strict';
// @ts-check
// Regras puras e canônicas do Plano Consciente. Sem acesso a SQLite ou config:
// insights.js e big4.js alimentam estes helpers com os mesmos dados de domínio.

const { matchLoanPayments } = require('./consignado-lancado.js');
const { pensionAccountOf } = require('./holerite-contrapartida.js');
const { accountInstallments, installmentCharges } = require('./contratos-divida.js');

/**
 * @param {{budgeted?:number, received?:number, scheduled?:number, partial?:boolean, incomeExpectation?:IncomeExpectation|null}} input
 * @returns {{amount:number, kind:'received'|'projected', partial:boolean, available:boolean}}
 */
function resolveIncomeBasis({ budgeted = 0, received = 0, scheduled = 0, partial = false, incomeExpectation = null } = {}) {
  if (incomeExpectation) {
    return {
      amount: Math.max(0, incomeExpectation.expected),
      // `kind` is the historical UI alias; the richer source/confidence live
      // on IncomeExpectation and the report's `income.source`.
      kind: incomeExpectation.partial ? 'projected' : 'received',
      partial: Boolean(incomeExpectation.partial),
      available: incomeExpectation.expected > 0,
    };
  }
  const amount = partial
    ? Math.max(0, budgeted, received + scheduled)
    : Math.max(0, received);
  return {
    amount,
    kind: partial ? 'projected' : 'received',
    partial,
    available: amount > 0,
  };
}

/**
 * A receita de um mês em andamento só sustenta os percentuais dos pilares
 * quando é previsão de verdade: orçado de receita (`tracking-budget`), recebido
 * + agendado, orçado ATINGIDO ou holerite regular creditado. O orçado atingido
 * fica com `source = received-only` em `budget-semantics.js` porque `plan >
 * actual` é estrito; aqui a meta cumprida conta (zerá-la jogaria o mês parcial
 * para "indisponível" sem mediana nem folha). O recebido mínimo de um dia 6 sem
 * agenda continua não sendo base — era o "dividir pelas entradas mínimas"
 * recusado na decisão de 06/09.
 * @param {{source?:string, partial?:boolean, budgeted?:number, received?:number,
 *   payroll?:{state?:string}}} income
 * @returns {boolean}
 */
function isKnownIncomeBasis(income = {}) {
  const budgetedReached = Boolean(income.partial)
    && (income.budgeted ?? 0) > 0 && (income.received ?? 0) >= income.budgeted;
  return income.source === 'tracking-budget'
    || income.source === 'received-plus-schedules'
    || budgetedReached
    || income.payroll?.state === 'regular';
}

/** @param {string|{id?:string, tipo?:string, name?:string, rotulo?:string}} ref */
function _classificationRef(ref) {
  if (typeof ref === 'string') return { id: '', tipo: '', name: ref.trim() };
  if (!ref || typeof ref !== 'object') return { id: '', tipo: '', name: '' };
  const id = typeof ref.id === 'string' ? ref.id.trim() : '';
  const name = String(ref.name ?? ref.rotulo ?? '').trim();
  const tipo = id && (ref.tipo === 'grupo' || ref.tipo === 'categoria') ? ref.tipo : '';
  return { id, tipo, name };
}

/**
 * Uma linha casa com a referência pelo ID quando a referência tem ID, e pelo
 * NOME só quando ela é texto. É o que separa dois homônimos: "Seguro" em dois
 * grupos casa uma única linha quando a configuração veio do seletor (ID).
 *
 * @param {{id:string, grpId?:string, grp:string, cat:string}} row
 * @param {{id:string, tipo:string, name:string}} ref
 */
function _refMatchesRow(row, ref) {
  if (ref.id) {
    if (ref.tipo === 'grupo') return row.grpId === ref.id;
    if (ref.tipo === 'categoria') return row.id === ref.id;
    return row.id === ref.id || row.grpId === ref.id;
  }
  return Boolean(ref.name) && (row.grp === ref.name || row.cat === ref.name);
}

/**
 * @param {Array<{id:string, grpId?:string, grp:string, cat:string}>} sourceRows
 * @param {Array<string|{id?:string, tipo?:string, name?:string, rotulo?:string}>} fixedNames
 * @param {Array<string|{id?:string, tipo?:string, name?:string, rotulo?:string}>} guiltFreeNames
 */
function resolveClassification(sourceRows, fixedNames = [], guiltFreeNames = []) {
  const refsOf = refs => (Array.isArray(refs) ? refs : []).map(_classificationRef)
    .filter(ref => ref.id || ref.name);
  const fixedRefs = refsOf(fixedNames);
  const guiltFreeRefs = refsOf(guiltFreeNames);
  const matchedFixed = new Set();
  const matchedGuiltFree = new Set();
  const overlaps = [];

  const rows = sourceRows.map(row => {
    const fixedMatches = fixedRefs.filter(ref => _refMatchesRow(row, ref));
    const guiltFreeMatches = guiltFreeRefs.filter(ref => _refMatchesRow(row, ref));
    fixedMatches.forEach(ref => matchedFixed.add(ref));
    guiltFreeMatches.forEach(ref => matchedGuiltFree.add(ref));
    if (fixedMatches.length > 0 && guiltFreeMatches.length > 0) {
      overlaps.push({ id: row.id, grp: row.grp, cat: row.cat });
    }
    const bucket = fixedMatches.length > 0
      ? 'fixed'
      : guiltFreeMatches.length > 0 ? 'guiltFree' : 'other';
    return { ...row, bucket };
  });

  /** @param {{id:string, tipo:string, name:string}[]} refs @param {Set<any>} matched */
  const naoCasadas = (refs, matched) => [...new Set(
    refs.filter(ref => !matched.has(ref)).map(ref => ref.name).filter(Boolean),
  )];

  const enabled = { fixed: fixedRefs.length > 0, guiltFree: guiltFreeRefs.length > 0 };
  return {
    rows,
    overlaps,
    unmatched: {
      fixed: naoCasadas(fixedRefs, matchedFixed),
      guiltFree: naoCasadas(guiltFreeRefs, matchedGuiltFree),
    },
    enabled,
    configured: {
      fixed: enabled.fixed && matchedFixed.size > 0,
      guiltFree: enabled.guiltFree && matchedGuiltFree.size > 0,
    },
  };
}

/**
 * As DUAS faixas de "atenção" do projeto, nomeadas e num lugar só.
 *
 * Elas existiam como literais soltos em arquivos diferentes — `ratio >= alvo *
 * 0.8` aqui, `target + 10` em `web/relatorios.js` e `lib/state.js` — e o `hint`
 * de `plano.fixedRatioMax` documentava só a segunda, descrevendo errado o
 * comportamento do pilar que aquele campo configura.
 *
 * **Unificá-las numa só seria erro de categoria**, e foi a conclusão de tentar:
 * elas respondem perguntas opostas. O PILAR pergunta "estou dentro do teto?", e
 * o amarelo dele avisa ANTES de estourar — some quando o teto é rompido, porque
 * aí o veredito Ramit já é ❌. A série de RIGIDEZ pergunta "quão rígido é meu
 * custo?", e o amarelo dela começa DEPOIS do teto, graduando o estouro. Trocar
 * uma pela outra apagaria o aviso preventivo do pilar ou pintaria de verde um
 * mês que estourou.
 *
 * O que estava errado, e agora não está: serem anônimas e morarem longe uma da
 * outra, de forma que ninguém percebesse que são duas.
 */
/** Pilar: fração do alvo a partir da qual se avisa que o teto está perto. */
const WARN_APPROACH_RATIO = 0.8;
/** Série de rigidez: pontos percentuais de estouro tolerados antes do vermelho. */
const WARN_MARGIN_PP = 10;

/**
 * Resolve alvo e veredito de um pilar A PARTIR DA MESMA RAZÃO.
 *
 * Existe porque o alvo em reais era recalculado em três lugares, de três jeitos:
 *
 *   `web/plano-model.js`      income × (percentual JÁ ARREDONDADO) / 100
 *   `email/monthly-spending.js`  income × razão exata
 *   `actual/plano.js`         nenhum — só devolvia o percentual arredondado
 *
 * Com `fixedRatioMax = 0.675` e receita de R$ 2.000, o teto exato é
 * R$ 1.350,00 e o arredondado é R$ 1.360,00: a página anunciava "+R$ 5,00 de
 * margem" sobre um pilar que `evaluatePillar` já tinha reprovado. O percentual
 * continua existindo, mas só como RÓTULO — quem faz conta usa `targetAmount`.
 *
 * `targetKind` diz em que unidade a meta foi DEFINIDA, e é ele que a tela usa
 * para decidir o que imprimir na linha principal. Antes o discriminador era
 * `targetAmount != null`, que funcionava só porque o pilar proporcional não
 * levava valor em reais — exatamente o defeito que esta função corrige.
 *
 * @param {{income:number, targetRatio?:number, targetAmount?:number|null}} input
 * @returns {{targetRatio:number, targetAmount:number|null, targetPct:number, targetKind:'amount'|'ratio'}}
 */
function resolvePillarTarget({ income, targetRatio = 0, targetAmount = null }) {
  const absolute = targetAmount != null;
  const ratio = absolute ? (income > 0 ? targetAmount / income : 0) : targetRatio;
  return {
    targetRatio: ratio,
    targetKind: absolute ? 'amount' : 'ratio',
    // Alvo proporcional sem receita não tem valor em reais — `null`, e não 0,
    // que o consumidor imprimiria como "R$ 0,00 de teto".
    targetAmount: absolute ? targetAmount : (income > 0 ? Math.round(income * ratio) : null),
    targetPct: Math.round(ratio * 100),
  };
}

/**
 * Avalia um pilar contra a sua meta. A meta entra de duas formas, e a escolha é
 * do domínio, não de conveniência:
 *
 *   `targetRatio`   teto/piso PROPORCIONAL à receita — Fixos e Gasto livre, que
 *                   por natureza acompanham quanto se ganha.
 *   `targetAmount`  compromisso ABSOLUTO em centavos — Investimentos e Reserva
 *                   quando o aporte agendado do mês vence o piso (`aporteTargets`;
 *                   piso vencendo, o alvo entra como `targetRatio`). O `targetRatio` passa
 *                   a ser derivado (`targetAmount / income`), então a comparação
 *                   equivale a `amount >= targetAmount` sem perder o `%` que o
 *                   resto do app exibe. Derivar a razão em vez de comparar
 *                   valores mantém intacto o caminho dos outros dois pilares.
 *
 * `targetAmount = 0` é o mês sem agendamento de aporte: em modo `floor` qualquer
 * valor não-negativo cumpre — não havia compromisso a medir. Um mês de resgate
 * líquido (amount < 0) continua falhando, que é o que se quer dizer.
 *
 * @param {{amount:number, income:number, targetRatio?:number, targetAmount?:number|null, mode:'cap'|'floor', configured?:boolean, unavailableReason?:string, partial?:boolean}} input
 */
function evaluatePillar({
  amount,
  income,
  targetRatio = 0,
  targetAmount = null,
  mode,
  configured = true,
  unavailableReason = 'not_configured',
  partial = false,
}) {
  const resolved = resolvePillarTarget({ income, targetRatio, targetAmount });
  const effectiveRatio = resolved.targetRatio;
  const target = resolved.targetPct;
  if (!configured || income <= 0) {
    return {
      amount,
      pct: null,
      target,
      targetAmount: resolved.targetAmount,
      targetKind: resolved.targetKind,
      ok: null,
      state: 'unavailable',
      reason: configured ? 'no_income' : unavailableReason,
      partial,
    };
  }

  const ratio = amount / income;
  const pct = Math.round(ratio * 100);
  const ok = mode === 'floor' ? ratio >= effectiveRatio : ratio <= effectiveRatio;
  let state;
  if (amount === 0 && mode === 'cap') {
    state = 'zero';
  } else if (mode === 'floor') {
    state = ok ? 'ok' : ratio >= effectiveRatio * WARN_APPROACH_RATIO ? 'warn' : 'fail';
  } else {
    state = !ok ? 'fail' : ratio >= effectiveRatio * WARN_APPROACH_RATIO ? 'warn' : 'ok';
  }
  return {
    amount,
    pct,
    target,
    // O alvo em REAIS viaja sempre, inclusive no pilar proporcional — é ele que
    // a tela e o e-mail imprimem, e cada um o reconstruía do seu jeito.
    targetAmount: resolved.targetAmount,
    targetKind: resolved.targetKind,
    ok,
    state,
    reason: null,
    partial,
  };
}

/**
 * Classifica uma linha da conta de aporte pela mesma regra do `buildAccountFlow`: transferência
 * confirmada com contraparte on-budget em BRL é aporte/resgate; sem par é outro movimento; com
 * contraparte fora do orçamento/USD é reclassificação. @param {any} row
 * @returns {'contribution'|'withdrawal'|'other'|'reclassified'} */
function aporteDirection(row) {
  const amount = row.amount || 0;
  const confirmedTransfer = row.transferredId != null && row.transferredId !== '';
  const onBudgetCounterparty = row.counterpartyOffbudget === 0
    || row.counterpartyOffbudget === false;
  const brlCounterparty = row.counterpartyBrl === undefined
    || row.counterpartyBrl === 1
    || row.counterpartyBrl === true;
  if (!confirmedTransfer) return 'other';
  if (onBudgetCounterparty && brlCounterparty) return amount > 0 ? 'contribution' : amount < 0 ? 'withdrawal' : 'other';
  return 'reclassified';
}

/** Valores dos aportes confirmados (entradas) de uma lista de linhas da conta de aporte.
 * @param {any[]} rows @returns {number[]} */
function aporteContributions(rows) {
  return (rows || []).filter(row => aporteDirection(row) === 'contribution').map(row => row.amount);
}

/**
 * @param {Array<{amount:number, transferredId?:string|null, counterpartyOffbudget?:number|boolean|null, counterpartyBrl?:number|boolean|null}>} rows
 * @param {{available?:boolean, reason?:string|null}} availability
 */
function buildAccountFlow(rows, { available = true, reason = null } = {}) {
  let contributed = 0;
  let withdrawn = 0;
  let otherFlow = 0;
  let reclassified = 0;

  if (available) {
    for (const row of rows || []) {
      const amount = row.amount || 0;
      const direction = aporteDirection(row);
      if (direction === 'other') otherFlow += amount;
      else if (direction === 'contribution') contributed += amount;
      else if (direction === 'withdrawal') withdrawn += -amount;
      else if (direction === 'reclassified') reclassified += amount;
    }
  }

  return {
    available,
    reason: available ? null : reason,
    contributed,
    withdrawn,
    netContribution: contributed - withdrawn,
    otherFlow,
    reclassified,
  };
}

// ─── Folha de pagamento ────────────────────────────────────────────────────────
// A renda-base e os pilares passam a ler o holerite: o que cai na conta esconde o que a folha
// desconta antes do crédito (consignado, contribuições, previdência do participante) e infla os
// meses com renda extraordinária. Tudo puro: o chamador entrega os holerites (e o que sabe do
// orçamento); o resultado alimenta o relatório mensal, e dele a página, o Dashboard e os e-mails.

/** Folhas regulares; as demais (férias, 13º, PLR, outro, rescisão) são renda extraordinária. */
const REGULAR_PAYSLIP_TYPES = ['mensal', 'adiantamento'];
/** Descontos da folha que reduzem o orçamento de Fixos. `compensacao` não entra. */
const PAYROLL_FIXED_NATURES = ['consignado', 'contribuicao', 'saude', 'outro'];

/**
 * Encargos identificados da prestação de consignado no mês pelo extrato do
 * contrato, que separa juros/correção/seguro da amortização.
 * Prefere a prestação vencendo no mês; aceita a paga no mês como fallback.
 * @param {import('./contratos-divida.js').DebtContractsDocument|null|undefined} contractsDoc
 * @param {string} accountId
 * @param {string} month AAAA-MM
 * @returns {{charges: number, interest: number}|null} encargos em centavos, ou null sem decomposição observada
 */
function loanChargesFor(contractsDoc, accountId, month) {
  const record = contractsDoc?.contas?.[accountId];
  if (!record) return null;
  const rows = accountInstallments(record).map(item => item.installment)
    .filter(p => String(p.vencimento || '').slice(0, 7) === month
      || String(p.pagamento || '').slice(0, 7) === month)
    .sort((a, b) => String(b.vencimento).localeCompare(String(a.vencimento)));
  const due = rows.find(p => String(p.vencimento || '').slice(0, 7) === month);
  const row = due ?? rows[0];
  if (!row) return null;
  const charges = installmentCharges(row);
  return charges === null || row.juros === null ? null : { charges, interest: row.juros ?? 0 };
}
/**
 * Classifica a prestação do consignado de uma conta: extrato do contrato; sem ele, os juros da
 * correção automática; sem nenhum dos dois, composição desconhecida (nem despesa nem amortização).
 * O total da prestação é sempre a soma das três partes.
 * @param {number} service prestação em centavos @param {number|null} identified encargos conhecidos
 */
function _loanComposition(service, identified) {
  if (identified == null) return { charges: 0, principal: 0, unknown: service };
  const charges = Math.min(service, Math.max(0, identified));
  return { charges, principal: service - charges, unknown: 0 };
}
/** Divisão padrão da renda extraordinária que sobra depois do abatimento. */
const EXTRAORDINARY_SPLIT_DEFAULT = Object.freeze({ reserve: 0.5, investment: 0.3, guiltFree: 0.2 });

/** Mês (AAAA-MM) em que o holerite é creditado: o da disponibilidade; sem ela, a competência
 * (a mesma convenção de `holerite-previsao.js`).
 * @param {{competencia: string, disponibilidade?: string|null}} payslip */
function payslipCreditMonth(payslip) {
  return (payslip.disponibilidade || payslip.competencia).slice(0, 7);
}

/** Base (vencimentos − impostos) de UM holerite, para casar o ajuste com o crédito que entrou.
 * `compensacao` não é base, como em `rubrics`.
 * @param {{rubricas: Array<{tipo: string, natureza: string, valor: number}>}} payslip */
function _payslipBasis(payslip) {
  return payslip.rubricas
    .filter(r => r.natureza !== 'compensacao')
    .reduce((total, r) => total + (r.tipo === 'vencimento' ? r.valor
      : r.tipo === 'desconto' && r.natureza === 'imposto' ? -r.valor : 0), 0);
}

/** O que separa o líquido de um holerite da base dele, rubrica a rubrica: as retenções (descontos
 * que não são imposto nem compensação) e o efeito das rubricas de compensação no líquido.
 * @param {{competencia?: string, disponibilidade?: string|null,
 *   rubricas: Array<{codigo?: string, descricao?: string, tipo: string, natureza: string,
 *   valor: number}>}} payslip */
function _holdbackRubrics(payslip) {
  const data = payslip.disponibilidade || payslip.competencia || '';
  const item = (r, valor) => ({ codigo: r.codigo, descricao: r.descricao, data, valor });
  const sign = r => r.tipo === 'desconto' ? 1 : r.tipo === 'vencimento' ? -1 : 0;
  return {
    retentions: payslip.rubricas
      .filter(r => r.natureza !== 'compensacao' && r.natureza !== 'imposto' && r.tipo === 'desconto')
      .map(r => item(r, r.valor)),
    compensation: payslip.rubricas.filter(r => r.natureza === 'compensacao')
      .map(r => item(r, sign(r) * r.valor)),
  };
}

/** @param {Parameters<typeof _holdbackRubrics>[0]} payslip */
function _payslipHoldbacks(payslip) {
  const { retentions, compensation } = _holdbackRubrics(payslip);
  const total = list => list.reduce((sum, r) => sum + r.valor, 0);
  return { retentions: total(retentions), compensation: total(compensation) };
}

/** Rubricas na forma da grade, com o sinal do holerite: vencimento soma, desconto subtrai.
 * @param {Parameters<typeof _holdbackRubrics>[0]} payslip
 * @param {(r: {tipo: string, natureza: string}) => boolean} include */
function _signedRubrics(payslip, include) {
  const data = payslip.disponibilidade || payslip.competencia || '';
  return payslip.rubricas
    .filter(r => (r.tipo === 'vencimento' || r.tipo === 'desconto') && include(r))
    .map(r => ({ codigo: r.codigo, descricao: r.descricao, data, natureza: r.natureza,
      deduction: r.tipo === 'desconto', valor: r.tipo === 'desconto' ? -r.valor : r.valor }));
}

/** O que entra na linha do salário: tudo menos os descontos em folha.
 * @param {{tipo: string, natureza: string}} r */
const _isSalaryRubric = r => r.tipo === 'vencimento'
  || r.natureza === 'imposto' || r.natureza === 'compensacao';

/** Parcelas por categoria dos créditos dos holerites; `null` se algum for desconhecido.
 * @param {any[]} payslips @param {Map<any, any[]|null>} creditParts */
function _partsOf(payslips, creditParts) {
  const parts = payslips.map(p => creditParts.get(p) ?? null);
  return parts.includes(null) ? null : parts.flat();
}

/** Previdência de um grupo só com rubricas quando nada dela foi lançado como aporte: lançada
 * em parte, não dá para saber qual rubrica sobrou.
 * @param {any[]} payslips @param {number} missing */
function _pensionRubrics(payslips, missing) {
  const rubrics = payslips.flatMap(p => _holdbackRubrics({ ...p,
    rubricas: p.rubricas.filter(r => r.natureza === 'previdencia') }).retentions);
  return rubrics.reduce((sum, r) => sum + r.valor, 0) === missing ? rubrics : [];
}

/** Uma folha extraordinária creditada: o crédito e todas as rubricas que somam o líquido.
 * @param {any} payslip @param {Map<any, any[]|null>} creditParts */
function _extraordinaryRubrics(payslip, creditParts) {
  return {
    tipo: payslip.tipo,
    parts: creditParts.get(payslip) ?? null,
    items: _signedRubrics(payslip, () => true),
  };
}

/** Descontos em folha por destino. Fixos soma todas as folhas mensais creditadas na conta ou
 * não; Investimentos, a previdência ainda não lançada da folha regular.
 * @param {ReturnType<typeof buildPayrollMonth>} payroll @param {number[]} missingByGroup */
function _destinationRubrics(payroll, missingByGroup) {
  const byNature = nature => payroll.regularPayslips.flatMap(p => _holdbackRubrics({ ...p,
    rubricas: p.rubricas.filter(r => r.natureza === nature) }).retentions);
  return {
    contribuicao: byNature('contribuicao'),
    saude: byNature('saude'),
    outro: byNature('outro'),
    investment: _pensionRubrics(payroll.regularPayslips, missingByGroup[0] ?? 0),
  };
}

/**
 * As rubricas e os créditos que a grade mês a mês usa, das mesmas folhas que o cálculo lê.
 * `salary` é a folha mensal casada com crédito (`parts` é `null` quando não se sabe a categoria
 * de algum crédito); `extraordinary`, cada folha extraordinária creditada.
 * @param {ReturnType<typeof buildPayrollMonth>} payroll
 * @param {number[]} missingByGroup previdência ainda não lançada, por grupo de `investmentGroups`
 */
function payrollRubrics(payroll, missingByGroup) {
  const matched = payroll.matchedRegularPayslips;
  return {
    salary: matched.length ? { parts: _partsOf(matched, payroll.creditParts),
      items: matched.flatMap(p => _signedRubrics(p, _isSalaryRubric)) } : null,
    extraordinary: payroll.extraordinaryCreditedPayslips.map(
      payslip => _extraordinaryRubrics(payslip, payroll.creditParts)),
    compensation: matched.flatMap(p => _holdbackRubrics(p).compensation),
    destinations: _destinationRubrics(payroll, missingByGroup),
  };
}

/** Crédito de renda: só o valor, ou o valor com a categoria de cada parcela e a data.
 * @typedef {{amount: number, date?: number,
 *   parts?: {categoryId: string, category: string, amount: number}[]}} IncomeCredit */

const _payDay = payslip => Number((payslip.disponibilidade || '').replaceAll('-', ''));

const _signature = credit => JSON.stringify(credit.parts ?? null);
const _sameCategories = credits => credits.every(c => _signature(c) === _signature(credits[0]));
/** As categorias comuns a todos os créditos; `null` quando divergem. */
const _commonParts = credits => _sameCategories(credits) ? credits[0].parts ?? null : null;

/** As categorias de cada folha entre créditos do mesmo valor. A data exata decide primeiro; o
 * que sobra empatado entre categorias diferentes fica desconhecido em todas as folhas. Empate no
 * dia que deixa sobra também contamina o resto: não se sabe qual crédito sobrou. Folha sem
 * crédito (`excess`) disputa o do próprio dia: quem pode ter ficado com ele fica desconhecido.
 * @param {any[]} payslips @param {IncomeCredit[]} credits ao menos um por folha
 * @param {any[]} excess folhas do mesmo valor para as quais faltou crédito
 * @param {Map<any, any[]|null>} creditParts recebe o resultado */
function _attributeCredits(payslips, credits, excess, creditParts) {
  const excessDays = new Set(excess.map(_payDay));
  let rest = payslips;
  let pool = credits;
  let unsure = false;
  for (const day of new Set(payslips.map(_payDay))) {
    const onDay = pool.filter(c => c.date === day);
    const paid = rest.filter(p => _payDay(p) === day).slice(0, onDay.length);
    if (!paid.length) continue;
    const contested = excessDays.has(day) && onDay.length < [...rest, ...excess]
      .filter(p => _payDay(p) === day).length;
    paid.forEach(p => creditParts.set(p, contested ? null : _commonParts(onDay)));
    unsure ||= paid.length < onDay.length && !_sameCategories(onDay);
    rest = rest.filter(p => !paid.includes(p));
    const used = onDay.slice(0, paid.length);
    pool = pool.filter(c => !used.includes(c));
  }
  unsure ||= pool.some(c => excessDays.has(c.date));
  rest.forEach(p => creditParts.set(p, unsure ? null : _commonParts(pool)));
}

/** Quais folhas têm crédito do mesmo valor, na ordem recebida, e em que categorias ele entrou.
 * @param {any[]} payslips @param {IncomeCredit[]} credits
 * @returns {Map<any, any[]|null>} só as folhas casadas */
function _creditPartsByPayslip(payslips, credits) {
  const creditParts = new Map();
  for (const amount of new Set(payslips.map(p => p.liquido))) {
    const same = credits.filter(c => c.amount === amount);
    const claimants = payslips.filter(p => p.liquido === amount);
    _attributeCredits(claimants.slice(0, same.length), same, claimants.slice(same.length),
      creditParts);
  }
  return creditParts;
}

/** Casa, um para um, o líquido dos holerites creditados com os créditos que entraram em categoria
 * de renda no mês. Holerite sem crédito correspondente fica fora do ajuste — o líquido dele não
 * está em `income.received`, então descontá-lo encolheria a base. Os regulares vêm primeiro para
 * que um empate de valor não troque a folha pelo extraordinário. `extraordinaryNet` é o líquido
 * dos holerites extraordinários que CASARAM com um crédito real: é a receita extraordinária que
 * de fato entrou no mês. `extraordinaryMatched` preserva a identidade dos holerites
 * extraordinários que casaram, para que só a previdência deles componha a fonte extraordinária.
 * `creditParts` leva as categorias do crédito de cada holerite casado.
 * @param {any[]} payslips @param {Array<number|IncomeCredit>} credits
 * @returns {{net: number, regularNet: number, regularBasis: number, regular: boolean, matched: any[],
 *   extraordinaryNet: number, extraordinaryMatched: any[], creditParts: Map<any, any[]|null>}} */
function _matchIncomeCredits(payslips, credits) {
  const creditParts = _creditPartsByPayslip(payslips,
    credits.map(c => typeof c === 'number' ? { amount: c } : c).filter(c => c.amount > 0));
  let net = 0;
  let regularNet = 0;
  let regularBasis = 0;
  let extraordinaryNet = 0;
  let regular = false;
  const matched = [];
  const extraordinaryMatched = [];
  for (const payslip of payslips) {
    if (!creditParts.has(payslip)) continue;
    net += payslip.liquido;
    if (REGULAR_PAYSLIP_TYPES.includes(payslip.tipo)) {
      regular = true;
      regularNet += payslip.liquido;
      regularBasis += _payslipBasis(payslip);
      matched.push(payslip);
    } else {
      extraordinaryNet += payslip.liquido;
      extraordinaryMatched.push(payslip);
    }
  }
  return { net, regularNet, regularBasis, regular, matched, extraordinaryNet, extraordinaryMatched,
    creditParts };
}

/** Sem `incomeCredits` (chamada direta) vale a conta histórica com todos os creditados; com ele,
 * o ajuste só mexe no líquido que tem crédito correspondente na receita do mês. @param {any[]} regular
 * @param {any[]} extra @param {Array<number|IncomeCredit>|null} incomeCredits
 * @param {number} creditedNet
 * @param {number} regularBasis */
function _matchedPayroll(regular, extra, incomeCredits, creditedNet, regularBasis) {
  const sum = (/** @type {any[]} */ list, /** @type {(p:any)=>number} */ fn) => list.reduce((total, p) => total + fn(p), 0);
  if (incomeCredits) return _matchIncomeCredits([...regular, ...extra], incomeCredits);
  return { net: creditedNet, regularNet: sum(regular, p => p.liquido), regularBasis,
    regular: regular.length > 0, matched: regular, extraordinaryNet: sum(extra, p => p.liquido),
    extraordinaryMatched: [...extra], creditParts: new Map() };
}

/**
 * Quanto da previdência do participante ainda NÃO está registrado nos aportes da conta de
 * Investimentos, grupo a grupo. Cada rubrica só pode ser o MESMO lançamento quando o destino dela
 * é essa conta: uma rubrica vinculada a outra previdência (ou sem vínculo) não pode ser apagada
 * por um aporte de valor igual, porque são dinheiros distintos. As rubricas são agrupadas por
 * folha (a regular agregada e cada extraordinária separada): cada grupo casa com um aporte do
 * SEU total, com o aporte único do total do mês (tudo lançado junto) ou, rubrica a rubrica, com
 * aportes de mesmo valor. A escolha é GLOBAL, não gulosa: o agregado de uma folha não consome o
 * lançamento individual de outra, e um casamento individual exato tem prioridade sobre o agregado.
 * O que casou sai do pool e não é somado de novo; o que não casou é adicionado. Aporte extra não
 * é suprimido: ele fica no fluxo e não consome a folha. O retorno traz, por grupo, a parte ainda
 * ausente; `unrecordedPayrollInvestment` soma os grupos.
 * @param {Array<number|{valor:number, conta?:string|null}>|Array<Array<number|{valor:number, conta?:string|null}>>} items
 *   rubricas de previdência; um array de arrays representa as folhas (a regular agregada, uma por extraordinária)
 * @param {number[]} recorded aportes já contados em `fetchAporteContributions`
 * @param {string|null} [accountId] conta de investimento em que `recorded` foi lido
 * @returns {number[]} centavos ainda ausentes do fluxo, um por grupo
 */
function unrecordedPayrollInvestmentByGroup(items, recorded = [], accountId = null) {
  /** @param {Array<number|{valor:number, conta?:string|null}>} list */
  const entriesOf = list => (list || []).map(item => typeof item === 'number'
    ? { valor: item, conta: null }
    : { valor: item?.valor ?? 0, conta: item?.conta ?? null })
    .filter(item => item.valor > 0);
  const raw = /** @type {any[]} */ (items || []);
  // Array de arrays separa as folhas; lista plana é uma folha só (compatível com a chamada de
  // uma rubrica e com a leitura de um único holerite).
  const groups = (raw.length > 0 && raw.every(entry => Array.isArray(entry)) ? raw : [raw])
    .map(entriesOf);
  const all = groups.flat();
  if (!all.length) return groups.map(() => 0);
  const target = typeof accountId === 'string' && accountId ? accountId : null;
  const isCandidate = (/** @type {{valor:number, conta:string|null}} */ item) => Boolean(target && item.conta === target);
  const total = (/** @type {{valor:number}[]} */ list) => list.reduce((sum, item) => sum + item.valor, 0);
  const pool = new Map();
  for (const value of (recorded || []).filter(value => value > 0)) {
    pool.set(value, (pool.get(value) ?? 0) + 1);
  }
  // Destino desconhecido ou em outra conta: não é o mesmo aporte, entra integralmente no grupo.
  const outsideByGroup = groups.map(entries => entries.filter(item => !isCandidate(item))
    .reduce((sum, item) => sum + item.valor, 0));
  // Cada folha disputa o pool: a regular agregada e cada extraordinária têm um total próprio. A
  // atribuição gulosa deixava o agregado de uma consumir o lançamento individual de outra; aqui a
  // escolha é global e maximiza as deduções cobertas, preferindo os casamentos individuais.
  const byGroup = groups.map((entries, index) => ({
    index,
    candidates: entries.filter(isCandidate).map(item => ({ valor: item.valor, index })),
    fullyCandidate: entries.every(isCandidate),
  }));
  // Aporte único do TOTAL (tudo lançado junto) só vale quando TODA a previdência é da conta.
  if (all.every(isCandidate) && (pool.get(total(all)) ?? 0) > 0) return groups.map(() => 0);
  /**
   * @param {number} index
   * @param {Map<number, number>} remaining
   * @param {number} aggregates
   * @param {{valor:number, index:number}[]} individual
   * @returns {{missing: number, aggregates: number, missingByGroup: number[]}}
   */
  const match = (index, remaining, aggregates, individual) => {
    if (index >= byGroup.length) {
      const counts = new Map();
      for (const item of individual) {
        if (!counts.has(item.valor)) counts.set(item.valor, new Map());
        const byIndex = counts.get(item.valor);
        byIndex.set(item.index, (byIndex.get(item.index) ?? 0) + 1);
      }
      let missing = outsideByGroup.reduce((sum, value) => sum + value, 0);
      const missingByGroup = [...outsideByGroup];
      for (const [value, byIndex] of counts) {
        let available = remaining.get(value) ?? 0;
        // Empate de valor: a folha anterior (regular) fica coberta primeiro.
        for (const gi of [...byIndex.keys()].sort((a, b) => a - b)) {
          const quantity = byIndex.get(gi) ?? 0;
          const covered = Math.min(available, quantity);
          available -= covered;
          const shortage = quantity - covered;
          if (shortage > 0) {
            missing += shortage * value;
            missingByGroup[gi] += shortage * value;
          }
        }
      }
      return { missing, aggregates, missingByGroup };
    }
    const group = byGroup[index];
    // Sem agregado, as rubricas da folha disputam os aportes individualmente.
    let best = match(index + 1, remaining, aggregates, [...individual, ...group.candidates]);
    // Com o agregado DA FOLHA, o grupo inteiro fica coberto por um único lançamento de mesmo total.
    if (group.fullyCandidate && group.candidates.length) {
      const value = total(group.candidates);
      if ((remaining.get(value) ?? 0) > 0) {
        const next = new Map(remaining);
        next.set(value, next.get(value) - 1);
        const alternative = match(index + 1, next, aggregates + 1, individual);
        let lexLess = false;
        if (alternative.missing === best.missing && alternative.aggregates === best.aggregates) {
          for (let at = 0; at < alternative.missingByGroup.length; at++) {
            if (alternative.missingByGroup[at] === best.missingByGroup[at]) continue;
            lexLess = alternative.missingByGroup[at] < best.missingByGroup[at];
            break;
          }
        }
        if (alternative.missing < best.missing
          || (alternative.missing === best.missing && alternative.aggregates < best.aggregates)
          || (alternative.missing === best.missing && alternative.aggregates === best.aggregates && lexLess)) {
          best = alternative;
        }
      }
    }
    return best;
  };
  return match(0, pool, 0, []).missingByGroup;
}

/** Soma dos grupos de `unrecordedPayrollInvestmentByGroup`. */
function unrecordedPayrollInvestment(items, recorded = [], accountId = null) {
  return unrecordedPayrollInvestmentByGroup(items, recorded, accountId)
    .reduce((sum, value) => sum + value, 0);
}
/** Previdência da folha com a conta de destino de cada desconto: só o aporte LANÇADO nessa mesma
 * conta pode ser o mesmo dinheiro. Vínculo por código (`naturezas`) e a conta gravada na rubrica
 * passam pela resolução canônica; com uma única previdência configurada, ela vale para todos os códigos.
 * @param {any[]} list @param {any[]} pensions @param {Record<string, any>|null} pensionLinks
 * @returns {{valor: number, conta: string|null}[]} */
function _payrollInvestmentOf(list, pensions, pensionLinks) {
  return list.flatMap(p => p.rubricas
    .filter(r => r.tipo === 'desconto' && r.natureza === 'previdencia')
    .map(r => ({
      valor: r.valor,
      conta: pensionAccountOf(r.codigo, r.conta, pensions, pensionLinks)?.id ?? null,
    })));
}

/** Quanto da composição já aparece com a mesma natureza nas transações.
 * @param {{charges: number, principal: number, unknown: number}} parts
 * @param {import('./consignado-lancado.js').LoanPayment[]} payments
 * @param {Map<string, number>} expenseOffsets */
function _postedLoanParts(parts, payments, expenseOffsets) {
  const posted = { charges: 0, principal: 0, unknown: 0, unknownExpense: 0 };
  for (const { amount, expenseCategory } of payments) {
    if (expenseCategory) {
      const charges = Math.min(amount, parts.charges - posted.charges);
      const unknown = Math.min(amount - charges, parts.unknown - posted.unknownExpense);
      posted.charges += charges;
      posted.unknownExpense += unknown;
      const principal = amount - charges - unknown;
      if (principal > 0) {
        expenseOffsets.set(expenseCategory, (expenseOffsets.get(expenseCategory) ?? 0) + principal);
      }
    } else {
      posted.principal += Math.min(amount, parts.principal - posted.principal);
      posted.unknown += Math.min(amount, parts.unknown - posted.unknown);
    }
  }
  return posted;
}

/** @param {import('./consignado-lancado.js').LoanPayment[]} payments */
function _paymentsByAccount(payments) {
  /** @type {Map<string, import('./consignado-lancado.js').LoanPayment[]>} */
  const byAccount = new Map();
  for (const payment of payments) {
    const existing = byAccount.get(payment.accountId);
    if (existing) existing.push(payment);
    else byAccount.set(payment.accountId, [payment]);
  }
  return byAccount;
}

/** Componentes de Fixos usados pelo relatório e sua decomposição, em centavos.
 * @param {any[]} regular @param {string} month @param {import('./consignado-lancado.js').LoanPayment[]} payments
 * @param {import('./contratos-divida.js').DebtContractsDocument|null} contractsDoc
 * @param {Map<string, number>} correctionCharges
 * @param {(list: any[], tipo: string, ok: (rubric: any) => boolean) => number} rubrics
 */
function _fixedPayroll(regular, month, payments, contractsDoc, correctionCharges, rubrics) {
  const fixed = {
    consignado: 0, contribuicao: 0, saude: 0, outro: 0,
    // O consignado da folha é o SERVIÇO da dívida (principal + encargos). Só os
    // encargos são despesa operacional; o principal é transferência e fica
    // separado para o Resultado não descontá-lo. Sem fonte de composição, a
    // prestação fica em `consignadoSemComposicao`.
    consignadoService: 0, consignadoPrincipal: 0, consignadoSemComposicao: 0, total: 0,
  };
  const paymentsByAccount = _paymentsByAccount(payments);
  /** @type {Map<string, number>} */
  const expenseOffsets = new Map();
  const loanPosted = { charges: 0, principal: 0, unknown: 0, unknownExpense: 0 };
  const loanCharges = {
    jurosExtrato: 0, demaisEncargosExtrato: 0, jurosCorrecao: 0, extratoLimitado: 0, correcaoLimitada: 0,
  };
  // Consignado por conta: uma prestação pode vir em mais de uma rubrica, e os
  // encargos do contrato valem para o total da conta no mês, não por rubrica.
  let limited = false;
  const consignadoByAccount = new Map();
  for (const p of regular) {
    for (const r of p.rubricas) {
      if (r.tipo !== 'desconto' || r.natureza !== 'consignado') continue;
      const key = r.conta || '';
      consignadoByAccount.set(key, (consignadoByAccount.get(key) ?? 0) + r.valor);
    }
  }
  for (const [conta, service] of consignadoByAccount) {
    const statement = conta ? loanChargesFor(contractsDoc, conta, month) : null;
    const identified = statement?.charges ?? (conta ? correctionCharges.get(conta) : null) ?? null;
    const parts = _loanComposition(service, identified);
    const posted = _postedLoanParts(parts, paymentsByAccount.get(conta) ?? [], expenseOffsets);
    const charges = parts.charges - posted.charges;
    if (identified !== null && parts.charges !== identified) {
      loanCharges[statement ? 'extratoLimitado' : 'correcaoLimitada'] += charges;
      limited = true;
    } else if (statement) {
      const interest = Math.max(0, statement.interest - posted.charges);
      loanCharges.jurosExtrato += interest;
      loanCharges.demaisEncargosExtrato += charges - interest;
    } else {
      loanCharges.jurosCorrecao += charges;
    }
    loanPosted.charges += posted.charges;
    loanPosted.principal += posted.principal;
    loanPosted.unknown += posted.unknown;
    loanPosted.unknownExpense += posted.unknownExpense;
    fixed.consignado += charges;
    fixed.consignadoPrincipal += parts.principal - posted.principal;
    const unmatchedUnknown = parts.unknown - posted.unknown - posted.unknownExpense;
    fixed.consignadoSemComposicao += unmatchedUnknown;
    fixed.consignadoService += charges + parts.principal - posted.principal + unmatchedUnknown;
  }
  for (const nature of PAYROLL_FIXED_NATURES) {
    if (nature === 'consignado') continue;
    fixed[nature] = rubrics(regular, 'desconto', r => r.natureza === nature);
  }
  fixed.total = fixed.consignado + fixed.contribuicao + fixed.saude + fixed.outro;
  return { fixed, fixedDetails: { hasRegular: regular.length > 0, loanCharges, limited }, expenseOffsets, loanPosted };
}

/**
 * Leitura do mês pelos holerites creditados nele.
 *
 *   state 'regular'  há folha regular (com crédito identificado na receita): `baseAdjustment` troca
 *                    o líquido das folhas creditadas por (bruto − impostos) da regular, e o
 *                    extraordinário sai da base;
 *   state 'none'     sem folha regular, ou sem crédito da folha regular na receita: vale a regra
 *                    de antes ("base sem holerite"), sem ajuste.
 *
 * `fixed`/`investment` são os descontos da folha, por natureza. `investment`/`investmentItems` somam a
 * previdência do participante de TODAS as folhas creditadas (regular e extraordinária); `regularInvestment`
 * e `extraordinaryInvestment` abrem a composição. `investmentGroups` mantém a previdência da regular
 * agregada e a de cada folha extraordinária num grupo próprio, para `unrecordedPayrollInvestment` casar
 * o aporte de cada folha sem consumir o mesmo lançamento duas vezes. O empregador
 * (`employer`: patrocinadora + FGTS, de `payrollSavingsFor`) nunca entra na base nem nos pilares.
 * `loanPayments`: lançamentos do mês que podem cobrir ou estornar as parcelas do holerite.
 * `incomeCredits`: créditos que entraram em categoria de renda no mês. Quando vem, o
 * ajuste da base só troca o líquido dos holerites que casaram com um crédito real; sem ele (chamada
 * direta), valem todos os creditados, como antes. `matchedRegularNet`/`matchedRegularBasis` são o
 * recorte da folha regular que casou — é o que explica a base na tela —, enquanto `regularNet` e
 * `regularBasis` continuam somando TODOS os holerites regulares do mês.
 * `correctionCharges`: juros da correção automática no mês por conta
 * (`actual/consignado-composicao.js`), usados quando o extrato não separa a prestação.
 * `pensionLinks`/`pensionAccounts`: vínculo por código de rubrica (`naturezas`) e contas com papel
 * `previdencia`, para `investmentItems` saber a conta de destino de cada desconto. Sem essas
 * informações o destino fica `null` e o valor entra integralmente.
 *
 * @param {{payslips: any[], month: string, employer?: {patrocinadora?: number, fgts?: number, types?: string[]}|null,
 *   loanPayments?: import('./consignado-lancado.js').LoanPayment[],
 *   incomeCredits?: Array<number|IncomeCredit>|null,
 *   pensionLinks?: Record<string, {natureza?: string, conta?: string, manual?: boolean}|undefined>|null,
 *   pensionAccounts?: Array<{id: string, papel?: string}>|null,
 *   contractsDoc?: import('./contratos-divida.js').DebtContractsDocument|null,
 *   correctionCharges?: Map<string, number>}} input
 */
function buildPayrollMonth({ payslips, month, employer = null, loanPayments = [], incomeCredits = null,
  pensionLinks = null, pensionAccounts = null, contractsDoc = null, correctionCharges = new Map() }) {
  const credited = (payslips || []).filter(p => payslipCreditMonth(p) === month);
  const regular = credited.filter(p => REGULAR_PAYSLIP_TYPES.includes(p.tipo));
  const extra = credited.filter(p => !REGULAR_PAYSLIP_TYPES.includes(p.tipo));
  const sum = (list, fn) => list.reduce((total, p) => total + fn(p), 0);
  const rubrics = (list, tipo, ok) => sum(list, p => p.rubricas
    .filter(r => r.tipo === tipo && r.natureza !== 'compensacao' && ok(r)).reduce((t, r) => t + r.valor, 0));
  const matches = matchLoanPayments(regular, month, loanPayments);
  const payments = matches.flatMap(match => match.payments);
  const { fixed, fixedDetails, expenseOffsets, loanPosted } =
    _fixedPayroll(regular, month, payments, contractsDoc, correctionCharges, rubrics);
  const creditedNet = sum(credited, p => p.liquido);
  const regularBasis = rubrics(regular, 'vencimento', () => true) - rubrics(regular, 'desconto', r => r.natureza === 'imposto');
  const hasRegular = fixedDetails.hasRegular;
  const matched = _matchedPayroll(regular, extra, incomeCredits, creditedNet, regularBasis);
  // Cada desconto de previdência guarda a conta de destino: só o aporte LANÇADO nessa mesma conta
  // pode ser o mesmo dinheiro. Vínculo por código (`naturezas`) e a conta gravada na rubrica passam
  // pela resolução canônica; com uma única previdência configurada, ela vale para todos os códigos.
  const pensions = (pensionAccounts || []).filter(account => account && account.papel === 'previdencia');
  // Toda previdência elegível da folha, regular ou extraordinária (13º, férias, PLR), entra uma vez:
  // o pilar Investimentos e a poupança econômica usam esta mesma lista. O que já foi lançado como
  // aporte é descontado por `unrecordedPayrollInvestment` no consumidor.
  const regularItems = _payrollInvestmentOf(regular, pensions, pensionLinks);
  // Cada folha extraordinária é um grupo próprio: o aporte lançado pode ser o agregado dela, não
  // o da soma de todas as folhas. A regular entra agregada, como o Plano sempre a tratou.
  const extraGroups = extra.map(p => _payrollInvestmentOf([p], pensions, pensionLinks));
  const extraItems = extraGroups.flat();
  const investmentItems = [...regularItems, ...extraItems];
  // Índices em `investmentGroups` das folhas extraordinárias que casaram com crédito de renda.
  const matchedExtra = new Set(matched.extraordinaryMatched || []);
  const extraordinaryCreditedPayslips = extra.filter(p => matchedExtra.has(p));
  const sumItems = (/** @type {{valor: number}[]} */ items) => items.reduce((total, item) => total + item.valor, 0);
  return {
    month,
    state: hasRegular && matched.regular ? 'regular' : 'none',
    creditedNet,
    regularNet: sum(regular, p => p.liquido),
    regularBasis: hasRegular ? regularBasis : 0,
    // Recorte da folha regular que CASOU com um crédito de renda: é ele que
    // explica a base (o ajuste) na tela. `regularNet`/`regularBasis` acima
    // seguem sendo o total de todos os holerites regulares do mês.
    matchedRegularNet: hasRegular && matched.regular ? matched.regularNet : 0,
    matchedRegularBasis: hasRegular && matched.regular ? matched.regularBasis : 0,
    baseAdjustment: hasRegular && matched.regular ? matched.regularBasis - matched.net : 0,
    matchedRegularRetentions: sum(matched.matched, p => _payslipHoldbacks(p).retentions),
    matchedRegularCompensation: sum(matched.matched, p => _payslipHoldbacks(p).compensation),
    fixed, fixedDetails,
    // Identidade das folhas por trás dos descontos em folha e da previdência extraordinária (`payrollRubrics`).
    matchedRegularPayslips: matched.matched,
    regularPayslips: regular,
    creditParts: matched.creditParts,
    extraordinaryPayslips: extra,
    // Falso quando uma folha regular com descontos ficou sem crédito: Fixos e consignado somam
    // todas as folhas, a receita só as casadas, e as parcelas deixam de se comparar.
    holdbacksComplete: regular.every(p => matched.matched.includes(p) || _payslipHoldbacks(p).retentions === 0),
    regularLoanRecorded: sum(payments, payment => payment.amount),
    loanPosted, expenseOffsets,
    loanTransferOffsets: matches.flatMap(match => match.transferOffsets),
    investment: sumItems(investmentItems),
    regularInvestment: sumItems(regularItems),
    extraordinaryInvestment: sumItems(extraItems),
    investmentItems,
    // Grupos de casamento com os aportes: [regular agregada, extraordinária 1, extraordinária 2...].
    investmentGroups: [regularItems, ...extraGroups],
    extraordinaryCreditedPayslips,
    employer: (employer?.patrocinadora ?? 0) + (employer?.fgts ?? 0),
    // Composição canônica do empregador. O total continua sendo o único número
    // que entra na linha auxiliar; as parcelas só explicam de onde ele vem.
    employerParts: employer
      ? { patrocinadora: employer.patrocinadora ?? 0, fgts: employer.fgts ?? 0 }
      : null,
    employerTypes: employer?.types ?? [],
    // Patrocinadora e FGTS são estimativas por construção (não há extrato que as comprove).
    employerNature: employer && ((employer.patrocinadora ?? 0) + (employer.fgts ?? 0)) > 0 ? 'estimated' : null,
    skippedLoanAccounts: [...new Set(payments.map(payment => payment.accountId))],
    extraordinary: extra.map(p => ({ tipo: p.tipo, competencia: p.competencia, liquido: p.liquido })),
    extraordinaryNet: sum(extra, p => p.liquido),
    extraordinaryCreditedNet: matched.extraordinaryNet ?? 0,
  };
}

/** Reparte `amount` em partes (razões que somam 1); a última absorve o arredondamento.
 * @param {number} amount @param {{reserve: number, investment: number, guiltFree: number}} split */
function _splitAmount(amount, split) {
  const reserve = Math.round(amount * split.reserve);
  const investment = Math.round(amount * split.investment);
  return { reserve, investment, guiltFree: amount - reserve - investment };
}

/**
 * Bloco anual de renda extraordinária. Em cada mês com extraordinário o ABATIMENTO vem primeiro:
 * ele cobre o excedente do mês sobre os tetos — max(0, Fixos − teto·base) + max(0, Gasto livre −
 * teto·base) —, limitado ao extraordinário do mês ("consumido por excedente"). O resto vai para a
 * divisão padrão. O abatimento só explica o destino; não muda o veredito mensal dos pilares.
 *
 * @param {{months: Array<{month: string, extraordinary: Array<{tipo: string, liquido: number}>,
 *   fixedSpent: number, guiltFreeSpent: number, base: number}>,
 *   ceilings: {fixed: number, guiltFree: number},
 *   split?: {reserve: number, investment: number, guiltFree: number},
 *   destination?: 'reserve'|'debt'}} input
 */
function allocateExtraordinary({ months, ceilings, split = EXTRAORDINARY_SPLIT_DEFAULT, destination = 'reserve' }) {
  const rows = (months || []).filter(m => m.extraordinary.length > 0).map(m => {
    const amount = m.extraordinary.reduce((total, item) => total + item.liquido, 0);
    const excess = Math.max(0, m.fixedSpent - ceilings.fixed * m.base)
      + Math.max(0, m.guiltFreeSpent - ceilings.guiltFree * m.base);
    const consumed = Math.min(amount, Math.max(0, Math.round(excess)));
    return { month: m.month, items: m.extraordinary, amount, excess: Math.round(excess), consumed, remaining: amount - consumed };
  });
  const total = rows.reduce((t, r) => ({
    extraordinary: t.extraordinary + r.amount, consumed: t.consumed + r.consumed, remaining: t.remaining + r.remaining,
  }), { extraordinary: 0, consumed: 0, remaining: 0 });
  return { months: rows, total, split: _splitAmount(total.remaining, split), shares: split, destination };
}

module.exports = {
  REGULAR_PAYSLIP_TYPES,
  EXTRAORDINARY_SPLIT_DEFAULT,
  payslipCreditMonth,
  buildPayrollMonth,
  loanChargesFor,
  payrollRubrics,
  unrecordedPayrollInvestment,
  unrecordedPayrollInvestmentByGroup,
  allocateExtraordinary,
  WARN_APPROACH_RATIO,
  WARN_MARGIN_PP,
  resolvePillarTarget,
  resolveIncomeBasis,
  resolveClassification,
  evaluatePillar,
  buildAccountFlow,
  aporteContributions,
  isKnownIncomeBasis,
};
