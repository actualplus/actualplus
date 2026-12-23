'use strict';
// Seleção dos testes de navegador pelo diff e quarentena: regras puras, com
// diffs fictícios e um grafo de require fictício; e uma checagem contra as
// páginas reais do repositório.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  selecionar, selecionarPequeno, aplicarQuarentena, lerQuarentena, lerGrafo, lerMudancas, leitorDaBase, FUMACA,
} = require('../scripts/test-selection.js');
const { lerRequires, valorLiteral } = require('../scripts/test-selection-analise.js');

const ROOT = path.join(__dirname, '..');
// Montado por partes: o literal faria o test-subset classificar ESTE arquivo como de navegador.
const EMAIL_QA = ['scripts', 'email-qa.js'].join('/');
const NAVEGADOR = [
  'a11y-axe-browser.test.js',
  'frontend-pages-smoke.test.js',
  'dashboard-browser.test.js',
  'dashboard-layout-browser.test.js',
  'sino-alertas-browser.test.js',
  'import-rules-browser.test.js',
  'topbar-atualizar-browser.test.js',
  'forecast-grade-browser.test.js',
  'configuracao-browser.test.js',
  'amazon-config-browser.test.js',
  'email-qa-browser.test.js',
  'parcelas-browser.test.js',
];
// importadores diretos: arquivo -> quem o requer
const GRAFO = new Map([
  ['tests/_dashboard-harness.js', new Set([
    'tests/dashboard-browser.test.js', 'tests/sino-alertas-browser.test.js'])],
  ['tests/_configuracao-harness.js', new Set([
    'tests/configuracao-browser.test.js', 'tests/amazon-config-browser.test.js'])],
  ['actual/contas.js', new Set(['lib/resumo.js', 'tests/_dashboard-harness.js'])],
  ['lib/resumo.js', new Set(['tests/fast.test.js'])],
  ['actual/solta.js', new Set()],
  ['email/morning.js', new Set([EMAIL_QA])],
  [EMAIL_QA, new Set(['tests/email-qa-browser.test.js'])],
]);
const entrada = diff => ({ diff, navegador: NAVEGADOR, grafo: GRAFO });
const nomes = r => r.selecionados.slice().sort();

test('diff vazio, git diff falho ou base inexistente → completa', () => {
  assert.equal(selecionar(entrada([])).completa, true);
  assert.match(selecionar(entrada([])).motivo, /diff vazio/);
  const falho = selecionar(entrada(null));
  assert.equal(falho.completa, true);
  assert.match(falho.motivo, /git diff/);
});

test('gatilho global → completa, citando o arquivo', () => {
  const globais = [
    'web/app.css', 'web/app.js', 'web/components.js', 'web/charts.js', 'web/locale.js',
    'web/boot.js', 'web/sw.js', 'web/manifest.json', 'web/lib/x.js', 'web/partials/a.html',
    'web/fonts/f.woff2', 'web/icons/i.svg', 'lib/x.js', 'locales/pt-BR.json', 'config/x.js',
    'package.json', 'package-lock.json', 'scripts/test-subset.js', 'scripts/test-selection.js',
    'tests/_web-harness.js', 'tests/quarentena.txt', 'jsconfig.json', 'jsconfig.web.json',
    'types.d.ts', 'vendor/x.js',
  ];
  for (const arquivo of globais) {
    const r = selecionar(entrada(['README.md', arquivo, 'web/dashboard.js']));
    assert.equal(r.completa, true, arquivo);
    assert.ok(r.motivo.includes(arquivo), `${arquivo}: ${r.motivo}`);
  }
});

test('só docs e afins → nenhum arquivo de navegador', () => {
  const r = selecionar(entrada([
    'README.md', 'docs/a.txt', 'qa/x.js', 'site/index.html',
    'assets/screenshots/a.png', '.github/workflows/ci.yml', 'CHANGELOG.md',
  ]));
  assert.equal(r.completa, false);
  assert.deepEqual(r.selecionados, []);
});

test('backend: só quem importa o arquivo, direta ou transitivamente', () => {
  const r = selecionar(entrada(['actual/contas.js']));
  assert.equal(r.completa, false);
  assert.ok(nomes(r).includes('dashboard-browser.test.js'));
  assert.ok(nomes(r).includes('sino-alertas-browser.test.js'));
  assert.ok(!nomes(r).includes('forecast-grade-browser.test.js'));
});

test('backend sem importador de navegador → nenhum arquivo de navegador', () => {
  assert.deepEqual(selecionar(entrada(['actual/solta.js'])).selecionados, []);
  assert.deepEqual(selecionar(entrada(['sync.js'])).selecionados, []);
});

test('email/ puxa os testes que usam o QA de e-mail', () => {
  const r = selecionar(entrada(['email/morning.js']));
  assert.deepEqual(nomes(r), [...FUMACA, 'email-qa-browser.test.js'].sort());
});

test('arquivo de teste de navegador no diff sempre roda', () => {
  const r = selecionar(entrada(['tests/parcelas-browser.test.js']));
  assert.ok(nomes(r).includes('parcelas-browser.test.js'));
  const rapido = selecionar(entrada(['tests/fast.test.js']));
  assert.deepEqual(rapido.selecionados, []);
});

test('arquivo desconhecido → completa (na dúvida, tudo)', () => {
  for (const arquivo of ['Dockerfile', 'deploy/x.sh', 'tests/fixtures/a.json', 'web/globals.d.ts',
    'web/sub/x.js', 'novo-dir/x.js', 'compose.yaml']) {
    const r = selecionar(entrada(['actual/solta.js', arquivo]));
    assert.equal(r.completa, true, arquivo);
    assert.ok(r.motivo.includes(arquivo), arquivo);
  }
});

