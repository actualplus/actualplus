'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const TEXTOS = { cafe: 'Café', almoco: 'Almoço', lanche: 'Lanche', jantar: 'Jantar',
  padrao: 'Wallet · {{cartao}} · {{hora}}' };
const IGNORAR = ['Wallet'];

/** @param {Partial<import('../actual/captura.js').HistoricoCaptura>} extra */
function historico(extra = {}) {
  return { favorecido: 'Restaurante Exemplo', nota: null, categoria: null, ...extra };
}

// ─── Função pura ─────────────────────────────────────────────────────────────

test('histórico com maioria sugere a nota e a categoria mais frequentes', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const r = sugerirNotaECategoria({
    favorecido: 'Restaurante Exemplo',
    horario: 12,
    textos: TEXTOS,
    ignorarNotas: IGNORAR,
    historico: [
      historico({ nota: 'Almoço de trabalho', categoria: 'cat-food', categoriaNome: 'Restaurantes', grupo: 'Alimentação' }),
      historico({ favorecido: 'RESTAURANTE EXEMPLO', nota: 'Almoço de trabalho', categoria: 'cat-food', categoriaNome: 'Restaurantes', grupo: 'Alimentação' }),
      historico({ favorecido: 'restaurante exemplo', nota: 'ALMOÇO DE TRABALHO', categoria: 'cat-food', categoriaNome: 'Restaurantes', grupo: 'Alimentação' }),
      historico({ nota: 'Jantar', categoria: 'cat-food', categoriaNome: 'Restaurantes', grupo: 'Alimentação' }),
      historico({ nota: 'Almoço de trabalho', categoria: null }),
    ],
  });
  assert.deepEqual(r, { nota: 'Almoço de trabalho', categoria: 'cat-food' },
    'a nota do histórico vence o horário, mesmo com o nome sendo de comida');
});

test('histórico dividido não tem maioria: categoria fica vazia e o horário decide a nota', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const r = sugerirNotaECategoria({
    favorecido: 'Restaurante Exemplo',
    horario: 12,
    textos: TEXTOS,
    ignorarNotas: IGNORAR,
    historico: [
      historico({ nota: 'Nota A', categoria: 'cat-a' }),
      historico({ nota: 'Nota B', categoria: 'cat-b' }),
      historico({ nota: 'Nota C', categoria: 'cat-c' }),
    ],
  });
  assert.deepEqual(r, { nota: 'Almoço', categoria: null });
});

test('não-comida sem histórico ao meio-dia usa a nota padrão com cartão e horário', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const r = sugerirNotaECategoria({
    favorecido: 'Farmácia Exemplo',
    horario: 12,
    textos: TEXTOS,
    ignorarNotas: IGNORAR,
    notaPadrao: 'Wallet · Cartão Exemplo · 12:07',
    historico: [],
  });
  assert.deepEqual(r, { nota: 'Wallet · Cartão Exemplo · 12:07', categoria: null });
});

test('comida sem histórico usa o horário local em cada faixa', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const sugestao = horario => sugerirNotaECategoria({
    favorecido: 'Lanchonete Exemplo', horario, textos: TEXTOS, ignorarNotas: IGNORAR, historico: [],
  });
  assert.deepEqual(sugestao(6), { nota: 'Café', categoria: null }, '6h já é café');
  assert.deepEqual(sugestao(10), { nota: 'Café', categoria: null }, '10h ainda é café');
  assert.deepEqual(sugestao(11), { nota: 'Almoço', categoria: null }, '11h já é almoço');
  assert.deepEqual(sugestao(14), { nota: 'Almoço', categoria: null }, '14h ainda é almoço');
  assert.deepEqual(sugestao(15), { nota: 'Lanche', categoria: null }, '15h já é lanche');
  assert.deepEqual(sugestao(17), { nota: 'Lanche', categoria: null }, '17h ainda é lanche');
  assert.deepEqual(sugestao(18), { nota: 'Jantar', categoria: null }, '18h já é jantar');
  assert.deepEqual(sugestao(23), { nota: 'Jantar', categoria: null }, '23h ainda é jantar');
});

