'use strict';
const { writeParameters, baseParameters } = require('./_setup');

/**
 * O schema deixou de ser uma lista descritiva e virou o VALIDADOR do
 * parameters.json — o único do projeto. `config/config.js` é projeção pura e
 * chama `validateParameters`; o `PUT /api/config` chama a mesma função. Duas
 * implementações dariam duas respostas para "esta configuração está boa?", e o
 * usuário não teria como saber qual vale.
 *
 * Daí a divisão deste arquivo: estrutura (o schema é bem-formado e cobre o que
 * a config lê) e comportamento (o validador aceita e recusa o que deve).
 */
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  SCHEMA, TABS, validateParameters, validateValue, allVars, secretPaths, getPath,
} = require('../config/config-schema.js');
const config = require('../config/config.js');

test.afterEach(() => { writeParameters(); });

/** Config válida com um caminho alterado. @param {string} path @param {any} valor */
function comCampo(path, valor) {
  const p = baseParameters();
  const partes = path.split('.');
  let cur = p;
  for (const key of partes.slice(0, -1)) cur = cur[key];
  cur[partes[partes.length - 1]] = valor;
  return p;
}

/** Erros que apontam para um caminho. @param {any} p @param {string} path */
function errosEm(p, path) {
  return validateParameters(p).filter(e => e.path === path);
}

// ─── Estrutura ───────────────────────────────────────────────────────────────

test('schema é array de seções bem-formadas', () => {
  assert.ok(Array.isArray(SCHEMA) && SCHEMA.length > 0);
  for (const sec of SCHEMA) {
    assert.equal(typeof sec.section, 'string', 'seção sem nome');
    assert.equal(typeof sec.description, 'string', `${sec.section}: sem description`);
    assert.ok(Array.isArray(sec.vars) && sec.vars.length > 0, `${sec.section}: vars vazio`);
  }
});

test('toda seção mora numa aba, tem id único e título legível', () => {
  const abas = new Set(TABS.map(t => t.id));
  const ids = SCHEMA.map(s => s.id);
  assert.equal(new Set(ids).size, ids.length, 'id de seção repetido');
  for (const sec of SCHEMA) {
    assert.match(sec.id, /^[a-z][a-z-]*$/, `${sec.section}: id inválido`);
    assert.ok(abas.has(sec.tab), `${sec.section}: aba desconhecida "${sec.tab}"`);
    assert.ok(sec.question.trim().length > 0, `${sec.section}: título vazio`);
  }
});

test('todo campo tem nível, e a triagem é a do plano (39 · 27 · 30)', () => {
  const contagem = { core: 0, connection: 0, advanced: 0 };
  for (const v of allVars()) {
    assert.ok(v.tier in contagem, `${v.path}: nível inválido "${v.tier}"`);
    contagem[v.tier]++;
  }
  // 28 avançados no plano; `pluggy.itemIds` saiu do schema depois (Fase 6),
  // `actual.envelopeDesde` entrou com a fronteira da migração Envelope e
  // `llm.categorizeLearnRules` saiu com a fila de evidência da Automação e
  // `email.secure` saiu quando a porta passou a decidir o TLS, e a porta
  // (`email.smtpPort`) subiu para o cartão do e-mail pelo mesmo motivo. Os pisos
  // de Investimentos e Reserva entraram à vista, ao lado dos tetos (01/10/2026).
  // A margem de segurança da folga entrou nos avançados (12/10/2026) e saiu
  // para o cartão à vista com a origem e a margem juntas (26/12/2026). A chave
  // gratuita da CoinGecko entrou nas conexões (13/10/2026) e o idioma é o
  // vigésimo sétimo avançado desde a liberação do inglês (19/10/2026).
  // Sincronização e Frontend ficam visíveis nas abas Automação e Sistema. Os
  // três campos da captura pelo iPhone entraram à vista na Automação. O
  // conector MCP (`mcp.enabled`) entrou à vista no Sistema.
  // A URL pública própria do conector (`mcp.publicUrl`) veio ao lado da chave.
  // As três listas fiscais do IRPF entraram nos avançados (14/12/2026).
  // A data de geração do secret da Pluggy entrou nas conexões (15/12/2026).
  // A chave de API do Actual (`actual.apiKey`) entrou nas conexões, ao lado da senha.
  // O canal da Revisão anual entrou ao lado dos outros e-mails (31/12/2026).
  assert.deepEqual(contagem, { core: 39, connection: 27, advanced: 30 });
});

test('campo de conexão fica em Conexões ou nos canais de Avisos', () => {
  for (const sec of SCHEMA) {
    for (const v of sec.vars) {
      if (v.tier === 'connection') {
        const tab = ['email', 'pushover'].includes(sec.id) ? 'avisos' : 'conexoes';
        assert.equal(sec.tab, tab, `${v.path} fora de ${tab}`);
      }
    }
  }
});

test('cada campo tem caminho, tipo válido e rótulo', () => {
  const TIPOS = ['text', 'url', 'email', 'password', 'number', 'money', 'percent',
    'hours', 'list', 'enum', 'boolean', 'accounts', 'pairs', 'categoryPairs',
    // Referência a grupo/categoria do orçamento, por ID e com o nome resolvido
    // ao vivo — ver actual/categories.js.
    'ref', 'refList'];
  for (const sec of SCHEMA) {
    for (const v of sec.vars) {
      assert.match(v.path, /^[a-z][A-Za-z0-9.]*$/, `${sec.section}: caminho inválido "${v.path}"`);
      assert.ok(TIPOS.includes(v.type), `${v.path}: tipo inválido "${v.type}"`);
      // Sem rótulo o formulário mostraria o caminho cru ao usuário.
      assert.equal(typeof v.label, 'string', `${v.path}: sem label`);
    }
  }
});

