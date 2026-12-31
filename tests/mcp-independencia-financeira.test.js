'use strict';
// Aceite da ferramenta `independencia_financeira` com dados fictícios.

require('./_setup');
const { writeParameters } = require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { fatosReais, blocoGenerico } = require('../daemon/pergunte-blocos.js');

writeParameters({ contas: [
  { id: 'cc', rotulo: 'Banco Aurora' },
  { id: 'card', rotulo: 'Cartão Aurora', papel: 'cartao' },
  { id: 'inv', rotulo: 'Corretora', papel: 'investimento' },
  { id: 'res', rotulo: 'Cofre', papel: 'reserva' },
  { id: 'casa', rotulo: 'Apartamento', papel: 'patrimonio' },
  { id: 'fgts', rotulo: 'FGTS', papel: 'fgts' },
  { id: 'prev', rotulo: 'Previdência', papel: 'previdencia' },
  { id: 'fin', rotulo: 'Financiamento', papel: 'emprestimo' },
  { id: 'usd', rotulo: 'Reserva USD', papel: 'investimento' },
] });

const HOJE = '2026-06-12';
const MESES = ['2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
  '2026-01', '2026-02', '2026-03', '2026-04', '2026-05'];
const conta = (id, name, balance, offbudget = false) => ({ id, name, balance, offbudget });

/** Saldos em centavos. Elegível padrão: 10.000 − 2.000 + 100.000 + 30.000 = 138.000 (+ USD). */
const contas = () => ({
  onBudget: [conta('cc', 'Banco Aurora', 1000000), conta('card', 'Cartão Aurora', -200000)],
  offBudget: [conta('inv', 'Corretora', 10000000, true), conta('res', 'Cofre', 3000000, true),
    conta('casa', 'Apartamento', 50000000, true), conta('fgts', 'FGTS', 4000000, true),
    conta('prev', 'Previdência', 6000000, true), conta('fin', 'Financiamento', -30000000, true)],
});

/** 12 meses fechados: despesa de R$ 18.000, receita de R$ 20.000 e aporte de R$ 2.000 por mês. */
/** @param {Record<string, any>} [opcoes] */
function fontes({ accounts = contas(), ptax = null, caixa = {}, ...over } = {}) {
  return {
    today: () => HOJE,
    plano: async month => ({ month, regime: 'closed',
      income: { effective: 2000000, pillarBase: 2000000, resultReceived: 2000000, receivedRaw: 2000000,
        basis: 'received', pillarBaseKind: 'received' },
      expenses: { total: 1800000 }, fixos: { spent: 0 },
      investimento: { accountId: 'inv', netFlow: 200000 }, reserva: { accountId: 'res', netFlow: 0 },
      payroll: null }),
    cashMonth: async month => (month in caixa ? caixa[month] : { receita: 2000000, despesa: 1800000 }),
    debtService: async () => ({ debtMonthly: 150000, debtOutsideCashExpense: 100000, incomeMonthly: 2000000 }),
    contas: async () => ({ month: '2026-06', accounts, ptax,
      netWorthHistory: { '2026-05': 1000000 } }),
    ...over,
  };
}

const rodar = (args = {}, over = {}) => runTool(fontes(over), 'independencia_financeira', args);
const excluida = (r, id) => r.patrimonio.contasExcluidas.find(c => c.id === id);
const comUsd = () => {
  const accounts = contas();
  accounts.offBudget.push(conta('usd', 'Reserva USD', 100000, true));
  return accounts;
};

test('sem premissas, o que é medido sai e o que é simulado fica null com motivo', async () => {
  const r = await rodar();
  assert.equal(r.metodologia, 'independencia-financeira/1');
  assert.deepEqual(r.janela, { meses: 12, de: '2025-06', ate: '2026-05' });
  assert.deepEqual(r.premissas, { taxaRetirada: null, retornoReal: null });
  assert.equal(r.custoDeVidaAnual.valor, 216000);
  assert.equal(r.custoDeVidaAnual.natureza, 'measured');
  assert.equal(r.aporteAnual.valor, 24000);
  assert.equal(r.taxaDeAportes.valor, 0.1);
  assert.equal(r.patrimonio.elegivel.valor, 138000);
  for (const chave of ['meta', 'progresso', 'retiradaMensalPotencial', 'prazo']) {
    const item = r.simulacao[chave];
    assert.equal(item.natureza, 'simulated', chave);
    assert.equal(item.valor ?? item.anos ?? null, null, chave);
    assert.match(item.motivo, /taxaRetirada/, chave);
  }
});

