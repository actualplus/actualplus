'use strict';
// @ts-check
/**
 * grade-folha.js — o que o holerite acrescenta à grade "Realizado mês a mês".
 * Na Receita a folha aparece pela origem (salário líquido de tributos: vencimentos
 * menos INSS e IRRF); os descontos em folha detalham só o destino.
 * Função pura sobre o relatório mensal. Toda linha montada aqui que vem do
 * holerite sai com `origin: 'payroll'`; o nome exibido é traduzido na tela
 * pela `labelKey`.
 */

const { sortByLabel } = require('../web/transacoes-model.js');

/** Naturezas de `payroll.fixed` que são despesa: o principal do consignado e a
 * parte sem composição ficam em Outras transferências; impostos não aparecem. */
const DESCONTOS = Object.freeze([
  ['consignado', 'Juros e encargos do consignado'],
  ['contribuicao', 'Contribuições'],
  ['saude', 'Saúde'],
  ['outro', 'Outros descontos'],
]);

/**
 * Receita do mês: o que entrou, mais os descontos em folha. Payload sem
 * `resultReceived` cai na receita antiga.
 * @param {any} report @returns {number}
 */
function receitaDoMes(report) {
  const resultado = report?.income?.resultReceived;
  if (!Number.isFinite(resultado)) return report?.income?.effective || 0;
  return resultado;
}

/** Desconto de adiantamento da folha regular casada: entra na receita sem passar
 * pela conta, mas não é desconto em folha e pode ser negativa.
 * @param {any} report @returns {number} */
function _compensacaoDeAdiantamento(report) {
  const payroll = report?.income?.payroll;
  if (!Number.isFinite(report?.income?.resultReceived) || payroll?.state !== 'regular') return 0;
  return payroll.matchedRegularCompensation ?? 0;
}

/** Os descontos em folha do salário: a receita que não passou pela conta, sem a
 * compensação. @param {any} report @returns {number} */
function _descontosEmFolha(report) {
  const resultado = report?.income?.resultReceived;
  if (!Number.isFinite(resultado)) return 0;
  return resultado - (report.income.receivedRaw ?? resultado)
    - _compensacaoDeAdiantamento(report);
}

/** Consignado que saiu do caixa sem ser despesa. Só com folha casada a receita o
 * inclui; sem isso ele não compõe Outras transferências.
 * @param {any} report @param {'consignadoPrincipal'|'consignadoSemComposicao'} campo */
function _saidaDeConsignado(report, campo) {
  if (!Number.isFinite(report?.income?.resultReceived)
    || report.income.payroll?.state !== 'regular') return 0;
  const posted = report.payroll?.loanPosted?.[campo === 'consignadoPrincipal' ? 'principal' : 'unknown'] ?? 0;
  return 0 - (report.fixos?.payroll?.[campo] ?? 0) - posted;
}

/** Folha casada só em parte num mês com consignado: não há como tirar as parcelas
 * das mesmas folhas que formam os descontos. @param {any} report */
function _consignadoInseparavel(report) {
  return report?.income?.payroll?.holdbacksComplete === false
    && (_saidaDeConsignado(report, 'consignadoPrincipal') !== 0
      || _saidaDeConsignado(report, 'consignadoSemComposicao') !== 0);
}

/** @param {Array<number|null>} values */
const _temValor = values => values.some(v => v != null && v !== 0);

/** Média por linha em centavos que soma a média da linha de cima: os centavos que o
 * arredondamento deixa vão para os maiores restos.
 * @param {Array<number|null>} total @param {Array<Array<number|null>>} partes
 * @returns {number[]} */
function _medias(total, partes) {
  const soma = values => values.reduce((s, v) => s + (v ?? 0), 0);
  const n = total.filter(v => v != null).length;
  const sobras = partes.map(values => soma(values) - Math.floor(soma(values) / n) * n);
  const medias = partes.map(values => Math.floor(soma(values) / n));
  const falta = Math.round(soma(total) / n) - medias.reduce((s, v) => s + v, 0);
  sobras.map((sobra, i) => [sobra, i]).sort((a, b) => b[0] - a[0]).slice(0, falta)
    .forEach(([, i]) => { medias[i] += 1; });
  return medias;
}

/** Ordem no detalhe: vencimentos, compensações (e outros abatimentos) e tributos. O item de
 * destino não traz natureza nem sinal e fica todo no primeiro grupo.
 * @param {{natureza?: string, deduction?: boolean}} item */
function _grupo(item) {
  if (item.natureza === 'imposto') return 2;
  return item.natureza === 'compensacao' || item.deduction ? 1 : 0;
}

/** Uma série por código de rubrica, com a descrição da folha mais recente da janela. O
 * desconto que aparece dentro da receita sai com "(−)" no início do nome.
 * @param {Array<any[]|null>} porMes rubricas de cada mês; `null` em mês sem dado */
