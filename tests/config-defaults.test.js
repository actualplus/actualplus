'use strict';
require('./_setup');
// @ts-check
require('./_setup');
// =============================================================
//  GUARDIÃO — o default mora num lugar só, e é o schema
// =============================================================
//
// O projeto tinha OITO tabelas de default para os mesmos dois números
// (`plano.fixedRatioMax` / `plano.guiltFreeRatioMax`): o `default:` do schema, a
// projeção de `config/config.js`, e seis `?? literal` espalhados por
// `actual/big4.js`, `actual/insights.js`, `actual/forecast.js`,
// `email/monthly-spending.js`, `web/relatorios.js` e `lib/state.js`.
//
// Sete diziam `0.70`. `actual/forecast.js` dizia `?? 0.5`, e sobreviveu anos
// porque não disparava em produção — nenhuma tela compara dois defaults.
//
// Duas asserções, e elas cobrem coisas diferentes:
//
//   1. VALOR   — a projeção de um `{}` devolve exatamente o `default:` do
//                schema. Falhava em `categorias.transferencia` (schema
//                `['xfer']`, projeção `[]`) e em `categorias.receitaRecorrente`.
//   2. FORMA   — nenhum literal de default sobrevive fora de `config/`. É esta
//                que impede a nona tabela: a asserção de valor não tem como ver
//                um `?? 0.70` que ninguém exercita.

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');
const path     = require('path');

const { defaultFor, defaultPaths, allVars } = require('../config/config-schema.js');
const config = require('../config/config.js');

const RAIZ = path.resolve(__dirname, '..');

/**
 * Caminho no `parameters.json` → caminho no objeto projetado.
 *
 * Escrito à mão porque a projeção RENOMEIA (`plano.fixedRatioMax` vira
 * `actualBudget.fixedRatioMax`) — é o único jeito de comparar os dois lados. Um
 * mapeamento errado falha alto, então a tabela não pode mentir em silêncio; e o
 * teste `todo caminho com default está mapeado` recusa caminho novo sem entrada
 * aqui, para a cobertura não apodrecer sozinha.
 */