test('fumaça entra sempre que algum navegador roda, e só então', () => {
  const r = selecionar(entrada(['email/morning.js']));
  for (const f of FUMACA) assert.ok(r.selecionados.includes(f), f);
  assert.ok(r.selecionados.includes('email-qa-browser.test.js'));
  assert.equal(selecionar(entrada(['README.md'])).selecionados.length, 0);
});

test('a ordem das regras: gatilho global vence qualquer outra', () => {
  const r = selecionar(entrada(['web/dashboard.js', 'locales/en.json']));
  assert.equal(r.completa, true);
});

test('motivos ficam curtos e estáveis', () => {
  const r = selecionar(entrada(['tests/parcelas-browser.test.js', 'actual/contas.js']));
  assert.ok(r.motivos.length >= 2);
  assert.ok(r.motivos.every(m => m.length < 80));
});

test('lerQuarentena: ignora comentários e linhas vazias', () => {
  const texto = '# cabeçalho\n\na-browser.test.js  # instável sob carga\n  b-browser.test.js\n';
  assert.deepEqual(lerQuarentena(texto), ['a-browser.test.js', 'b-browser.test.js']);
});

test('quarentena: exclui, exceto o que está no próprio diff', () => {
  const arquivos = ['a.test.js', 'b.test.js', 'c.test.js'];
  const r = aplicarQuarentena({
    arquivos, quarentena: ['a.test.js', 'b.test.js'], diff: ['tests/b.test.js'],
  });
  assert.deepEqual(r.executar, ['b.test.js', 'c.test.js']);
  assert.deepEqual(r.excluidos, ['a.test.js']);
});

test('quarentena: não lista o que nem estava na rodada', () => {
  const r = aplicarQuarentena({
    arquivos: ['a.test.js'], quarentena: ['a.test.js', 'z.test.js'], diff: [],
  });
  assert.deepEqual(r.executar, []);
  assert.deepEqual(r.excluidos, ['a.test.js']);
});

test('quarentena: diff indisponível (git falhou) não exclui nada', () => {
  const r = aplicarQuarentena({
    arquivos: ['a.test.js', 'b.test.js'], quarentena: ['a.test.js'], diff: null,
  });
  assert.deepEqual(r.executar, ['a.test.js', 'b.test.js']);
  assert.deepEqual(r.excluidos, []);
});

test('repositório real: quarentena existe e aponta para arquivos de teste', () => {
  const lista = lerQuarentena(fs.readFileSync(path.join(ROOT, 'tests', 'quarentena.txt'), 'utf8'));
  assert.deepEqual(lista.slice().sort(), [
    'parcelas-browser.test.js', 'setup-localization-browser.test.js', 'sino-alertas-browser.test.js',
  ]);
  for (const nome of lista) assert.ok(fs.existsSync(path.join(ROOT, 'tests', nome)), nome);
});

test('repositório real: a fumaça existe', () => {
  for (const f of FUMACA) assert.ok(fs.existsSync(path.join(ROOT, 'tests', f)), f);
});

// Tradução: JSON montado no teste, com leitores fictícios da base e do disco.
const NAVEGADOR_LOCALES = [
  'a11y-axe-browser.test.js',
  'frontend-pages-smoke.test.js',
  'dashboard-browser.test.js',
  'dashboard-localization-browser.test.js',
  'localization-browser.test.js',
  'mes-tooltips-browser.test.js',
  'sino-alertas-browser.test.js',
];
function entradaLocales({ antes, depois = antes, fontes = new Map(), extra = [] }) {
  return {
    diff: [...Object.keys(antes), ...extra],
    navegador: NAVEGADOR_LOCALES,
    grafo: GRAFO,
    lerAntes: arquivo => antes[arquivo] ?? null,
    lerDepois: arquivo => (
      arquivo.startsWith('locales/') ? (depois[arquivo] ?? antes[arquivo]) : (fontes.get(arquivo) ?? '')
    ),
  };
}
const JSON_ANTES = JSON.stringify({
  saldo: { titulo: 'Saldo antigo', botao: 'Ver' }, comum: 'Conta',
});
const JSON_DEPOIS = JSON.stringify({
  saldo: { titulo: 'Saldo novo', botao: 'Ver' }, comum: 'Conta',
});

test('locales: só valores mudaram → seleção reduzida, com fumaça, localização e quem afirmava o texto antigo', () => {
  const fontes = new Map([
    ['tests/dashboard-browser.test.js', "assert.equal(rotulo, 'Saldo antigo');"],
    ['tests/sino-alertas-browser.test.js', "assert.equal(rotulo, 'Sem relação');"],
  ]);
  const r = selecionar(entradaLocales({
    antes: { 'locales/en/dashboard.json': JSON_ANTES },
    depois: { 'locales/en/dashboard.json': JSON_DEPOIS },
    fontes,
  }));
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA,
    'dashboard-browser.test.js',
    'dashboard-localization-browser.test.js',
    'localization-browser.test.js',
  ].sort());
  assert.ok(r.motivos.includes('só texto de tradução: 1 arquivos'));
});

test('locales: valor antigo sem pedaço afirmável → cai para os testes do namespace', () => {
  const antes = { 'locales/en/dashboard.json': JSON.stringify({ ok: 'Ok' }) };
  const depois = { 'locales/en/dashboard.json': JSON.stringify({ ok: 'Ok!' }) };
  const fontes = new Map([['tests/sino-alertas-browser.test.js', "assert.equal(rotulo, 'Ok');"]]);
  const r = selecionar(entradaLocales({ antes, depois, fontes }));
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA,
    'dashboard-browser.test.js',
    'dashboard-localization-browser.test.js',
    'localization-browser.test.js',
  ].sort());
  assert.ok(r.motivos.includes('locales/en/dashboard.json [namespace dashboard]'), r.motivos.join());
});