function _porCodigo(porMes) {
  const rubricas = new Map();
  porMes.forEach((itens, i) => (itens ?? []).forEach(item => {
    const chave = `${item.codigo}:${Boolean(item.deduction)}`;
    const atual = rubricas.get(chave)
      ?? { data: '', cat: '', grupo: 0, values: porMes.map(mes => mes ? 0 : null) };
    atual.values[i] += item.valor;
    if (item.data >= atual.data) Object.assign(atual, { data: item.data,
      cat: item.deduction ? `(−) ${item.descricao}` : item.descricao, grupo: _grupo(item) });
    rubricas.set(chave, atual);
  }));
  return [...rubricas.values()]
    .map(({ cat, grupo, values }) => ({ cat, grupo, origin: 'payroll', values }));
}

/**
 * As rubricas de uma linha, por grupo e, nele, da maior média absoluta para a menor, e o
 * que elas não explicam. `undefined` quando não há rubrica: a linha fica simples.
 * @param {Array<number|null>} total @param {Array<any[]|null>} porMes
 */
function _rubricasDaLinha(total, porMes) {
  const peso = row => Math.abs(row.values.reduce((s, v) => s + (v ?? 0), 0));
  const ordenadas = sortByLabel(_porCodigo(porMes).filter(row => _temValor(row.values)),
    r => r.cat).sort((a, b) => a.grupo - b.grupo || peso(b) - peso(a));
  const cats = ordenadas.map(({ grupo: _grupoDaLinha, ...row }) => row);
  if (!cats.length) return undefined;
  const resto = total.map((v, i) => v == null ? null
    : cats.reduce((rest, row) => rest - (row.values[i] ?? 0), v));
  const linhas = _temValor(resto) ? [...cats, { cat: 'Diferença sem rubrica',
    labelKey: 'noDetail', origin: 'transaction', values: resto }] : cats;
  const medias = _medias(total, linhas.map(row => row.values));
  return linhas.map((row, i) => ({ ...row, avg: medias[i] }));
}

/** A linha com as rubricas, quando há. @param {any} linha @param {Array<any[]|null>} porMes */
function _comRubricas(linha, porMes) {
  const cats = _rubricasDaLinha(linha.values, porMes);
  return cats ? { ...linha, cats } : linha;
}

const _soma = list => list.reduce((s, item) => s + item.amount, 0);

/** A folha mensal casada por inteiro: o crédito, os descontos em folha e o desconto de
 * adiantamento, que assim não aparece em linha própria nem entre as rubricas dela. `null`
 * quando ela não casou, casou só em parte (`holdbacksComplete` falso), falta
 * `resultReceived` ou não se sabe a categoria do crédito — nesses casos a categoria
 * fica com o crédito e os descontos saem numa linha sem detalhe.
 * @param {any} report */
function _salario(report) {
  const payroll = report?.income?.payroll;
  const salary = report?.payrollRubrics?.salary;
  if (!Number.isFinite(report?.income?.resultReceived) || payroll?.state !== 'regular'
    || payroll.holdbacksComplete !== true || !salary?.parts) return null;
  return { parts: salary.parts,
    value: _soma(salary.parts) + _descontosEmFolha(report) + _compensacaoDeAdiantamento(report),
    items: salary.items.filter(item => item.natureza !== 'compensacao') };
}

/** Folhas extraordinárias creditadas cujo crédito tem categoria conhecida.
 * @param {any} report @returns {any[]} */
function _extraordinarias(report) {
  if (!Number.isFinite(report?.income?.resultReceived)) return [];
  return (report.payrollRubrics?.extraordinary ?? []).filter(folha => folha.parts)
    .map(folha => ({ ...folha, value: _soma(folha.parts) }));
}

/** Tipo do holerite → rótulo da linha líquida de tributos. */
const EXTRAORDINARIAS = Object.freeze({
  decimoTerceiro: ['net13', '13º salário creditado'],
  ferias: ['netVacation', 'Férias creditadas'],
  plr: ['netProfitSharing', 'PLR creditada'],
  rescisao: ['netSeverance', 'Rescisão creditada'],
  outro: ['netOther', 'Outro holerite creditado'],
});

/** @param {Function} serie */
function _linhaDoSalario(serie) {
  return _comRubricas({ cat: 'Salário líquido de tributos', labelKey: 'net',
    values: serie(r => _salario(r)?.value ?? 0) }, serie(r => _salario(r)?.items ?? []));
}

/** Uma linha por tipo de folha extraordinária. @param {Function} serie */
function _linhasExtraordinarias(serie) {
  return Object.entries(EXTRAORDINARIAS).map(([tipo, [labelKey, cat]]) => {
    const doTipo = r => _extraordinarias(r).filter(folha => folha.tipo === tipo);
    return _comRubricas({ cat, labelKey,
      values: serie(r => doTipo(r).reduce((s, folha) => s + folha.value, 0)) },
    serie(r => doTipo(r).flatMap(folha => folha.items ?? [])));
  });
}