test('com as premissas, meta, progresso, retirada e prazo saem como simulação', async () => {
  const { simulacao } = await rodar({ taxaRetirada: 0.04, retornoReal: 0.05 });
  assert.equal(simulacao.meta.valor, 5400000);
  assert.equal(simulacao.progresso.valor, 0.025556);
  assert.equal(simulacao.retiradaMensalPotencial.valor, 460);
  assert.equal(simulacao.prazo.estado, 'calculado');
  assert.ok(simulacao.prazo.anos > 0);
  assert.ok(simulacao.avisos.some(aviso => /retorno constante.*sequência/.test(aviso)));
});

test('todo campo declara natureza, fórmula, fontes, corte e cobertura, sem texto cortado', async () => {
  const r = await rodar({ taxaRetirada: 0.04, retornoReal: 0.05 });
  const campos = [r.custoDeVidaAnual, r.aporteAnual, r.taxaDeAportes,
    ...Object.values(r.foraDoCustoDeVida), r.patrimonio.liquidoTotal, r.patrimonio.financeiro,
    r.patrimonio.elegivel, r.patrimonio.dividaNaoAbatida, r.aporteElegivelAnual,
    r.aporteForaDoElegivel, r.aporteDestinoDesconhecido, r.simulacao.meta, r.simulacao.progresso,
    r.simulacao.retiradaMensalPotencial, r.simulacao.prazo];
  for (const campo of campos) {
    assert.ok(['measured', 'estimated', 'simulated'].includes(campo.natureza), JSON.stringify(campo));
    assert.ok(campo.formula && campo.fontes.length, JSON.stringify(campo));
    assert.equal(campo.corte, HOJE);
    assert.ok(['completa', 'parcial', 'indisponivel'].includes(campo.cobertura.status));
  }
  const tool = TOOLS.find(item => item.name === 'independencia_financeira');
  const texto = JSON.stringify([r, tool.description, tool.inputSchema]);
  assert.doesNotMatch(texto, /segur|garant|suficien|…/i);
});

for (const [nome, caixa] of [['falha de leitura', null], ['sem movimento no razão', { receita: 0, despesa: 0 }]]) {
  test(`mês ausente na janela (${nome}) anula o custo de vida e é listado`, async () => {
    const r = await rodar({ taxaRetirada: 0.04, retornoReal: 0.05 }, { caixa: { '2025-09': caixa } });
    assert.equal(r.custoDeVidaAnual.valor, null);
    assert.deepEqual(r.custoDeVidaAnual.cobertura.mesesAusentes, ['2025-09']);
    assert.equal(r.simulacao.meta.valor, null);
  });
}

test('mês sem movimento não vira serviço da dívida zero', async () => {
  const r = await rodar({}, { caixa: { '2025-09': { receita: 0, despesa: 0 } },
    debtService: async () => ({ debtMonthly: 0, debtOutsideCashExpense: 0, incomeMonthly: 0 }) });
  assert.equal(r.foraDoCustoDeVida.servicoDaDivida.valor, null);
  assert.deepEqual(r.foraDoCustoDeVida.servicoDaDivida.cobertura.mesesAusentes, ['2025-09']);
});

test('janela menor é anualizada e marcada como estimada', async () => {
  const r = await rodar({ janelaMeses: 3 }, { caixa: { '2025-09': null } });
  assert.deepEqual(r.janela, { meses: 3, de: '2026-03', ate: '2026-05' });
  assert.equal(r.custoDeVidaAnual.valor, 216000);
  assert.equal(r.custoDeVidaAnual.natureza, 'estimated');
});