test('comida na madrugada cai na nota padrão, não em refeição', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const sugestao = horario => sugerirNotaECategoria({
    favorecido: 'Restaurante Exemplo', horario, textos: TEXTOS, ignorarNotas: IGNORAR, historico: [],
    notaPadrao: `Wallet · Cartão Exemplo · ${String(horario).padStart(2, '0')}:40`,
  });
  assert.deepEqual(sugestao(0), { nota: 'Wallet · Cartão Exemplo · 00:40', categoria: null });
  assert.deepEqual(sugestao(5), { nota: 'Wallet · Cartão Exemplo · 05:40', categoria: null });
});

test('categoria de alimentação vinda do histórico também conta como comida', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const r = sugerirNotaECategoria({
    favorecido: 'Lugar Exemplo',
    horario: 19,
    textos: TEXTOS,
    ignorarNotas: IGNORAR,
    historico: [
      historico({ favorecido: 'Lugar Exemplo', nota: 'Nota A', categoria: 'cat-food', categoriaNome: 'Restaurantes', grupo: 'Alimentação' }),
      historico({ favorecido: 'Lugar Exemplo', nota: 'Nota B', categoria: 'cat-food', categoriaNome: 'Restaurantes', grupo: 'Alimentação' }),
    ],
  });
  assert.deepEqual(r, { nota: 'Jantar', categoria: 'cat-food' });
});

test('categoria que não é de alimentação e nome neutro caem na nota padrão', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const r = sugerirNotaECategoria({
    favorecido: 'Lugar Exemplo',
    horario: 12,
    textos: TEXTOS,
    ignorarNotas: IGNORAR,
    notaPadrao: 'Wallet · Cartão Exemplo · 12:00',
    historico: [
      historico({ favorecido: 'Lugar Exemplo', nota: 'Nota A', categoria: 'cat-move', categoriaNome: 'Transporte', grupo: 'Transporte' }),
      historico({ favorecido: 'Lugar Exemplo', nota: 'Nota B', categoria: 'cat-move', categoriaNome: 'Transporte', grupo: 'Transporte' }),
    ],
  });
  assert.deepEqual(r, { nota: 'Wallet · Cartão Exemplo · 12:00', categoria: 'cat-move' });
});

test('nome de comida é reconhecido em pt-BR e en, sem casar palavra parecida', () => {
  const { ehComida, PALAVRAS_COMIDA } = require('../actual/captura.js');
  const nomes = [
    'Restaurante Exemplo', 'Lanchonete Exemplo', 'Hamburgueria Exemplo', 'Pizzaria Exemplo',
    'Padaria Exemplo', 'Cafeteria Exemplo', 'Bar Exemplo', 'Boteco Exemplo', 'Churrascaria Exemplo',
    'Sushi Exemplo', 'Sorveteria Exemplo', 'Doceria Exemplo', 'Confeitaria Exemplo', 'Pastelaria Exemplo',
    'Bistro Exemplo', 'Cantina Exemplo', 'Grill Exemplo', 'Fast Food Exemplo',
    'Coffee Shop Exemplo', 'Bakery Exemplo', 'Café Exemplo', 'Pizza Exemplo', 'Burger Exemplo',
    'Restaurant Exemplo', 'Chopp Exemplo', 'Temakeria Exemplo', 'Panificadora Exemplo',
  ];
  for (const nome of nomes) assert.equal(ehComida(nome), true, nome);
  for (const nome of ['Farmácia Exemplo', 'Posto Exemplo', 'Barbearia Exemplo', 'Livraria Exemplo']) {
    assert.equal(ehComida(nome), false, nome);
  }
  assert.ok(PALAVRAS_COMIDA.every(palavra => palavra === palavra.toLowerCase()), 'lista normalizada');
  assert.ok(PALAVRAS_COMIDA.every(palavra => !/[^\x20-\x7e]/.test(palavra)), 'sem acento');
});

test('nota Wallet, nota padrão e nota genérica de importação não viram sugestão', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  const r = sugerirNotaECategoria({
    favorecido: 'Restaurante Exemplo',
    horario: 20,
    textos: TEXTOS,
    ignorarNotas: IGNORAR,
    historico: [
      historico({ nota: 'Wallet' }),
      historico({ nota: 'Wallet' }),
      historico({ nota: 'Wallet · Cartão Exemplo · 12:00' }),
      historico({ nota: 'Wallet · Cartão Exemplo · 12:00' }),
      historico({ nota: 'Wallet · 12:00' }),
      historico({ nota: 'Wallet · 12:00' }),
      historico({ nota: 'Pagamento' }),
      historico({ nota: '   ' }),
    ],
  });
  assert.deepEqual(r, { nota: 'Jantar', categoria: null });
});