test('todo enum tem choices, e o default está entre elas', () => {
  for (const v of allVars()) {
    if (v.type !== 'enum') continue;
    assert.ok(Array.isArray(v.choices) && v.choices.length > 0, `${v.path}: enum sem choices`);
    if (v.default !== undefined) {
      assert.ok(v.choices.includes(v.default), `${v.path}: default "${v.default}" fora das choices`);
    }
  }
});

test('não há caminhos duplicados', () => {
  const paths = allVars().map(v => v.path);
  const repetidos = paths.filter((p, i) => paths.indexOf(p) !== i);
  assert.deepEqual(repetidos, [], `caminhos repetidos: ${repetidos}`);
});

test('o default declarado é o que a config aplica quando a chave falta', () => {
  // Divergência aqui faria o formulário anunciar um valor e o sistema usar
  // outro — o usuário veria "0,70" na tela com 0,50 valendo no cálculo.
  /** @type {[string, () => any][]} */
  const casos = [
    ['plano.fixedRatioMax',       () => config.actualBudget.fixedRatioMax],
    ['plano.guiltFreeRatioMax',   () => config.actualBudget.guiltFreeRatioMax],
    ['plano.investmentRatioMin',  () => config.actualBudget.investmentRatioMin],
    ['plano.savingsRatioMin',     () => config.actualBudget.savingsRatioMin],
    ['plano.reserveTargetMonths', () => config.actualBudget.reserveTargetMonths],
    ['plano.investmentTarget',    () => config.actualBudget.investmentTarget],
    ['email.smtpPort',            () => config.email.smtpPort],
    ['frontend.sessionDays',      () => config.frontend.sessionDays],
    ['llm.provider',              () => config.llm.provider],
    ['llm.autoCategorize',        () => config.llm.autoCategorize],
    ['webpush.detail',            () => config.webpush.detail],
    ['daemon.syncWindows',        () => config.daemon.syncWindows],
    ['daemon.lightSyncWindows',   () => config.daemon.lightSyncWindows],
  ];

  const vars = new Map(allVars().map(v => [v.path, v]));
  // Namespaces esvaziados: cada leitura tem de cair no default declarado.
  writeParameters({
    plano: {}, email: {}, frontend: {}, webpush: {}, daemon: {},
    llm: { anthropic: {}, openai: {} },
  });

  for (const [path, ler] of casos) {
    const spec = vars.get(path);
    assert.ok(spec, `${path} não está no schema`);
    assert.deepEqual(ler(), spec.default, `${path}: schema diz ${JSON.stringify(spec.default)}`);
  }
});

test('todo campo que o formulário mostra é lido em algum lugar da config', () => {
  // Campo no schema que a config não projeta é controle morto: o usuário edita
  // e nada acontece. A lista abaixo é a projeção, achatada por namespace.
  const namespaces = ['actualBudget', 'pushover', 'llm', 'email', 'pluggy',
    'notify', 'daemon', 'frontend', 'webpush', 'coingecko', 'localization', 'captura', 'mcp'];
  const projetados = new Set();
  for (const ns of namespaces) {
    for (const chave of Object.keys(/** @type {any} */ (config)[ns])) projetados.add(chave);
  }
  // `contas` alimenta oito derivadas de uma vez; as duas categorias viram
  // investmentCategoryName/savingsCategoryName.
  const FOLHA = {
    'contas': 'accounts',
    'categorias.investimento': 'investmentCategoryName',
    'categorias.reserva': 'savingsCategoryName',
    'categorias.diariasViagem': 'travelAllowanceCategory',
    'categorias.viagensTrabalho': 'workTravelCategory',
    'categorias.fixos': 'fixedCategories',
    'categorias.gastoLivre': 'guiltFreeCategories',
    'categorias.receitaRecorrente': 'recurringIncomeCategories',
    'categorias.dividas': 'debtCategories',
    'categorias.irpfSaude': 'irpfHealthCategories',
    'categorias.irpfInstrucao': 'irpfEducationCategories',
    'categorias.irpfPrevidencia': 'irpfPensionCategories',
    'categorias.transferencia': 'transferGroupPatterns',
    'categorias.envelopeDiario': 'envelopeDailyCategories',
    'plano.fixedRatioMax': 'fixedRatioMax',
    'plano.guiltFreeRatioMax': 'guiltFreeRatioMax',
    'plano.reserveTargetMonths': 'reserveTargetMonths',
    'plano.investmentTarget': 'investmentTarget',
    'plano.savingsTarget': 'savingsTarget',
    'forecast.cadenceFollows': 'cadenceFollows',
    'autotransferencia.documentos': 'selfTransferDocuments',
    'autotransferencia.modo': 'selfTransferLink',
    'actual.serverUrl': 'serverURL',
    'actual.password': 'password',
    'actual.apiKey': 'apiKey',
    'actual.budgetId': 'budgetId',
    'actual.budgetName': 'budgetName',
    'actual.envelopeDesde': 'envelopeStartMonth',
    'llm.anthropic.apiKey': 'apiKey',
    'llm.anthropic.model': 'model',
    'llm.anthropic.fallbackModel': 'fallbackModel',
    'llm.openai.apiKey': 'apiKey',
    'llm.openai.model': 'model',
    'llm.openai.fallbackModel': 'fallbackModel',
    'llm.openai.baseUrl': 'openaiBaseUrl',
    'llm.backupProvider': 'backupProvider',
    // Provedores sem projeção plana própria: moram em `llm.providers` (resolvidos por provedor).
    'llm.deepseek.apiKey': 'providers', 'llm.deepseek.model': 'providers', 'llm.deepseek.fallbackModel': 'providers',
    'llm.custom.displayName': 'providers', 'llm.custom.baseUrl': 'providers', 'llm.custom.model': 'providers',
    'llm.custom.apiKey': 'providers', 'llm.custom.format': 'providers', 'llm.custom.timeoutSec': 'providers',
  };

  for (const v of allVars()) {
    const esperado = FOLHA[v.path] ?? v.path.split('.').pop();
    assert.ok(projetados.has(esperado),
      `${v.path} não aparece na projeção (procurei por "${esperado}") — campo morto no formulário?`);
  }
});

