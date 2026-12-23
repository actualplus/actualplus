'use strict';
// @ts-check
// Ferramenta MCP `holerite`: último holerite e o histórico de líquidos, com a disponibilidade
// e a conferência contra o extrato. O detalhe por competência fica em `75-holerite-detalhe.js`.

const C = require('../comum.js');

const definicoes = [
  { name: 'holerite', title: 'Holerites e histórico de líquidos', description: 'Último holerite importado (líquido, poupança, FGTS) e o histórico de líquidos por mês, um por competência e tipo. Cada linha do histórico traz disponibilidade (data agendada do crédito) e a conferência do líquido contra o extrato: status (ok, divergent, missing, pending, upcoming ou noDate), credit (valor do crédito encontrado) e difference (crédito menos líquido); status null quando o extrato não pôde ser lido. Só o holerite mensal entra na projeção de caixa (substitui o valor do agendamento de salário): holerite fora do mensal não entra na projeção (abono, PLR, 13º), mas a conferência acompanha o seu crédito. O líquido do último vem só do holerite mensal; fgtsBalance é o valor informado no holerite (contribuições acumuladas), não o saldo da conta FGTS, que tem saques e rendimentos; fgtsBalanceMonth é a competência desse valor. Para rubricas, bases e totais de um holerite (ex.: explicar uma variação do IRRF), use holerite_detalhe.',
    inputSchema: { type: 'object', properties: { cursor: C.CURSOR }, required: [], additionalProperties: false },
    outputSchema: C.objectOut({ latest: { type: ['object', 'null'] }, ...C.PAGED }) },
];

async function payslip(sources, args) {
  const offset = C.decodeCursor(args.cursor);
  const data = await sources.holerite();
  const history = data.history || [];
  const checks = data.conference?.items ?? [];
  const rows = history.map(item => {
    const check = checks.find(entry => entry.month === item.month && entry.tipo === item.type && (entry.parcela ?? null) === (item.parcel ?? null));
    return { month: item.month, type: item.type, parcel: item.parcel ?? null, net: C.reais(item.net), savings: C.reais(item.savings?.total),
      disponibilidade: item.disponibilidade ?? check?.date ?? null, status: check?.status ?? null,
      credit: check?.credit ? C.reais(check.credit.amount) : null, difference: Number.isFinite(check?.difference) ? C.reais(check.difference) : null };
  });
  const monthly = data.latest && rows.find(row => row.month === data.latest.month && row.type === 'mensal');
  const latest = data.latest ? { month: data.latest.month, net: monthly?.net ?? null,
    savings: C.reais(data.latest.savings?.total), fgts: C.reais(data.latest.savings?.fgts),
    fgtsBalance: data.latest.fgtsBalance ? C.reais(data.latest.fgtsBalance.valor) : null,
    fgtsBalanceMonth: data.latest.fgtsBalance?.month ?? null } : null;
  return { latest, ...C.page(rows, offset) };
}

module.exports = { definicoes, executores: { holerite: payslip }, argsDeTeste: { holerite: {} } };