test('histórico de favorecido com palavras em outra ordem ou sem espaço alimenta a sugestão', () => {
  const { sugerirNotaECategoria } = require('../actual/captura.js');
  for (const variante of ['Alfa Mercado', 'MercadoAlfa', 'AlfaMercado']) {
    const r = sugerirNotaECategoria({
      favorecido: 'Mercado Alfa',
      horario: 12,
      textos: TEXTOS,
      ignorarNotas: IGNORAR,
      historico: [
        historico({ favorecido: variante, nota: 'Mensalidade' }),
        historico({ favorecido: variante, nota: 'Mensalidade' }),
      ],
    });
    assert.deepEqual(r, { nota: 'Mensalidade', categoria: null }, variante);
  }
});

// ─── Histórico lido do banco do orçamento ────────────────────────────────────

/** @param {{payees: any[], categorias: any[], transacoes: any[],
 *   mapeamentosPayee?: [string, string][], mapeamentosCategoria?: [string, string][]}} dados */
function bancoCom({ payees, categorias, transacoes, mapeamentosPayee = [], mapeamentosCategoria = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-sugestao-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  const grupo = db.prepare('INSERT INTO category_groups (id, name, tombstone) VALUES (?,?,0)');
  const categoria = db.prepare('INSERT INTO categories (id, name, cat_group, tombstone) VALUES (?,?,?,?)');
  const payee = db.prepare('INSERT INTO payees (id, name, tombstone) VALUES (?,?,?)');
  const payeeMap = db.prepare('INSERT INTO payee_mapping (id, targetId) VALUES (?,?)');
  const categoriaMap = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?,?)');
  const inserir = db.prepare(`INSERT INTO transactions
    (id, acct, amount, date, description, category, notes, tombstone, isParent, isChild)
    VALUES (?,?,?,?,?,?,?,0,0,0)`);
  for (const g of new Set(categorias.map(c => c.grupo))) grupo.run('g-' + g, g);
  for (const c of categorias) categoria.run(c.id, c.nome, 'g-' + c.grupo, c.tombstone ?? 0);
  for (const p of payees) payee.run(p.id, p.nome, p.tombstone ?? 0);
  for (const [id, alvo] of mapeamentosPayee) payeeMap.run(id, alvo);
  for (const [id, alvo] of mapeamentosCategoria) categoriaMap.run(id, alvo);
  for (const t of transacoes) inserir.run(t.id, t.acct || 'acc-1', t.amount ?? -1000, t.date, t.payee, t.categoria ?? null, t.nota ?? null);
  db.close();
  return { dir, dbPath };
}

/** @param {{dir: string, dbPath: string}} banco @param {() => Promise<any>} fn */
async function comBanco(banco, fn) {
  const config = require('../config/config.js');
  const anterior = config.actualBudget.directDbPath;
  const db = require('../actual/db.js');
  config.actualBudget.directDbPath = banco.dbPath;
  db.invalidateBudgetDbPathCache();
  try { return await fn(); }
  finally {
    config.actualBudget.directDbPath = anterior;
    db.invalidateBudgetDbPathCache();
    fs.rmSync(banco.dir, { recursive: true, force: true });
  }
}

function sdkFalso(chamadas, extras = {}) {
  const sdk = require('../actual/sdk.js');
  const original = sdk.loadActualAPI;
  const originalRegras = sdk.favorecidoPelasRegras;
  sdk.loadActualAPI = async () => ({
    addTransactions: async (contaId, lista) => { chamadas.push({ contaId, transacao: lista[0] }); return 'ok'; },
    sync: async () => {},
    getPayees: async () => extras.payees || [],
  });
  sdk.favorecidoPelasRegras = extras.favorecidoPelasRegras || (async () => null);
  return () => { sdk.loadActualAPI = original; sdk.favorecidoPelasRegras = originalRegras; };
}

/** @param {Partial<import('../actual/captura.js').CompraCapturada>} extra */
function compra(extra = {}) {
  return /** @type {import('../actual/captura.js').CompraCapturada} */ ({
    origem: 'wallet', id: null, valor: -1234, valorTexto: 'R$ 12,34',
    estabelecimento: 'Restaurante Exemplo', cartao: 'Cartão sintético', nome: 'Cliente',
    data: '2026-09-10T12:49:00-03:00', dia: '2026-09-10', ...extra,
  });
}