// ─── Segredos ────────────────────────────────────────────────────────────────

test('toda credencial está marcada como secret', () => {
  // O GET /api/config usa esta marcação para não mandar o valor ao browser.
  // Uma credencial fora da lista vaza para o cliente sem nada avisando.
  const obrigatorios = [
    'actual.password', 'actual.apiKey', 'actual.budgetId', 'pushover.user', 'pushover.token',
    'llm.anthropic.apiKey', 'llm.openai.apiKey', 'email.smtpPass',
    'pluggy.clientSecret',
    'webpush.privateKey', 'autotransferencia.documentos', 'coingecko.apiKey',
  ];
  const secretos = secretPaths();
  for (const path of obrigatorios) {
    assert.ok(secretos.has(path), `${path} deveria ser secret`);
  }
  // A pública do par VAPID não é segredo — o browser precisa dela para inscrever.
  assert.equal(secretos.has('webpush.publicKey'), false);
});

// ─── Validação: campo a campo ────────────────────────────────────────────────

test('a configuração de referência passa limpa', () => {
  assert.deepEqual(validateParameters(baseParameters()), []);
});

test('obrigatório vazio é recusado; opcional vazio, não', () => {
  assert.equal(errosEm(comCampo('actual.serverUrl', ''), 'actual.serverUrl').length, 1);
  assert.equal(errosEm(comCampo('email.smtpHost', ''), 'email.smtpHost').length, 0);
});

test('URL torta é recusada com o valor na mensagem', () => {
  const [erro] = errosEm(comCampo('actual.serverUrl', 'nao-e-url'), 'actual.serverUrl');
  assert.match(erro.message, /nao-e-url/);
});

// `email.secure` saiu do schema (a porta decide o TLS). Um parameters.json
// gravado antes ainda o carrega; a chave velha não pode invalidar a config.
test('email.secure antigo no arquivo é ignorado, sem erro', () => {
  assert.deepEqual(validateParameters(comCampo('email.secure', true)), validateParameters(baseParameters()));
  assert.equal(allVars().some(v => v.path === 'email.secure'), false);
});

test('credenciais antigas do navegador Pluggy não existem mais no schema', () => {
  for (const path of ['pluggy.githubUser', 'pluggy.githubPassword', 'pluggy.githubTotpSecret', 'pluggy.connections']) {
    assert.equal(allVars().some(v => v.path === path), false, path);
  }
  assert.ok(allVars().some(v => v.path === 'pluggy.itemIds'));
});

test('tipo errado é recusado em vez de coagido', () => {
  // Coagir esconderia o engano: `"true"` viraria true e o usuário nunca saberia
  // que gravou uma string onde o sistema espera booleano.
  assert.equal(errosEm(comCampo('webpush.enable', 'true'), 'webpush.enable').length, 1);
  assert.equal(errosEm(comCampo('email.smtpPort', '587'), 'email.smtpPort').length, 1);
  assert.equal(errosEm(comCampo('categorias.fixos', 'Moradia'), 'categorias.fixos').length, 1);
});

test('faixa numérica é respeitada nos dois extremos', () => {
  assert.equal(errosEm(comCampo('plano.fixedRatioMax', 1.5), 'plano.fixedRatioMax').length, 1);
  assert.equal(errosEm(comCampo('plano.fixedRatioMax', -0.1), 'plano.fixedRatioMax').length, 1);
  assert.equal(errosEm(comCampo('plano.fixedRatioMax', 0.55), 'plano.fixedRatioMax').length, 0);
  assert.equal(errosEm(comCampo('email.smtpPort', 70000), 'email.smtpPort').length, 1);
});

// ─── Soma dos quatro pilares ─────────────────────────────────────────────────

/** @param {Record<string, number|undefined>} plano */
function comPlano(plano) {
  const p = baseParameters();
  for (const [k, v] of Object.entries(plano)) {
    if (v === undefined) delete p.plano[k];
    else p.plano[k] = v;
  }
  return p;
}

const somaErros = (/** @type {any} */ p) => validateParameters(p).filter(e => /somam/.test(e.message));

test('pilares: somar exatamente 100% passa (a conta não é em float)', () => {
  assert.deepEqual(validateParameters(
    comPlano({ fixedRatioMax: 0.7, guiltFreeRatioMax: 0.2, investmentRatioMin: 0.05, savingsRatioMin: 0.05 })), []);
  // Em float, 0.5 + 0.32 + 0.07 + 0.11 dá 1.0000000000000002 e reprovaria.
  assert.deepEqual(validateParameters(
    comPlano({ fixedRatioMax: 0.5, guiltFreeRatioMax: 0.32, savingsRatioMin: 0.07, investmentRatioMin: 0.11 })), []);
});