test('limites de entrada inválidos são recusados', async () => {
  for (const args of [{ taxaRetirada: 0 }, { taxaRetirada: 4 }, { retornoReal: -0.9 }, { retornoReal: 5 },
    { janelaMeses: 2 }, { janelaMeses: 13 }, { janelaMeses: 6.5 }, { incluirContas: ['nada'] },
    { excluirContas: ['nada'] }, { incluirContas: ['casa'], excluirContas: ['casa'] }]) {
    await assert.rejects(rodar(args), /invalid_arguments/, JSON.stringify(args));
  }
});

test('imóvel, FGTS, previdência e empréstimo ficam fora com motivo', async () => {
  const r = await rodar();
  assert.deepEqual(r.patrimonio.contasExcluidas.map(c => c.id).sort(), ['casa', 'fgts', 'fin', 'prev']);
  assert.match(excluida(r, 'casa').motivo, /imóvel/);
  assert.match(excluida(r, 'fgts').motivo, /FGTS/);
  assert.match(excluida(r, 'prev').motivo, /previdência/);
  assert.match(excluida(r, 'fin').motivo, /dívida não abatida/);
  assert.equal(r.patrimonio.dividaNaoAbatida.valor, 300000);
  assert.equal(r.patrimonio.financeiro.valor, 238000);
  assert.equal(r.patrimonio.liquidoTotal.valor, 438000);
});

test('inclusão e exclusão por ID valem só para a chamada', async () => {
  const sources = fontes();
  const r = await runTool(sources, 'independencia_financeira',
    { incluirContas: ['fgts', 'fin'], excluirContas: ['res'] });
  assert.equal(r.patrimonio.elegivel.valor, -152000);
  assert.match(excluida(r, 'res').motivo, /nesta chamada/);
  assert.equal(r.patrimonio.dividaNaoAbatida.valor, 0);
  const depois = await runTool(sources, 'independencia_financeira', {});
  assert.equal(depois.patrimonio.elegivel.valor, 138000);
});

test('conta fora do orçamento sem papel configurado não entra sem pedido', async () => {
  const accounts = contas();
  accounts.offBudget.push(conta('x', 'Terreno', 900000, true));
  const r = await rodar({}, { accounts });
  assert.match(excluida(r, 'x').motivo, /sem papel/);
  assert.equal(r.patrimonio.elegivel.valor, 138000);
  const incluida = await rodar({ incluirContas: ['x'] }, { accounts });
  assert.equal(incluida.patrimonio.elegivel.valor, 147000);
});

test('saldo ausente em conta elegível anula o elegível, nunca conta como zero', async () => {
  const accounts = contas();
  accounts.onBudget[0].balance = null;
  const r = await rodar({ taxaRetirada: 0.04, retornoReal: 0.05 }, { accounts });
  assert.equal(r.patrimonio.elegivel.valor, null);
  assert.deepEqual(r.patrimonio.elegivel.cobertura.contasSemValor, ['cc']);
  assert.equal(r.patrimonio.liquidoTotal.valor, null);
  assert.equal(r.simulacao.progresso.valor, null);
  assert.equal(r.simulacao.prazo.anos, null);
  assert.equal(r.simulacao.meta.valor, 5400000);
});

test('USD com cotação entra convertido; sem cotação fica fora e a cobertura é parcial', async () => {
  const com = await rodar({}, { accounts: comUsd(), ptax: { value: 5, refDate: '2026-06-11' } });
  assert.equal(com.patrimonio.elegivel.valor, 143000);
  assert.equal(com.patrimonio.elegivel.cobertura.status, 'completa');
  const sem = await rodar({ taxaRetirada: 0.04 }, { accounts: comUsd() });
  assert.equal(sem.patrimonio.elegivel.valor, 138000);
  assert.equal(sem.patrimonio.elegivel.cobertura.status, 'parcial');
  assert.equal(sem.simulacao.progresso.cobertura.status, 'parcial');
  assert.match(excluida(sem, 'usd').motivo, /sem cotação/);
  assert.equal(excluida(sem, 'usd').saldo, null);
});