/** Store compartilhado limpo: sem cartão mapeado, a nota padrão não repete a conta. */
function limparCartoes() {
  const store = require('../actual/captura-store.js').capturaStore();
  for (const cartao of store.listCartoes()) store.setCartao(cartao.cartao, '', '');
}

test('gravarNoActual usa o histórico do favorecido (nome normalizado e últimos 12 meses)', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const banco = bancoCom({
    payees: [{ id: 'p-1', nome: 'RESTAURANTE EXEMPLO' }],
    categorias: [{ id: 'cat-food', nome: 'Restaurantes', grupo: 'Alimentação' }],
    transacoes: [
      { id: 't-1', payee: 'p-1', date: 20260901, nota: 'Almoço', categoria: 'cat-food' },
      { id: 't-2', payee: 'p-1', date: 20260903, nota: 'Almoço', categoria: 'cat-food' },
      { id: 't-3', payee: 'p-1', date: 20250801, nota: 'Almoço', categoria: 'cat-food' },
    ],
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra());
    });
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].transacao.notes, 'Almoço', 'a nota do histórico vence o horário e o nome fixo');
    assert.equal(chamadas[0].transacao.category, 'cat-food');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('favorecido renomeado pelas regras do Actual define o histórico da sugestão', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const banco = bancoCom({
    payees: [{ id: 'p-curta', nome: 'Loja Curta' }],
    categorias: [{ id: 'cat-food', nome: 'Restaurantes', grupo: 'Alimentação' }],
    transacoes: [
      { id: 't-1', payee: 'p-curta', date: 20260820, nota: 'Almoço', categoria: 'cat-food' },
      { id: 't-2', payee: 'p-curta', date: 20260827, nota: 'Almoço', categoria: 'cat-food' },
    ],
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas, {
    payees: [{ id: 'p-curta', name: 'Loja Curta' }],
    favorecidoPelasRegras: async transacao => transacao.imported_payee === 'Loja Completa' ? 'p-curta' : null,
  });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Loja Completa' }));
    });
    assert.equal(chamadas[0].transacao.notes, 'Almoço',
      'a regra encurta o nome longo do Wallet e o histórico mora no favorecido curto');
    assert.equal(chamadas[0].transacao.category, 'cat-food');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('falha ao resolver o favorecido pelas regras usa o nome bruto', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const banco = bancoCom({
    payees: [{ id: 'p-bruto', nome: 'Loja Completa' }],
    categorias: [],
    transacoes: [
      { id: 't-1', payee: 'p-bruto', date: 20260820, nota: 'Almoço' },
      { id: 't-2', payee: 'p-bruto', date: 20260827, nota: 'Almoço' },
    ],
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas, {
    payees: [{ id: 'p-bruto', name: 'Loja Completa' }],
    favorecidoPelasRegras: async () => { throw new Error('motor indisponível'); },
  });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Loja Completa' }));
    });
    assert.equal(chamadas[0].transacao.notes, 'Almoço', 'sem regras, o histórico do nome bruto continua valendo');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('histórico considera 12 meses até a data da compra, sem lançamentos posteriores', async () => {
  const banco = bancoCom({
    payees: [{ id: 'p-1', nome: 'Restaurante Exemplo' }],
    categorias: [],
    transacoes: [
      { id: 'antigo-fora', payee: 'p-1', date: 20250909, nota: 'Antigo fora' },
      { id: 'antigo-dentro', payee: 'p-1', date: 20250911, nota: 'Antigo dentro' },
      { id: 'no-dia', payee: 'p-1', date: 20260910, nota: 'No dia' },
      { id: 'posterior', payee: 'p-1', date: 20260911, nota: 'Posterior' },
      { id: 'futuro', payee: 'p-1', date: 20270115, nota: 'Futuro' },
    ],
  });
  await comBanco(banco, async () => {
    const { historicoDoFavorecido } = require('../daemon/captura.js');
    const notas = historicoDoFavorecido('Restaurante Exemplo', '2026-09-10').map(row => row.nota).sort();
    assert.deepEqual(notas, ['Antigo dentro', 'No dia'],
      'lançamentos posteriores à compra não podem puxar a sugestão');
  });
});