const PROJETADO = {
  'localization.locale': 'localization.locale',
  'captura.valorMax':   'captura.valorMax',
  'captura.diasSemPar': 'captura.diasSemPar',
  'captura.atalhoUrl':  'captura.atalhoUrl',
  'plano.fixedRatioMax':       'actualBudget.fixedRatioMax',
  'plano.guiltFreeRatioMax':   'actualBudget.guiltFreeRatioMax',
  'plano.investmentRatioMin':  'actualBudget.investmentRatioMin',
  'plano.savingsRatioMin':     'actualBudget.savingsRatioMin',
  'plano.extraordinarioReservaPct':      'actualBudget.extraordinarioReservaPct',
  'plano.extraordinarioInvestimentoPct': 'actualBudget.extraordinarioInvestimentoPct',
  'plano.extraordinarioGastoLivrePct':   'actualBudget.extraordinarioGastoLivrePct',
  'plano.reserveTargetMonths': 'actualBudget.reserveTargetMonths',
  'plano.investmentTarget':    'actualBudget.investmentTarget',
  'plano.savingsTarget':       'actualBudget.savingsTarget',
  'plano.safetyMarginModo':    'actualBudget.safetyMarginModo',
  'plano.safetyMargin':        'actualBudget.safetyMargin',
  'plano.expectedRealReturn':  'actualBudget.expectedRealReturn',
  'categorias.fixos':               'actualBudget.fixedCategories',
  'categorias.gastoLivre':          'actualBudget.guiltFreeCategories',
  'categorias.receitaRecorrente':   'actualBudget.recurringIncomeCategories',
  'categorias.dividas':             'actualBudget.debtCategories',
  'categorias.irpfSaude':           'actualBudget.irpfHealthCategories',
  'categorias.irpfInstrucao':       'actualBudget.irpfEducationCategories',
  'categorias.irpfPrevidencia':     'actualBudget.irpfPensionCategories',
  'categorias.transferencia':       'actualBudget.transferGroupPatterns',
  'categorias.envelopeDiario':      'actualBudget.envelopeDailyCategories',
  'forecast.cadenceFollows':        'actualBudget.cadenceFollows',
  'autotransferencia.documentos':   'actualBudget.selfTransferDocuments',
  'llm.provider':                       'llm.provider',
  'llm.backupProvider':                 'llm.backupProvider',
  'llm.autoCategorize':                 'llm.autoCategorize',
  'llm.autoCategorizeMinConfidence':    'llm.autoCategorizeMinConfidence',
  'llm.suggestPayees':                  'llm.suggestPayees',
  'llm.anthropic.model':                'llm.model',
  'llm.anthropic.fallbackModel':        'llm.fallbackModel',
  'email.smtpPort':      'email.smtpPort',
  'pluggy.itemIds':      'pluggy.itemIds',
  'daemon.syncWindows':      'daemon.syncWindows',
  'daemon.lightSyncWindows': 'daemon.lightSyncWindows',
  'actual.publicUrl':      'actualBudget.publicUrl',
  'actual.sdkAutoRepair':  'actualBudget.sdkAutoRepair',
  'actual.envelopeDesde':  'actualBudget.envelopeStartMonth',
  'frontend.publicUrl':  'frontend.publicUrl',
  'frontend.sessionDays': 'frontend.sessionDays',
  'mcp.publicUrl':       'mcp.publicUrl',
  'webpush.enable':      'webpush.enable',
  'webpush.detail':      'webpush.detail',
  // Sem par de 1 para 1 na projeção, e cada um por um motivo:
  'autotransferencia.modo': null,  // vira `selfTransferLink`, com clamp a 'off'
  'llm.openai.model':         null,  // só existe quando o provedor é openai
  'llm.openai.fallbackModel': null,
  'llm.openai.baseUrl':       null,
  // Moram em `llm.providers[id]` (um objeto por provedor), não na projeção plana do principal:
  'llm.deepseek.model':         null,
  'llm.deepseek.fallbackModel': null,
  'llm.custom.displayName':     null,
  'llm.custom.baseUrl':         null,
  'llm.custom.model':           null,
  'llm.custom.format':          null,
  'llm.custom.timeoutSec':      null,
  'contas[].papel':              null,  // default de LINHA, aplicado por conta
  'contas[].chequeEspecialModo': null,
  'contas[].contrapartida':      null,
  'contas[].pluggy':             null,
  'contas[].extratoDiaUtil':     null,
  'contas[].investimentoItemIds': null,
  'mcp.enabled':                 null,  // depende de frontend.publicUrl e do demo: `_projectMcpEnabled` no reload
};

/** @param {any} obj @param {string} caminho */
function ler(obj, caminho) {
  return caminho.split('.').reduce((atual, chave) => (atual == null ? atual : atual[chave]), obj);
}

test('todo caminho com default está mapeado — cobertura não apodrece sozinha', () => {
  const orfaos = defaultPaths()
    .filter(caminho => !caminho.startsWith('notify.'))
    .filter(caminho => !(caminho in PROJETADO));
  assert.deepEqual(orfaos, [],
    'caminho novo com `default:` precisa de entrada em PROJETADO (ou `null`, com o motivo)');
});

test('projetar {} devolve exatamente o default declarado no schema', () => {
  const projetado = config._project({});
  for (const [caminho, destino] of Object.entries(PROJETADO)) {
    if (!destino) continue;
    assert.deepEqual(
      ler(projetado, destino),
      defaultFor(caminho),
      `${caminho} → ${destino}: a projeção discorda do schema`,
    );
  }
});

test('lista com default não-vazio sobrevive à ausência da chave', () => {
  // As duas que divergiam. `categorias.transferencia` vazia faz o grupo Xfers
  // entrar em despesa operacional no app inteiro — `isTransferGroup` passa a
  // devolver false para tudo e `_transferExclusionSql` vira `1=1`.
  const projetado = config._project({});
  assert.deepEqual(projetado.actualBudget.transferGroupPatterns, ['xfer']);
  assert.deepEqual(projetado.actualBudget.recurringIncomeCategories, ['💼 Salário Líquido']);

  // E `[]` GRAVADO continua significando "desligado de propósito": a distinção
  // entre ausente e vazio é o que torna seguro ter default.
  const desligado = config._project({ categorias: { transferencia: [] } });
  assert.deepEqual(desligado.actualBudget.transferGroupPatterns, []);
});