test('pilares: soma acima de 100% reprova com o total na mensagem', () => {
  const p = comPlano({ fixedRatioMax: 0.7, guiltFreeRatioMax: 0.2, investmentRatioMin: 0.1, savingsRatioMin: 0.05 });
  const erros = somaErros(p);
  assert.equal(erros.length, 1);
  assert.equal(erros[0].path, 'plano.fixedRatioMax');
  assert.match(erros[0].message, /105%/);
});

test('pilares: chave ausente entra na soma pelo default do schema', () => {
  // Sem os tetos gravados valem 70% e 20%; 15% de piso passa de 100%.
  const p = comPlano({ fixedRatioMax: undefined, guiltFreeRatioMax: undefined, investmentRatioMin: 0.15 });
  assert.equal(somaErros(p).length, 1);
  assert.equal(somaErros(comPlano({ investmentRatioMin: undefined, savingsRatioMin: undefined })).length, 0);
});

test('pilares: valor fora da faixa não soma — o erro é só o do campo', () => {
  const p = comPlano({ fixedRatioMax: 1.5 });
  assert.equal(somaErros(p).length, 0);
  assert.equal(errosEm(p, 'plano.fixedRatioMax').length, 1);
});

test('enum fora do domínio lista as opções válidas', () => {
  const [erro] = errosEm(comCampo('llm.provider', 'gemini'), 'llm.provider');
  assert.match(erro.message, /anthropic/);
  assert.match(erro.message, /openai/);
});

test('ID de modelo é domínio ABERTO — a lista viva é da tela, não do validador', () => {
  // Em 13/08/2026 o schema saiu com um enum de modelos Claude 4.x, a produção
  // rodava `claude-sonnet-5`, e o daemon subiu com os TICKS PAUSADOS anunciando
  // "configuração incompleta" sobre uma config que estava certa. O provedor
  // lança modelo novo o tempo todo; prender isso num enum obrigaria a um deploy
  // só para poder usá-lo.
  for (const modelo of ['claude-sonnet-5', 'claude-opus-5', 'um-modelo-que-nao-existe-ainda']) {
    assert.deepEqual(errosEm(comCampo('llm.anthropic.model', modelo), 'llm.anthropic.model'), [],
      `"${modelo}" deveria ser aceito`);
  }
  const models = allVars().filter(v => v.dataSource === 'llmModels');
  assert.deepEqual(models.map(v => `${v.path}:${v.llmProvider}`), [
    'llm.anthropic.model:anthropic', 'llm.anthropic.fallbackModel:anthropic',
    'llm.openai.model:openai', 'llm.openai.fallbackModel:openai',
    'llm.deepseek.model:deepseek', 'llm.deepseek.fallbackModel:deepseek', 'llm.custom.model:custom',
  ]);
  for (const v of models) assert.equal(v.choices, undefined, `${v.path}: modelo não pode ter domínio fechado`);
  assert.equal(allVars().find(v => v.path === 'llm.anthropic.model').default, 'claude-opus-5-5');
});

test('início do Envelope só aceita AAAA-MM, e vazio é o default', () => {
  for (const ruim of ['2027-1', '2027-13', '01/2027', '2027-01-01']) {
    assert.equal(errosEm(comCampo('actual.envelopeDesde', ruim), 'actual.envelopeDesde').length, 1, ruim);
  }
  assert.equal(errosEm(comCampo('actual.envelopeDesde', '2027-01'), 'actual.envelopeDesde').length, 0);
  assert.equal(errosEm(comCampo('actual.envelopeDesde', ''), 'actual.envelopeDesde').length, 0);
});

test('hora fora de 0–23 é recusada no arquivo', () => {
  assert.equal(errosEm(comCampo('daemon.syncWindows', [7, 25]), 'daemon.syncWindows').length, 1);
  assert.equal(errosEm(comCampo('daemon.syncWindows', []), 'daemon.syncWindows').length, 1);
});

test('notify é a exceção deliberada: canal torto não invalida a config', () => {
  // Parar de notificar por causa de um typo é pior do que notificar pelo canal
  // errado — o valor cai no default com WARN (ver config/config.js).
  assert.deepEqual(validateParameters(comCampo('notify.daily', 'telepatia')), []);
});

// ─── Validação: regras de conjunto ───────────────────────────────────────────

for (const roles of [['reserva'], ['investimento'], ['reserva', 'investimento']]) {
  test(`configuração sem ${roles.join(' e ')} e sem suas categorias`, () => {
    const config = baseParameters();
    for (const role of roles) {
      delete config.categorias[role];
      assert.equal(errosEm(config, 'categorias.' + role)[0].code, 'config.validation.required');
      config.contas = config.contas.filter(c => c.papel !== role);
    }
    assert.deepEqual(validateParameters(config), []);
  });
}

for (const papel of ['reserva', 'investimento']) {
  test(`recusa duas contas de ${papel}`, () => {
    const config = baseParameters();
    config.contas.push({ id: 'duplicada', rotulo: 'Outra conta', papel });
    assert.equal(errosEm(config, 'contas')[0].code, 'config.validation.pillarAccountMultiple');
  });
}

test('ID e rótulo repetidos são recusados — o histórico é chaveado por rótulo', () => {
  const idRepetido = baseParameters();
  idRepetido.contas.push({ id: 'abc123', rotulo: 'Outra', papel: 'corrente' });
  assert.match(errosEm(idRepetido, 'contas[3].id')[0].message, /ID repetido/);

  const rotuloRepetido = baseParameters();
  rotuloRepetido.contas.push({ id: 'zzz999', rotulo: 'Test Account', papel: 'corrente' });
  assert.match(errosEm(rotuloRepetido, 'contas[3].rotulo')[0].message, /histórico de patrimônio/);
});