test('favorecido do Wallet com palavras em outra ordem acha o payee existente e o histórico', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  try {
    for (const existente of ['Alfa Mercado', 'MercadoAlfa']) {
      const banco = bancoCom({
        payees: [{ id: 'p-1', nome: existente }],
        categorias: [],
        transacoes: [
          { id: 't-1', payee: 'p-1', date: 20260820, nota: 'Mensalidade' },
          { id: 't-2', payee: 'p-1', date: 20260827, nota: 'Mensalidade' },
        ],
      });
      const chamadas = [];
      const oferecidos = [];
      const restaurar = sdkFalso(chamadas, {
        payees: [{ id: 'p-1', name: existente }],
        favorecidoPelasRegras: async transacao => { oferecidos.push(transacao.payee); return null; },
      });
      try {
        await comBanco(banco, async () => {
          const { gravarNoActual } = require('../daemon/captura.js');
          await gravarNoActual('acc-1', compra({ estabelecimento: 'Mercado Alfa' }));
        });
        assert.equal(oferecidos[0], 'p-1', `payee ${existente} reconhecido pelas regras`);
        assert.equal(chamadas[0].transacao.notes, 'Mensalidade',
          `histórico do payee ${existente} alimenta a sugestão`);
      } finally { restaurar(); }
    }
  } finally {
    config.localization.locale = localeAnterior;
  }
});

