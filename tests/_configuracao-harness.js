'use strict';
// Fixtures e helpers comuns aos testes da página /configuracao no navegador
// (tests/configuracao-*browser.test.js).
const path     = require('node:path');
const fs       = require('node:fs');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions, installSharedFormatters, installDomStubs, loadWebScripts } = require('./_web-harness.js');
const { readForEditor } = require('../config/config-editor.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { localizeTemplate } = require('../lib/localized-template.js');
const { writeParameters, baseParameters } = require('./_setup');

const ROOT = path.join(__dirname, '..');

const CONSENT_ERROR_FIXTURE = {
  itemId: 'item-1', institutionName: 'Toro Investimentos', state: 'login-error',
  products: ['ACCOUNTS'], expiresAt: null, revokedAt: null,
  sourceUpdatedAt: '2026-08-25T10:00:00.000Z',
};

/** Config de referência com credenciais, para provar que elas não descem. */
function comSegredos() {
  const p = baseParameters();
  p.actual.password = 'senha-do-actual';
  p.pushover = { user: 'u-secreto', token: 't-secreto' };
  p.llm.anthropic.apiKey = 'sk-ant-secreta';
  p.contas = [
    { id: 'id-cef',  rotulo: 'Conta Corrente A',           papel: 'corrente', chequeEspecial: 1000000, pluggy: true },
    { id: 'id-casa', rotulo: 'Imóvel',          papel: 'patrimonio' },
    { id: 'id-inv',  rotulo: 'Investimentos', papel: 'investimento' },
    { id: 'id-eco',  rotulo: 'Economias',     papel: 'reserva' },
  ];
  return p;
}

/**
 * Monta a página com o payload REAL do `readForEditor` — o mesmo que a rota
 * devolve. Um payload fabricado no teste provaria só que a página concorda
 * consigo mesma.
 * @param {import('playwright').Page} page
 * @param {{parametros?: any, sources?: any, financialProfiles?: any, pendingAccounts?: any, consentHealth?: any, pluggySecret?: any, identityCandidates?: any, nextSteps?: any, llmModels?: any, llmModelsDraft?: any, llmDeferred?: boolean, sourcesDeferred?: boolean, llmTest?: any, llmTestDeferred?: boolean, llmTestError?: { status: number, body: any }, llmModelsError?: { provider: string, status: number, body: any }, pluggy?: any, pluggyConexoes?: any, compras?: {meli?: {settings?: any, status?: any, error?: string}, amazon?: {status?: any, error?: string}}, sarcasmo?: 'tars'|'desativado', avisarVersaoNova?: boolean, hash?: string, url?: string, captura?: any, mcp?: any}} [opts]
 */
async function renderConfig(page, opts = {}) {
  writeParameters(opts.parametros || comSegredos());
  const context = createLocaleContext(opts.parametros?.localization?.locale || 'pt-BR');
  const payload = {
    ...readForEditor(context),
    financialProfiles: opts.financialProfiles || {},
    pendingAccounts: opts.pendingAccounts || [],
    consentHealth: opts.consentHealth || [],
    pluggyConexoes: opts.pluggyConexoes || (opts.consentHealth || []).map(c => ({
      itemId: c.itemId, institutionName: c.institutionName, institutions: [], accounts: null, state: c.state })),
    pluggySecret: opts.pluggySecret ?? null,
    identityCandidates: opts.identityCandidates || [],
    nextSteps: 'nextSteps' in opts ? opts.nextSteps : null,
    sarcasmo: opts.sarcasmo || 'desativado',
    avisarVersaoNova: opts.avisarVersaoNova !== false,
  };

  await page.route('**/static/fonts/*.woff2', route => route.fulfill({
    path: path.join(ROOT, 'web', 'fonts', path.basename(new URL(route.request().url()).pathname)),
    contentType: 'font/woff2',
  }));

  const partial = localizeTemplate(
    fs.readFileSync(path.join(ROOT, 'web', 'partials', 'configuracao.html'), 'utf8'),
    context);
  // `setContent` preserva a URL da página. Passar por uma URL real antes dele
  // permite testar a aba/âncora que o link do menu Mais entrega.
  if (opts.url) {
    await page.route('http://actual.test/**', route => route.fulfill({
      status: 200, contentType: 'text/html',
      body: '<!doctype html><html lang="pt-BR"><head></head><body></body></html>',
    }));
    await page.goto(opts.url);
  }
  await page.setContent(`<base href="http://actual.test/"><main class="db-main" id="root">${partial}</main>`);
  await addAppCss(page);

  await installSharedFormatters(page);
  await installDomStubs(page);

  const sources = opts.sources || {
    ok: true, available: true,
    accounts: [{ id: 'id-cef', name: 'Conta Corrente A' }, { id: 'id-eco', name: 'Economias' }],
    categories: [{ id: 'c1', name: '🏠 Moradia', group: 'Fixos' }],
    groups: [{ id: 'g1', name: '🔄 Xfers', isIncome: false }],
  };

  const llmModels = opts.llmModels || {
    anthropic: { ok: true, available: true, models: LLM_ANTHROPIC },
    openai: { ok: true, available: false, models: [], error: 'Salve a chave de API para listar os modelos.' },
    deepseek: { ok: true, available: true, models: [{ id: 'ds-chat', label: 'DeepSeek Chat' }] },
    custom: { ok: true, available: true, models: [{ id: 'llama3', label: 'llama3' }] },
  };

  await page.evaluate(({ payload, sources, llmModels, llmModelsDraft, llmDeferred, sourcesDeferred, llmTest, llmTestDeferred, llmTestError, llmModelsError, pluggy, captura, mcp, compras }) => {
    const w = /** @type {any} */ (window);
    w.__pluggy = pluggy;
    w.__puts = [];
    w.__llmModelCalls = [];
    // Segura a resposta da lista de modelos até o teste soltar: é como se prova
    // que a página abre antes dela e que ela não apaga uma escolha já feita.
    w.__llmGate = new Promise(resolve => { w.__releaseLlm = resolve; });
    w.__sourcesGate = new Promise(resolve => { w.__releaseSources = resolve; });
    w.__cfg = { ok: true, ...payload };
    w.__captura = { ok: true, valorMax: 5000000, diasSemPar: 5, ...captura };
    w.__capturaCalls = [];
    w.__mcp = { status: { ok: true, enabled: false, resource: null, reason: 'off' }, clients: [], entries: [], ...mcp };
    w.__mcpCalls = [];
    w.fetch = async (url, init) => {
      if (String(url).startsWith('/api/mcp/')) {
        const body = init && init.body ? JSON.parse(init.body) : null;
        w.__mcpCalls.push({ url: String(url), method: (init && init.method) || 'GET', body });
        const json = value => ({ ok: true, status: 200, json: async () => ({ ok: true, ...value }) });
        if (String(url).endsWith('/status')) return json(w.__mcp.status);
        if (String(url).endsWith('/clients')) return json({ clients: w.__mcp.clients });
        if (String(url).includes('/log')) return json({ entries: w.__mcp.entries });
        if (String(url).endsWith('/clients/revoke')) {
          w.__mcp.clients = w.__mcp.clients.filter(c => c.clientId !== body.clientId);
          return json({ revoked: true });
        }
      }
      if (String(url).includes('/api/captura/')) {
        const metodo = (init && init.method) || 'GET';
        const body = init && init.body ? JSON.parse(init.body) : null;
        w.__capturaCalls.push({ url: String(url), method: metodo, body });
        if (String(url).endsWith('/config')) return { ok: true, status: 200, json: async () => w.__captura };
        if (String(url).includes('/tokens/revoke')) {
          w.__captura.tokens = w.__captura.tokens.filter(t => t.id !== body.id);
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (String(url).endsWith('/tokens')) {
          const registro = { id: 'tok-' + (w.__captura.tokens.length + 1), label: body.label,
            createdAt: '2026-09-20T15:00:00.000Z', lastUsedAt: null, revokedAt: null };
          w.__captura.tokens.push(registro);
          return { ok: true, status: 200, json: async () => ({ ok: true, token: 'cp_teste_' + 'a'.repeat(36), registro }) };
        }
        if (String(url).endsWith('/cartoes')) {
          w.__captura.cartoes = w.__captura.cartoes.filter(c => c.cartao !== body.cartao);
          if (body.contaId) {
            const conta = w.__captura.contas.find(c => c.id === body.contaId);
            w.__captura.cartoes.push({ cartao: body.cartao, contaId: body.contaId, contaNome: conta?.rotulo || '' });
          }
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        if (String(url).endsWith('/pendentes/lancar')) {
          w.__captura.pendentes = w.__captura.pendentes.filter(p => p.id !== body.id);
          return { ok: true, status: 200, json: async () => ({ ok: true, resultado: { status: 'gravada' } }) };
        }
      }
      // Integrações de compra: sem `compras`, nenhuma das duas está configurada.
      const compra = String(url).match(/^\/api\/integrations\/(mercado-livre|amazon)\/(settings|status)$/);
      if (compra) {
        const dado = (compra[1] === 'amazon' ? compras?.amazon : compras?.meli) || {};
        if (dado.error) return { ok: false, status: 500, json: async () => ({ ok: false, error: dado.error }) };
        const padrao = compra[2] === 'settings' ? { configured: false, editable: true }
          : compra[1] === 'amazon' ? { connected: false, state: 'none' } : { connected: false };
        return { ok: true, status: 200, json: async () => ({ ok: true, ...padrao, ...dado[compra[2]] }) };
      }
      if (String(url).includes('/api/config/sources')) {
        if (sourcesDeferred) await w.__sourcesGate;
        return { ok: true, status: 200, json: async () => sources };
      }
      const llm = String(url).match(/\/api\/config\/llm-models(?:\?provider=(\w+))?/);
      if (llm) {
        const body = init && init.body ? JSON.parse(init.body) : null;
        const provider = llm[1] || body?.provider || '';
        w.__llmModelCalls.push({ provider, body });
        if (llmDeferred) await w.__llmGate;
        // Com a chave ainda não salva, o daemon devolve a lista do rascunho.
        const digitada = body?.llm?.[provider]?.apiKey;
        const usaRascunho = llmModelsDraft?.[provider]
          && digitada && digitada !== w.__cfg.keepSentinel;
        // A validação da URL derruba a listagem com 400 antes de falar com o provedor.
        if (llmModelsError && llmModelsError.provider === provider) {
          return { ok: false, status: llmModelsError.status, json: async () => llmModelsError.body };
        }
        return { ok: true, status: 200, json: async () => llmModels[provider] && usaRascunho
          ? llmModelsDraft[provider] : llmModels[provider] };
      }
      if (String(url).includes('/api/config/llm-test')) {
        w.__llmTests = w.__llmTests || [];
        w.__llmTests.push(JSON.parse(init.body));
        // Segura a resposta até o teste soltar: é como se prova o que acontece
        // quando a configuração muda enquanto a prova ainda está no ar.
        if (llmTestDeferred) {
          w.__llmTestGate = new Promise(resolve => { w.__releaseLlmTest = resolve; });
          await w.__llmTestGate;
        }
        w.__llmTestResolved = (w.__llmTestResolved || 0) + 1;
        // URL inválida no rascunho: a rota recusa com 400 e o motivo já localizado.
        if (llmTestError) return { ok: false, status: llmTestError.status, json: async () => llmTestError.body };
        return { ok: true, status: 200, json: async () => llmTest };
      }
      if (String(url).includes('/api/diagnostics')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, version: '2.131.0' }) };
      }
      if (String(url).startsWith('/api/pluggy/')) {
        const body = init && init.body ? JSON.parse(init.body) : null;
        w.__pluggyCalls = w.__pluggyCalls || [];
        w.__pluggyCalls.push({ url: String(url), method: (init && init.method) || 'GET', body });
        const rota = String(url).replace('/api/pluggy/', '');
        const chave = { 'connect-token': 'token', 'itens': 'itens', 'itens/remover': 'remover', 'vinculos/janela': 'janela', 'vinculos': 'vinculos' }[rota];
        const resposta = w.__pluggy?.[chave];
        if (resposta?.error) return { ok: false, status: resposta.error.status, json: async () => resposta.error.body };
        if (rota === 'connect-token') return { ok: true, status: 200, json: async () => ({ ok: true, accessToken: 'tok-de-teste' }) };
        if (rota === 'itens/apelido') {
          const linha = w.__cfg.pluggyConexoes.find(c => c.itemId === body.itemId);
          if (!linha) return { ok: false, status: 400, json: async () => ({ ok: false, code: 'unknownItem', error: 'Esta conexão não está na lista do Actual+.' }) };
          const alias = typeof body.alias === 'string' ? body.alias.trim() : null;
          if (alias) { linha.alias = alias; linha.institutionName = alias; }
          else { delete linha.alias; linha.institutionName = 'MeuPluggy'; }
          return { ok: true, status: 200, json: async () => ({ ok: true, itemId: body.itemId, alias: alias || null }) };
        }
        if (rota === 'itens/remover') {
          const saiu = w.__cfg.pluggyConexoes.find(c => c.itemId === body.itemId);
          w.__cfg.pluggyConexoes = w.__cfg.pluggyConexoes.filter(c => c.itemId !== body.itemId);
          // Como o daemon: tira da configuração o item e os vínculos das contas dele.
          const gravado = w.__cfg.values.pluggy;
          gravado.itemIds = (gravado.itemIds || []).filter(id => id !== body.itemId);
          for (const conta of saiu?.accounts || []) delete gravado.vinculos?.[conta.id];
          for (const conta of w.__cfg.values.contas || []) {
            if (!conta.investimentoItemIds) continue;
            conta.investimentoItemIds = conta.investimentoItemIds.filter(id => id !== body.itemId);
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, removed: true }) };
        }
        if (rota === 'vinculos/janela') {
          return { ok: true, status: 200, json: async () => ({ ok: true, ...(w.__pluggy?.janela?.dados || {
            budgetAccounts: [{ id: 'id-cef', name: 'Conta Corrente A' }, { id: 'id-eco', name: 'Economias' }],
            accounts: [{ id: 'a1', name: 'Conta corrente', type: 'BANK', institution: 'CEF', last4: '1234', balance: 100, currency: 'BRL',
              suggestion: { budgetAccountId: 'id-cef', origin: 'heuristic' } }],
          }) }) };
        }
        if (rota === 'vinculos') return { ok: true, status: 200, json: async () => ({ ok: true, vinculos: body.vinculos }) };
        const item = w.__pluggy?.itens?.item || { id: body.itemId, status: 'UPDATED', accounts: [{ id: 'a1', name: 'Conta corrente', type: 'BANK', institution: 'CEF', last4: '1234', balance: 100, currency: 'BRL' }] };
        const ja = w.__cfg.pluggyConexoes.some(c => c.itemId === item.id);
        if (!ja) {
          w.__cfg.pluggyConexoes = [...w.__cfg.pluggyConexoes, { itemId: item.id, institutionName: item.accounts[0]?.institution || 'Item ' + item.id.slice(0, 8),
            institutions: [...new Set(item.accounts.map(a => a.institution))], accounts: item.accounts, state: null }];
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, added: !ja, item }) };
      }
      if (init && init.method === 'PUT') {
        w.__puts.push(JSON.parse(init.body));
        return { ok: true, status: 200, json: async () => ({ ok: true, restartNeeded: [] }) };
      }
      if (String(url).includes('/api/identity-confirm') || String(url).includes('/api/identity-dismiss')) {
        w.__identityCalls = w.__identityCalls || [];
        w.__identityCalls.push({ url: String(url), body: JSON.parse(init.body) });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (String(url).includes('/api/restart')) {
        w.__restarts = (w.__restarts || 0) + 1;
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (String(url).includes('/api/sarcasm')) {
        const body = JSON.parse(init.body);
        w.__sarcasmCalls = w.__sarcasmCalls || [];
        w.__sarcasmCalls.push(body);
        if (body.value !== 'tars' && body.value !== 'desativado') {
          return { ok: false, status: 400, json: async () => ({ ok: false, error: 'valor inválido' }) };
        }
        w.__cfg.sarcasmo = body.value;
        return { ok: true, status: 200, json: async () => ({ ok: true, sarcasmo: body.value }) };
      }
      if (String(url).includes('/api/update-notice')) {
        const body = JSON.parse(init.body);
        w.__updateNoticeCalls = w.__updateNoticeCalls || [];
        w.__updateNoticeCalls.push(body);
        w.__cfg.avisarVersaoNova = body.value;
        return { ok: true, status: 200, json: async () => ({ ok: true, avisarVersaoNova: body.value }) };
      }
      if (String(url).includes('/api/next-step-dismiss')) {
        const body = JSON.parse(init.body);
        w.__nextStepDismissCalls = w.__nextStepDismissCalls || [];
        w.__nextStepDismissCalls.push(body);
        const set = new Set(w.__cfg.nextSteps.dismissed || []);
        if (body.dismissed) set.add(body.id); else set.delete(body.id);
        w.__cfg.nextSteps.dismissed = [...set];
        return { ok: true, status: 200, json: async () => ({ ok: true, dismissed: [...set] }) };
      }
      w.__cfgGets = (w.__cfgGets || 0) + 1;
      // Cópia por resposta, como no HTTP: a página e o dublê não dividem o objeto.
      return { ok: true, status: 200, json: async () => structuredClone(w.__cfg) };
    };
    // O gesto de puxar fica guardado para o teste dispará-lo sem dirigir toque.
    w.initPullToRefresh = (_scroller, onRefresh) => { w.__pullRefresh = onRefresh; };
    // O diálogo real é modal e exigiria dirigir o overlay; o que este arquivo
    // testa é o que a página ENVIA, não o desenho da confirmação.
    w.__confirmBodies = [];
    w.__confirmAnswer = true;
    w.confirmDialog = async options => {
      const body = options.body;
      w.__confirmBodies.push(typeof body === 'string'
        ? { html: '', text: body }
        : { html: body?.outerHTML || '', text: body?.textContent || '' });
      return w.__confirmAnswer;
    };
  }, { payload, sources, llmModels, llmModelsDraft: opts.llmModelsDraft, llmDeferred: Boolean(opts.llmDeferred),
    sourcesDeferred: Boolean(opts.sourcesDeferred),
    llmTestDeferred: Boolean(opts.llmTestDeferred),
    llmTestError: opts.llmTestError || null,
    llmModelsError: opts.llmModelsError || null,
    pluggy: opts.pluggy || null,
    llmTest: opts.llmTest || { ok: true, provider: 'custom', model: 'llama3', latencyMs: 12,
      message: 'Conexão OK com Customizado · llama3 · 12 ms' },
    mcp: opts.mcp,
    compras: opts.compras,
    captura: opts.captura || { tokens: [], cartoes: [], pendentes: [],
      contas: [{ id: 'id-cef', rotulo: 'Conta Corrente A' }, { id: 'id-casa', rotulo: 'Imóvel' }] } });

  if (opts.hash) await page.evaluate(hash => { location.hash = hash; }, opts.hash);
  await loadWebScripts(page, ['components.js', 'mercado-livre-config-model.js', 'mercado-livre-config.js', 'amazon-config-model.js', 'amazon-config.js', 'compras-config.js', 'captura-config-model.js', 'captura-config.js', 'mcp-config-model.js', 'mcp-config.js', 'configuracao-model.js', 'configuracao.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.configuracao.init());
  await page.locator('#cfg-content').waitFor({ state: 'visible', timeout: 15000 });
}

/** Lista da Anthropic como a API devolve (nome + id), do mais novo ao mais antigo. */
const LLM_ANTHROPIC = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
  { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5' },
];

/** @param {import('playwright').Page} page @param {string} rotulo */
async function abrirAba(page, rotulo) {
  await page.click(`#cfg-tabs .viewtab:has-text("${rotulo}")`);
}

/**
 * As credenciais de um serviço só existem no DOM depois do "Editar" do cartão.
 * @param {import('playwright').Page} page @param {string} id
 */
async function abrirConexao(page, id) {
  await abrirAba(page, ['email', 'pushover'].includes(id) ? 'Avisos' : 'Conexões');
  const botao = page.locator(`[data-editar="${id}"]`);
  if (await botao.getAttribute('aria-expanded') !== 'true') await botao.click();
}

/** @param {import('playwright').Page} page @param {string} [path] */
async function abrirMaisOpcoes(page, path = 'plano.savingsTarget') {
  const location = await page.evaluate(path => {
    const w = /** @type {any} */ (window);
    return w.ConfiguracaoModel.fieldLocation(w.__cfg.schema, path);
  }, path);
  await page.click(`[data-aba="${location.tab}"]`);
  const group = page.locator(`[data-options="${location.section}"]`);
  if (await group.getAttribute('open') === null) await group.locator('summary').click();
}

/** @param {(page: import('playwright').Page) => Promise<void>} fn @param {any} [opts] @param {{width: number, height: number}} [viewport] */
async function comPagina(fn, opts, viewport = { width: 1280, height: 900 }) {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    const page = await browser.newPage({ viewport });
    if (opts?.now) await page.clock.setFixedTime(opts.now);
    await renderConfig(page, opts);
    await fn(page);
  } finally { await browser.close(); }
}

