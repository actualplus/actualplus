'use strict';
// Itens que são vistas da mesma conexão (mesmas contas na Pluggy): nome da instituição,
// uma linha só na lista e nenhuma conta lida em dobro.
const { writeParameters, baseParameters } = require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const utils = require('../lib/utils.js');
const api = require('../pluggy/api.js');
const conectar = require('../pluggy/conectar.js');
const { atualizarContas } = require('../pluggy/contas.js');
const { bancoDaConta, bancoPorCompe } = require('../pluggy/compe.js');
const { agruparItens, itensDistintos, idsDuplicados, itensParaVinculo, nomeDeExibicao } = require('../pluggy/conexoes.js');
const { resolvePluggyItems } = require('../pluggy/items.js');
const { loadParameters } = require('../lib/parameters.js');
const { buildIdentityCandidatesView } = require('../actual/identity.js');
const { esquecerDocumentos } = require('./_documentos.js');

const id = n => `00000000-0000-4000-8000-00000000000${n}`;
const [CAIXA, MP, NOVA_CAIXA, NOVO_MP, AVULSO] = [1, 2, 3, 4, 5].map(id);

const conta = (contaId, bank, type = 'BANK') => ({
  id: contaId, name: contaId, type, institution: 'MeuPluggy', bank, last4: null, balance: 1, currency: 'BRL',
});
const CONTAS_CAIXA = [conta('cx-1', 'Caixa Econômica Federal'), conta('cx-2', 'Caixa Econômica Federal'),
  conta('cx-cartao', null, 'CREDIT')];
const CONTAS_MP = [conta('mp-1', 'Mercado Pago'), conta('mp-cartao', null, 'CREDIT')];
const CATALOGO = [
  { id: CAIXA, institutionName: 'Caixa' }, { id: MP, institutionName: 'Mercado Pago (antigo)' },
];
const CONECTOR = { [CAIXA]: 619, [MP]: 606, [NOVA_CAIXA]: 200, [NOVO_MP]: 200, [AVULSO]: 200 };

const antigo = () => ({ institutionName: 'MeuPluggy', accounts: [], updatedAt: '2026-12-01T00:00:00.000Z' });
const semBank = contas => contas.map(c => ({ ...c, bank: undefined }));

/** Estado de partida: catálogo antigo e itens do botão gravados como "MeuPluggy".
 * @param {{itemIds?: string[], catalogo?: typeof CATALOGO, conexoes?: Record<string, any>,
 *   vinculos?: Record<string, string>}} [opcoes] */
function preparar({ itemIds = [NOVA_CAIXA, NOVO_MP], catalogo = CATALOGO, conexoes, vinculos = {} } = {}) {
  const p = baseParameters();
  p.pluggy = { clientId: 'cid', clientSecret: 'csecret', itemIds, vinculos };
  writeParameters(p);
  config.reloadParameters();
  utils.saveState({
    pluggyItemsCatalog: catalogo.length ? { items: catalogo, discoveredAt: '2026-12-01T00:00:00.000Z' } : null,
    pluggyConexoes: conexoes ?? {
      [NOVA_CAIXA]: { ...antigo(), accounts: semBank(CONTAS_CAIXA) },
      [NOVO_MP]: { ...antigo(), accounts: semBank(CONTAS_MP) },
    },
  });
}

/** API da Pluggy em memória; `falham` lista itens cuja leitura de contas cai. */
function dublar(contas, { falham = [], identidades = {} } = {}) {
  api.getItemStatus = async itemId => ({ id: itemId, status: 'UPDATED',
    connector: { id: CONECTOR[itemId], name: CONECTOR[itemId] === 200 ? 'MeuPluggy' : 'Banco' } });
  api.listarContasDoItem = async itemId => {
    if (falham.includes(itemId)) throw new Error('fora do ar');
    return contas[itemId] ?? [];
  };
  conectar._deps.refreshHealth = async () => {};
  conectar._deps.podarSaude = () => {};
  const consultasIdentidade = [];
  const identidade = require('../pluggy/identity.js');
  identidade.fetchItemIdentity = async itemId => {
    consultasIdentidade.push(itemId);
    const resposta = identidades[itemId];
    if (resposta instanceof Error) throw resposta;
    return resposta ?? null;
  };
  return { consultasIdentidade };
}

const CENARIO = { [CAIXA]: CONTAS_CAIXA, [MP]: CONTAS_MP, [NOVA_CAIXA]: CONTAS_CAIXA, [NOVO_MP]: CONTAS_MP };
const cache = () => utils.loadState().pluggyConexoes;
const nomes = () => Object.fromEntries(resolvePluggyItems().map(i => [i.id, i.institutionName]));