test('igualdade exata do favorecido tem prioridade sobre a chave tolerante', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({ payees: [], categorias: [], transacoes: [] });
  const chamadas = [];
  const oferecidos = [];
  const restaurar = sdkFalso(chamadas, {
    payees: [{ id: 'p-1', name: 'Alfa Mercado' }, { id: 'p-2', name: 'Mercado Alfa' }],
    favorecidoPelasRegras: async transacao => { oferecidos.push(transacao.payee); return null; },
  });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Mercado Alfa' }));
    });
    assert.equal(oferecidos[0], 'p-2', 'o nome idêntico vence os candidatos só tolerantes');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('dois favorecidos candidatos pela chave tolerante: usa o nome bruto, sem escolher', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({ payees: [], categorias: [], transacoes: [] });
  const chamadas = [];
  const oferecidos = [];
  const restaurar = sdkFalso(chamadas, {
    payees: [{ id: 'p-1', name: 'Alfa Mercado' }, { id: 'p-2', name: 'MercadoAlfa' }],
    favorecidoPelasRegras: async transacao => { oferecidos.push(transacao.payee); return null; },
  });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Mercado Alfa' }));
    });
    assert.equal(oferecidos[0], undefined, 'sem vencedor, nenhum payee é oferecido às regras');
    assert.equal(chamadas[0].transacao.notes, 'Wallet · 12:49', 'a nota cai na padrão, sem histórico escolhido');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('favorecidos ambíguos não misturam o histórico na sugestão', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({
    payees: [{ id: 'p-1', nome: 'Alfa Mercado' }, { id: 'p-2', nome: 'MercadoAlfa' }],
    categorias: [{ id: 'cat-casa', nome: 'Casa', grupo: 'Casa' }],
    transacoes: [
      { id: 't-1', payee: 'p-1', date: 20260820, nota: 'Mensalidade', categoria: 'cat-casa' },
      { id: 't-2', payee: 'p-1', date: 20260827, nota: 'Mensalidade', categoria: 'cat-casa' },
      { id: 't-3', payee: 'p-1', date: 20260903, nota: 'Mensalidade', categoria: 'cat-casa' },
      { id: 't-4', payee: 'p-2', date: 20260904, nota: 'Mensalidade', categoria: 'cat-casa' },
    ],
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas, {
    payees: [{ id: 'p-1', name: 'Alfa Mercado' }, { id: 'p-2', name: 'MercadoAlfa' }],
  });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Mercado Alfa' }));
    });
    assert.equal(chamadas[0].transacao.notes, 'Wallet · 12:49',
      'sem favorecido resolvido, nenhum dos dois históricos tolerantes entra');
    assert.equal('category' in chamadas[0].transacao, false,
      'a categoria dos candidatos ambíguos também não é herdada');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('favorecido exato não herda o histórico do tolerante com mais compras', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({
    payees: [{ id: 'p-exato', nome: 'Mercado Alfa' }, { id: 'p-tolerante', nome: 'Alfa Mercado' }],
    categorias: [
      { id: 'cat-casa', nome: 'Casa', grupo: 'Casa' },
      { id: 'cat-outra', nome: 'Outra', grupo: 'Casa' },
    ],
    transacoes: [
      { id: 't-1', payee: 'p-exato', date: 20260820, nota: 'Feira do mês', categoria: 'cat-casa' },
      { id: 't-2', payee: 'p-exato', date: 20260827, nota: 'Feira do mês', categoria: 'cat-casa' },
      { id: 't-3', payee: 'p-tolerante', date: 20260821, nota: 'Mensalidade', categoria: 'cat-outra' },
      { id: 't-4', payee: 'p-tolerante', date: 20260828, nota: 'Mensalidade', categoria: 'cat-outra' },
      { id: 't-5', payee: 'p-tolerante', date: 20260904, nota: 'Mensalidade', categoria: 'cat-outra' },
    ],
  });
  const chamadas = [];
  const oferecidos = [];
  const restaurar = sdkFalso(chamadas, {
    payees: [{ id: 'p-exato', name: 'Mercado Alfa' }, { id: 'p-tolerante', name: 'Alfa Mercado' }],
    favorecidoPelasRegras: async transacao => { oferecidos.push(transacao.payee); return null; },
  });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Mercado Alfa' }));
    });
    assert.equal(oferecidos[0], 'p-exato', 'o nome idêntico é o favorecido oferecido às regras');
    assert.equal(chamadas[0].transacao.notes, 'Feira do mês',
      'só o histórico do favorecido exato alimenta a sugestão');
    assert.equal(chamadas[0].transacao.category, 'cat-casa',
      'a categoria também vem do favorecido exato, não do tolerante mais frequente');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('favorecido juntado no Actual: histórico usa o favorecido que absorveu o antigo', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const banco = bancoCom({
    payees: [
      { id: 'p-atual', nome: 'Loja Atual' },
      { id: 'p-antigo', nome: 'Loja Antiga', tombstone: 1 },
    ],
    mapeamentosPayee: [['p-antigo', 'p-atual']],
    categorias: [{ id: 'cat-food', nome: 'Restaurantes', grupo: 'Alimentação' }],
    transacoes: [
      { id: 't-1', payee: 'p-antigo', date: 20260820, nota: 'Almoço', categoria: 'cat-food' },
      { id: 't-2', payee: 'p-antigo', date: 20260827, nota: 'Almoço', categoria: 'cat-food' },
      { id: 't-3', payee: 'p-atual', date: 20260903, nota: 'Jantar', categoria: 'cat-food' },
    ],
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Loja Atual' }));
    });
    assert.equal(chamadas[0].transacao.notes, 'Almoço',
      'as compras do favorecido antigo, juntado ao atual, entram na maioria');
    assert.equal(chamadas[0].transacao.category, 'cat-food');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('categoria juntada no Actual: histórico resolve o ID antigo para a categoria atual', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const banco = bancoCom({
    payees: [{ id: 'p-1', nome: 'Restaurante Exemplo' }],
    categorias: [
      { id: 'cat-food', nome: 'Restaurantes', grupo: 'Alimentação' },
      { id: 'cat-antiga', nome: 'Restaurantes antigos', grupo: 'Alimentação', tombstone: 1 },
    ],
    mapeamentosCategoria: [['cat-antiga', 'cat-food']],
    transacoes: [
      { id: 't-1', payee: 'p-1', date: 20260820, nota: 'Almoço', categoria: 'cat-antiga' },
      { id: 't-2', payee: 'p-1', date: 20260827, nota: 'Almoço', categoria: 'cat-antiga' },
    ],
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra());
    });
    assert.equal(chamadas[0].transacao.category, 'cat-food',
      'a categoria juntada deve ser sugerida pelo ID resolvido, não descartada');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('favorecido ou categoria removidos sem mapeamento continuam fora do histórico', async () => {
  const banco = bancoCom({
    payees: [
      { id: 'p-1', nome: 'Restaurante Exemplo' },
      { id: 'p-removido', nome: 'Loja Removida', tombstone: 1 },
    ],
    categorias: [{ id: 'cat-food', nome: 'Restaurantes', grupo: 'Alimentação' }],
    transacoes: [
      { id: 'removido-1', payee: 'p-removido', date: 20260820, nota: 'Nota removida' },
      { id: 'removido-2', payee: 'p-removido', date: 20260827, nota: 'Nota removida' },
      { id: 'removido-3', payee: 'p-removido', date: 20260903, nota: 'Nota removida' },
      { id: 'atual', payee: 'p-1', date: 20260905, nota: 'Almoço' },
    ],
  });
  await comBanco(banco, async () => {
    const { historicoDoFavorecido } = require('../daemon/captura.js');
    const notas = historicoDoFavorecido('Restaurante Exemplo', '2026-09-10').map(row => row.nota);
    assert.deepEqual(notas, ['Almoço'],
      'sem mapeamento, o favorecido removido não pode puxar a sugestão');
  });
});

test('sem histórico, o horário local da compra define a nota', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const banco = bancoCom({ payees: [], categorias: [], transacoes: [] });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra());
    });
    assert.equal(chamadas[0].transacao.notes, 'Almoço');
    assert.equal('category' in chamadas[0].transacao, false, 'sem categoria sugerida, o campo não vai');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('não-comida sem histórico grava a nota padrão só com origem e horário local', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({ payees: [], categorias: [], transacoes: [] });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Farmácia Exemplo' }));
    });
    assert.equal(chamadas[0].transacao.notes, 'Wallet · 12:49');
    assert.equal('category' in chamadas[0].transacao, false);
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('nota padrão repete o cartão só quando a conta tem mais de um cartão mapeado', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const store = require('../actual/captura-store.js').capturaStore();
  limparCartoes();
  store.setCartao('Cartão A', 'acc-1', 'Conta A');
  const banco = bancoCom({ payees: [], categorias: [], transacoes: [] });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Farmácia Exemplo' }));
      store.setCartao('Cartão B', 'acc-1', 'Conta A');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Farmácia Exemplo' }));
    });
    assert.equal(chamadas[0].transacao.notes, 'Wallet · 12:49', 'um cartão não repete a conta');
    assert.equal(chamadas[1].transacao.notes, 'Wallet · Cartão sintético · 12:49',
      'dois cartões na mesma conta tornam o cartão informativo');
  } finally {
    restaurar();
    limparCartoes();
    config.localization.locale = localeAnterior;
  }
});

