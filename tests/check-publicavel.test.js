'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { checarArquivo, acharDocumentos, carregarDenylist, cpfValido, cnpjValido } =
  require('../scripts/check-publicavel.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-publicavel.js');
// Montados em tempo de execução: um literal com dígito verificador válido seria
// recusado pelo próprio guardião ao commitar este arquivo.
const CPF_VALIDO = ['529', '982', '247'].join('.') + '-25';
const CPF_INVALIDO = ['529', '982', '247'].join('.') + '-26';
const CNPJ_VALIDO = ['11', '222', '333'].join('.') + '/' + ['0001', '81'].join('-');

// O hook de pre-commit exporta GIT_DIR/GIT_INDEX_FILE: sem limpar, o git dos repositórios
// temporários abaixo operaria sobre o repositório que está commitando.
const ENV_LIMPO = Object.fromEntries(Object.entries(process.env)
  .filter(([chave]) => !chave.startsWith('GIT_') && !chave.startsWith('PRE_COMMIT_')));

function arq(over = {}) {
  return { path: 'lib/x.js', mode: '100644', size: 10, content: Buffer.from('ok'), ...over };
}

test('CPF e CNPJ: só dígito verificador válido conta', () => {
  assert.equal(cpfValido(CPF_VALIDO.replace(/\D/g, '')), true);
  assert.equal(cpfValido(CPF_INVALIDO.replace(/\D/g, '')), false);
  assert.equal(cpfValido('11111111111'), false);
  assert.equal(cnpjValido(CNPJ_VALIDO.replace(/\D/g, '')), true);
  assert.equal(cnpjValido(CNPJ_VALIDO.replace(/\D/g, '').slice(0, 13) + '2'), false);
  assert.deepEqual(acharDocumentos(`a ${CPF_VALIDO} b ${CNPJ_VALIDO}`),
    [`CPF ${CPF_VALIDO}`, `CNPJ ${CNPJ_VALIDO}`]);
  assert.deepEqual(acharDocumentos(`a ${CPF_INVALIDO}`), []);
  assert.deepEqual(acharDocumentos(`valor ${CPF_VALIDO.replace(/\D/g, '')} e 1234567890123`), []);
});

test('checarArquivo recusa symlink, banco, .env, extrato da Pluggy e arquivo grande', () => {
  assert.deepEqual(checarArquivo(arq({ mode: '120000' }), []), ['symlink']);
  assert.deepEqual(checarArquivo(arq({ path: 'tools/db.sqlite' }), []), ['banco de dados']);
  assert.deepEqual(checarArquivo(arq({ path: '.env' }), []), ['arquivo .env']);
  assert.deepEqual(checarArquivo(arq({ path: 'x/.env.local' }), []), ['arquivo .env']);
  assert.deepEqual(checarArquivo(arq({ path: '.env.production' }), []), ['arquivo .env']);
  assert.deepEqual(checarArquivo(arq({ path: 'openfinance/a/b.json' }), []),
    ['extrato bruto da Pluggy']);
  assert.match(checarArquivo(arq({ size: 6 * 1024 * 1024 }), [])[0], /maior que 5 MB/);
});

test('checarArquivo aceita .env.example, .env.example.<idioma>, .gitattributes de openfinance e arquivo limpo', () => {
  assert.deepEqual(checarArquivo(arq({ path: '.env.example' }), []), []);
  assert.deepEqual(checarArquivo(arq({ path: '.env.example.en' }), []), []);
  assert.deepEqual(checarArquivo(arq({ path: 'sub/.env.example.en' }), []), []);
  assert.deepEqual(checarArquivo(arq({ path: 'openfinance/.gitattributes' }), []), []);
  assert.deepEqual(checarArquivo(arq(), []), []);
});

test('checarArquivo recusa CPF válido no conteúdo e ignora binário', () => {
  const motivos = checarArquivo(arq({ content: Buffer.from(`doc ${CPF_VALIDO}`) }), []);
  assert.deepEqual(motivos, [`CPF ${CPF_VALIDO}`]);
  const binario = Buffer.concat([Buffer.from([0]), Buffer.from(CPF_VALIDO)]);
  assert.deepEqual(checarArquivo(arq({ content: binario }), []), []);
});