// ─── Controles de mexer direto ───────────────────────────────────────────────

const CATALOGO_PILARES = {
  ok: true, available: true,
  accounts: [{ id: 'id-cef', name: 'Conta Corrente A' }],
  groups: [
    { id: 'g-casa', name: '🏠 Casa', isIncome: false },
    { id: 'g-lazer', name: '🎉 Lazer', isIncome: false },
    { id: 'g-xfer', name: '🔄 Xfers', isIncome: false },
    { id: 'g-rec', name: '💰 Receitas', isIncome: true },
  ],
  categories: [
    { id: 'c-aluguel', name: 'Aluguel', group: '🏠 Casa' },
    { id: 'c-luz', name: 'Luz', group: '🏠 Casa' },
    { id: 'c-rest', name: 'Restaurantes', group: '🎉 Lazer' },
    // Nome que NÃO bate com `categorias.investimento`: um nome que bate é
    // promovido a referência por ID ao ler o formulário, e essa promoção é
    // alteração real (é a migração) — acenderia a barra que o teste mede.
    { id: 'c-inv', name: '📈 Aportes', group: '🔄 Xfers' },
    { id: 'c-sal', name: 'Salário', group: '💰 Receitas' },
  ],
};

/**
 * Dublê do SDK `PluggyConnect`: registra as opções e, em `init()`, executa o
 * cenário pedido (`success`, `error`, `close`) como o widget faria.
 * @param {import('playwright').Page} page
 * @param {{scenario: 'success'|'error'|'close', itemId?: string, error?: {message: string}}} cenario
 */
async function instalarPluggyStub(page, cenario) {
  await page.evaluate(c => {
    const w = /** @type {any} */ (window);
    w.__widgets = [];
    w.PluggyConnect = class {
      constructor(options) { this.options = options; w.__widgets.push(options); }
      init() {
        setTimeout(() => {
          if (c.scenario === 'success') this.options.onSuccess({ item: { id: c.itemId, connector: { id: 200 }, status: 'UPDATED' } });
          else if (c.scenario === 'error') this.options.onError(c.error);
          else this.options.onClose();
        }, 0);
      }
      close() {}
    };
  }, cenario);
}

module.exports = { instalarPluggyStub, ROOT, CONSENT_ERROR_FIXTURE, comSegredos, renderConfig, LLM_ANTHROPIC, abrirAba, abrirConexao, abrirMaisOpcoes, comPagina, CATALOGO_PILARES };