test('locales: `connections.ai` de `IA` para texto longo → completa', () => {
  // Caso real: o teste afirma o chip `IA`, renderizado por `t('connections.ai')`.
  const antes = { 'locales/pt-BR/config.json': JSON.stringify({ connections: { ai: 'IA' } }) };
  const depois = { 'locales/pt-BR/config.json': JSON.stringify({
    connections: { ai: 'Inteligência artificial' },
  }) };
  const fontes = new Map([['tests/configuracao-busca-browser.test.js',
    "assert.deepEqual(chips, ['Actual', 'Pluggy', 'IA', 'E-mail', 'Pushover', 'iPhone']);"]]);
  const r = selecionar(entradaLocales({ antes, depois, fontes }));
  assert.equal(r.completa, true);
  assert.ok(r.motivo.includes('locales/pt-BR/config.json'), r.motivo);
});

test('locales: teste que afirma só um trecho do valor antigo é selecionado', () => {
  // Caso real: `locales/pt-BR/mes.json` muda `flow.tooltip`; o teste afirma o
  // começo por `assert.match` e nunca contém o valor inteiro.
  const antes = { 'locales/pt-BR/mes.json': JSON.stringify({
    'flow.tooltip': 'Barras: resultado do dia (receita − despesa), sem empréstimos ou aportes. '
      + 'A linha de Saldo soma todos os lançamentos das contas abertas do orçamento em reais.',
  }) };
  const depois = { 'locales/pt-BR/mes.json': JSON.stringify({
    'flow.tooltip': 'Barras: resultado do dia (receita − despesa), sem empréstimos ou aportes. '
      + 'A linha de Saldo soma todos os lançamentos das contas abertas do orçamento em reais, sem previsões.',
  }) };
  const fontes = new Map([
    ['tests/mes-tooltips-browser.test.js',
      'assert.match(flowTip, /Barras: resultado do dia \\(receita − despesa\\), sem empréstimos ou aportes/);'],
    ['tests/sino-alertas-browser.test.js', "assert.equal(rotulo, 'Sem relação');"],
  ]);
  const r = selecionar(entradaLocales({ antes, depois, fontes }));
  assert.equal(r.completa, false);
  assert.ok(r.selecionados.includes('mes-tooltips-browser.test.js'));
  assert.ok(!r.selecionados.includes('sino-alertas-browser.test.js'));
});

test('locales: valor antigo interpolado é encontrado já preenchido no teste', () => {
  // Caso real: `alerts.bellCount_other` tem `{{count}}`, mas o teste afirma o
  // texto com o número já interpolado.
  const antes = { 'locales/pt-BR/dashboard.json': JSON.stringify({
    'alerts.bellCount_other': 'Alertas: {{count}} pendentes',
  }) };
  const depois = { 'locales/pt-BR/dashboard.json': JSON.stringify({
    'alerts.bellCount_other': 'Alertas: {{count}} pendente',
  }) };
  const fontes = new Map([['tests/sino-alertas-browser.test.js',
    "assert.equal(await page.locator('#btn-alerts').getAttribute('aria-label'), 'Alertas: 2 pendentes');"]]);
  const r = selecionar(entradaLocales({ antes, depois, fontes }));
  assert.equal(r.completa, false);
  assert.ok(r.selecionados.includes('sino-alertas-browser.test.js'));
});

test('locales: valor antigo sem pedaço afirmável → cai para os testes do namespace', () => {
  const casos = [
    ['{{count}}', '{{count}} itens'], // só placeholder
    ['Ok!', 'Ok?'], // palavra curta, sem 6 caracteres
  ];
  for (const [antigo, novo] of casos) {
    const r = selecionar(entradaLocales({
      antes: { 'locales/en/dashboard.json': JSON.stringify({ chave: antigo }) },
      depois: { 'locales/en/dashboard.json': JSON.stringify({ chave: novo }) },
    }));
    assert.equal(r.completa, false, antigo);
    assert.ok(r.selecionados.includes('dashboard-browser.test.js'), antigo);
    assert.ok(!r.selecionados.includes('sino-alertas-browser.test.js'), antigo);
  }
});

test('locales: chave nova ou removida → cai para os testes do namespace', () => {
  const base = { 'locales/en/dashboard.json': JSON.stringify({ titulo: 'Saldo' }) };
  for (const depois of [
    JSON.stringify({ titulo: 'Saldo', novo: 'Texto' }),
    JSON.stringify({}),
  ]) {
    const r = selecionar(entradaLocales({
      antes: base, depois: { 'locales/en/dashboard.json': depois },
    }));
    assert.equal(r.completa, false);
    assert.ok(r.selecionados.includes('dashboard-browser.test.js'));
    assert.ok(!r.selecionados.includes('mes-tooltips-browser.test.js'));
  }
});

test('locales: JSON ilegível → cai para os testes do namespace', () => {
  const valido = JSON.stringify({ titulo: 'Saldo' });
  for (const [antes, depois] of [
    ['{', valido],
    [valido, '{'],
  ]) {
    const r = selecionar(entradaLocales({
      antes: { 'locales/en/dashboard.json': antes },
      depois: { 'locales/en/dashboard.json': depois },
    }));
    assert.equal(r.completa, false);
    assert.ok(r.selecionados.includes('dashboard-browser.test.js'));
  }
});