test('denylist: casa conteúdo e caminho sem diferenciar caixa; comentário e linha vazia não valem', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publicavel-'));
  const lista = path.join(dir, 'denylist.txt');
  fs.writeFileSync(lista, '# comentário\n\nfulano\\.silva\nconta-secreta\n');
  const deny = carregarDenylist(lista);
  assert.equal(deny.length, 2);
  assert.match(checarArquivo(arq({ content: Buffer.from('FULANO.SILVA') }), deny)[0], /fulano/);
  assert.equal(checarArquivo(arq({ path: 'docs/Conta-Secreta.md' }), deny).length, 1);
  assert.deepEqual(carregarDenylist(path.join(dir, 'nao-existe.txt')), []);
  fs.writeFileSync(lista, '(regex quebrado\n');
  assert.throws(() => carregarDenylist(lista), /regex inválido/);
});

function repoTemporario() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publicavel-repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: ENV_LIMPO });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', '1+dev@users.noreply.github.com');
  git('config', 'user.name', 'Dev');
  const lista = path.join(dir, '..', `${path.basename(dir)}-denylist.txt`);
  fs.writeFileSync(lista, 'palavra-proibida\n');
  const rodar = (...args) => spawnSync('node', [SCRIPT, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV_LIMPO, ACTUALPLUS_DENYLIST: lista },
  });
  return { dir, git, rodar, lista };
}

test('CLI (pre-commit): recusa o que está em stage e passa o que está limpo', () => {
  const { dir, git, rodar } = repoTemporario();
  fs.writeFileSync(path.join(dir, 'a.js'), 'const x = 1;\n');
  git('add', 'a.js');
  assert.equal(rodar().status, 0);

  fs.symlinkSync('a.js', path.join(dir, 'link.js'));
  fs.writeFileSync(path.join(dir, 'b.md'), 'contém palavra-proibida\n');
  git('add', 'link.js', 'b.md');
  const r = rodar();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /link\.js: symlink/);
  assert.match(r.stderr, /b\.md: termo da denylist/);
});

test('CLI (pre-commit): sem denylist só avisa e segue', () => {
  const { dir, git, rodar, lista } = repoTemporario();
  fs.rmSync(lista);
  fs.writeFileSync(path.join(dir, 'b.md'), 'palavra-proibida\n');
  git('add', 'b.md');
  const r = rodar();
  assert.equal(r.status, 0);
  assert.match(r.stderr, /sem denylist/);
});

test('CLI (pre-push): recusa termo na mensagem de commit e arquivo em commit antigo do intervalo', () => {
  const { dir, git, rodar } = repoTemporario();
  fs.writeFileSync(path.join(dir, 'a.js'), '1\n');
  git('add', 'a.js');
  git('commit', '-q', '-m', 'inicial');
  fs.writeFileSync(path.join(dir, 'vaza.txt'), 'palavra-proibida\n');
  git('add', 'vaza.txt');
  git('commit', '-q', '-m', 'adiciona vaza');
  git('rm', '-q', 'vaza.txt');
  git('commit', '-q', '-m', 'corrige palavra-proibida');

  const r = rodar('--range', 'HEAD~2..HEAD');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /vaza\.txt: termo da denylist/);
  assert.match(r.stderr, /commit "corrige palavra-proibida"/);

  fs.writeFileSync(path.join(dir, 'limpo.js'), '2\n');
  git('add', 'limpo.js');
  git('commit', '-q', '-m', 'adiciona limpo');
  assert.equal(rodar('--range', 'HEAD~1..HEAD').status, 0, 'intervalo limpo passa');
});

test('CLI (pre-push): recusa commit cujo autor não usa o e-mail noreply', () => {
  const { dir, git, rodar } = repoTemporario();
  git('config', 'user.email', 'pessoal@example.com');
  fs.writeFileSync(path.join(dir, 'a.js'), '1\n');
  git('add', 'a.js');
  git('commit', '-q', '-m', 'inicial');
  const r = rodar('--range', 'HEAD --not --remotes');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /e-mail de autor pessoal@example\.com/);
});

