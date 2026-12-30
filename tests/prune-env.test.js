'use strict';
require('./_setup');

/**
 * A poda do `.env` é destrutiva e CEGA — apaga tudo o que não reconhece. Estes
 * testes cobrem as duas perguntas que decidem se ela pode rodar.
 *
 * O fixture sintético representa um `.env` legado com muitas chaves enquanto o código
 * lê apenas o bootstrap. As demais eram configuração legada, incluindo
 * `INVESTMENT_RATIO_MIN=0.05` (variável que o CLAUDE.md declara inexistente
 * desde a v2.126.0) e cópias em texto puro de SEIS segredos que a página já
 * gerencia. Rotacionar uma credencial pela página poderia deixar a antiga em disco.
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _nomeDaLinha, _conferir, SEGREDO_LEGADO } = require('../scripts/prune-env.js');
const { BOOTSTRAP_VARS } = require('../lib/parameters.js');

test('as 10 de bootstrap são DECLARADAS, não descritas num comentário', () => {
  // A poda precisa saber o que preservar. Uma segunda lista dentro do script
  // seria a mesma armadilha que este refactor fecha em toda parte.
  assert.deepEqual([...BOOTSTRAP_VARS].sort(), [
    'ACTUALPLUS_CACHE_DIR', 'AB_DATA_DIR', 'AB_DIRECT_DB_PATH',
    'FRONTEND_ENABLE', 'FRONTEND_HOST', 'FRONTEND_PASSWORD_HASH', 'FRONTEND_PORT',
    'FRONTEND_TRUST_PROXY', 'TZ', 'ACTUALPLUS_MODULES_DIR',
  ].sort());
});

test('o caminho de recuperação está inteiro na lista', () => {
  // As quatro FRONTEND_* servem a própria página onde o resto se conserta, e
  // ACTUALPLUS_CACHE_DIR é irredutível: é ele que diz onde o parameters.json
  // está. Nenhuma pode migrar para o arquivo que elas existem para consertar.
  for (const nome of ['ACTUALPLUS_CACHE_DIR', 'FRONTEND_ENABLE', 'FRONTEND_PASSWORD_HASH']) {
    assert.ok(BOOTSTRAP_VARS.includes(nome), `${nome} precisa sobreviver à poda`);
  }
});

test('_nomeDaLinha entende o que parseEnvFile entende', () => {
  assert.equal(_nomeDaLinha('AB_PASSWORD=segredo'), 'AB_PASSWORD');
  assert.equal(_nomeDaLinha('export TZ=America/Sao_Paulo'), 'TZ');
  assert.equal(_nomeDaLinha('  FRONTEND_PORT = 8765  '), 'FRONTEND_PORT');
  // Comentário e linha vazia são preservados verbatim, não removidos: eles
  // carregam a documentação que o dono do servidor escreveu.
  assert.equal(_nomeDaLinha('# comentário'), null);
  assert.equal(_nomeDaLinha(''), null);
  assert.equal(_nomeDaLinha('   '), null);
  // Linha sem `=` não é uma variável, e não pode ser confundida com uma.
  assert.equal(_nomeDaLinha('lixo solto'), null);
  assert.equal(_nomeDaLinha('=sem_nome'), null);
});

test('valor com "=" dentro não corta o nome no lugar errado', () => {
  // Chave base64 (`...==`) é o caso comum: WEBPUSH_VAPID_PRIVATE_KEY.
  assert.equal(_nomeDaLinha('WEBPUSH_VAPID_PRIVATE_KEY=abc==='), 'WEBPUSH_VAPID_PRIVATE_KEY');
});

// ─── A recusa protege o que não dá para redigitar ────────────────────────────

test('a conferência só olha segredo que EXISTE no .env sendo podado', () => {
  // A primeira versão exigia todo segredo do schema preenchido, e o dry-run
  // contra produção reprovou: `llm.openai.apiKey` está vazio num sistema que
  // roda no Anthropic — legitimamente, e sem nada a perder na poda. A pergunta
  // certa é se ESTE arquivo carrega credencial que a configuração viva não tem.
  const semSegredos = _conferir({ TZ: 'America/Sao_Paulo', FRONTEND_ENABLE: '1' });
  assert.deepEqual(
    semSegredos.motivos.filter(motivo => /segredo|vazio no parameters/.test(motivo)),
    [],
    '.env sem credencial nenhuma não pode ser recusado por causa de segredo',
  );
});

test('segredo presente só no .env é recusa, com o nome dos dois lados', () => {
  // `_setup` deixa a config de teste sem chave da OpenAI; um .env que a tenha é
  // exatamente o caso "a migração pulou esta" — e apagá-la seria perda real.
  const resultado = _conferir({ OPENAI_API_KEY: 'sk-nao-migrada' });
  assert.equal(resultado.ok, false);
  assert.ok(
    resultado.motivos.some(motivo =>
      motivo.includes('OPENAI_API_KEY') && motivo.includes('llm.openai.apiKey')),
    `motivo precisa nomear a chave e o destino: ${JSON.stringify(resultado.motivos)}`,
  );
});

test('todo segredo do mapa aponta para um caminho que o schema conhece', () => {
  const { allVars } = require('../config/config-schema.js');
  const conhecidos = new Set(allVars().map(spec => spec.path));
  for (const caminho of Object.values(SEGREDO_LEGADO)) {
    assert.ok(conhecidos.has(caminho), `${caminho} não existe no schema`);
  }
});