test('locales: namespace compartilhado (common) → completa', () => {
  const antes = { 'locales/en/common.json': JSON.stringify({ titulo: 'Saldo' }) };
  const depois = { 'locales/en/common.json': JSON.stringify({ titulo: 'Saldo', novo: 'Texto' }) };
  const r = selecionar(entradaLocales({ antes, depois }));
  assert.equal(r.completa, true);
  assert.ok(r.motivo.includes('locales/en/common.json'), r.motivo);
});

test('locales: namespace sem teste mapeável → completa', () => {
  const antes = { 'locales/en/naoexiste.json': JSON.stringify({ titulo: 'Saldo' }) };
  const depois = { 'locales/en/naoexiste.json': JSON.stringify({ titulo: 'Saldo', novo: 'Texto' }) };
  const r = selecionar(entradaLocales({ antes, depois }));
  assert.equal(r.completa, true);
  assert.ok(r.motivo.includes('locales/en/naoexiste.json'), r.motivo);
});

test('locales: `config` mapeia para a página `configuracao`', () => {
  const antes = { 'locales/pt-BR/config.json': JSON.stringify({ connections: { ai: 'IA' } }) };
  const depois = { 'locales/pt-BR/config.json': JSON.stringify({
    connections: { ai: 'Inteligência artificial' },
  }) };
  const navegador = [...NAVEGADOR_LOCALES, 'configuracao-busca-browser.test.js'];
  const r = selecionar({
    diff: ['locales/pt-BR/config.json'],
    navegador,
    grafo: GRAFO,
    lerAntes: arquivo => antes[arquivo] ?? null,
    lerDepois: arquivo => depois[arquivo] ?? '',
  });
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA, 'configuracao-busca-browser.test.js', 'dashboard-localization-browser.test.js',
    'localization-browser.test.js',
  ].sort());
});

test('locales: `en-tars` usa o mesmo namespace da página', () => {
  const antes = { 'locales/en-tars/agendamentos.json': JSON.stringify({ titulo: 'Saldo' }) };
  const depois = { 'locales/en-tars/agendamentos.json': JSON.stringify({ titulo: 'Saldo', novo: 'Texto' }) };
  const navegador = [...NAVEGADOR_LOCALES, 'agendamentos-browser.test.js'];
  const r = selecionar({
    diff: ['locales/en-tars/agendamentos.json'],
    navegador,
    grafo: GRAFO,
    lerAntes: arquivo => antes[arquivo] ?? null,
    lerDepois: arquivo => depois[arquivo] ?? '',
  });
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA, 'agendamentos-browser.test.js', 'dashboard-localization-browser.test.js',
    'localization-browser.test.js',
  ].sort());
});

test('locales + web/ → completa (o gatilho global de web/ vence)', () => {
  const r = selecionar(entradaLocales({
    antes: { 'locales/en/dashboard.json': JSON_ANTES },
    depois: { 'locales/en/dashboard.json': JSON_DEPOIS },
    extra: ['web/app.js'],
  }));
  assert.equal(r.completa, true);
  assert.ok(r.motivo.includes('web/app.js'), r.motivo);
});

test('locales: sem leitores da base (diff não analisado) → continua completa', () => {
  const r = selecionar(entrada(['locales/en/dashboard.json']));
  assert.equal(r.completa, true);
  assert.ok(r.motivo.includes('locales/en/dashboard.json'), r.motivo);
});

// O texto antigo de uma tradução é o do ancestral comum de `<base>...HEAD`, o
// mesmo ponto que o `git diff` usa — não a ponta da base, que pode ter avançado
// e recebido outro texto para a mesma chave.
function repoComTraducaoDivergente() {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-base-'));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: raiz, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const arquivo = 'locales/pt-BR/common.json';
  const escrever = texto => {
    fs.mkdirSync(path.dirname(path.join(raiz, arquivo)), { recursive: true });
    fs.writeFileSync(path.join(raiz, arquivo), JSON.stringify({ ajuda: { texto } }, null, 2));
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'teste@example.invalid');
  git('config', 'user.name', 'Teste');
  escrever('Assistente pessoal'); // divergência: o branch parte daqui
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feature');
  escrever('Assistente pessoal e financeiro');
  git('commit', '-q', '-am', 'branch');
  git('checkout', '-q', 'main');
  escrever('Auxiliar de finanças'); // a main avança com outro texto na mesma chave
  git('commit', '-q', '-am', 'main avança');
  git('checkout', '-q', 'feature');
  return raiz;
}

test('locales: texto antigo vem do ancestral comum, não da ponta da main', () => {
  const raiz = repoComTraducaoDivergente();
  const lerAntes = leitorDaBase(raiz, 'main');
  assert.equal(typeof lerAntes, 'function');
  assert.match(/** @type {string} */ (lerAntes('locales/pt-BR/common.json')), /"Assistente pessoal"/);
  // Base inexistente: sem ancestral comum confiável, o leitor não existe.
  assert.equal(leitorDaBase(raiz, 'nao-existe'), null);

  const fontes = new Map([
    ['tests/dashboard-browser.test.js', "assert.match(ajuda, /Assistente pessoal/);"],
  ]);
  const r = selecionar({
    diff: ['locales/pt-BR/common.json'],
    navegador: NAVEGADOR_LOCALES,
    grafo: GRAFO,
    lerAntes,
    lerDepois: arquivo => (arquivo.startsWith('locales/')
      ? fs.readFileSync(path.join(raiz, arquivo), 'utf8')
      : (fontes.get(arquivo) ?? '')),
  });
  // Lendo a ponta da main, o texto antigo seria "Auxiliar de finanças" e a
  // seleção reduzida excluiria o teste que afirma o texto do ancestral comum.
  assert.equal(r.completa, false);
  assert.ok(r.selecionados.includes('dashboard-browser.test.js'));
});