test('tela Contas indisponível não vira patrimônio zero', async () => {
  const r = await rodar({ taxaRetirada: 0.04 }, { contas: async () => { throw new Error('falha'); } });
  assert.equal(r.patrimonio.elegivel.valor, null);
  assert.equal(r.patrimonio.liquidoTotal.valor, null);
  assert.equal(r.simulacao.progresso.valor, null);
  assert.equal(r.patrimonio.contasConsideradas, null);
  assert.equal(r.patrimonio.contasExcluidas, null);
});

test('serviço da dívida fica ao lado; transferência não vira despesa', async () => {
  const r = await rodar();
  assert.equal(r.foraDoCustoDeVida.servicoDaDivida.valor, 12000);
  assert.equal(r.foraDoCustoDeVida.transferencias.valor, null);
  assert.equal(r.custoDeVidaAnual.valor, 216000);
  const sem = await rodar({}, { debtService: async () => null });
  assert.equal(sem.foraDoCustoDeVida.servicoDaDivida.valor, null);
  assert.equal(sem.custoDeVidaAnual.valor, 216000);
});

test('despesa, aporte e patrimônio líquido iguais aos das ferramentas de origem', async () => {
  const over = { caixa: { '2026-01': { receita: 2000000, despesa: 1234567 } } };
  const sources = fontes(over);
  const r = await runTool(sources, 'independencia_financeira', {});
  const indicadores = await runTool(sources, 'indicadores_financeiros', { de: MESES[0], ate: MESES[11] });
  const soma = ler => Math.round(indicadores.rows.reduce((t, row) => t + ler(row.indicadores), 0) * 100) / 100;
  assert.equal(r.custoDeVidaAnual.valor, soma(i => i.capacidadeDeCaixa.componentes.despesaDeCaixa));
  assert.equal(r.aporteAnual.valor, soma(i => i.taxaDeAportes.numerador));
  const patrimonio = await runTool(sources, 'patrimonio', {});
  assert.equal(r.patrimonio.liquidoTotal.valor, patrimonio.netWorth);
});

test('bloco e fatos do Pergunte: dinheiro em reais e razões em percentual', async () => {
  const r = await rodar({ taxaRetirada: 0.04, retornoReal: 0.05 });
  const fatos = fatosReais(r, 'independencia_financeira');
  assert.equal(fatos.simulacao.meta.valor, 'R$ 5.400.000,00');
  assert.equal(fatos.simulacao.progresso.valor, '2,6%');
  assert.equal(fatos.taxaDeAportes.valor, '10%');
  assert.equal(typeof fatos.simulacao.prazo.anos, 'number');
  const bloco = blocoGenerico('independencia_financeira', r);
  assert.equal(bloco.linhas.length, 8);
});

/** Mês com R$ 2.000 na corretora e a previdência do holerite, em centavos, ainda não lançada.
 * `itens` são os descontos com a conta de destino, como `buildPayrollMonth` os publica.
 * @param {{regular?: number, extra?: number, conta?: string|null, corretora?: number, cofre?: number,
 *   itens?: {valor: number, conta: string|null}[]}} [opcoes] */
function comPrevidencia({ regular = 100000, extra = 50000, conta: destino = 'prev', itens,
  corretora = 200000, cofre = 0 } = {}) {
  const investmentItems = itens ?? [regular, extra].filter(Boolean).map(valor => ({ valor, conta: destino }));
  return { plano: async month => ({ ...await fontes().plano(month),
    investimento: { accountId: 'inv', netFlow: corretora + regular, payroll: regular,
      payrollExtraordinary: extra },
    reserva: { accountId: 'res', netFlow: cofre },
    payroll: { investmentItems } }) };
}
const PREMISSAS = { taxaRetirada: 0.04, retornoReal: 0.05 };
const somaDasParcelas = r => r.aporteElegivelAnual.valor + r.aporteForaDoElegivel.valor
  + r.aporteDestinoDesconhecido.valor;

