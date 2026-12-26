'use strict';
// @ts-check
// Patrimônio em três recortes para `independencia_financeira`: líquido total (o mesmo de
// `patrimonio`), financeiro e elegível, com o motivo de cada conta fora. A inclusão e a
// exclusão por ID valem só para a chamada.

const C = require('./ferramentas/comum.js');
const config = require('../config/config.js');
const patrimonio = require('./mcp-patrimonio.js');
const { accountType } = require('../actual/account-type.js');
const { accountCurrency } = require('../lib/utils.js');

const SEM_COTACAO = 'conta em USD sem cotação: não convertida';
const POR_PAPEL = Object.freeze({
  patrimonio: 'imóvel ou outro bem',
  fgts: 'FGTS: indisponível para retirada',
  previdencia: 'previdência: acesso futuro',
});
const SEM_PAPEL = 'fora do orçamento e sem papel configurado: tipo desconhecido';

/** Entrada da configuração pela mesma regra de `accountType`: ID primeiro, rótulo depois. */
function configurada(id, name) {
  const contas = config.actualBudget.contas || [];
  return contas.find((/** @type {any} */ c) => c.id === id)
    ?? contas.find((/** @type {any} */ c) => String(c.rotulo || '').toLowerCase() === name.toLowerCase());
}

/** Contas com tipo, papel e saldo em centavos de BRL; `cents: null` quando desconhecido. */
function classificar(data) {
  const accounts = patrimonio.accountsOf(data);
  const rate = data.ptax?.value > 0 ? data.ptax.value : null;
  const usd = patrimonio.usdAllocations(accounts, rate);
  const fora = new Set((data.accounts.offBudget || []).map((/** @type {any} */ a) => a.id));
  return accounts.map((/** @type {any} */ account) => {
    const { id, name } = account;
    const entrada = configurada(id, name);
    const emUsd = accountCurrency(name) === 'USD';
    const conhecido = Number.isFinite(account.balance) && !(emUsd && !rate);
    return { id, name, tipo: accountType(name, id), papel: entrada?.papel ?? null,
      semPapel: !entrada && fora.has(id), semCotacao: emUsd && !rate,
      cents: !conhecido ? null : emUsd ? usd.get(id) : account.balance };
  });
}

/** Por que a conta fica fora do elegível por padrão; null quando entra. */
function motivoPadrao(conta) {
  if (POR_PAPEL[conta.papel]) return POR_PAPEL[conta.papel];
  if (conta.tipo === 'loan') return 'empréstimo ou financiamento: dívida não abatida';
  return conta.semPapel && conta.tipo === 'checking' ? SEM_PAPEL : null;
}

function motivoDeExclusao(conta, incluir, excluir) {
  if (excluir.has(conta.id)) return 'excluída nesta chamada';
  const padrao = incluir.has(conta.id) ? null : motivoPadrao(conta);
  return padrao ?? (conta.semCotacao ? SEM_COTACAO : null);
}

/** Soma com cobertura: saldo não lido anula o total; USD sem cotação fica fora e marca parcial. */
function somar(contas) {
  const semValor = contas.filter(c => c.cents === null);
  const cobertura = { status: !semValor.length ? 'completa' : 'parcial',
    ...(semValor.length ? { contasSemValor: semValor.map(c => c.id) } : {}) };
  if (semValor.some(c => !c.semCotacao)) {
    return { cents: null, motivo: 'há conta sem saldo lido', cobertura: { ...cobertura, status: 'indisponivel' } };
  }
  return { cents: contas.reduce((total, c) => total + (c.cents ?? 0), 0),
    motivo: semValor.length ? SEM_COTACAO : null, cobertura };
}

function conferirIds(contas, incluir, excluir) {
  const conhecidos = new Set(contas.map(c => c.id));
  const estranho = [...incluir, ...excluir].find(id => !conhecidos.has(id));
  if (estranho !== undefined) {
    throw C.toolError(`invalid_arguments: conta desconhecida: ${C.sanitize(estranho).slice(0, 60)}; use listar_contas`);
  }
}

const publicar = conta => ({ id: conta.id, name: conta.name, tipo: conta.tipo, saldo: C.reais(conta.cents) });

function recortes(contas, incluir, excluir) {
  const comMotivo = contas.map(conta => ({ conta, motivo: motivoDeExclusao(conta, incluir, excluir) }));
  // Excluída só por falta de cotação continua sendo elegível: o total sai parcial.
  const elegiveis = comMotivo.filter(item => !item.motivo || item.motivo === SEM_COTACAO);
  // Falta de cotação não tira a conta do elegível: o aporte para ela continua chegando.
  const destinos = new Map(comMotivo.map(({ conta, motivo }) =>
    [conta.id, motivo === SEM_COTACAO ? null : motivo]));
  const emprestimos = contas.filter(c => c.tipo === 'loan' && !incluir.has(c.id));
  const divida = somar(emprestimos);
  return {
    destinos,
    elegivel: somar(elegiveis.map(item => item.conta)),
    financeiro: somar(contas.filter(c => c.papel !== 'patrimonio' && c.tipo !== 'loan')),
    dividaNaoAbatida: { ...divida, cents: divida.cents === null ? null : 0 - divida.cents },
    contasConsideradas: comMotivo.filter(item => !item.motivo).map(item => publicar(item.conta)),
    contasExcluidas: comMotivo.filter(item => item.motivo)
      .map(item => ({ ...publicar(item.conta), motivo: item.motivo })),
  };
}

const semLeitura = () => ({ cents: null, motivo: 'dados da tela Contas indisponíveis',
  cobertura: { status: 'indisponivel' } });

/** Lê a tela Contas uma vez e devolve os três recortes em centavos.
 * @param {any} sources @param {{incluirContas?: string[], excluirContas?: string[]}} args */
async function lerPatrimonio(sources, args) {
  const incluir = new Set(args.incluirContas ?? []);
  const excluir = new Set(args.excluirContas ?? []);
  if ([...incluir].some(id => excluir.has(id))) {
    throw C.toolError('invalid_arguments: a mesma conta está em incluirContas e excluirContas');
  }
  let data;
  try { data = await sources.contas(); } catch { data = null; }
  if (!data?.accounts) {
    return { liquidoTotal: semLeitura(), elegivel: semLeitura(), financeiro: semLeitura(),
      dividaNaoAbatida: semLeitura(), destinos: new Map(), contasConsideradas: null, contasExcluidas: null };
  }
  const contas = classificar(data);
  conferirIds(contas, incluir, excluir);
  const tela = /** @type {{netWorth?: number|null}} */ (await patrimonio.run({ ...sources, contas: async () => data }));
  const liquido = typeof tela.netWorth === 'number' ? Math.round(tela.netWorth * 100) : null;
  const semCotacao = contas.filter(c => c.semCotacao).map(c => c.id);
  return { ...recortes(contas, incluir, excluir), liquidoTotal: { cents: liquido,
    motivo: liquido === null ? 'há conta sem saldo lido' : semCotacao.length ? SEM_COTACAO : null,
    cobertura: liquido === null ? { status: 'indisponivel' }
      : semCotacao.length ? { status: 'parcial', contasSemValor: semCotacao } : { status: 'completa' } } };
}

module.exports = { lerPatrimonio };