test('valor com centavos quebrados em comentário de código é recusado; exemplo e fixture passam', () => {
  const { acharValoresMedidos } = require('../scripts/check-publicavel.js');
  const medido = ['R$', ['49.644', '85'].join(',')].join(' ');
  assert.equal(acharValoresMedidos('actual/x.js', `// despesa ${medido} no e-mail`).length, 1);
  assert.equal(acharValoresMedidos('actual/x.js', ` * saldo −${medido}`).length, 1);
  assert.deepEqual(acharValoresMedidos('actual/x.js', '// ex.: "−R$ 1.234,56" ou R$ 5.000,00'), []);
  assert.deepEqual(acharValoresMedidos('actual/x.js', `const s = '${medido}';`), [], 'código não é comentário');
  assert.deepEqual(acharValoresMedidos('tests/x.test.js', `// ${medido}`), []);
  assert.deepEqual(acharValoresMedidos('README.md', `${medido}`), []);
  assert.equal(checarArquivo(arq({ content: Buffer.from(`// ${medido}\n`) }), []).length, 1);
});

/** Pasta exportada (sem repositório git) e o modo --arvore apontado para ela. */
function pastaTemporaria() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'publicavel-arvore-'));
  const dir = path.join(base, 'pasta');
  fs.mkdirSync(dir);
  const lista = path.join(base, 'denylist.txt');
  fs.writeFileSync(lista, 'palavra-proibida\n');
  const escrever = (rel, texto) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), texto);
  };
  const rodar = (...args) => spawnSync('node', [SCRIPT, '--arvore', ...args], {
    cwd: base, encoding: 'utf8', env: { ...ENV_LIMPO, ACTUALPLUS_DENYLIST: lista },
  });
  return { dir, escrever, rodar };
}

test('CLI (--arvore): pasta limpa passa e .git é ignorado em qualquer nível', () => {
  const { dir, escrever, rodar } = pastaTemporaria();
  escrever('lib/a.js', 'const x = 1;\n');
  escrever('.env.example', 'CHAVE=\n');
  escrever('.git/config', 'palavra-proibida\n');
  escrever('sub/.git', 'palavra-proibida\n');
  const r = rodar(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
});

test('CLI (--arvore): recusa CPF, termo da denylist, symlink e .env em subpastas', () => {
  const { dir, escrever, rodar } = pastaTemporaria();
  escrever('docs/a/doc.md', `doc ${CPF_VALIDO}\n`);
  escrever('b.md', 'contém palavra-proibida\n');
  escrever('cfg/.env', 'CHAVE=1\n');
  escrever('openfinance/x/extrato.json', '{}\n');
  fs.symlinkSync('b.md', path.join(dir, 'link.md'));
  fs.symlinkSync('docs', path.join(dir, 'atalho'));
  const r = rodar('pasta');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^Recusado/);
  assert.match(r.stderr, /docs\/a\/doc\.md: CPF /);
  assert.match(r.stderr, /b\.md: termo da denylist/);
  assert.match(r.stderr, /cfg\/\.env: arquivo \.env/);
  assert.match(r.stderr, /openfinance\/x\/extrato\.json: extrato bruto da Pluggy/);
  assert.match(r.stderr, /link\.md: symlink/);
  assert.match(r.stderr, /atalho: symlink/);
  assert.doesNotMatch(r.stderr, /atalho\//, 'symlink de pasta não é seguido');
});

test('CLI (--arvore): pasta ausente ou não informada falha em vez de passar vazia', () => {
  const { dir, rodar } = pastaTemporaria();
  const ausente = rodar(path.join(dir, 'nao-existe'));
  assert.notEqual(ausente.status, 0);
  assert.match(ausente.stderr, /nao-existe/);
  const semPasta = rodar();
  assert.notEqual(semPasta.status, 0);
  assert.match(semPasta.stderr, /--arvore exige um diretório/);
});

test('CLI (--arvore): relatório longo chega inteiro por pipe', () => {
  const { dir, escrever, rodar } = pastaTemporaria();
  for (let i = 0; i < 2000; i++) escrever(`cfg-${'x'.repeat(60)}-${i}/.env`, '');
  const r = rodar(dir);
  assert.equal(r.status, 1);
  assert.equal(r.stderr.match(/arquivo \.env/g).length, 2000);
});