test('nota padrão sem horário fica só com a origem (e o cartão, se houver mais de um)', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  const store = require('../actual/captura-store.js').capturaStore();
  limparCartoes();
  store.setCartao('Cartão A', 'acc-1', 'Conta A');
  const banco = bancoCom({ payees: [], categorias: [], transacoes: [] });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Farmácia Exemplo', data: null }));
      store.setCartao('Cartão B', 'acc-1', 'Conta A');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Farmácia Exemplo', data: null }));
    });
    assert.equal(chamadas[0].transacao.notes, 'Wallet');
    assert.equal(chamadas[1].transacao.notes, 'Wallet · Cartão sintético');
  } finally {
    restaurar();
    limparCartoes();
    config.localization.locale = localeAnterior;
  }
});

test('erro na sugestão não impede a gravação: nota padrão, sem categoria', async () => {
  limparCartoes();
  const chamadas = [];
  const restaurar = sdkFalso(chamadas);
  try {
    const { gravarNoActual } = require('../daemon/captura.js');
    await gravarNoActual('acc-1', compra({ estabelecimento: 'Padaria Exemplo' }), async () => {
      throw new Error('sugestão indisponível');
    });
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].transacao.notes, 'Wallet · 12:49');
    assert.equal('category' in chamadas[0].transacao, false);
  } finally { restaurar(); }
});

// ─── Favorecido parecido (nome truncado pelo banco) ──────────────────────────

const COMPRAS_MERCADO = [1, 2, 3, 4, 5].map(n => ({
  id: `t-${n}`, payee: 'p-trunc', date: 20260900 + n, nota: 'Wallet · 11:0' + n, categoria: 'cat-super',
}));

test('nome truncado pelo banco é o mesmo nome; prefixo curto demais ou diferente não', () => {
  const { mesmoNome, nomeTruncado } = require('../actual/captura.js');
  assert.equal(mesmoNome('Mercado Exemplo Central', 'MERCADO EXEMPLO CENTR'), true);
  assert.equal(mesmoNome('MERCADO EXEMPLO CENTR', 'Mercado Exemplo Central'), true);
  assert.equal(nomeTruncado('Padaria Sol', 'Padaria Sol Nascente'), false, 'prefixo com menos de 12 caracteres');
  assert.equal(mesmoNome('Mercado Exemplo Norte', 'MERCADO EXEMPLO CENTR'), false);
  assert.equal(mesmoNome('Mercado Exemplo', 'Mercado Exemplo'), true);
});

