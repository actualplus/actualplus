'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('node:fs');
const os       = require('node:os');
const path     = require('node:path');

const { loadParameters, saveParameters, parametersFile, parseEnvFile } = require('../lib/parameters.js');

/**
 * Roda o corpo com o CACHE_DIR apontado para um diretório novo e vazio, e
 * devolve o diretório. Restaura no fim.
 * @param {(dir: string) => void} fn
 */
function comCacheLimpo(fn) {
  const anterior = process.env.ACTUALPLUS_CACHE_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-params-'));
  process.env.ACTUALPLUS_CACHE_DIR = dir;
  try { fn(dir); }
  finally {
    process.env.ACTUALPLUS_CACHE_DIR = anterior;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ─── Caminho ─────────────────────────────────────────────────────────────────

test('o caminho acompanha o CACHE_DIR corrente, não o do load do módulo', () => {
  const original = parametersFile();
  comCacheLimpo((dir) => {
    assert.equal(parametersFile(), path.join(dir, 'parameters.json'));
    assert.notEqual(parametersFile(), original);
  });
  // E volta sozinho: nada é capturado.
  assert.equal(parametersFile(), original);
});

// ─── Leitura ─────────────────────────────────────────────────────────────────

test('arquivo ausente é "missing", não erro — é a primeira execução', () => {
  comCacheLimpo(() => {
    const r = loadParameters();
    assert.equal(r.data, null);
    assert.equal(r.problem, 'missing');
    // A mensagem precisa dizer o que fazer, porque ela chega ao usuário pelo log
    // do daemon. Com o arquivo ausente toda página leva a /setup, então o
    // caminho é a Configuração inicial, não /configuracao.
    assert.match(/** @type {string} */ (r.error), /Configuração inicial/);
  });
});

test('JSON quebrado é "invalid" e traz a mensagem do parser', () => {
  comCacheLimpo((dir) => {
    fs.writeFileSync(path.join(dir, 'parameters.json'), '{ "actual": ');
    const r = loadParameters();
    assert.equal(r.data, null);
    assert.equal(r.problem, 'invalid');
    assert.match(/** @type {string} */ (r.error), /não é JSON válido/);
  });
});

test('array e null no topo são inválidos — não são objetos de configuração', () => {
  // Os dois passam por `typeof === "object"`. Deixá-los passar produziria
  // `undefined` em toda leitura, sem nada avisando.
  for (const conteudo of ['[]', 'null', '"texto"', '42']) {
    comCacheLimpo((dir) => {
      fs.writeFileSync(path.join(dir, 'parameters.json'), conteudo);
      const r = loadParameters();
      assert.equal(r.data, null, `${conteudo} deveria ser recusado`);
      assert.equal(r.problem, 'invalid');
    });
  }
});

test('nunca lança — quem chama é o corpo do require de config.js', () => {
  comCacheLimpo((dir) => {
    // Diretório no lugar do arquivo: leitura falha com EISDIR, não ENOENT.
    fs.mkdirSync(path.join(dir, 'parameters.json'));
    const r = loadParameters();
    assert.equal(r.data, null);
    assert.equal(r.problem, 'unreadable');
  });
});

// ─── Escrita ─────────────────────────────────────────────────────────────────

test('grava e relê o mesmo objeto', () => {
  comCacheLimpo(() => {
    const original = { actual: { serverUrl: 'https://x.local' }, contas: [{ id: 'a', rotulo: 'A' }] };
    saveParameters(original);
    assert.deepEqual(loadParameters().data, original);
  });
});

test('o arquivo nasce 0600 — ele carrega senha, chave de API e CPF', () => {
  comCacheLimpo((dir) => {
    saveParameters({ actual: { password: 'segredo' } });
    const modo = fs.statSync(path.join(dir, 'parameters.json')).mode & 0o777;
    assert.equal(modo, 0o600, `modo ${modo.toString(8)} — segredos legíveis por outros`);
  });
});

test('a escrita é atômica: nada de .tmp sobrando, e o destino nunca fica pela metade', () => {
  comCacheLimpo((dir) => {
    saveParameters({ a: 1 });
    saveParameters({ b: 2 });
    assert.deepEqual(fs.readdirSync(dir), ['parameters.json']);
    // O rename substitui de uma vez — o conteúdo é o da última escrita inteira,
    // nunca uma mistura das duas.
    assert.deepEqual(loadParameters().data, { b: 2 });
  });
});

test('cria o diretório quando ele ainda não existe', () => {
  comCacheLimpo((dir) => {
    const aninhado = path.join(dir, 'novo', 'nivel');
    process.env.ACTUALPLUS_CACHE_DIR = aninhado;
    saveParameters({ ok: true });
    assert.equal(fs.existsSync(path.join(aninhado, 'parameters.json')), true);
  });
});

// ─── parseEnvFile ────────────────────────────────────────────────────────────

test('parseEnvFile: valor que é só comentário vira vazio; aspas e # no meio ficam', () => {
  comCacheLimpo((dir) => {
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, [
      'VAZIO=      # opcional: node sync.js --hash-password',
      'VAZIO_COLADO=# comentário',
      'MEIO=abc#def',
      'MEIO_ESPACO=abc # comentário inline',
      'ASPAS_DUPLAS="a # b" # comentário',
      "ASPAS_SIMPLES='c # d'",
      'export EXPORTADA=valor # comentário',
    ].join('\n'));
    assert.deepEqual(parseEnvFile(file), {
      VAZIO: '',
      VAZIO_COLADO: '',
      MEIO: 'abc#def',
      MEIO_ESPACO: 'abc',
      ASPAS_DUPLAS: 'a # b',
      ASPAS_SIMPLES: 'c # d',
      EXPORTADA: 'valor',
    });
  });
});