test('o prazo usa só o aporte que chega ao elegível; a previdência aparece ao lado', async () => {
  const over = comPrevidencia();
  const r = await rodar(PREMISSAS, over);
  assert.equal(r.aporteAnual.valor, 42000);
  assert.equal(r.aporteElegivelAnual.valor, 24000);
  assert.equal(r.aporteForaDoElegivel.valor, 18000);
  assert.deepEqual(r.aporteForaDoElegivel.parcelas,
    [{ valor: 18000, motivo: 'previdência: acesso futuro', contas: ['prev'] }]);
  assert.equal(r.aporteDestinoDesconhecido.valor, 0);
  assert.equal(somaDasParcelas(r), r.aporteAnual.valor);
  assert.equal(r.simulacao.prazo.anos, (await rodar(PREMISSAS)).simulacao.prazo.anos);
  const indicadores = await runTool(fontes(over), 'indicadores_financeiros',
    { de: MESES[0], ate: MESES[11] });
  const soma = indicadores.rows.reduce((t, row) => t + row.indicadores.taxaDeAportes.numerador, 0);
  assert.equal(r.aporteAnual.valor, soma + 6000, 'o aporte soma a previdência extraordinária');
  assert.equal(r.taxaDeAportes.valor, 0.15, 'a taxa, como a de Relatórios, não a conta');
});

test('previdência incluída por ID conta no aporte e no patrimônio', async () => {
  const r = await rodar({ ...PREMISSAS, incluirContas: ['prev'] }, comPrevidencia());
  assert.equal(r.patrimonio.elegivel.valor, 198000);
  assert.equal(r.aporteElegivelAnual.valor, 42000);
  assert.equal(r.aporteForaDoElegivel.valor, 0);
});

test('excluir a corretora ou o cofre tira o aporte que vai para eles', async () => {
  const over = comPrevidencia({ cofre: 30000 });
  const semCorretora = await rodar({ excluirContas: ['inv'] }, over);
  assert.equal(semCorretora.aporteElegivelAnual.valor, 3600);
  assert.equal(somaDasParcelas(semCorretora), semCorretora.aporteAnual.valor);
  const semCofre = await rodar({ excluirContas: ['res'] }, over);
  assert.equal(semCofre.aporteElegivelAnual.valor, 24000);
});

test('previdência já lançada na conta de investimento sai uma vez só com a conta', async () => {
  // Lançada: já está no fluxo da conta, nada da folha é somado de novo.
  const over = comPrevidencia({ regular: 0, extra: 0, itens: [{ valor: 100000, conta: 'inv' }] });
  const r = await rodar({ excluirContas: ['inv'] }, over);
  assert.equal(r.aporteAnual.valor, 24000);
  assert.equal(r.aporteElegivelAnual.valor, 0);
  assert.equal(r.aporteForaDoElegivel.valor, 24000);
});

test('parte com destino desconhecido marca parcial e diz o sentido do erro', async () => {
  const r = await rodar(PREMISSAS, comPrevidencia({ conta: null }));
  assert.equal(r.aporteElegivelAnual.valor, 24000);
  assert.equal(r.aporteElegivelAnual.cobertura.status, 'parcial');
  assert.match(r.aporteElegivelAnual.motivo, /pode ser maior/);
  assert.equal(r.aporteDestinoDesconhecido.valor, 18000);
  assert.equal(r.simulacao.prazo.cobertura.status, 'parcial');
  assert.match(r.simulacao.prazo.motivo, /prazo.*menor/);
});

test('sem nenhum destino conhecido, aporte elegível e prazo saem null', async () => {
  const semDestino = [comPrevidencia({ conta: null, corretora: 0 }),
    comPrevidencia({ itens: [], corretora: 0 })];
  for (const over of semDestino) {
    const r = await rodar(PREMISSAS, over);
    assert.equal(r.aporteElegivelAnual.valor, null);
    assert.equal(r.aporteForaDoElegivel.valor, null);
    assert.equal(r.aporteDestinoDesconhecido.valor, 18000);
    assert.equal(r.simulacao.prazo.anos, null);
    assert.equal(r.simulacao.prazo.estado, 'indisponivel');
  }
  const semContas = await rodar(PREMISSAS, { contas: async () => { throw new Error('falha'); } });
  assert.equal(semContas.aporteElegivelAnual.valor, null);
});

test('sem previdência, o aporte elegível é o aporte total', async () => {
  const r = await rodar(PREMISSAS);
  assert.equal(r.aporteElegivelAnual.valor, r.aporteAnual.valor);
  assert.equal(r.aporteElegivelAnual.cobertura.status, 'completa');
  assert.equal(r.aporteForaDoElegivel.valor, 0);
  assert.equal(r.aporteDestinoDesconhecido.valor, 0);
});

