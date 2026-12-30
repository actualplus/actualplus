'use strict';
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// O scripts/test-subset.js passa este arquivo com `--require` ao `node --test`,
// e o runner também executa os --require: se ele criasse o diretório e
// exportasse ACTUALPLUS_CACHE_DIR, todos os arquivos herdariam o mesmo. No
// runner este módulo não faz nada; cada processo de arquivo
// (NODE_TEST_CONTEXT) monta o próprio ambiente. Com --test-isolation=none o
// runner roda os próprios testes e precisa do ambiente como qualquer processo.
const execArgv = process.execArgv.join(' ');
const IS_TEST_RUNNER = process.execArgv.includes('--test') && !process.env.NODE_TEST_CONTEXT
  && !/--(?:experimental-)?test-isolation[= ]none\b/.test(execArgv);

/** Caminho fixado no load: na saída a árvore pode não existir mais (cópias temporárias). */
const PARAMETERS_MODULE = path.join(__dirname, '..', 'lib', 'parameters.js');

/** O cache de produção: nenhum processo de teste pode ler nem gravar nele. */
const PRODUCTION_CACHE = path.join(os.homedir(), '.cache', 'actualplus');

/** @param {string} file */
function insideProductionCache(file) {
  const rel = path.relative(PRODUCTION_CACHE, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function bootstrap() {
  // Ambiente determinístico: config.js não carrega o .env pessoal quando este
  // bootstrap é executado antes dos módulos de produção.
  process.env.ACTUALPLUS_TEST = '1';

  // Cache isolado por processo de teste. SEM isto, os gates de e-mail de
  // gates.test.js/orchestration.test.js chamam os mark*Sent() reais e gravam em
  // ~/.cache/actualplus/state.json: rodar `npm test` carimbava lastDailyEmail com
  // a hora atual e o envio real daquele dia era pulado como "já enviado" — no
  // servidor isso significa não receber o relatório. Cada arquivo de teste roda em
  // processo próprio (`node --test`), então um mkdtemp por processo basta.
  // Precede qualquer require de config/state: lib/state.js captura CACHE_DIR no load.
  if (!process.env.ACTUALPLUS_CACHE_DIR) {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-test-cache-'));
    process.env.ACTUALPLUS_CACHE_DIR = cacheDir;
    // Remove no fim do processo o diretório que ESTE módulo criou — sem isto,
    // `node --test` (~24 workers) deixava um mkdtemp por arquivo de teste em
    // /tmp, milhares por rodada. Apaga o caminho pelo valor capturado, nunca por
    // process.env.ACTUALPLUS_CACHE_DIR: daemon-http/daemon-session/locks
    // reatribuem a var depois (ver comentário de parametersFile abaixo), e o
    // diretório novo é de outro dono. O ramo em que a var já vinha do ambiente
    // não registra hook: não foi ele que criou.
    process.on('exit', () => {
      try { fs.rmSync(cacheDir, { recursive: true, force: true }); } catch { /* best-effort */ }
    });
  }

  // Módulo instalado na máquina não entra nos testes.
  delete process.env.ACTUALPLUS_MODULES_DIR;

  // As 8 vars de bootstrap que sobraram no .env. Deletadas para que um ambiente
  // real exportando qualquer uma delas não vaze para dentro do teste.
  for (const key of ['AB_DATA_DIR', 'AB_DIRECT_DB_PATH', 'FRONTEND_ENABLE',
    'FRONTEND_HOST', 'FRONTEND_PORT', 'FRONTEND_PASSWORD_HASH']) delete process.env[key];

  // Guarda: o caminho do parameters.json nunca resolve para o cache de produção —
  // nem no início, nem no fim do processo (um teste que apague ou troque
  // ACTUALPLUS_CACHE_DIR antes de carregar a config). No fim, o código de saída
  // diferente de zero reprova o arquivo no `node --test`.
  if (insideProductionCache(parametersFile())) {
    throw new Error(`teste usaria o cache de produção ${PRODUCTION_CACHE}: `
      + 'ACTUALPLUS_CACHE_DIR deve apontar para um diretório temporário');
  }
  process.on('exit', () => {
    const loaded = require.cache[PARAMETERS_MODULE];
    if (!loaded && !process.env.ACTUALPLUS_CACHE_DIR) return;
    const file = loaded ? loaded.exports.parametersFile() : parametersFile();
    if (insideProductionCache(file)) {
      console.error(`teste resolveu o parameters.json no cache de produção: ${file}`);
      process.exitCode = 1;
    }
  });
}

/**
 * Configuração mínima válida. Os valores espelham os defaults que o `.env`
 * aplicava antes da migração — vários testes dependem deles (ex.: 'Economias'
 * como conta de reserva, '💼 Salário Líquido' como receita recorrente).
 * @returns {Record<string, any>}
 */
function baseParameters() {
  return {
    actual: {
      // .invalid (RFC 6761) falha na hora em qualquer sistema. Um .local passava
      // pelo mDNS do macOS, que esperava 5 s até desistir a cada conexão ao Actual.
      serverUrl:  'https://test.invalid',
      password:   'test-password',
      budgetId:   'test-budget-id',
      budgetName: '',
    },
    contas: [
      { id: 'abc123', rotulo: 'Test Account', papel: 'corrente' },
      { id: 'inv001', rotulo: 'Investimentos', papel: 'investimento' },
      { id: 'eco001', rotulo: 'Economias',     papel: 'reserva' },
    ],
    categorias: {
      investimento:      'Investimentos',
      reserva:           'Economias',
      fixos:             [],
      gastoLivre:        [],
      receitaRecorrente: ['💼 Salário Líquido'],
      transferencia:     ['xfer'],
      envelopeDiario:    [],
    },
    plano: {
      fixedRatioMax: 0.70, guiltFreeRatioMax: 0.20, reserveTargetMonths: 6,
      investmentTarget: 0, savingsTarget: 0,
    },
    forecast: { cadenceFollows: [] },
    autotransferencia: { documentos: [], modo: 'off' },
    pushover: { user: '', token: '' },
    llm: {
      provider: 'anthropic', backupProvider: '',
      anthropic: { apiKey: '', model: 'claude-haiku-4-5-20251001', fallbackModel: '' },
      openai:    { apiKey: '', model: '', fallbackModel: '', baseUrl: 'https://api.openai.com/v1' },
      deepseek:  { apiKey: '', model: '', fallbackModel: '' },
      custom:    { displayName: '', baseUrl: '', model: '', apiKey: '', format: 'openai', timeoutSec: 120 },
      autoCategorize: 'off', autoCategorizeMinConfidence: 'alta',
      suggestPayees: false,
    },
    email: { smtpHost: '', smtpPort: 587, smtpUser: '', smtpPass: '', from: '', to: '' },
    pluggy: { clientId: '', clientSecret: '', itemIds: [] },
    notify: {
      errors: 'pushover', morning: 'email', daily: 'email',
      weekly: 'email', monthly: 'email', big4: 'email', spending: 'email', budget: 'email',
    },
    daemon: { syncWindows: [7, 13, 19, 22], lightSyncWindows: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18] },
    frontend: { sessionDays: 7, publicUrl: '' },
    webpush: { enable: false, publicKey: '', privateKey: '', subject: '', detail: 'full' },
  };
}

/**
 * Resolvido a cada chamada, não capturado: vários testes trocam
 * ACTUALPLUS_CACHE_DIR depois de requerer este bootstrap (daemon-http,
 * daemon-session, locks…) e precisam poder reescrever a config no diretório
 * novo. Congelar o caminho aqui gravaria num lugar e leria de outro.
 */
const parametersFile = () =>
  path.join(/** @type {string} */ (process.env.ACTUALPLUS_CACHE_DIR), 'parameters.json');

/**
 * Sobrescreve o parameters.json do teste e recarrega a config in place.
 *
 * `patch` é mesclado por NAMESPACE (raso no topo, substituindo o namespace
 * inteiro), porque é assim que os testes pensam: "quero o llm com outra chave",
 * não "quero mudar llm.anthropic.apiKey preservando o resto". Merge profundo
 * esconderia sobras de um teste anterior.
 *
 * @param {Record<string, any>} [patch]
 */
function writeParameters(patch = {}) {
  const parameters = { ...baseParameters(), ...patch };
  const file = parametersFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(parameters, null, 2), { mode: 0o600 });
  // Só recarrega se a config já foi carregada — no bootstrap ela ainda nem
  // existe, e um require aqui a carregaria antes de o teste preparar o terreno.
  const carregada = require.cache[require.resolve('../config/config.js')];
  if (carregada) carregada.exports.reloadParameters();
  return parameters;
}

if (!IS_TEST_RUNNER) {
  bootstrap();
  writeParameters();
}

module.exports = { baseParameters, writeParameters, parametersFile };