/** O que da folha não casou por inteiro: entra na receita sem detalhe.
 * @param {Function} serie */
function _linhasSemDetalhe(serie) {
  return [{ cat: 'Descontos do holerite', labelKey: 'withheld',
    values: serie(r => _salario(r) ? 0 : _descontosEmFolha(r)) }];
}

/** Créditos que as linhas líquidas de tributos tiram das categorias de receita, por id.
 * @param {Function} serie
 * @returns {Map<string, {cat: string, values: Array<number|null>}>} */
function _creditosAbsorvidos(serie) {
  const partes = serie(r => [...(_salario(r)?.parts ?? []),
    ..._extraordinarias(r).flatMap(folha => folha.parts)]);
  const id = parte => parte.categoryId ?? parte.category;
  const nomes = new Map(partes.flatMap(mes => (mes ?? []).map(p => [id(p), p.category])));
  return new Map([...nomes].map(([chave, cat]) => [chave, { cat,
    values: partes.map(mes => mes && _soma(mes.filter(parte => id(parte) === chave))) }]));
}

/**
 * @param {(pick: (report: any) => any) => Array<any>} serie
 * @returns {{fontes: object[],
 *   absorvidos: ReturnType<typeof _creditosAbsorvidos>}} as fontes de
 *   origem holerite que têm o que mostrar e o que cada categoria deixa de mostrar
 */
function fontesDaFolha(serie) {
  // Só com a folha sem linha de salário: nela o adiantamento já está no valor.
  const avulsa = r => _salario(r) ? 0 : _compensacaoDeAdiantamento(r);
  const compensacao = _comRubricas({ cat: 'Desconto de adiantamento', labelKey: 'advanceOffset',
    values: serie(avulsa) },
  serie(r => _salario(r) ? [] : r?.payrollRubrics?.compensation ?? []));
  const fontes = [_linhaDoSalario(serie), ..._linhasExtraordinarias(serie),
    ..._linhasSemDetalhe(serie), compensacao]
    .filter(fonte => _temValor(fonte.values)).map(fonte => ({ ...fonte, origin: 'payroll' }));
  return { fontes, absorvidos: _creditosAbsorvidos(serie) };
}

/** Rubricas de um destino, só nos meses em que a linha tem valor.
 * @param {Function} serie @param {Function} valor @param {string} destino */
const _rubricasDoDestino = (serie, valor, destino) =>
  serie(r => valor(r) ? r.payrollRubrics?.destinations?.[destino] ?? [] : []);

/**
 * @param {(pick: (report: any) => number) => Array<number|null>} serie
 * @returns {object[]} o grupo "Despesas descontadas no holerite" de Fixos, quando há o que mostrar
 */
function gruposDeDescontos(serie) {
  const cats = DESCONTOS.map(([key, cat]) => {
    const valor = r => r.fixos?.payroll?.[key] || 0;
    const linha = { cat, labelKey: key, origin: 'payroll', values: serie(valor) };
    return key === 'consignado' ? linha
      : _comRubricas(linha, _rubricasDoDestino(serie, valor, key));
  }).filter(c => _temValor(c.values));
  if (!cats.length) return [];
  const values = serie(r => DESCONTOS.reduce((s, [key]) => s + (r.fixos?.payroll?.[key] || 0), 0));
  return [{ key: 'payroll:deductions', grp: 'Despesas descontadas no holerite',
    labelKey: 'deductions', origin: 'payroll', values, cats }];
}

/** Aporte líquido de investimento, incluindo a previdência avulsa da folha. @param {any} report */
function investimentoDoMes(report) {
  return (report.investimento?.spent ?? 0) + (report.payroll?.pensionOutsidePillar?.regular ?? 0);
}

/** @param {any} report */
function _previdenciaDoMes(report) {
  return report.payroll?.pensionOutsidePillar?.regular ?? report.investimento?.payroll ?? 0;
}

/**
 * Linha de Investimentos. Abre em aporte lançado e descontado no holerite só
 * quando a janela tem as duas partes.
 * @param {(pick: (report: any) => number) => Array<number|null>} serie
 */