test('compra com favorecido completo usa o histórico do truncado e grava com o id existente', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({
    payees: [{ id: 'p-trunc', nome: 'MERCADO EXEMPLO CENTR' }],
    categorias: [{ id: 'cat-super', nome: 'Supermercado', grupo: 'Alimentação' }],
    transacoes: COMPRAS_MERCADO,
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas, { payees: [{ id: 'p-trunc', name: 'MERCADO EXEMPLO CENTR' }] });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Mercado Exemplo Central' }));
    });
    const { transacao } = chamadas[0];
    assert.equal(transacao.category, 'cat-super');
    assert.equal(transacao.payee, 'p-trunc', 'usa o favorecido existente');
    assert.equal('payee_name' in transacao, false, 'não recria o favorecido pelo nome do Wallet');
    assert.equal(transacao.imported_payee, 'Mercado Exemplo Central');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('favorecido exato também grava com o id existente', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({ payees: [], categorias: [], transacoes: [] });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas, { payees: [{ id: 'p-1', name: 'Padaria Exemplo' }] });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'PADARIA EXEMPLO' }));
    });
    assert.equal(chamadas[0].transacao.payee, 'p-1');
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('dois favorecidos truncados candidatos: não aplica categoria e mantém o nome do Wallet', async () => {
  const config = require('../config/config.js');
  const localeAnterior = config.localization.locale;
  config.localization.locale = 'pt-BR';
  limparCartoes();
  const banco = bancoCom({
    payees: [{ id: 'p-a', nome: 'MERCADO EXEMPLO CENTR' }, { id: 'p-b', nome: 'MERCADO EXEMPLO CENTRAL SUL' }],
    categorias: [{ id: 'cat-super', nome: 'Supermercado', grupo: 'Alimentação' }],
    transacoes: COMPRAS_MERCADO.map(t => ({ ...t, payee: 'p-a' })),
  });
  const chamadas = [];
  const restaurar = sdkFalso(chamadas, {
    payees: [{ id: 'p-a', name: 'MERCADO EXEMPLO CENTR' }, { id: 'p-b', name: 'MERCADO EXEMPLO CENTRAL SUL' }],
  });
  try {
    await comBanco(banco, async () => {
      const { gravarNoActual } = require('../daemon/captura.js');
      await gravarNoActual('acc-1', compra({ estabelecimento: 'Mercado Exemplo Central' }));
    });
    const { transacao } = chamadas[0];
    assert.equal('category' in transacao, false);
    assert.equal(transacao.payee_name, 'Mercado Exemplo Central');
    assert.equal('payee' in transacao, false);
  } finally {
    restaurar();
    config.localization.locale = localeAnterior;
  }
});

test('contexto da revisão lê nomes e só despesas categorizadas, com o favorecido juntado resolvido', async () => {
  const hoje = Number(new Date().toISOString().slice(0, 10).replaceAll('-', ''));
  const banco = bancoCom({
    payees: [{ id: 'p-1', nome: 'Mercado Exemplo' }, { id: 'p-velho', nome: 'Mercado Antigo' }],
    categorias: [{ id: 'cat-super', nome: 'Supermercado', grupo: 'Alimentação' }],
    mapeamentosPayee: [['p-velho', 'p-1']],
    transacoes: [
      { id: 't-1', payee: 'p-velho', date: hoje, categoria: 'cat-super' },
      { id: 't-2', payee: 'p-1', date: hoje, categoria: null },
      { id: 't-3', payee: 'p-1', date: hoje, categoria: 'cat-super', amount: 1000 },
    ],
  });
  await comBanco(banco, async () => {
    const { fetchPayeeReviewContext } = require('../actual/insights.js');
    const { nomes, historico } = fetchPayeeReviewContext();
    assert.equal(nomes['p-1'], 'Mercado Exemplo');
    assert.deepEqual(historico, [{ payeeId: 'p-1', favorecido: 'Mercado Exemplo',
      categoria: 'cat-super', categoriaNome: 'Supermercado' }]);
  });
});