test('require com caminho concatenado ou template sem variável resolve', () => {
  const texto = [
    "const a = require('../tools/' + 'g.js');",
    'const b = require(`./h`);',
    "const c = require(('./i' + /* c */ '.js'));",
    "const d = require('node:fs');",
    "const e = require.resolve('./nao-conta');",
  ].join('\n');
  const r = lerRequires(texto);
  assert.deepEqual(r.relativos, ['../tools/g.js', './h', './i.js']);
  assert.deepEqual(r.naoResolvidos, []);
});

test('require com variável, chamada ou interpolação não resolve', () => {
  const texto = [
    'require(caminho);',
    "require('../locales/' + locale + '/x.json');",
    'require(`./${nome}`);',
    "require(path.join(__dirname, 'a'));",
  ].join('\n');
  assert.equal(lerRequires(texto).naoResolvidos.length, 4);
  assert.equal(valorLiteral("'a' + b"), null);
  assert.equal(valorLiteral("'a' + 'b'"), 'ab');
});

function repoMinimo(arquivos) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'sel-grafo-'));
  fs.mkdirSync(path.join(raiz, 'web'));
  for (const [rel, texto] of Object.entries(arquivos)) {
    fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
    fs.writeFileSync(path.join(raiz, rel), texto);
  }
  return raiz;
}

test('grafo: aresta por require concatenado liga o teste ao módulo', () => {
  const raiz = repoMinimo({
    'tools/g.js': '',
    'tests/_h.js': "require('../tools/' + 'g.js');",
    'tests/a-browser.test.js': 'require("./_h.js");',
  });
  const { grafo, dinamicos } = lerGrafo(raiz);
  assert.deepEqual([...grafo.get('tools/g.js')], ['tests/_h.js']);
  assert.equal(dinamicos.size, 0);
  const r = selecionar({ diff: ['tools/g.js'], navegador: ['a-browser.test.js'], grafo });
  assert.deepEqual(r.selecionados, ['a-browser.test.js']);
});

test('grafo: require não resolvido em teste ou helper entra em `dinamicos`', () => {
  const raiz = repoMinimo({
    'tests/_h.js': 'require(caminho);',
    'tests/a-browser.test.js': 'require("./_h.js");',
    'lib/solto.js': 'require(outro);',
  });
  const { dinamicos } = lerGrafo(raiz);
  assert.deepEqual([...dinamicos.keys()], ['tests/_h.js']);
});

test('grafo: raiz declarada sem página derivável → rotas desconhecidas (na dúvida, tudo)', () => {
  const raiz = repoMinimo({
    'daemon/http.js': [
      'const ROUTES = {',
      "  'GET /': { auth: false, handler: async (req, res) => { res.end('ok'); } },",
      "  'GET /dashboard': _pageRoute('dashboard'),",
      '};',
    ].join('\n'),
  });
  assert.equal(lerGrafo(raiz).rotas, null);
});

test('require não resolvido → o teste (e quem importa o helper) roda em qualquer mudança de backend', () => {
  const grafo = new Map([['tests/_h.js', new Set(['tests/a-browser.test.js'])]]);
  const entradaDinamica = {
    navegador: ['a-browser.test.js', 'b-browser.test.js'],
    grafo,
    dinamicos: new Map([['tests/_h.js', 'caminho']]),
  };
  const r = selecionar({ ...entradaDinamica, diff: ['actual/qualquer.js'] });
  assert.deepEqual(r.selecionados, ['a-browser.test.js']);
  assert.ok(r.motivos.some(m => m.includes('require não resolvido em tests/_h.js')), r.motivos.join());
  const doc = selecionar({ ...entradaDinamica, diff: ['README.md'] });
  assert.deepEqual(doc.selecionados, []);
});

test('repositório real: generate.js seleciona todo consumidor direto de navegador', () => {
  const real = lerGrafo(ROOT);
  const navegador = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(n => n.endsWith('-browser.test.js') || n === 'frontend-pages-smoke.test.js');
  const direto = /require\([^)]*screenshots\/['"]?\s*\+?\s*['"]?generate\.js/;
  const consumidores = navegador.filter(n =>
    direto.test(fs.readFileSync(path.join(ROOT, 'tests', n), 'utf8')));
  assert.ok(consumidores.length > 20, `consumidores diretos: ${consumidores.length}`);
  const r = selecionar({ diff: ['tools/screenshots/generate.js'], navegador, ...real });
  const faltando = consumidores.filter(n => !r.selecionados.includes(n));
  assert.deepEqual(faltando, []);
});

// Página em web/: só os testes daquela página (nome, citação do arquivo ou helper).
const NAVEGADOR_WEB = [
  'a11y-axe-browser.test.js',
  'frontend-pages-smoke.test.js',
  'dashboard-browser.test.js',
  'dashboard-layout-browser.test.js',
  'layout-quadros-browser.test.js',
  'mes-erro-browser.test.js',
  'plano-browser.test.js',
  'plano-tooltips-browser.test.js',
  'sino-alertas-browser.test.js',
];
// Rotas de página que o roteador (`daemon/http.js`) declara; `mes` é módulo de
// página, não rota, e se resolve pelos consumidores (global `MesView`).
const ROTAS_WEB = new Map([
  ['plano', ['/plano']],
  ['relatorios', ['/relatorios']],
  ['dashboard', ['/dashboard']],
]);
function entradaWeb({ diff, fontes = new Map(), grafo = new Map(), rotas = ROTAS_WEB,
  consumidores = new Map() }) {
  return {
    diff, navegador: NAVEGADOR_WEB, grafo, rotas, consumidores,
    lerDepois: arquivo => fontes.get(arquivo) ?? '',
  };
}

test('web/: página com teste próprio no nome seleciona só os testes dela', () => {
  const r = selecionar(entradaWeb({ diff: ['web/plano-model.js'] }));
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA, 'plano-browser.test.js', 'plano-tooltips-browser.test.js',
  ].sort());
});