test('COMPE: o banco vem do transferNumber; código ausente ou desconhecido não vira nome', () => {
  assert.equal(bancoPorCompe('352'), 'Santander CTVM');
  assert.equal(bancoPorCompe(352), 'Santander CTVM');
  assert.equal(bancoPorCompe('999'), null);
  assert.equal(bancoPorCompe(null), null);
  assert.equal(bancoDaConta({ bankData: { transferNumber: '104/0001/12345-6' } }), 'Caixa Economica Federal');
  assert.equal(bancoDaConta({ bankData: { transferNumber: '323/0001/1' } }), 'Mercado Pago');
  assert.equal(bancoDaConta({ bankData: { transferNumber: '352/0001/1' } }), 'Santander CTVM');
  assert.equal(bancoDaConta({ bankData: { transferNumber: '999/0001/1' } }), null);
  assert.equal(bancoDaConta({ bankData: null }), null);
  assert.equal(bancoDaConta({}), null);
});

test('mesmas contas: uma linha por conexão, com o nome do item antigo, e os gravados são corrigidos', async () => {
  preparar();
  dublar(CENARIO);
  await atualizarContas();

  const linhas = conectar.listarConexoes([]);
  assert.deepEqual(linhas.map(l => [l.itemId, l.institutionName, l.accounts.length]),
    [[CAIXA, 'Caixa', 3], [MP, 'Mercado Pago (antigo)', 2]]);
  assert.deepEqual(linhas.map(l => [l.renewItemId, l.grouped, l.removable]),
    [[NOVA_CAIXA, true, true], [NOVO_MP, true, true]]);
  assert.equal(cache()[NOVA_CAIXA].institutionName, 'Caixa');
  assert.equal(cache()[NOVO_MP].institutionName, 'Mercado Pago (antigo)');
  assert.equal(nomes()[NOVA_CAIXA], 'Caixa');

  await atualizarContas();
  assert.equal(conectar.listarConexoes([]).length, 2);
  assert.equal(nomes()[NOVO_MP], 'Mercado Pago (antigo)');
});

test('item sem correspondente: nome pelo COMPE, várias instituições juntas, e MeuPluggy sem pista', async () => {
  preparar({ catalogo: [], itemIds: [NOVA_CAIXA, NOVO_MP, AVULSO], conexoes: {} });
  dublar({
    [NOVA_CAIXA]: CONTAS_CAIXA,
    [NOVO_MP]: [conta('a', 'Mercado Pago'), conta('b', 'Caixa Econômica Federal')],
    [AVULSO]: [conta('so-cartao', null, 'CREDIT')],
  });
  await atualizarContas();

  assert.deepEqual(nomes(), {
    [NOVA_CAIXA]: 'Caixa Econômica Federal',
    [NOVO_MP]: 'Mercado Pago, Caixa Econômica Federal',
    [AVULSO]: 'MeuPluggy',
  });
  assert.deepEqual(conectar.listarConexoes([])[1].institutions, ['Mercado Pago', 'Caixa Econômica Federal']);
});

test('item de conector próprio sem nome não vira MeuPluggy nem perde o rótulo', async () => {
  preparar({ catalogo: [], itemIds: [CAIXA], conexoes: {} });
  dublar({ [CAIXA]: [{ ...conta('x', null), institution: 'Banco Próprio' }] });
  await atualizarContas();
  assert.equal(nomes()[CAIXA], 'Banco Próprio');
});

test('leitura de contas que falha ou volta vazia mantém o que já estava gravado', async () => {
  preparar();
  dublar({ [NOVO_MP]: [] }, { falham: [NOVA_CAIXA, CAIXA, MP] });
  await atualizarContas();
  assert.equal(cache()[NOVA_CAIXA].accounts.length, 3);
  assert.equal(cache()[NOVO_MP].accounts.length, 2);
  assert.equal(cache()[CAIXA], undefined);
});

test('contas contidas agrupam; contidas em duas conexões ficam separadas; sem contas nunca agrupa', () => {
  const itens = ['a', 'b', 'c', 'd', 'e'].map(i => ({ id: i, institutionName: i }));
  const doc = (/** @type {Record<string, string[]>} */ contasPorItem) => /** @type {any} */ ( Object.fromEntries(Object.entries(contasPorItem)
    .map(([i, ids]) => [i, { accounts: ids.map(x => ({ id: x })) }])));
  const grupos = (/** @type {Record<string, string[]>} */ cache) => agruparItens(itens, doc(cache)).map(g => g.membros.map(m => m.id));
  assert.deepEqual(grupos({ a: ['1'], b: ['1', '2'], c: [], d: [] }), [['b', 'a'], ['c'], ['d'], ['e']]);
  assert.deepEqual(grupos({ a: ['1', '2'], b: ['1', '3'], c: ['1'] }), [['a'], ['b'], ['c'], ['d'], ['e']]);
});