test('canal de notificação ausente cai no default do schema, tipo a tipo', () => {
  const projetado = config._project({});
  for (const caminho of defaultPaths().filter(p => p.startsWith('notify.'))) {
    const tipo = caminho.slice('notify.'.length);
    assert.equal(projetado.notify[tipo], defaultFor(caminho), caminho);
  }
});

test('o default de lista é uma CÓPIA — mutar o projetado não contamina o schema', () => {
  const primeiro = config._project({});
  primeiro.actualBudget.transferGroupPatterns.push('contaminado');
  assert.deepEqual(config._project({}).actualBudget.transferGroupPatterns, ['xfer']);
  assert.deepEqual(defaultFor('categorias.transferencia'), ['xfer']);
});

// ─── Forma: nenhum literal de default fora de config/ ────────────────────────

/**
 * Arquivos que consomem config e já tiveram a sua cópia do default. `web/` entra
 * porque `web/relatorios.js` carregava `?? 0.70` — página não decide política.
 */
const VIGIADOS = [
  'actual/big4.js', 'actual/insights.js', 'actual/forecast.js', 'actual/db.js',
  'actual/reports.js', 'actual/plano.js',
  'email/monthly-spending.js', 'lib/utils.js', 'lib/state.js',
  'web/relatorios.js', 'web/plano-model.js', 'daemon/pagedata.js',
  'orchestration/pipeline.js',
];

/**
 * Literais que JÁ foram default duplicado neste repositório. A lista é de casos
 * reais, não um varredor genérico de números: `?? 0.5` viveu anos em
 * `actual/forecast.js` e `|| ['xfer']` era código morto em dois arquivos (`[]` é
 * truthy, então o fallback nunca disparava).
 */
const PROIBIDOS = [
  /\?\?\s*0\.70?\b/,
  /\?\?\s*0\.20?\b/,
  /\?\?\s*0\.5\b/,
  /\|\|\s*\[\s*'xfer'\s*\]/,
  /\?\?\s*meses\[0\]\?\.fixedRatioMax\s*\?\?\s*0/,
];

test('nenhum literal de default de Plano Consciente sobrevive fora de config/', () => {
  const achados = [];
  for (const arquivo of VIGIADOS) {
    const fonte = fs.readFileSync(path.join(RAIZ, arquivo), 'utf8');
    fonte.split('\n').forEach((linha, indice) => {
      if (linha.trim().startsWith('//') || linha.trim().startsWith('*')) return;
      for (const padrao of PROIBIDOS) {
        if (padrao.test(linha)) achados.push(`${arquivo}:${indice + 1} — ${linha.trim()}`);
      }
    });
  }
  assert.deepEqual(achados, [],
    'default é do schema (`defaultFor`), não literal no consumidor');
});

test('toda chave de plano.* declara default — senão a ausência vira zero mudo', () => {
  // `expectedRealReturn` está AUSENTE do parameters.json de produção. Isso é
  // legítimo (0 = acumulação pura, e o CLAUDE.md proíbe inventar taxa de
  // retirada segura), mas só é legítimo porque o zero é DECLARADO. Uma
  // chave de plano sem `default:` cairia num zero acidental.
  const semDefault = allVars()
    .filter(spec => spec.path.startsWith('plano.') && !('default' in spec))
    .map(spec => spec.path);
  assert.deepEqual(semDefault, []);
});

// "Suficiente" e a opção "Líquida" saíram em v2.197.0. Uma chave de schema sem
// consumidor vira campo de Configuração que não faz nada.
test('schema não declara plano.enoughMonths nem contas[].liquida', () => {
  const paths = allVars().map(spec => spec.path);
  assert.equal(paths.includes('plano.enoughMonths'), false);
  const contas = allVars().find(spec => spec.path === 'contas');
  const campos = (contas?.rowVars || []).map(f => f.path);
  assert.ok(campos.includes('papel'), 'sem os campos de conta, o teste não prova nada');
  assert.equal(campos.includes('liquida'), false, `campos de conta: ${campos.join(', ')}`);
});

test('margem usa origem manual por padrão', () => {
  assert.equal(config._project({}).actualBudget.safetyMarginModo, 'manual');
});