test('web/: citação do arquivo no teste ou num helper importado também mapeia a página', () => {
  const grafo = new Map([
    ['tests/_relatorios-harness.js', new Set(['tests/layout-quadros-browser.test.js'])],
  ]);
  const fontes = new Map([
    ['tests/_relatorios-harness.js', "const fonte = path.join(WEB, 'relatorios.js');"],
    ['tests/mes-erro-browser.test.js', "await page.route('**/plano.js', route => route.fulfill());"],
  ]);
  const soHelper = selecionar(entradaWeb({ diff: ['web/relatorios.js'], fontes, grafo }));
  assert.equal(soHelper.completa, false);
  assert.deepEqual(nomes(soHelper), [...FUMACA, 'layout-quadros-browser.test.js'].sort());
  // `plano.js` citado no próprio teste, sem importar helper.
  const noTeste = selecionar(entradaWeb({ diff: ['web/plano.js'], fontes }));
  assert.deepEqual(nomes(noTeste), [
    ...FUMACA, 'mes-erro-browser.test.js', 'plano-browser.test.js', 'plano-tooltips-browser.test.js',
  ].sort());
});

test('web/: módulo sem rota própria resolve para a página que o carrega pelo global', () => {
  // `mes.js` publica `window.MesView`, que `dashboard.js` lê.
  const consumidores = new Map([['web/mes', new Set(['web/dashboard'])]]);
  const fontes = new Map([
    ['tests/dashboard-browser.test.js', "assert.match(titulo, /Resumo do mês/);"],
  ]);
  const r = selecionar(entradaWeb({ diff: ['web/mes.js'], fontes, consumidores }));
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA, 'dashboard-browser.test.js', 'dashboard-layout-browser.test.js', 'mes-erro-browser.test.js',
  ].sort());
});

test('web/: módulo sem rota e sem consumidor identificável → completa (na dúvida, tudo)', () => {
  const r = selecionar(entradaWeb({ diff: ['web/mes.js'] }));
  assert.equal(r.completa, true);
  assert.equal(r.motivo, 'web/mes.js');
});

test('repositório real: teste que abre a página pela rota do roteador entra na seleção', () => {
  const real = lerGrafo(ROOT);
  const lerDepois = arquivo => fs.readFileSync(path.join(ROOT, arquivo), 'utf8');
  const navegador = ['envelope-browser.test.js', 'cache-offline-browser.test.js'];
  const forecast = selecionar({ diff: ['web/forecast.js'], navegador, ...real, lerDepois });
  assert.equal(forecast.completa, false);
  assert.deepEqual(nomes(forecast), ['envelope-browser.test.js']);
  const dashboard = selecionar({ diff: ['web/dashboard.js'], navegador, ...real, lerDepois });
  assert.equal(dashboard.completa, false);
  assert.deepEqual(nomes(dashboard), ['cache-offline-browser.test.js']);
});

test('repositório real: módulo sem rota puxa os testes da página que o carrega', () => {
  const real = lerGrafo(ROOT);
  const lerDepois = arquivo => fs.readFileSync(path.join(ROOT, arquivo), 'utf8');
  const navegador = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(n => n.endsWith('-browser.test.js') || n === 'frontend-pages-smoke.test.js');
  // `daemon/chrome.js` carrega `mes.js` como o `MesView` do Dashboard; os testes
  // que abrem `/dashboard` e afirmam o resumo do mês não citam o arquivo.
  const r = selecionar({ diff: ['web/mes.js'], navegador, ...real, lerDepois });
  assert.equal(r.completa, false);
  assert.ok(r.selecionados.includes('dashboard-resumo-seletor-browser.test.js'), r.motivos.join());
});

test('web/: rota raiz só vem da navegação de goto, não de uma citação solta de "/"', () => {
  const navegador = [
    ...FUMACA,
    'raiz-literal-browser.test.js',
    'raiz-soma-browser.test.js',
    'raiz-template-browser.test.js',
    'api-browser.test.js',
    'string-browser.test.js',
    'caminho-dinamico-browser.test.js',
  ];
  const fontes = new Map([
    ['tests/raiz-literal-browser.test.js', "await page.goto('/');"],
    ['tests/raiz-soma-browser.test.js', "await page.goto(base + '/');"],
    ['tests/raiz-template-browser.test.js', 'await page.goto(`http://127.0.0.1:${port}/`);'],
    ['tests/api-browser.test.js', "await fetch('/api/dashboard');"],
    ['tests/string-browser.test.js', "const partes = texto.split('/'); const raiz = '/';"],
    ['tests/caminho-dinamico-browser.test.js', 'await page.goto(`/transacoes/${id}/`);'],
  ]);
  const r = selecionar({
    diff: ['web/dashboard-model.js'],
    navegador,
    grafo: new Map(),
    rotas: new Map([['dashboard', ['/']]]),
    consumidores: new Map(),
    lerDepois: arquivo => fontes.get(arquivo) ?? '',
  });
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA,
    'raiz-literal-browser.test.js',
    'raiz-soma-browser.test.js',
    'raiz-template-browser.test.js',
  ].sort());
});