test('itens distintos, duplicados e candidatos a vínculo de investimento', async () => {
  preparar();
  dublar(CENARIO);
  await atualizarContas();
  const itens = resolvePluggyItems();
  assert.deepEqual(itensDistintos(itens, cache()).map(i => i.id), [CAIXA, MP]);
  assert.deepEqual([...idsDuplicados(itens, cache())].sort(), [NOVA_CAIXA, NOVO_MP]);
  assert.deepEqual(itensParaVinculo(itens, cache(), []).map(i => i.id), [CAIXA, MP]);
  assert.deepEqual(itensParaVinculo(itens, cache(), [NOVA_CAIXA]).map(i => i.id), [NOVA_CAIXA, MP]);
});

test('remover conexão agrupada tira só o item do Actual+ e preserva os vínculos das contas que ficam', async () => {
  preparar({ vinculos: { 'cx-1': 'b-caixa', 'mp-1': 'b-mp' } });
  dublar(CENARIO);
  await atualizarContas();

  const feito = conectar.removerItem(CAIXA, undefined);
  assert.deepEqual(feito, { removed: true, itemIds: [NOVA_CAIXA] });
  assert.deepEqual(loadParameters().data.pluggy.itemIds, [NOVO_MP]);
  assert.deepEqual(loadParameters().data.pluggy.vinculos, { 'cx-1': 'b-caixa', 'mp-1': 'b-mp' });
  assert.deepEqual(utils.loadState().pluggyItemsCatalog.items.map(i => i.id), [CAIXA, MP]);
  const caixa = conectar.listarConexoes([])[0];
  assert.deepEqual([caixa.itemId, caixa.institutionName, caixa.grouped], [CAIXA, 'Caixa', false]);
});

test('registrar item novo já nasce com o nome do banco', async () => {
  preparar({ catalogo: [], itemIds: [], conexoes: {} });
  dublar({ [NOVA_CAIXA]: CONTAS_CAIXA });
  await conectar.registrarItem(NOVA_CAIXA, undefined);
  assert.equal(cache()[NOVA_CAIXA].institutionName, 'Caixa Econômica Federal');
  assert.equal(cache()[NOVA_CAIXA].connectorId, 200);
});

test('espelho sem contas registra só o nome da instituição pela identidade (COMPE das contas)', async () => {
  preparar({ catalogo: [], itemIds: [], conexoes: {} });
  const { consultasIdentidade } = dublar({ [AVULSO]: [] }, { identidades: {
    [AVULSO]: {
      name: 'Fulano de Tal', document: '123.456.789-00', taxNumber: '12345678000199',
      emails: ['fulano@example.com'], phoneNumbers: [{ number: '11999998888' }],
      addresses: [{ city: 'Recife', street: 'Rua Secreta' }],
      financialRelationships: {
        procurators: [{ name: 'Procurador Secreto' }],
        accounts: [
          { compeCode: '352', number: '987654', branchCode: '0001', name: 'Conta Secreta' },
          { compeCode: '352' },
          { compeCode: '999' },
        ],
      },
    },
  } });
  await conectar.registrarItem(AVULSO, undefined);

  assert.deepEqual(consultasIdentidade, [AVULSO]);
  assert.equal(cache()[AVULSO].bancoIdentidade, 'Santander CTVM');
  assert.equal(cache()[AVULSO].bancoIdentidadeCompe, '352');
  assert.equal(nomes()[AVULSO], 'Santander CTVM');
  assert.equal(conectar.listarConexoes([]).find(l => l.itemId === AVULSO).institutionName, 'Santander CTVM');
  assert.deepEqual(Object.keys(cache()[AVULSO]).sort(),
    ['accounts', 'bancoIdentidade', 'bancoIdentidadeCompe', 'connectorId', 'institutionName', 'updatedAt']);
  const estado = JSON.stringify(cache());
  for (const privado of ['Fulano de Tal', '123.456.789-00', '12345678000199', 'fulano@example.com',
    '11999998888', 'Recife', 'Rua Secreta', 'Procurador Secreto', '987654', 'Conta Secreta']) {
    assert.equal(estado.includes(privado), false, `não pode persistir ${privado}`);
  }
});