test('mês sem leitura anula também o aporte elegível', async () => {
  const r = await rodar({}, { caixa: { '2025-09': { receita: 0, despesa: 0 } },
    plano: async month => ({ month, income: { effective: 0 }, investimento: { netFlow: 0 },
      reserva: { netFlow: 0 } }) });
  assert.equal(r.aporteElegivelAnual.valor, null);
  assert.equal(r.aporteDestinoDesconhecido.valor, null);
});

const DEPENDE = 'conta em USD sem cotação: não convertida; a conclusão depende do saldo que falta';

/** Parcial pelo patrimônio: conta sem valor, ressalva no motivo e cada razão inteira. */
function parcialPeloPatrimonio(item, ...razoes) {
  assert.equal(item.motivo, DEPENDE);
  assert.equal(item.cobertura.status, 'parcial');
  assert.deepEqual(item.cobertura.contasSemValor, ['usd']);
  assert.equal(item.cobertura.motivos.length, razoes.length);
  razoes.forEach((razao, i) => assert.match(item.cobertura.motivos[i], razao));
  assert.doesNotMatch(JSON.stringify(item), /…/);
}
const COTACAO = /conclusão depende do saldo que falta/;

/** Conta em USD sem cotação; as demais elegíveis zeradas, salvo o cartão; sem aporte. */
function semSubtotal(cartao = 0) {
  const accounts = comUsd();
  for (const c of [...accounts.onBudget, ...accounts.offBudget.filter(a => ['inv', 'res'].includes(a.id))]) {
    c.balance = c.id === 'card' ? cartao : 0;
  }
  return { accounts, plano: async month => ({ ...await fontes().plano(month),
    investimento: { accountId: 'inv', netFlow: 0 }, reserva: { accountId: 'res', netFlow: 0 } }) };
}

test('prazo inalcançável com patrimônio parcial não sai como conclusão definitiva', async () => {
  const { simulacao } = await rodar(PREMISSAS, semSubtotal());
  assert.equal(simulacao.prazo.estado, 'inalcancavel');
  parcialPeloPatrimonio(simulacao.prazo, /não chega à meta/, COTACAO);
  parcialPeloPatrimonio(simulacao.progresso, COTACAO);
  parcialPeloPatrimonio(simulacao.retiradaMensalPotencial, COTACAO);
});

test('patrimônio negativo parcial marca o prazo e a retirada sem valor', async () => {
  const { simulacao } = await rodar(PREMISSAS, semSubtotal(-200000));
  assert.equal(simulacao.prazo.estado, 'patrimonio_negativo');
  assert.equal(simulacao.retiradaMensalPotencial.valor, null);
  parcialPeloPatrimonio(simulacao.prazo, /negativo/, COTACAO);
  parcialPeloPatrimonio(simulacao.retiradaMensalPotencial, /negativo/, COTACAO);
});

test('incerteza do patrimônio e do aporte aparecem juntas no prazo', async () => {
  const { simulacao } = await rodar(PREMISSAS, { accounts: comUsd(), ...comPrevidencia({ conta: null }) });
  assert.equal(simulacao.prazo.estado, 'calculado');
  parcialPeloPatrimonio(simulacao.prazo, COTACAO, /prazo.*menor/);
});

test('premissa ausente com patrimônio parcial não vira parcial', async () => {
  const semTaxa = (await rodar({}, semSubtotal())).simulacao;
  for (const item of [semTaxa.progresso, semTaxa.retiradaMensalPotencial, semTaxa.prazo]) {
    assert.deepEqual(item.cobertura, { status: 'indisponivel' });
    assert.equal(item.motivo, 'premissa taxaRetirada não informada');
  }
  const { prazo } = (await rodar({ taxaRetirada: 0.04 }, semSubtotal())).simulacao;
  assert.deepEqual(prazo.cobertura, { status: 'indisponivel' });
  assert.equal(prazo.motivo, 'premissa retornoReal não informada');
});