test('papel desconhecido é recusado', () => {
  const p = baseParameters();
  p.contas[0].papel = 'poupancinha';
  assert.match(errosEm(p, 'contas[0].papel')[0].message, /Papel desconhecido/);
});

test('modo manual exige limite configurado e recusa enum desconhecido', () => {
  const semLimite = baseParameters();
  semLimite.contas[0].chequeEspecialModo = 'manual';
  delete semLimite.contas[0].chequeEspecial;
  assert.ok(errosEm(semLimite, 'contas[0].chequeEspecial').length);

  const invalido = baseParameters();
  invalido.contas[0].chequeEspecialModo = 'banco';
  assert.ok(errosEm(invalido, 'contas[0].chequeEspecialModo').length);
});

test('dividaId só é válido em conta papel emprestimo', () => {
  const p = baseParameters();
  p.contas[0].papel = 'corrente';
  p.contas[0].dividaId = 'IPOC-1';
  const erros = validateParameters(p);
  assert.ok(erros.some(e => e.path === 'contas[0].dividaId'));
});

test('contrapartida da previdência: aceita 0–200% e teto em centavos só na conta de previdência', () => {
  const p = baseParameters();
  p.contas.push({ id: 'prev001', rotulo: 'Previdência', papel: 'previdencia', contrapartida: 1, contrapartidaTeto: 30000 });
  assert.deepEqual(validateParameters(p).filter(e => e.path.startsWith('contas[')), []);

  const acima = baseParameters();
  acima.contas.push({ id: 'prev001', rotulo: 'Previdência', papel: 'previdencia', contrapartida: 2.01 });
  assert.ok(validateParameters(acima).some(e => e.path === 'contas[3].contrapartida'));

  const negativo = baseParameters();
  negativo.contas.push({ id: 'prev001', rotulo: 'Previdência', papel: 'previdencia', contrapartida: -0.01 });
  assert.ok(validateParameters(negativo).some(e => e.path === 'contas[3].contrapartida'));

  const tetoInvalido = baseParameters();
  tetoInvalido.contas.push({ id: 'prev001', rotulo: 'Previdência', papel: 'previdencia', contrapartidaTeto: -1 });
  assert.ok(validateParameters(tetoInvalido).some(e => e.path === 'contas[3].contrapartidaTeto'));

  const papelErrado = baseParameters();
  papelErrado.contas[0].contrapartida = 1;
  const erro = validateParameters(papelErrado).find(e => e.path === 'contas[0].contrapartida');
  assert.match(erro.message, /previdencia/);
});

test('dividaId duplicado entre contas é recusado', () => {
  const p = baseParameters();
  p.contas.push({ id: 'loan001', rotulo: 'Dívida Imóvel', papel: 'emprestimo', dividaId: 'IPOC-1' });
  p.contas.push({ id: 'loan002', rotulo: 'Consignado', papel: 'emprestimo', dividaId: 'IPOC-1' });
  const erros = validateParameters(p);
  // baseParameters() já traz 3 contas (índices 0-2); os dois empréstimos
  // empurrados entram em 3 e 4 — o segundo é quem dispara a duplicidade.
  assert.ok(erros.some(e => e.path === 'contas[4].dividaId'));
});

test('dividaId válido em conta emprestimo passa', () => {
  const p = baseParameters();
  p.contas.push({ id: 'loan001', rotulo: 'Dívida Imóvel', papel: 'emprestimo', dividaId: 'IPOC-1' });
  const erros = validateParameters(p);
  assert.deepEqual(erros.filter(e => e.path.includes('dividaId')), []);
});

test('investimentoItemIds só é válido em conta papel investimento ou reserva', () => {
  const p = baseParameters();
  p.contas[0].papel = 'corrente';
  p.contas[0].investimentoItemIds = ['item-1'];
  const erros = validateParameters(p);
  assert.ok(erros.some(e => e.path === 'contas[0].investimentoItemIds'));
});

test('investimentoItemIds precisa ser array de strings', () => {
  const p = baseParameters();
  const contaInvest = p.contas.find(c => c.papel === 'investimento');
  contaInvest.investimentoItemIds = 'item-1';
  const erros = validateParameters(p);
  assert.ok(erros.some(e => e.path.includes('investimentoItemIds')));
});

test('mesmo itemId vinculado a duas contas é recusado', () => {
  const p = baseParameters();
  const [investConta, reservaConta] = [
    p.contas.find(c => c.papel === 'investimento'),
    p.contas.find(c => c.papel === 'reserva'),
  ];
  investConta.investimentoItemIds = ['item-1'];
  reservaConta.investimentoItemIds = ['item-1'];
  const erros = validateParameters(p);
  assert.ok(erros.some(e => e.path.includes('investimentoItemIds')));
});

test('investimentoItemIds válido em conta investimento ou reserva passa', () => {
  const p = baseParameters();
  p.contas.find(c => c.papel === 'investimento').investimentoItemIds = ['item-1'];
  p.contas.find(c => c.papel === 'reserva').investimentoItemIds = ['item-2'];
  const erros = validateParameters(p);
  assert.deepEqual(erros.filter(e => e.path.includes('investimentoItemIds')), []);
});

test('Sync ID e nome do orçamento: um dos dois basta, nenhum não', () => {
  assert.equal(errosEm(comCampo('actual.budgetId', ''), 'actual.budgetId').length, 1);

  const comNome = comCampo('actual.budgetId', '');
  comNome.actual.budgetName = 'Meu Orçamento';
  assert.deepEqual(validateParameters(comNome), []);
});