test('repositório real: dashboard-model.js puxa o teste que abre a raiz e ignora quem só cita /api/', () => {
  const real = lerGrafo(ROOT);
  // A raiz vem do próprio roteador: `GET /` serve o Dashboard.
  assert.ok(real.rotas?.get('dashboard')?.includes('/'), 'rota raiz não mapeada para o Dashboard');
  const lerDepois = arquivo => fs.readFileSync(path.join(ROOT, arquivo), 'utf8');
  const navegador = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(n => n.endsWith('-browser.test.js') || n === 'frontend-pages-smoke.test.js');
  const r = selecionar({ diff: ['web/dashboard-model.js'], navegador, ...real, lerDepois });
  assert.equal(r.completa, false);
  assert.ok(r.selecionados.includes('pendencias-browser.test.js'), r.motivos.join());
  assert.ok(r.selecionados.includes('navegacao-browser.test.js'), r.motivos.join());
  // `sessao-browser.test.js` cita `/api/...` e abre `/login`/`/sobre`, não a raiz.
  assert.ok(!r.selecionados.includes('sessao-browser.test.js'), r.motivos.join());
});

test('repositório real: namespace com rota puxa quem abre a página pela URL', () => {
  const real = lerGrafo(ROOT);
  const antes = { 'locales/pt-BR/forecast.json': JSON.stringify({ grade: { titleEnvelope: 'Envelope antigo' } }) };
  const depois = { 'locales/pt-BR/forecast.json': JSON.stringify({
    grade: { titleEnvelope: 'Envelope novo' }, nova: 'Texto novo',
  }) };
  const lerDepois = arquivo => (arquivo.startsWith('locales/')
    ? (depois[arquivo] ?? antes[arquivo])
    : fs.readFileSync(path.join(ROOT, arquivo), 'utf8'));
  const navegador = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(n => n.endsWith('-browser.test.js') || n === 'frontend-pages-smoke.test.js');
  const r = selecionar({
    diff: ['locales/pt-BR/forecast.json'], navegador, ...real,
    lerAntes: arquivo => antes[arquivo] ?? null,
    lerDepois,
  });
  // Chave nova: sem comparação só de texto, sobra o teste do namespace, mais
  // quem abre `/forecast` e afirma o texto mudado.
  assert.equal(r.completa, false);
  assert.ok(r.selecionados.includes('envelope-browser.test.js'), r.motivos.join());
  assert.ok(r.selecionados.includes('forecast-browser.test.js'), r.motivos.join());
});

test('repositório real: namespace de módulo sem rota puxa os testes da página que o carrega', () => {
  const real = lerGrafo(ROOT);
  const antes = { 'locales/pt-BR/mes.json': JSON.stringify({ 'summary.title': 'Resumo' }) };
  const depois = { 'locales/pt-BR/mes.json': JSON.stringify({
    'summary.title': 'Resumo do mês', nova: 'Texto novo',
  }) };
  const lerDepois = arquivo => (arquivo.startsWith('locales/')
    ? (depois[arquivo] ?? antes[arquivo])
    : fs.readFileSync(path.join(ROOT, arquivo), 'utf8'));
  const navegador = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(n => n.endsWith('-browser.test.js') || n === 'frontend-pages-smoke.test.js');
  // `mes` não é página do roteador: o namespace é do `mes.js`, que o Dashboard
  // carrega como `MesView`. A chave nova desliga a comparação só de texto.
  const r = selecionar({
    diff: ['locales/pt-BR/mes.json'], navegador, ...real,
    lerAntes: arquivo => antes[arquivo] ?? null,
    lerDepois,
  });
  assert.equal(r.completa, false);
  assert.ok(r.selecionados.includes('dashboard-resumo-seletor-browser.test.js'), r.motivos.join());
});

test('locales: namespace de módulo sem rota e sem consumidor → completa (na dúvida, tudo)', () => {
  const rotas = new Map([['dashboard', ['/dashboard']]]);
  const antes = { 'locales/pt-BR/mes.json': JSON.stringify({ 'summary.title': 'Resumo' }) };
  const depois = { 'locales/pt-BR/mes.json': JSON.stringify({
    'summary.title': 'Resumo do mês', nova: 'Texto novo',
  }) };
  const r = selecionar({
    diff: ['locales/pt-BR/mes.json'],
    navegador: [...NAVEGADOR_LOCALES, 'mes-tooltips-browser.test.js'],
    grafo: GRAFO,
    rotas,
    lerAntes: arquivo => antes[arquivo] ?? null,
    lerDepois: arquivo => depois[arquivo] ?? '',
  });
  assert.equal(r.completa, true);
  assert.ok(r.motivo.includes('locales/pt-BR/mes.json'), r.motivo);
});

test('web/: roteador ilegível → completa (rota desconhecida)', () => {
  const r = selecionar({ ...entradaWeb({ diff: ['web/plano-model.js'], rotas: null }) });
  assert.equal(r.completa, true);
  assert.equal(r.motivo, 'web/plano-model.js');
});

test('web/: shell compartilhado, página sem teste próprio e resto de web/ → completa', () => {
  for (const arquivo of ['web/app.js', 'web/app.css', 'web/components.js', 'web/charts.js',
    'web/locale.js', 'web/boot.js', 'web/sw.js', 'web/manifest.json', 'web/lib/x.js',
    'web/partials/a.html', 'web/globals.d.ts', 'web/atualizar.js', 'web/primeira-senha.html']) {
    const r = selecionar(entradaWeb({ diff: [arquivo] }));
    assert.equal(r.completa, true, arquivo);
    assert.equal(r.motivo, arquivo, arquivo);
  }
});

test('tests/_*.js: helper seleciona quem o importa pelo grafo, não a suíte toda', () => {
  const r = selecionar(entrada(['tests/_dashboard-harness.js']));
  assert.equal(r.completa, false);
  assert.deepEqual(nomes(r), [
    ...FUMACA, 'dashboard-browser.test.js', 'sino-alertas-browser.test.js',
  ].sort());
  assert.ok(r.motivos.some(m => m.includes('tests/_dashboard-harness.js [grafo]')), r.motivos.join());
});