test('reler contas de espelho sem contas busca identidade uma vez e grava o nome derivado', async () => {
  preparar({
    catalogo: [{ id: AVULSO, institutionName: 'MeuPluggy' }],
    itemIds: [AVULSO],
    conexoes: {
      [AVULSO]: { institutionName: 'MeuPluggy', accounts: [], connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const { consultasIdentidade } = dublar({ [AVULSO]: [] }, { identidades: {
    [AVULSO]: { financialRelationships: { accounts: [{ compeCode: '352' }] } },
  } });
  await atualizarContas();
  assert.deepEqual(consultasIdentidade, [AVULSO]);
  assert.equal(cache()[AVULSO].bancoIdentidade, 'Santander CTVM');
  assert.equal(nomes()[AVULSO], 'Santander CTVM');

  await atualizarContas();
  assert.deepEqual(consultasIdentidade, [AVULSO]);
  assert.equal(cache()[AVULSO].bancoIdentidade, 'Santander CTVM');
  assert.equal(nomes()[AVULSO], 'Santander CTVM');
});

test('cache antigo só com o nome recalcula o COMPE uma vez e resolve o nome pelo catálogo atual', async () => {
  preparar({
    catalogo: [{ id: AVULSO, institutionName: 'MeuPluggy' }],
    itemIds: [AVULSO],
    conexoes: {
      [AVULSO]: { institutionName: 'MeuPluggy', accounts: [], connectorId: 200,
        bancoIdentidade: 'Toro Investimentos', updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const { consultasIdentidade } = dublar({ [AVULSO]: [] }, { identidades: {
    [AVULSO]: { financialRelationships: { accounts: [{ compeCode: '352' }] } },
  } });
  assert.equal(nomes()[AVULSO], 'Toro Investimentos');

  await atualizarContas();
  assert.deepEqual(consultasIdentidade, [AVULSO]);
  assert.equal(cache()[AVULSO].bancoIdentidade, 'Santander CTVM');
  assert.equal(cache()[AVULSO].bancoIdentidadeCompe, '352');
  assert.equal(nomes()[AVULSO], 'Santander CTVM');
  assert.equal(conectar.listarConexoes([])[0].institutionName, 'Santander CTVM');

  await atualizarContas();
  assert.deepEqual(consultasIdentidade, [AVULSO]);
  assert.equal(cache()[AVULSO].bancoIdentidade, 'Santander CTVM');
  assert.equal(cache()[AVULSO].bancoIdentidadeCompe, '352');
});

test('nome gravado com COMPE em cache acompanha o catálogo atual sem chamar a identidade', async () => {
  preparar({
    catalogo: [{ id: AVULSO, institutionName: 'MeuPluggy' }],
    itemIds: [AVULSO],
    conexoes: {
      [AVULSO]: { institutionName: 'MeuPluggy', accounts: [], connectorId: 200,
        bancoIdentidade: 'Toro Investimentos', bancoIdentidadeCompe: '352',
        updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const { consultasIdentidade } = dublar({ [AVULSO]: [] }, {
    identidades: { [AVULSO]: new Error('não deveria consultar a API') },
  });
  assert.equal(nomes()[AVULSO], 'Santander CTVM');
  assert.equal(conectar.listarConexoes([])[0].institutionName, 'Santander CTVM');

  await atualizarContas();
  assert.deepEqual(consultasIdentidade, []);
  assert.equal(cache()[AVULSO].bancoIdentidade, 'Santander CTVM');
  assert.equal(cache()[AVULSO].bancoIdentidadeCompe, '352');
  assert.equal(nomes()[AVULSO], 'Santander CTVM');
});

test('identidade com COMPE fora da tabela ou dois COMPEs diferentes mantém o rótulo atual', async () => {
  /** @type {Array<[string, Array<{compeCode:string}>]>} */
  const casos = [
    ['fora da tabela', [{ compeCode: '999' }]],
    ['dois COMPEs', [{ compeCode: '352' }, { compeCode: '341' }]],
  ];
  for (const [nome, contas] of casos) {
    preparar({
      catalogo: [{ id: AVULSO, institutionName: 'MeuPluggy' }],
      itemIds: [AVULSO],
      conexoes: {
        [AVULSO]: { institutionName: 'MeuPluggy', accounts: [], connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
      },
    });
    const { consultasIdentidade } = dublar({ [AVULSO]: [] }, { identidades: {
      [AVULSO]: { financialRelationships: { accounts: contas } },
    } });
    await atualizarContas();
    assert.deepEqual(consultasIdentidade, [AVULSO], nome);
    assert.equal(cache()[AVULSO].bancoIdentidade, undefined, nome);
    assert.equal(nomes()[AVULSO], 'MeuPluggy', nome);
    assert.equal(conectar.listarConexoes([])[0].institutionName, 'MeuPluggy', nome);
  }
});

test('identidade indisponível segue sem nome, sem lançar e mantém o rótulo atual', async () => {
  preparar({
    catalogo: [{ id: AVULSO, institutionName: 'MeuPluggy' }],
    itemIds: [AVULSO],
    conexoes: {
      [AVULSO]: { institutionName: 'MeuPluggy', accounts: [], connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const { consultasIdentidade } = dublar({ [AVULSO]: [] }, {
    identidades: { [AVULSO]: new Error('403 não autorizado') },
  });
  await assert.doesNotReject(() => atualizarContas());
  assert.deepEqual(consultasIdentidade, [AVULSO]);
  assert.equal(cache()[AVULSO].bancoIdentidade, undefined);
  assert.equal(nomes()[AVULSO], 'MeuPluggy');
  assert.equal(conectar.listarConexoes([])[0].institutionName, 'MeuPluggy');
});

test('apelido continua prevalecendo sobre o nome derivado pela identidade', () => {
  preparar({
    catalogo: [{ id: AVULSO, institutionName: 'MeuPluggy' }],
    itemIds: [AVULSO],
    conexoes: {
      [AVULSO]: { institutionName: 'MeuPluggy', alias: 'Minha corretora', accounts: [],
        connectorId: 200, bancoIdentidade: 'Toro Investimentos', updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  assert.equal(nomes()[AVULSO], 'Toro Investimentos');
  const linha = conectar.listarConexoes([])[0];
  assert.deepEqual([linha.alias, linha.institutionName], ['Minha corretora', 'Minha corretora']);
});

test('candidato de identidade não lista MeuPluggy ao lado da instituição', () => {
  const candidato = (/** @type {string[]} */ nomesDeItens) => ({ digits: '00000000000', documentType: 'CPF', institutionNames: nomesDeItens,
    firstSeenAt: '2026-12-01T00:00:00.000Z', dismissed: false });
  const view = buildIdentityCandidatesView(/** @type {any} */ ({ candidates: {
    a: candidato(['Caixa', 'MeuPluggy']), b: candidato(['MeuPluggy']),
  } }));
  assert.deepEqual(view.map(v => v.institutionNames), [['Caixa'], ['MeuPluggy']]);
});

/** Pipeline com as leituras por item trocadas por dublês que anotam o que foi pedido. */
function pipelineComDubles({
  empresta = /** @type {(i: string) => any[]} */ (() => []),
  status = /** @type {(i: string) => any} */ (() => ({ status: 'UPDATED', executionStatus: null })),
} = {}) {
  const lidos = { status: [], consentimentos: [], emprestimos: [], identidade: [] };
  const trocar = (modulo, funcoes) => Object.assign(require(modulo), funcoes);
  trocar('../pluggy/consents.js', {
    fetchItemStatus: async i => { lidos.status.push(i); return status(i); },
    fetchItemConsents: async i => { lidos.consentimentos.push(i); return []; },
    fetchItemAuthorization: async () => null,
    fetchOwnAuthorization: async i => ({ expiresAt: i === NOVA_CAIXA ? '2027-12-01T00:00:00.000Z' : null, expired: false }),
  });
  trocar('../pluggy/loans.js', { fetchItemLoans: async i => { lidos.emprestimos.push(i); return empresta(i); } });
  trocar('../pluggy/identity.js', { fetchItemIdentity: async i => { lidos.identidade.push(i); return null; } });
  delete require.cache[require.resolve('../orchestration/pipeline.js')];
  const pipeline = require('../orchestration/pipeline.js');
  pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: true });
  const fase = nome => pipeline.PHASES.find(f => f.name === nome).fn;
  return { pipeline, lidos, loans: fase('loansCheck'), identity: fase('identityCheck') };
}

test('leituras complementares: cada conexão uma vez, com a autorização do item MeuPluggy', async () => {
  esquecerDocumentos('consent-health');
  esquecerDocumentos('loans');
  preparar();
  dublar(CENARIO);
  const { pipeline, lidos, loans, identity } = pipelineComDubles();
  const { consentHealthStore } = require('../actual/consent-health-store.js');
  const ctx = {};

  await pipeline.doConsentHealthCheck(ctx);
  await loans(ctx);
  await identity(ctx);

  assert.deepEqual(lidos.status, [CAIXA, MP]);
  assert.deepEqual(lidos.emprestimos, [CAIXA, MP]);
  assert.deepEqual(lidos.identidade, [CAIXA, MP]);
  assert.deepEqual([...ctx.consentHealth.keys()], [CAIXA, MP]);
  assert.equal(ctx.consentHealth.get(CAIXA).authorizationExpiresAt, '2027-12-01T00:00:00.000Z');
  assert.equal(consentHealthStore.read().items[NOVA_CAIXA], undefined);
});

test('dívida já gravada no item duplicado sai quando o item principal a devolve; senão, fica', async () => {
  esquecerDocumentos('consent-health');
  esquecerDocumentos('loans');
  preparar();
  dublar(CENARIO);
  await atualizarContas();
  const emprestimo = { ipocCode: 'IPOC-1', type: 'PERSONAL_CREDIT',
    payments: { contractOutstandingBalance: 1000 } };
  const { loans } = pipelineComDubles({ empresta: i => (i === CAIXA ? [emprestimo] : []) });
  const { loansStore } = require('../actual/loans-store.js');
  const { normalizeLoan } = require('../actual/loans.js');
  const gravado = itemId => [normalizeLoan({ raw: emprestimo, itemId, institutionName: 'MeuPluggy' })];
  loansStore.recordBatch({ attemptedAt: '2026-12-01T00:00:00.000Z', failures: new Map(),
    successes: new Map([[NOVA_CAIXA, gravado(NOVA_CAIXA)], [NOVO_MP, gravado(NOVO_MP)]]) });

  await loans({});

  assert.equal(loansStore.read().items[NOVA_CAIXA].loans.length, 0);
  assert.equal(loansStore.read().items[NOVO_MP].loans.length, 1);
});

test('contrato do item duplicado que o principal não devolveu permanece na visão de dívidas', async () => {
  esquecerDocumentos('consent-health');
  esquecerDocumentos('loans');
  preparar();
  dublar(CENARIO);
  await atualizarContas();
  const contrato = (ipocCode, saldo) => ({ ipocCode, type: 'PERSONAL_CREDIT',
    payments: { contractOutstandingBalance: saldo } });
  const A = contrato('IPOC-A', 1000);
  const B = contrato('IPOC-B', 500);
  const { loans } = pipelineComDubles({ empresta: i => (i === CAIXA ? [A] : []) });
  const { loansStore } = require('../actual/loans-store.js');
  const { normalizeLoan, buildDebtsView } = require('../actual/loans.js');
  loansStore.recordBatch({ attemptedAt: '2026-12-01T00:00:00.000Z', failures: new Map(),
    successes: new Map([[NOVA_CAIXA, [A, B].map(raw => normalizeLoan({ raw, itemId: NOVA_CAIXA, institutionName: 'MeuPluggy' }))]]) });

  await loans({});

  assert.deepEqual(loansStore.read().items[NOVA_CAIXA].loans.map(l => l.id), ['IPOC-B']);
  const view = buildDebtsView(loansStore.read(), []);
  assert.deepEqual(view.map(v => v.loan.id).sort(), ['IPOC-A', 'IPOC-B']);
});

test('contrato ativo no item duplicado some da visão quando o principal o devolve quitado', async () => {
  esquecerDocumentos('consent-health');
  esquecerDocumentos('loans');
  preparar();
  dublar(CENARIO);
  await atualizarContas();
  const contrato = (ipocCode, saldo) => ({ ipocCode, type: 'PERSONAL_CREDIT',
    payments: { contractOutstandingBalance: saldo } });
  const { loans } = pipelineComDubles({ empresta: i => (i === CAIXA ? [contrato('IPOC-1', 0)] : []) });
  const { loansStore } = require('../actual/loans-store.js');
  const { normalizeLoan, buildDebtsView } = require('../actual/loans.js');
  const gravados = [contrato('IPOC-1', 1000), contrato('IPOC-2', 500)]
    .map(raw => normalizeLoan({ raw, itemId: NOVA_CAIXA, institutionName: 'MeuPluggy' }));
  loansStore.recordBatch({ attemptedAt: '2026-12-01T00:00:00.000Z', failures: new Map(),
    successes: new Map([[NOVA_CAIXA, gravados]]) });

  await loans({});

  assert.deepEqual(loansStore.read().items[NOVA_CAIXA].loans.map(l => l.id), ['IPOC-2']);
  assert.deepEqual(loansStore.read().items[CAIXA].loans, []);
  assert.deepEqual(buildDebtsView(loansStore.read(), []).map(v => v.loan.id), ['IPOC-2']);
});

test('espelho com mais contas: saúde e consentimento vêm do original e empréstimo desatualizado preserva cache', async () => {
  esquecerDocumentos('consent-health');
  esquecerDocumentos('loans');
  preparar();
  const contaExtra = conta('cx-3', 'Caixa Econômica Federal');
  dublar({
    [CAIXA]: CONTAS_CAIXA,
    [MP]: CONTAS_MP,
    [NOVA_CAIXA]: [...CONTAS_CAIXA, contaExtra],
    [NOVO_MP]: CONTAS_MP,
  });
  await atualizarContas();
  const stale = { status: 'UPDATED', executionStatus: 'PARTIAL_SUCCESS',
    staleProducts: [{ product: 'loans', lastUpdatedAt: null }] };
  const { pipeline, lidos, loans } = pipelineComDubles({
    status: i => (i === CAIXA ? stale : { status: 'UPDATED', executionStatus: 'SUCCESS', staleProducts: [] }),
    empresta: () => [],
  });
  const { loansStore } = require('../actual/loans-store.js');
  const { normalizeLoan } = require('../actual/loans.js');
  const emprestimo = { ipocCode: 'IPOC-1', type: 'PERSONAL_CREDIT',
    payments: { contractOutstandingBalance: 1000 } };
  loansStore.recordBatch({ attemptedAt: '2026-12-01T00:00:00.000Z', failures: new Map(),
    successes: new Map([[NOVA_CAIXA,
      [normalizeLoan({ raw: emprestimo, itemId: NOVA_CAIXA, institutionName: 'MeuPluggy' })]]]) });
  const ctx = {};

  await pipeline.doConsentHealthCheck(ctx);

  const grupoCaixa = agruparItens(resolvePluggyItems(), cache())
    .find(g => g.membros.some(m => m.id === CAIXA));
  assert.equal(grupoCaixa.principal.id, NOVA_CAIXA);
  assert.deepEqual([...lidos.status].sort(), [CAIXA, MP].sort());
  assert.deepEqual([...lidos.consentimentos].sort(), [CAIXA, MP].sort());
  const saude = ctx.consentHealth.get(NOVA_CAIXA);
  assert.deepEqual(saude.staleProducts, [{ product: 'loans', lastUpdatedAt: null }]);
  assert.equal(saude.authorizationExpiresAt, '2027-12-01T00:00:00.000Z');

  await loans(ctx);

  assert.deepEqual(loansStore.read().items[NOVA_CAIXA].loans.map(l => l.id), ['IPOC-1']);
  assert.equal(loansStore.read().items[NOVA_CAIXA].lastAttemptState, 'unavailable');
});


test('apelido fica só de exibição: nome derivado na identidade e apelido na lista', async () => {
  preparar({
    catalogo: [{ id: CAIXA, institutionName: 'Caixa' }, { id: AVULSO, institutionName: 'MeuPluggy' }],
    itemIds: [CAIXA, AVULSO],
    conexoes: {
      [CAIXA]: { institutionName: 'Caixa', alias: 'Conta do dia a dia', accounts: CONTAS_CAIXA, connectorId: 619, updatedAt: '2026-12-01T00:00:00.000Z' },
      [AVULSO]: { institutionName: 'MeuPluggy', alias: 'Minha corretora', accounts: [], connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const itens = resolvePluggyItems();
  assert.equal(itens.find(i => i.id === CAIXA).institutionName, 'Caixa');
  assert.equal(itens.find(i => i.id === AVULSO).institutionName, 'MeuPluggy');
  const candidatos = itensParaVinculo(itens, cache(), []);
  assert.equal(candidatos.find(i => i.id === AVULSO).institutionName, 'MeuPluggy');
  const grupos = agruparItens(itens, cache());
  const avulso = itens.find(i => i.id === AVULSO);
  assert.equal(nomeDeExibicao(avulso, grupos, cache()), 'Minha corretora');
  const linhas = conectar.listarConexoes([]);
  assert.equal(linhas.find(l => l.itemId === CAIXA).institutionName, 'Conta do dia a dia');
  assert.equal(linhas.find(l => l.itemId === AVULSO).institutionName, 'Minha corretora');
});

test('gravarConexoes preserva apelido ao reescrever a cópia local de contas', async () => {
  preparar({
    catalogo: [], itemIds: [NOVA_CAIXA],
    conexoes: {
      [NOVA_CAIXA]: { institutionName: 'MeuPluggy', alias: 'Banco da família', accounts: [], connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  dublar({ [NOVA_CAIXA]: CONTAS_CAIXA });
  await atualizarContas();
  assert.equal(cache()[NOVA_CAIXA].alias, 'Banco da família');
  assert.equal(cache()[NOVA_CAIXA].institutionName, 'MeuPluggy');
  assert.equal(resolvePluggyItems().find(i => i.id === NOVA_CAIXA).institutionName, 'Caixa Econômica Federal');
  assert.equal(conectar.listarConexoes([])[0].institutionName, 'Banco da família');
});

test('gravarConexoes não sobrescreve o nome-base do espelho com o apelido do principal', async () => {
  preparar({
    catalogo: [{ id: CAIXA, institutionName: 'Caixa' }],
    itemIds: [CAIXA, NOVA_CAIXA],
    conexoes: {
      [CAIXA]: { institutionName: 'Caixa', alias: 'Conta nova',
        accounts: CONTAS_CAIXA, connectorId: 619, updatedAt: '2026-12-01T00:00:00.000Z' },
      [NOVA_CAIXA]: { institutionName: 'MeuPluggy',
        accounts: semBank(CONTAS_CAIXA.slice(0, 2)), connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  dublar(CENARIO);
  await atualizarContas();
  assert.equal(cache()[CAIXA].alias, 'Conta nova');
  assert.equal(cache()[NOVA_CAIXA].alias, undefined);
  assert.equal(cache()[NOVA_CAIXA].institutionName, 'MeuPluggy');
  assert.equal(resolvePluggyItems().find(i => i.id === NOVA_CAIXA).institutionName, 'Caixa');
});

test('apelido no espelho agrupado sob outro principal: limpar pelo principal restaura o nome de todos', () => {
  preparar({
    catalogo: [{ id: CAIXA, institutionName: 'Caixa' }],
    itemIds: [CAIXA, NOVA_CAIXA],
    conexoes: {
      [CAIXA]: { institutionName: 'Caixa', accounts: CONTAS_CAIXA, connectorId: 619, updatedAt: '2026-12-01T00:00:00.000Z' },
      [NOVA_CAIXA]: { institutionName: 'MeuPluggy', alias: 'Banco da família',
        accounts: semBank(CONTAS_CAIXA.slice(0, 2)), connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const antes = conectar.listarConexoes([])[0];
  assert.deepEqual([antes.itemId, antes.alias, antes.institutionName], [CAIXA, 'Banco da família', 'Banco da família']);

  const limpo = conectar.gravarApelido(CAIXA, null);
  assert.deepEqual(limpo, { itemId: CAIXA, alias: null });
  assert.equal(cache()[CAIXA].alias, undefined);
  assert.equal(cache()[NOVA_CAIXA].alias, undefined);
  const depois = conectar.listarConexoes([])[0];
  assert.deepEqual([depois.itemId, depois.alias, depois.institutionName], [CAIXA, null, 'Caixa']);
});

test('gravar apelido por um membro grava no principal do grupo e remove o concorrente', () => {
  preparar({
    catalogo: [{ id: CAIXA, institutionName: 'Caixa' }],
    itemIds: [CAIXA, NOVA_CAIXA],
    conexoes: {
      [CAIXA]: { institutionName: 'Caixa', accounts: CONTAS_CAIXA, connectorId: 619, updatedAt: '2026-12-01T00:00:00.000Z' },
      [NOVA_CAIXA]: { institutionName: 'MeuPluggy', alias: 'Apelido antigo',
        accounts: semBank(CONTAS_CAIXA.slice(0, 2)), connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const salvo = conectar.gravarApelido(NOVA_CAIXA, 'Conta nova');
  assert.deepEqual(salvo, { itemId: CAIXA, alias: 'Conta nova' });
  assert.equal(cache()[CAIXA].alias, 'Conta nova');
  assert.equal(cache()[NOVA_CAIXA].alias, undefined);
  const linha = conectar.listarConexoes([])[0];
  assert.deepEqual([linha.itemId, linha.alias, linha.institutionName], [CAIXA, 'Conta nova', 'Conta nova']);
});

test('apelido do principal vale para o espelho já vinculado no catálogo de investimentos', () => {
  preparar({
    catalogo: [{ id: CAIXA, institutionName: 'Caixa' }, { id: NOVA_CAIXA, institutionName: 'MeuPluggy' }],
    itemIds: [CAIXA, NOVA_CAIXA],
    conexoes: {
      [CAIXA]: { institutionName: 'Caixa', alias: 'Corretora do apelido',
        accounts: CONTAS_CAIXA, connectorId: 619, updatedAt: '2026-12-01T00:00:00.000Z' },
      [NOVA_CAIXA]: { institutionName: 'MeuPluggy',
        accounts: semBank(CONTAS_CAIXA.slice(0, 2)), connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  const itens = resolvePluggyItems();
  assert.equal(itens.find(i => i.id === NOVA_CAIXA).institutionName, 'Caixa');
  const vinculados = itensParaVinculo(itens, cache(), [NOVA_CAIXA]);
  assert.deepEqual(vinculados.map(i => i.id), [NOVA_CAIXA]);
  assert.equal(vinculados[0].institutionName, 'Caixa');
  const grupos = agruparItens(itens, cache());
  assert.equal(nomeDeExibicao(vinculados[0], grupos, cache()), 'Corretora do apelido');

  const brutos = [
    { id: CAIXA, institutionName: 'Caixa' },
    { id: NOVA_CAIXA, institutionName: 'MeuPluggy' },
  ];
  const diretos = itensParaVinculo(brutos, cache(), [NOVA_CAIXA]);
  assert.deepEqual(diretos.map(i => [i.id, i.institutionName]), [[NOVA_CAIXA, 'MeuPluggy']]);
  const gruposBrutos = agruparItens(brutos, cache());
  assert.deepEqual(diretos.map(i => nomeDeExibicao(i, gruposBrutos, cache())), ['Corretora do apelido']);
});