test('Web Push ligado exige par de chaves e subject no formato da spec', () => {
  const p = baseParameters();
  p.webpush = { enable: true, publicKey: '', privateKey: '', subject: '', detail: 'full' };
  const caminhos = validateParameters(p).map(e => e.path);
  assert.ok(caminhos.includes('webpush.publicKey'));
  assert.ok(caminhos.includes('webpush.subject'));

  p.webpush = { enable: true, publicKey: 'pub', privateKey: 'priv', subject: 'voce@exemplo.com', detail: 'full' };
  // Sem o esquema mailto:/https: a Apple recusa com 403 mudo — por isso falha aqui.
  assert.equal(errosEm(p, 'webpush.subject').length, 1);

  p.webpush.subject = 'mailto:voce@exemplo.com';
  assert.deepEqual(validateParameters(p), []);
});

test('desligado, o Web Push não cobra chave nenhuma', () => {
  const p = baseParameters();
  p.webpush = { enable: false, publicKey: '', privateKey: '', subject: '', detail: 'full' };
  assert.deepEqual(validateParameters(p), []);
});

test('vincular autotransferência NÃO exige documento', () => {
  // Exigia, enquanto o gatilho era o CPF no texto importado. O gatilho passou a
  // ser a classificação da Pluggy ("mesma pessoa"), que não depende de nada
  // configurado — manter a exigência recusaria uma configuração que funciona.
  const p = comCampo('autotransferencia.modo', 'apply');
  assert.deepEqual(errosEm(p, 'autotransferencia.documentos'), []);
  assert.deepEqual(validateParameters(p), []);

  p.autotransferencia.documentos = ['111.111.111-11'];
  assert.deepEqual(validateParameters(p), [], 'e continua válido com documento');
});

test('llm.promptFile saiu do schema e a chave órfã num arquivo antigo não invalida a config', () => {
  // O resumo do sync (o único leitor do prompt configurável) foi removido; o
  // parameters.json de uma instalação existente continua com a chave. Recusar
  // chave desconhecida pausaria o daemon com uma config que está certa.
  assert.equal(allVars().some(v => v.path === 'llm.promptFile'), false);
  const p = baseParameters();
  /** @type {any} */ (p.llm).promptFile = 'prompts/summary.prompt';
  assert.deepEqual(validateParameters(p), []);
});

// ─── Utilitários ─────────────────────────────────────────────────────────────

test('getPath atravessa o objeto e devolve undefined sem lançar', () => {
  const p = baseParameters();
  assert.equal(getPath(p, 'llm.anthropic.model'), 'claude-haiku-4-5-20251001');
  assert.equal(getPath(p, 'llm.nao.existe.nada'), undefined);
  assert.equal(getPath(p, 'actual.password.mais.fundo'), undefined);
});

test('PARAMETERS.md está em dia com o schema', () => {
  // Doc gerada que ninguém regenera vira doc errada — que é pior do que doc
  // nenhuma, porque parece confiável. Este teste é o gatilho de regeneração:
  // `npm run docs`.
  const fs = require('node:fs');
  const { gerar, DESTINO } = require('../scripts/generate-parameters-doc.js');
  const atual = fs.existsSync(DESTINO) ? fs.readFileSync(DESTINO, 'utf8') : '';
  assert.equal(atual, gerar(), 'PARAMETERS.md defasado — rode `npm run docs`');
});

test('validateValue trata lista vazia como ausente', () => {
  // `[]` e `''` significam "não preenchido" — obrigatório reclama, opcional não.
  assert.notEqual(validateValue({ path: 'x', type: 'list', required: true }, []), null);
  assert.equal(validateValue({ path: 'x', type: 'list' }, []), null);
});

test('hint de chequeEspecialModo não promete fallback quando o banco relata zero', () => {
  const campo = SCHEMA.flatMap(s => s.vars)
    .find(v => v.type === 'accounts').rowVars.find(r => r.path === 'chequeEspecialModo');
  assert.match(campo.hint, /fato do banco|informa zero|vence o fallback/i);
  assert.doesNotMatch(campo.hint, /^Automático usa o banco e mantém o valor digitado como fallback\.$/);
});

// ─── Conexões que o sistema abre: https, ou http só na rede local/interna ───

const URL_ACEITA = [
  'https://actual.exemplo.com', 'https://203.0.113.10:5006',
  'http://actual:5006', 'http://localhost:5006', 'http://app.localhost',
  'http://127.0.0.1:5006', 'http://10.0.0.5', 'http://172.16.0.1', 'http://172.31.255.255',
  'http://192.168.0.10:5006', 'http://100.120.203.120:5006', 'http://169.254.1.1',
  'http://[::1]:5006', 'http://[fd7a:115c:a1e0::1]', 'http://[fe80::1]',
  'http://[::ffff:127.0.0.1]:5006', 'http://host.docker.internal:5006',
];
const URL_RECUSADA = [
  'http://actual.exemplo.com', 'http://203.0.113.10:5006', 'http://8.8.8.8',
  'http://172.32.0.1', 'http://100.128.0.1', 'http://[2001:db8::1]',
  'http://[::ffff:8.8.8.8]', 'ftp://actual.exemplo.com', 'ws://actual:5006',
  'http://host.docker.internal.exemplo.com',
];