test('tests/_*.js: helper sem importador conhecido → completa (na dúvida, tudo)', () => {
  const r = selecionar(entrada(['tests/_solto.js']));
  assert.equal(r.completa, true);
  assert.equal(r.motivo, 'tests/_solto.js');
});

test('regressão: módulo de backend apagado ou renomeado → completa', () => {
  const apagado = selecionar({
    ...entrada(['actual/solta.js']), removidos: [{ status: 'D', arquivo: 'actual/solta.js' }],
  });
  assert.equal(apagado.completa, true);
  assert.equal(apagado.motivo, 'apagado: actual/solta.js');
  const renomeado = selecionar({
    ...entrada(['actual/nova.js', 'actual/velha.js']),
    removidos: [{ status: 'R', arquivo: 'actual/velha.js' }],
  });
  assert.equal(renomeado.completa, true);
  assert.equal(renomeado.motivo, 'renomeado: actual/velha.js');
});

test('lerMudancas: separa caminhos e arquivos apagados ou renomeados', () => {
  const saida = ['M\ta.js', 'A\tb.js', 'D\tc.js', 'R087\td.js\te.js', ''].join('\n');
  assert.deepEqual(lerMudancas(saida), {
    arquivos: ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'],
    removidos: [{ status: 'D', arquivo: 'c.js' }, { status: 'R', arquivo: 'd.js' }],
  });
});

// PR pequeno: navegador e parte rápida pelo diff, grafo com profundidade 2.
const PEQ_NAV = ['frontend-pages-smoke.test.js', 'a11y-axe-browser.test.js', 'holerite-browser.test.js',
  'holerite-aumento-browser.test.js', 'plano-browser.test.js'];
const PEQ_TESTES = [...PEQ_NAV, 'holerite-core.test.js', 'holerite-aumento.test.js', 'servidor.test.js',
  'outro.test.js'];
const peqGrafo = () => new Map([
  ['actual/holerite-raio-x.js', new Set(['tests/holerite-aumento.test.js', 'actual/holerite.js'])],
  ['actual/holerite.js', new Set(['tests/holerite-core.test.js', 'daemon/server.js'])],
  ['daemon/server.js', new Set(['tests/servidor.test.js'])],
  ['web/holerite-model.js', new Set(['tests/holerite-core.test.js'])],
]);
const peq = (/** @type {string[] | null} */ diff, extra = {}) =>
  selecionarPequeno({ diff, testes: PEQ_TESTES, navegador: PEQ_NAV, grafo: peqGrafo(), ...extra });

test('pequeno: backend pega quem requer direto ou por um intermediário, não o fecho todo', () => {
  const r = peq(['actual/holerite-raio-x.js']);
  assert.equal(r.completa, false);
  assert.deepEqual(r.selecionados, ['holerite-core.test.js', 'holerite-aumento.test.js']);
});

test('pequeno: teste no diff roda; sem navegador, sem fumaça', () => {
  assert.deepEqual(peq(['tests/outro.test.js', 'docs/x.md']).selecionados, ['outro.test.js']);
});

test('pequeno: página em web/ roda o grafo, os testes de navegador da página e a fumaça', () => {
  const r = peq(['web/holerite-model.js']);
  assert.deepEqual(r.selecionados, ['frontend-pages-smoke.test.js', 'a11y-axe-browser.test.js',
    'holerite-browser.test.js', 'holerite-aumento-browser.test.js', 'holerite-core.test.js']);
});

test('pequeno: arquivo de web/ sem teste de navegador próprio roda todo o navegador', () => {
  assert.deepEqual(peq(['web/app.css']).selecionados, PEQ_NAV);
});

test('pequeno: na dúvida roda tudo (gatilho global, desconhecido, apagado, diff vazio ou nulo)', () => {
  for (const diff of [['package.json'], ['tests/_setup.js'], ['locales/pt-BR.json'], ['Dockerfile'], [], null]) {
    assert.equal(peq(diff).completa, true, String(diff));
  }
  assert.equal(peq(['actual/x.js'], { removidos: [{ status: 'D', arquivo: 'actual/x.js' }] }).completa, true);
});

test('test-subset.js: seleção pequena vazia não chama o node --test (que rodaria a suíte inteira)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subset-vazio-'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.mkdirSync(path.join(dir, 'tests'));
  for (const f of ['test-subset.js', 'test-selection.js', 'test-selection-analise.js', 'test-fatia.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'scripts', f));
  }
  fs.writeFileSync(path.join(dir, 'tests', '_setup.js'), '');
  fs.writeFileSync(path.join(dir, 'tests', 'quebra.test.js'), "require('node:test')('x', () => { throw new Error('rodou'); });\n");
  fs.writeFileSync(path.join(dir, 'LEIAME.md'), 'a\n');
  const git = (...args) => spawnSync('git', args, {
    cwd: dir, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  fs.writeFileSync(path.join(dir, 'LEIAME.md'), 'b\n');
  git('commit', '-qam', 'só documentação');
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'test-subset.js'), 'pequeno', '--base', 'HEAD~1'], {
    cwd: dir, encoding: 'utf8', timeout: 60_000,
    // A rodada de fora (validador) passa TEST_QUARENTENA=excluir; a pasta de teste não tem a lista.
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TEST_'))),
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /seleção vazia/);
  assert.match(r.stdout, /^ℹ tests 0$/m);
  assert.doesNotMatch(r.stdout + r.stderr, /rodou/);
});