function linhaDeInvestimentos(serie) {
  const values = serie(investimentoDoMes);
  const folha = serie(_previdenciaDoMes);
  const lancado = serie(r => (r.investimento?.spent || 0) - (r.investimento?.payroll || 0));
  const temFolha = _temValor(folha);
  const rubricas = _rubricasDoDestino(serie, _previdenciaDoMes, 'investment');
  if (!temFolha || !_temValor(lancado)) {
    const linha = { key: 'inv', origin: temFolha ? 'payroll' : 'transaction', values, groups: [] };
    const cats = temFolha ? _rubricasDaLinha(values, rubricas) : undefined;
    return cats ? { ...linha, cats } : linha;
  }
  const cats = [
    { cat: 'Aporte lançado', labelKey: 'invested', origin: 'transaction', values: lancado },
    _comRubricas({ cat: 'Descontado no holerite', labelKey: 'investedPayroll', origin: 'payroll',
      values: folha }, rubricas),
  ];
  return { key: 'inv', origin: 'transaction', values,
    groups: [{ key: 'synthetic:investment', grp: 'Investimentos', origin: 'transaction', values, cats }] };
}

/**
 * Outras transferências aberta no consignado e no restante, que somam o total.
 * Mês sem total, ou com folha casada em parte, fica sem valor em todas as partes;
 * no segundo caso a média delas não cobre os meses da do total e é omitida.
 * @param {(pick: (report: any) => number) => Array<number|null>} serie
 * @param {Array<number|null>} totais variação não explicada pelo saldo, por mês
 * @returns {object[]|undefined} `undefined` sem consignado separável no período
 */
function partesDeTransferencias(serie, totais) {
  const inseparavel = serie(r => Number(_consignadoInseparavel(r)));
  const porCampo = campo => serie(r => _consignadoInseparavel(r) ? 0 : _saidaDeConsignado(r, campo));
  const comValor = [
    { cat: 'Amortização do consignado', labelKey: 'amortization',
      values: porCampo('consignadoPrincipal') },
    { cat: 'Consignado: composição desconhecida', labelKey: 'unknownLoan',
      values: porCampo('consignadoSemComposicao') },
  ].filter(parte => _temValor(parte.values));
  if (!comValor.length) return undefined;
  const semValor = totais.map((total, i) => total == null || inseparavel[i] === 1);
  const semMedia = totais.some((total, i) => total != null && inseparavel[i] === 1);
  const folha = comValor.map(parte => ({ ...parte, origin: 'payroll',
    values: parte.values.map((v, i) => semValor[i] ? null : v) }));
  const values = totais.map((total, i) => semValor[i] ? null
    : folha.reduce((resto, parte) => resto - (parte.values[i] ?? 0), total));
  const partes = [...folha, { cat: 'Demais transferências', labelKey: 'restTransfers',
    origin: 'transaction', values }];
  return semMedia ? partes.map(parte => ({ ...parte, noAverage: true })) : partes;
}

/** Só a parte conciliada que já aparece com a natureza correta nas transações. */
function _consignadoLancado(report, payroll) {
  const posted = report.payroll?.loanPosted;
  return posted ? posted.charges + posted.principal + posted.unknown + (posted.unknownExpense ?? 0)
    : payroll.regularLoanRecorded;
}

/**
 * Fecho dos descontos do holerite no mês: descontos do salário =
 * Fixos + Investimentos + consignado + o que já está lançado no orçamento. O que o
 * cálculo não conhece sai como diferença não explicada.
 * @param {any} report relatório mensal
 * @returns {{retained: number,
 *   terms: {key: string, amount: number}[]}|null} `null` sem folha casada por inteiro, sem os
 *   campos (ausência não é zero) ou quando o total daqui diverge do de "Ver cálculo"
 */
function fechoDaFolha(report) {
  const payroll = report?.income?.payroll;
  if (payroll?.state !== 'regular' || payroll.holdbacksComplete !== true
    || !Number.isFinite(report.income.resultReceived)) return null;
  const retained = payroll.matchedRegularRetentions;
  if (retained !== _descontosEmFolha(report)) return null;
  const parts = [
    ['fixed', report.fixos?.payroll?.total],
    ['investment', report.investimento?.payroll ?? 0],
    ['payrollPension', report.payroll?.pensionOutsidePillar?.regular ?? 0],
    ['amortization', report.fixos?.payroll?.consignadoPrincipal],
    ['unknownLoan', report.fixos?.payroll?.consignadoSemComposicao],
    ['pensionRecorded', payroll.regularPensionRecorded],
    ['loanRecorded', _consignadoLancado(report, payroll)],
  ];
  if (parts.some(([, amount]) => !Number.isFinite(amount))) return null;
  const terms = parts.filter(([, amount]) => amount !== 0)
    .map(([key, amount]) => ({ key, amount }));
  const unexplained = terms.reduce((rest, term) => rest - term.amount, retained);
  if (unexplained !== 0) terms.push({ key: 'unexplained', amount: unexplained });
  return terms.length ? { retained, terms } : null;
}

module.exports = { receitaDoMes, fontesDaFolha, gruposDeDescontos, investimentoDoMes, linhaDeInvestimentos,
  partesDeTransferencias, fechoDaFolha };
