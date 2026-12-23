'use strict';
require('./_setup');

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = path.join(os.tmpdir(), `captura-http-test-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { writeParameters } = require('./_setup');
writeParameters();

const { startTestServer, req, login } = require('./_http-helpers.js');
const { createCapturaStore, hashToken } = require('../actual/captura-store.js');
const { createCaptura } = require('../daemon/captura.js');
const { estado: estadoCaptura, RL_MAX } = require('../daemon/captura-http.js');
const { ROUTES } = require('../daemon/http.js');
const { dbFor } = require('./_documentos');

const AGORA = new Date('2026-09-20T15:00:00.000Z');
let store;
let writes;
let jaImportada;
let agoraAtual;

function montarServico() {
  const filePath = path.join(fs.mkdtempSync(path.join(TMP, 'captura-')), 'captura.json');
  store = createCapturaStore({ filePath, db: dbFor(filePath), onWarning: () => {} });
  writes = [];
  jaImportada = null;
  agoraAtual = AGORA;
  const servico = createCaptura({
    store,
    settings: () => ({ valorMax: 500000, diasSemPar: 5 }),
    contas: () => [
      { id: 'acc-1', rotulo: 'Conta B', papel: 'cartao' },
      { id: 'acc-2', rotulo: 'Conta Corrente A', papel: 'corrente' },
    ],
    agora: () => agoraAtual,
    nota: () => 'Wallet',
    sincronizar: async () => {},
    jaImportada: async () => jaImportada,
    importadas: () => new Set(),
    repararTxIds: async () => ({ corrigidos: 0, ambiguos: 0, ausentes: 0 }),
    gravar: async (contaId, compra) => {
      writes.push({ contaId, compra: { ...compra } });
      return 'tx-' + writes.length;
    },
  });
  estadoCaptura.servico = servico;
  return servico;
}

function compra(extra = {}) {
  return { origem: 'wallet', valor: 'R$ 12,34', estabelecimento: 'Padaria do Bairro',
    cartao: 'Cartão Roxo', nome: 'Ana', data: '2026-09-19T12:00:00-03:00',
    id: 'iphone-a-1', ...extra };
}

beforeEach(() => { montarServico(); estadoCaptura.limiter.reset(); });

async function post(port, pathname, body, headers = {}) {
  const r = await req(port, pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { ...r, json: r.body ? JSON.parse(r.body) : null };
}

// /api/ping responde só { ok: true }: sem dado, sem SQLite, sondagem de alcance do login.
test('as únicas rotas /api/* abertas são health, ping (sem dado algum) e a captura do aparelho', () => {
  const abertas = Object.entries(ROUTES)
    .filter(([rota, entrada]) => rota.split(' ')[1].startsWith('/api/') && !entrada.auth)
    .map(([rota]) => rota).sort();
  assert.deepEqual(abertas, ['GET /api/health', 'GET /api/ping', 'POST /api/captura']);
});

test('sem Bearer → 401 sem detalhe; token inválido e revogado também', async () => {
  const { port, stop } = await startTestServer();
  try {
    const semToken = await post(port, '/api/captura', compra());
    assert.equal(semToken.status, 401);
    assert.deepEqual(semToken.json, { ok: false });
    assert.equal(semToken.headers['www-authenticate'], 'Bearer');

    const invalido = await post(port, '/api/captura', compra(), { Authorization: 'Bearer cp_' + 'a'.repeat(43) });
    assert.equal(invalido.status, 401);

    const { token, registro } = store.createToken('iPhone');
    store.revokeToken(registro.id);
    const revogado = await post(port, '/api/captura', compra(), { Authorization: `Bearer ${token}` });
    assert.equal(revogado.status, 401);
  } finally { await stop(); }
});

test('cookie de sessão não autoriza a captura, e Bearer não autoriza as outras /api/*', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const comCookie = await post(port, '/api/captura', compra(), { Cookie: cookie });
    assert.equal(comCookie.status, 401, 'a rota do aparelho ignora sessão de browser');

    const { token } = store.createToken('iPhone');
    const comBearer = await req(port, '/api/config', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(comBearer.status, 401, 'Bearer não abre as demais rotas /api/*');

    const config = await req(port, '/api/captura/config', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(config.status, 401, 'a API da Configuração continua exigindo sessão');
  } finally { await stop(); }
});

test('compra avulsa grava e o token nunca volta numa resposta', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const r = await post(port, '/api/captura', compra(), { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200);
    assert.equal(r.json.resultado.status, 'gravada');
    assert.equal(writes.length, 1);
    assert.equal(r.body.includes(token), false, 'o Bearer nunca aparece na resposta');

    const invalida = await post(port, '/api/captura', compra({ valor: 'abc', id: 'outro' }), { Authorization: `Bearer ${token}` });
    assert.equal(invalida.status, 400);
    assert.equal(invalida.json.motivo, 'valor-invalido');
  } finally { await stop(); }
});

test('lote de pendentes off-line: cada item tem resultado e o reenvio não duplica', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const corpo = { origem: 'wallet', compras: [
      compra({ id: 'offline-1' }),
      compra({ id: 'offline-2', valor: 'R$ 20,00', estabelecimento: 'Mercado' }),
      compra({ id: 'offline-3', cartao: 'Cartão sem mapa' }),
    ] };
    const r = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.resultados.map(x => x.status), ['gravada', 'gravada', 'a-classificar']);
    assert.equal(writes.length, 2);

    const reenvio = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.deepEqual(reenvio.json.resultados.map(x => x.status), ['duplicada', 'duplicada', 'a-classificar']);
    assert.equal(writes.length, 2, 'o lote inteiro reenviado não grava nada novo');
    assert.equal(store.listPendentes().length, 1, 'a fila não duplica o item sem cartão');
  } finally { await stop(); }
});

test('lote off-line mantém compras iguais feitas em dias diferentes', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const corpo = { origem: 'wallet', compras: [
      compra({ id: 'dia-19', data: '2026-09-19T12:00:00-03:00' }),
      compra({ id: 'dia-18', data: '2026-09-18T12:00:00-03:00' }),
    ] };
    const r = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.resultados.map(x => x.status), ['gravada', 'gravada']);
    assert.equal(writes.length, 2, 'a janela de conteúdo não funde dias distintos');
  } finally { await stop(); }
});

test('duplicata por conteúdo guarda o id do aparelho para o reenvio tardio', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const a = compra({ id: 'aparelho-a' });
    const b = compra({ id: 'aparelho-b' });
    const primeira = await post(port, '/api/captura', a, { Authorization: `Bearer ${token}` });
    assert.equal(primeira.json.resultado.status, 'gravada');
    const segunda = await post(port, '/api/captura', b, { Authorization: `Bearer ${token}` });
    assert.equal(segunda.json.resultado.status, 'duplicada');
    assert.equal(writes.length, 1);

    agoraAtual = new Date(AGORA.getTime() + 3 * 60 * 1000);
    const reenvio = await post(port, '/api/captura', b, { Authorization: `Bearer ${token}` });
    assert.equal(reenvio.json.resultado.status, 'duplicada', 'o id aceito como duplicata continua idempotente');
    assert.equal(writes.length, 1, 'o reenvio tardio não grava outra transação');
  } finally { await stop(); }
});

test('compra sem id reenviada depois da janela continua duplicada', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const corpo = { origem: 'wallet', valor: 'R$ 12,34', estabelecimento: 'Padaria do Bairro',
      cartao: 'Cartão Roxo', data: '2026-09-19T12:00:00-03:00' };
    const primeira = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.equal(primeira.json.resultado.status, 'gravada');

    agoraAtual = new Date(AGORA.getTime() + 10 * 60 * 1000);
    const reenvio = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.equal(reenvio.json.resultado.status, 'duplicada', 'a data da compra é a chave estável');
    assert.equal(reenvio.json.resultado.transacaoId, 'tx-1');
    assert.equal(writes.length, 1, 'o reenvio tardio sem id não grava outra transação');
  } finally { await stop(); }
});

test('compras iguais sem id em instantes diferentes geram duas transações', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const base = { origem: 'wallet', valor: 'R$ 12,34', estabelecimento: 'Padaria do Bairro', cartao: 'Cartão Roxo' };
    const a = await post(port, '/api/captura', { ...base, data: '2026-09-19T12:00:00-03:00' }, { Authorization: `Bearer ${token}` });
    const b = await post(port, '/api/captura', { ...base, data: '2026-09-19T12:05:00-03:00' }, { Authorization: `Bearer ${token}` });
    assert.equal(a.json.resultado.status, 'gravada');
    assert.equal(b.json.resultado.status, 'gravada');
    assert.equal(writes.length, 2, 'o instante da compra separa duas compras iguais');
  } finally { await stop(); }
});

test('id do aparelho continua valendo como chave estável depois da janela', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const corpo = compra({ id: 'aparelho-fixo' });
    const primeira = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.equal(primeira.json.resultado.status, 'gravada');

    agoraAtual = new Date(AGORA.getTime() + 10 * 60 * 1000);
    const reenvio = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.equal(reenvio.json.resultado.status, 'duplicada');
    assert.equal(writes.length, 1);
  } finally { await stop(); }
});

test('lote offline sem id não grava de novo depois da janela', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const corpo = { origem: 'wallet', compras: [
      { origem: 'wallet', valor: 'R$ 12,34', estabelecimento: 'Padaria do Bairro', cartao: 'Cartão Roxo',
        data: '2026-09-19T12:00:00-03:00' },
      { origem: 'wallet', valor: 'R$ 20,00', estabelecimento: 'Mercado', cartao: 'Cartão Roxo',
        data: '2026-09-19T12:01:00-03:00' },
    ] };
    const primeira = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.deepEqual(primeira.json.resultados.map(x => x.status), ['gravada', 'gravada']);
    assert.equal(writes.length, 2);

    agoraAtual = new Date(AGORA.getTime() + 10 * 60 * 1000);
    const reenvio = await post(port, '/api/captura', corpo, { Authorization: `Bearer ${token}` });
    assert.deepEqual(reenvio.json.resultados.map(x => x.status), ['duplicada', 'duplicada']);
    assert.equal(writes.length, 2, 'o lote reenviado sem id não grava nada novo');
  } finally { await stop(); }
});

test('Configuração: remove o mapeamento do cartão com conta vazia', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    const removido = await post(port, '/api/captura/cartoes', { cartao: 'Cartão Roxo', contaId: '' }, { Cookie: cookie });
    assert.equal(removido.status, 200);
    assert.deepEqual(store.listCartoes(), []);
  } finally { await stop(); }
});

test('limite por token responde 429 depois do teto e não afeta outro token', async () => {
  const { port, stop } = await startTestServer();
  try {
    const a = store.createToken('iPhone A');
    const b = store.createToken('iPhone B');
    store.setCartao('Cartão Roxo', 'acc-1', 'Conta B');
    for (let i = 0; i < RL_MAX; i++) {
      const r = await post(port, '/api/captura', compra({ id: 'lote-' + i }), { Authorization: `Bearer ${a.token}` });
      assert.equal(r.status, 200, `pedido ${i + 1}`);
    }
    const bloqueado = await post(port, '/api/captura', compra({ id: 'lote-final' }), { Authorization: `Bearer ${a.token}` });
    assert.equal(bloqueado.status, 429);
    assert.equal(bloqueado.json.code, 'limite-de-requisicoes');
    const outro = await post(port, '/api/captura', compra({ id: 'outro-token' }), { Authorization: `Bearer ${b.token}` });
    assert.equal(outro.status, 200, 'o limite é por aparelho, não global');
  } finally { await stop(); }
});

test('fila cheia responde erro reenviável e não apaga a compra pendente do aparelho', async () => {
  const { port, stop } = await startTestServer();
  try {
    const { token } = store.createToken('iPhone');
    for (let i = 0; i < 500; i++) {
      store.addPendente({ chave: 'fila-' + i, estabelecimento: 'Loja ' + i, cartao: 'Cartão sem mapa',
        valor: -100 - i, motivo: 'cartao-sem-mapeamento', origem: 'wallet' });
    }
    const r = await post(port, '/api/captura', compra({ id: 'fora-da-fila' }), { Authorization: `Bearer ${token}` });
    assert.equal(r.status, 503);
    assert.equal(r.json.code, 'fila-cheia');
    assert.equal(r.headers['retry-after'], '300');
    assert.equal(store.listPendentes().length, 500, 'a fila não descarta a compra mais antiga');
    assert.equal(store.listPendentes()[0].estabelecimento, 'Loja 0');
  } finally { await stop(); }
});

test('Configuração: cria, lista sem o token, revoga e mapeia cartão', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const criado = await post(port, '/api/captura/tokens', { label: 'iPhone da cozinha' }, { Cookie: cookie });
    assert.equal(criado.status, 200);
    assert.match(criado.json.token, /^cp_/);
    assert.equal(criado.json.registro.label, 'iPhone da cozinha');

    const lista = await req(port, '/api/captura/config', { headers: { Cookie: cookie } });
    const payload = JSON.parse(lista.body);
    assert.equal(payload.tokens.length, 1);
    assert.equal(payload.tokens[0].label, 'iPhone da cozinha');
    assert.equal('hash' in payload.tokens[0], false);
    assert.equal(lista.body.includes(criado.json.token), false, 'o token em claro não volta na listagem');
    assert.equal(lista.body.includes(hashToken(criado.json.token)), false);

    const mapeado = await post(port, '/api/captura/cartoes', { cartao: 'Cartão Roxo', contaId: 'acc-1' }, { Cookie: cookie });
    assert.equal(mapeado.status, 200);
    const config2 = JSON.parse((await req(port, '/api/captura/config', { headers: { Cookie: cookie } })).body);
    assert.deepEqual(config2.cartoes.map(c => [c.cartao, c.contaId]), [['Cartão Roxo', 'acc-1']]);

    const revogado = await post(port, '/api/captura/tokens/revoke', { id: criado.json.registro.id }, { Cookie: cookie });
    assert.equal(revogado.status, 200);
    const depois = await post(port, '/api/captura', compra(), { Authorization: `Bearer ${criado.json.token}` });
    assert.equal(depois.status, 401);
  } finally { await stop(); }
});

test('Configuração: item sem mapeamento é lançado e sai da fila', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const { token } = store.createToken('iPhone');
    const entrada = await post(port, '/api/captura', compra({ id: 'sem-mapa' }), { Authorization: `Bearer ${token}` });
    assert.equal(entrada.json.resultado.status, 'a-classificar');

    const lancado = await post(port, '/api/captura/pendentes/lancar', {
      id: entrada.json.resultado.pendenteId, contaId: 'acc-2', mapear: true,
    }, { Cookie: cookie });
    assert.equal(lancado.status, 200);
    assert.equal(lancado.json.resultado.status, 'gravada');
    assert.equal(store.listPendentes().length, 0);
    assert.equal(store.cartaoPara('Cartão Roxo').contaId, 'acc-2');
  } finally { await stop(); }
});

test('Configuração: corpo inválido e id desconhecido têm erro próprio', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const semLabel = await post(port, '/api/captura/tokens', { label: '' }, { Cookie: cookie });
    assert.equal(semLabel.status, 400);
    const revogarInexistente = await post(port, '/api/captura/tokens/revoke', { id: 'nope' }, { Cookie: cookie });
    assert.equal(revogarInexistente.status, 404);
    const lancarInexistente = await post(port, '/api/captura/pendentes/lancar', { id: 'nope', contaId: 'acc-1' }, { Cookie: cookie });
    assert.equal(lancarInexistente.status, 404);
    const contaInvalida = await post(port, '/api/captura/cartoes', { cartao: 'X', contaId: 'nao-existe' }, { Cookie: cookie });
    assert.equal(contaInvalida.status, 400);
  } finally { await stop(); }
});