for (const campo of ['actual.serverUrl', 'llm.openai.baseUrl']) {
  test(`${campo}: https em qualquer endereço; http só local ou interno`, () => {
    for (const url of URL_ACEITA) {
      assert.deepEqual(errosEm(comCampo(campo, url), campo), [], `deveria aceitar ${url}`);
    }
    for (const url of URL_RECUSADA) {
      const erros = errosEm(comCampo(campo, url), campo);
      assert.equal(erros.length, 1, `deveria recusar ${url}`);
      assert.match(erros[0].message, /https:\/\//);
    }
  });
}

// Os `publicUrl` são links que o navegador abre; a regra é das conexões do sistema.
test('publicUrl continua aceitando http público (é link, não conexão do sistema)', () => {
  for (const campo of ['actual.publicUrl', 'frontend.publicUrl']) {
    assert.deepEqual(errosEm(comCampo(campo, 'http://exemplo.com'), campo), [], campo);
  }
});

// ─── LLM: DeepSeek, Customizado e provedor de reserva ────────────────────────

const LLM = require('../config/config-schema.js');

/** Config com o campo do LLM trocado. @param {Record<string, any>} llm */
function comLlm(llm) {
  return { ...baseParameters(), llm: { ...baseParameters().llm, ...llm } };
}

test('llm.provider aceita anthropic, openai, deepseek e customizado', () => {
  assert.deepEqual(LLM.LLM_PROVIDERS, ['anthropic', 'openai', 'deepseek', 'custom']);
  for (const provider of LLM.LLM_PROVIDERS) {
    const p = comLlm(provider === 'custom'
      ? { provider, custom: { baseUrl: 'http://localhost:11434/v1', model: 'llama3' } }
      : { provider, [provider]: { ...baseParameters().llm[provider], apiKey: 'k' } });
    assert.deepEqual(errosEm(p, 'llm.provider'), [], provider);
  }
  const erros = errosEm(comLlm({ provider: 'gemini' }), 'llm.provider');
  assert.deepEqual(erros.map(e => e.code), ['config.validation.enum']);
});

test('reserva igual ao principal é recusada; nenhuma reserva é válida', () => {
  const p = comLlm({ provider: 'anthropic', backupProvider: 'anthropic' });
  const erros = errosEm(p, 'llm.backupProvider');
  assert.deepEqual(erros.map(e => e.code), ['config.validation.llmBackupSame']);
  assert.match(erros[0].message, /diferente do provedor principal/);
  assert.deepEqual(errosEm(comLlm({ provider: 'anthropic', backupProvider: '' }), 'llm.backupProvider'), []);
});

test('Customizado: URL só http/https, com localhost e IP de rede local; modelo obrigatório', () => {
  for (const url of ['http://localhost:11434/v1', 'http://192.168.0.50:8080/v1',
    'https://llm.minha-casa.lan/v1', 'http://10.0.0.9:8000/v1']) {
    const p = comLlm({ provider: 'custom', custom: { baseUrl: url, model: 'llama3' } });
    assert.deepEqual(errosEm(p, 'llm.custom.baseUrl'), [], url);
  }
  for (const url of ['ftp://localhost/v1', 'ws://localhost/v1', 'localhost:11434']) {
    const p = comLlm({ provider: 'custom', custom: { baseUrl: url, model: 'llama3' } });
    const erros = errosEm(p, 'llm.custom.baseUrl');
    assert.equal(erros.length, 1, url);
    assert.match(erros[0].message, /http:\/\/ ou https:\/\//);
  }
  const semModelo = comLlm({ provider: 'custom', custom: { baseUrl: 'http://localhost:11434/v1', model: '' } });
  assert.deepEqual(errosEm(semModelo, 'llm.custom.model').map(e => e.code), ['config.validation.llmModelRequired']);
});

test('Customizado como reserva também exige URL e modelo', () => {
  const p = comLlm({ provider: 'anthropic', backupProvider: 'custom', custom: { baseUrl: '', model: '' } });
  assert.deepEqual(errosEm(p, 'llm.custom.baseUrl').map(e => e.code), ['config.validation.required']);
  assert.deepEqual(errosEm(p, 'llm.custom.model').map(e => e.code), ['config.validation.llmModelRequired']);
});

test('tempo limite do Customizado fora da faixa é recusado com o limite', () => {
  const caso = value => computeTimeoutErr(comLlm({ provider: 'custom',
    custom: { baseUrl: 'http://localhost:11434/v1', model: 'llama3', timeoutSec: value } }));
  function computeTimeoutErr(p) { return errosEm(p, 'llm.custom.timeoutSec'); }
  assert.deepEqual(caso(120), []);
  // Ausente ou em branco vale o padrão do schema, o mesmo do teste de conexão.
  for (const vazio of [undefined, null, '']) assert.deepEqual(caso(vazio), [], String(vazio));
  assert.equal(caso(1)[0].code, 'config.validation.minimum');
  assert.equal(caso(5000)[0].code, 'config.validation.maximum');
  assert.equal(caso('120')[0].code, 'config.validation.number');
});

test('resolveLlmProvider resolve os campos de cada provedor a partir do cru', () => {
  const llm = comLlm({}).llm;
  const ds = LLM.resolveLlmProvider(llm, 'deepseek');
  assert.deepEqual([ds.baseUrl, ds.model], [LLM.LLM_DEEPSEEK_BASE_URL, '']);
  const custom = LLM.resolveLlmProvider({ ...llm,
    custom: { baseUrl: 'http://localhost:11434/v1/', model: 'llama3', timeoutSec: 300, displayName: 'Ollama' } }, 'custom');
  assert.deepEqual([custom.baseUrl, custom.model, custom.timeoutMs, custom.fallbackModel, custom.displayName],
    ['http://localhost:11434/v1/', 'llama3', 300_000, '', 'Ollama']);
  const semTimeout = LLM.resolveLlmProvider({ ...llm,
    custom: { baseUrl: 'http://localhost:11434/v1/', model: 'llama3' } }, 'custom');
  assert.equal(semTimeout.timeoutMs, LLM.defaultFor('llm.custom.timeoutSec') * 1000);
  const openai = LLM.resolveLlmProvider(llm, 'openai');
  assert.equal(openai.baseUrl, 'https://api.openai.com/v1');
  const anthropic = LLM.resolveLlmProvider({ ...llm, anthropic: { apiKey: 'k' } }, 'anthropic');
  assert.equal(anthropic.model, LLM.defaultFor('llm.anthropic.model'));
});

test('DeepSeek sem modelo escolhido é recusado — não há modelo padrão no código', () => {
  const principal = comLlm({ provider: 'deepseek', deepseek: { apiKey: 'sk-ds', model: '' } });
  assert.deepEqual(errosEm(principal, 'llm.deepseek.model').map(e => e.code),
    ['config.validation.llmChooseModel']);
  const reserva = comLlm({ provider: 'anthropic', backupProvider: 'deepseek',
    deepseek: { apiKey: 'sk-ds', model: '' } });
  assert.deepEqual(errosEm(reserva, 'llm.deepseek.model').map(e => e.code),
    ['config.validation.llmChooseModel']);
  const escolhido = comLlm({ provider: 'deepseek', deepseek: { apiKey: 'sk-ds', model: 'ds-chat' } });
  assert.deepEqual(errosEm(escolhido, 'llm.deepseek.model'), []);
});

test('modelo só é exigido do provedor em uso; a chave sem modelo pode ser salva', () => {
  for (const id of ['openai', 'deepseek']) {
    const guardada = comLlm({ provider: 'anthropic', [id]: { apiKey: 'k', model: '' } });
    assert.deepEqual(errosEm(guardada, `llm.${id}.model`), [], `${id}: provedor fora de uso`);
  }
  const guardadaCustom = comLlm({ provider: 'anthropic',
    custom: { baseUrl: 'http://localhost:11434/v1', model: '' } });
  assert.deepEqual(errosEm(guardadaCustom, 'llm.custom.model'), [], 'Customizado fora de uso');
  const guardadaAnthropic = comLlm({ provider: 'openai', openai: { apiKey: 'k', model: 'gpt-5' },
    anthropic: { apiKey: 'k-ant', model: '' } });
  assert.deepEqual(errosEm(guardadaAnthropic, 'llm.anthropic.model'), [],
    'Anthropic tem modelo padrão');

  for (const id of ['openai', 'deepseek']) {
    const principal = comLlm({ provider: id, [id]: { apiKey: 'k', model: '' } });
    const erro = errosEm(principal, `llm.${id}.model`)[0];
    assert.equal(erro?.code, 'config.validation.llmChooseModel', `${id}: principal`);
    assert.match(erro.message, /OpenAI|DeepSeek/);
    const reserva = comLlm({ provider: 'anthropic', backupProvider: id, [id]: { apiKey: 'k', model: '' } });
    assert.equal(errosEm(reserva, `llm.${id}.model`)[0]?.code,
      'config.validation.llmChooseModel', `${id}: reserva`);
  }
});

test('link do Atalho pronto só aceita o compartilhamento do iCloud', () => {
  const spec = allVars().find(v => v.path === 'captura.atalhoUrl');
  assert.ok(spec, 'campo captura.atalhoUrl ausente');
  assert.equal(validateValue(spec, 'https://www.icloud.com/shortcuts/AbC_-123'), null);
  assert.equal(validateValue(spec, ''), null, 'o campo é opcional');
  assert.match(validateValue(spec, 'https://example.com/shortcuts/abc'), /icloud\.com\/shortcuts/);
  assert.match(validateValue(spec, 'http://www.icloud.com/shortcuts/abc'), /icloud\.com\/shortcuts/);
  assert.match(validateValue(spec, 'https://www.icloud.com/outra/abc'), /icloud\.com\/shortcuts/);

  const valido = baseParameters();
  valido.captura = { ...valido.captura, atalhoUrl: 'https://www.icloud.com/shortcuts/AbC_-123' };
  assert.deepEqual(errosEm(valido, 'captura.atalhoUrl'), []);
  const invalido = baseParameters();
  invalido.captura = { ...invalido.captura, atalhoUrl: 'https://www.icloud.com/shortcuts/' };
  assert.equal(errosEm(invalido, 'captura.atalhoUrl')[0]?.code, 'config.validation.shortcutUrl');
  assert.equal(config._project(valido).captura.atalhoUrl, 'https://www.icloud.com/shortcuts/AbC_-123');
});

// ─── Credencial do Actual: senha OU chave de API ─────────────────────────────

test('o Actual aceita só a senha, só a chave de API, e recusa nenhuma das duas', () => {
  const KEY = 'actual_' + 'D'.repeat(43);
  const comActual = patch => {
    const p = baseParameters();
    Object.assign(p.actual, patch);
    return validateParameters(p).filter(e => e.path.startsWith('actual.'));
  };
  assert.deepEqual(comActual({ password: 'senha', apiKey: '' }), []);
  assert.deepEqual(comActual({ password: '', apiKey: KEY }), []);
  const nenhuma = comActual({ password: '', apiKey: '' });
  assert.equal(nenhuma.length, 1);
  assert.equal(nenhuma[0].path, 'actual.password');
  assert.equal(nenhuma[0].code, 'config.validation.actualCredential');
});
