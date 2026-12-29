'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { executarCatraca, validarExcecoes } = require('../scripts/lint-catraca.js');

const ROOT = path.join(__dirname, '..');
const OXLINT = path.join(ROOT, 'node_modules', 'oxlint', 'bin', 'oxlint');
const PLUGIN = path.join(ROOT, 'scripts', 'lint', 'ap-plugin.mjs');

/** @param {string} dir @param {string[]} arquivos @param {Record<string, string>} rules */
function rodarOxlint(dir, arquivos, rules) {
  const cfg = path.join(dir, '.oxlintrc.json');
  fs.writeFileSync(cfg, JSON.stringify({ jsPlugins: [PLUGIN], plugins: [], categories: {}, rules }));
  const r = spawnSync(process.execPath, [OXLINT, '-c', cfg, '--format', 'json', ...arquivos], {
    cwd: dir, encoding: 'utf8',
  });
  assert.notEqual(r.status, null, r.stderr);
  let dados;
  try { dados = JSON.parse(r.stdout || ''); }
  catch { assert.fail(`oxlint não devolveu JSON: ${r.stdout}${r.stderr}`); }
  return dados.diagnostics || [];
}

/**
 * @param {string} regra
 * @param {{nome: string, codigo: string, reprova: boolean}[]} casos
 */
function testarRegra(regra, casos) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-lint-regra-'));
  try {
    fs.mkdirSync(path.join(dir, 'web'));
    const arquivos = casos.map((c, i) => {
      const rel = `web/${String(i).padStart(2, '0')}.js`;
      fs.writeFileSync(path.join(dir, rel), c.codigo + '\n');
      return rel;
    });
    const diags = rodarOxlint(dir, arquivos, { [`ap/${regra}`]: 'warn' })
      .filter(d => d.code === `ap(${regra})` && !String(d.message).startsWith('Exceção '));
    /** @type {Map<string, number>} */
    const porArquivo = new Map();
    for (const d of diags) {
      const base = path.basename(String(d.filename));
      porArquivo.set(base, (porArquivo.get(base) || 0) + 1);
    }
    casos.forEach((c, i) => {
      const nome = `${String(i).padStart(2, '0')}.js`;
      const n = porArquivo.get(nome) || 0;
      if (c.reprova) assert.ok(n > 0, `${regra}: deveria reprovar em "${c.nome}"`);
      else assert.equal(n, 0, `${regra}: não deveria reprovar em "${c.nome}"`);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('dia-utc reprova UTC/texto e passa UTC explícito e timestamp numérico', () => {
  testarRegra('dia-utc', [
    { nome: 'toISOString().slice', reprova: true, codigo: 'const d = new Date().toISOString().slice(0, 10);' },
    { nome: 'new Date(texto)', reprova: true, codigo: 'const d = new Date(texto);' },
    { nome: 'data só com dia em literal', reprova: true, codigo: "const d = new Date('2026-12-27');" },
    { nome: 'data só com dia em template', reprova: true, codigo: 'const d = new Date(`${ano}-${mes}-01`);' },
    { nome: 'data só com dia concatenada', reprova: true, codigo: "const d = new Date(ano + '-' + mes + '-01');" },
    { nome: 'texto com fuso Z', reprova: true, codigo: "const d = new Date('2026-12-27T00:00:00Z');" },
    { nome: 'hora local explícita em literal', reprova: false, codigo: "const d = new Date('2026-12-27T00:00:00');" },
    { nome: 'hora local explícita em template', reprova: false, codigo: 'const d = new Date(`${ano}-${mes}-01T00:00:00`);' },
    { nome: 'hora local explícita concatenada', reprova: false, codigo: "const d = new Date(iso + 'T12:00:00');" },
    { nome: 'número literal', reprova: false, codigo: 'const d = new Date(0);' },
    { nome: 'Date.UTC', reprova: false, codigo: 'const d = new Date(Date.UTC(2020, 0, 1));' },
    { nome: 'Number(ms)', reprova: false, codigo: 'const d = new Date(Number(ms));' },
    { nome: 'componentes locais', reprova: false, codigo: 'const d = new Date(2020, 0, 1);' },
  ]);
});

test('relogio reprova leitura direta e passa parâmetro padrão e sources.today()', () => {
  testarRegra('relogio', [
    { nome: 'new Date() no corpo', reprova: true, codigo: 'function f() { return new Date(); }' },
    { nome: 'todayMonth()', reprova: true, codigo: 'function f() { return todayMonth(); }' },
    { nome: 'parâmetro padrão', reprova: false, codigo: 'function f(now = new Date()) { return now.getTime(); }' },
    { nome: 'sources.today()', reprova: false, codigo: 'function f(sources) { return sources.today(); }' },
    { nome: 'datas explícitas', reprova: false, codigo: 'const d = new Date(2020, 0, 1);' },
  ]);
});

test('catch-mudo reprova erro descartado e passa erro tratado', () => {
  testarRegra('catch-mudo', [
    { nome: 'catch sem parâmetro', reprova: true, codigo: 'try { a(); } catch {}' },
    { nome: 'parâmetro não usado', reprova: true, codigo: 'try { a(); } catch (e) {}' },
    { nome: '.catch(() => {})', reprova: true, codigo: 'promise.catch(() => {});' },
    { nome: 'erro registrado', reprova: false, codigo: 'try { a(); } catch (e) { console.warn(errMsg(e)); }' },
    { nome: '.catch((e) => ...)', reprova: false, codigo: 'promise.catch((e) => console.warn(e));' },
  ]);
});

test('escrita-direta reprova writeFile direto e passa atômico', () => {
  testarRegra('escrita-direta', [
    { nome: 'writeFileSync direto', reprova: true, codigo: "fs.writeFileSync(file, 'x');" },
    { nome: 'writeFile direto', reprova: true, codigo: "fs.writeFile(file, 'x', cb);" },
    { nome: 'tmp + renameSync', reprova: false, codigo: "fs.writeFileSync(tmp, 'x'); fs.renameSync(tmp, file);" },
    { nome: 'flag wx', reprova: false, codigo: "fs.writeFileSync(file, 'x', { flag: 'wx' });" },
    { nome: 'ajudante', reprova: false, codigo: 'saveState({ a: 1 });' },
  ]);
});

test('por-nome reprova casar/indexar por nome e passa id, error.name e variável solta', () => {
  testarRegra('por-nome', [
    { nome: 'row.name === nome', reprova: true, codigo: 'if (row.name === nome) return;' },
    { nome: 'mapa[nome]', reprova: true, codigo: 'const x = mapa[nome];' },
    { nome: 'id estável', reprova: false, codigo: 'if (row.id === id) return;' },
    { nome: 'error.name', reprova: false, codigo: "if (error.name === 'AbortError') return;" },
    { nome: 'variável solta', reprova: false, codigo: "if (name === 'edit') return;" },
    { nome: 'existência', reprova: false, codigo: 'if (row.name === undefined) return;' },
  ]);
});

test('leitura-direta reprova fetch de leitura e passa escrita e ponto comum', () => {
  testarRegra('leitura-direta', [
    { nome: 'sem opções', codigo: "fetch('/api/x');", reprova: true },
    { nome: 'só cache', codigo: "window.fetch('/api/x', { cache: 'no-store' });", reprova: true },
    { nome: 'GET explícito', codigo: "fetch('/api/x', { method: 'GET' });", reprova: true },
    { nome: 'opções de variável', codigo: "fetch('/api/x', opts);", reprova: true },
    { nome: 'escrita', codigo: "fetch('/api/x', { method: 'POST' });", reprova: false },
    { nome: 'ponto comum', codigo: "apiFetch('/api/x');", reprova: false },
    { nome: 'com motivo', codigo: "// ap-lint-disable-next-line leitura-direta -- motivo\nfetch('/api/x');", reprova: false },
  ]);
});

test('innerhtml reprova troca direta e passa textContent/replaceChildren', () => {
  testarRegra('innerhtml', [
    { nome: 'innerHTML', reprova: true, codigo: 'el.innerHTML = html;' },
    { nome: 'outerHTML', reprova: true, codigo: 'el.outerHTML = html;' },
    { nome: 'replaceChildren', reprova: false, codigo: 'el.replaceChildren();' },
    { nome: 'textContent', reprova: false, codigo: 'el.textContent = text;' },
  ]);
});

test('mapa-objeto reprova objeto literal como mapa e passa Map, chave literal e bytes', () => {
  testarRegra('mapa-objeto', [
    { nome: 'byId[id]', reprova: true, codigo: 'byId[id] = value;' },
    { nome: 'totals[key]', reprova: true, codigo: 'totals[key] = 1;' },
    { nome: 'Map', reprova: false, codigo: 'const m = new Map(); m.set(id, value);' },
    { nome: 'bytes[i]', reprova: false, codigo: 'bytes[i] = raw.charCodeAt(i);' },
    { nome: 'chave literal', reprova: false, codigo: "obj['literal'] = 1;" },
    { nome: 'chave numérica', reprova: false, codigo: 'acc[0] = 1;' },
    { nome: 'Object.create(null) em arquivo novo', reprova: false,
      codigo: 'function f() { const porCategoria = Object.create(null); porCategoria[id] = value; return porCategoria; }' },
    { nome: 'Object.create(null) em escopo externo', reprova: false,
      codigo: 'const byId = Object.create(null); function f() { { byId[id] = value; } }' },
    { nome: 'sombra com objeto literal', reprova: true,
      codigo: 'const byId = Object.create(null); function f() { const byId = {}; byId[id] = value; }' },
    { nome: 'dicionário nulo reatribuído', reprova: true,
      codigo: 'let byId = Object.create(null); byId = {}; byId[id] = value;' },
  ]);
});

test('caminho absoluto fora do diretório atual vira relativo e respeita o escopo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-lint-abs-'));
  try {
    fs.mkdirSync(path.join(dir, 'web'));
    const arquivo = path.join(dir, 'web', 'abs.js');
    fs.writeFileSync(arquivo, 'const d = new Date();\n');
    const diags = rodarOxlint(dir, [arquivo], { 'ap/relogio': 'warn' })
      .filter(d => d.code === 'ap(relogio)');
    assert.equal(diags.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('exceção válida cala a regra; sem motivo e sem uso reprovam', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-lint-excecao-'));
  try {
    fs.mkdirSync(path.join(dir, 'web'));
    const arquivos = {
      'web/valida.js': [
        '// ap-lint-disable-next-line catch-mudo -- falha do probe é esperada',
        'try { a(); } catch {}',
      ].join('\n'),
      'web/linha.js': 'try { a(); } catch {} // ap-lint-disable-line catch-mudo -- falha do probe é esperada',
      'web/sem-motivo.js': [
        '// ap-lint-disable-next-line catch-mudo',
        'try { a(); } catch {}',
      ].join('\n'),
      'web/sem-uso.js': [
        '// ap-lint-disable-next-line catch-mudo -- sobra motivo',
        'const ok = 1;',
      ].join('\n'),
    };
    for (const [rel, texto] of Object.entries(arquivos)) fs.writeFileSync(path.join(dir, rel), texto + '\n');
    const diags = rodarOxlint(dir, Object.keys(arquivos), { 'ap/catch-mudo': 'warn' })
      .filter(d => d.code === 'ap(catch-mudo)');
    const porArquivo = (nome) => diags.filter(d => path.basename(String(d.filename)) === nome);
    assert.equal(porArquivo('valida.js').length, 0);
    assert.equal(porArquivo('linha.js').length, 0);
    assert.match(porArquivo('sem-motivo.js')[0].message, /Exceção sem motivo/);
    assert.match(porArquivo('sem-uso.js')[0].message, /Exceção sem uso/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validação de exceções exige comentário próprio com motivo e regra conhecida', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-lint-validar-'));
  try {
    fs.mkdirSync(path.join(dir, 'web'));
    const arquivos = {
      'web/ok.js': '// ap-lint-disable-next-line catch-mudo -- motivo\nconst a = 1;\n',
      'web/unicorn.js': '// eslint-disable-next-line unicorn/no-thenable\nconst b = 1;\n',
      'web/sem-motivo.js': '// ap-lint-disable-next-line catch-mudo\nconst c = 1;\n',
      'web/regra-ruim.js': '// ap-lint-disable-next-line nao-existe -- motivo\nconst d = 1;\n',
      'web/eslint-ap.js': '// eslint-disable-next-line ap/catch-mudo -- atalho\nconst e = 1;\n',
      'web/geral.js': '/* eslint-disable */\nconst f = 1;\n',
    };
    for (const [rel, texto] of Object.entries(arquivos)) fs.writeFileSync(path.join(dir, rel), texto);
    const erros = validarExcecoes(dir);
    assert.equal(erros.some(e => e.includes('web/ok.js') || e.includes('web/unicorn.js')), false);
    assert.ok(erros.some(e => e.includes('web/sem-motivo.js') && /sem motivo/.test(e)));
    assert.ok(erros.some(e => e.includes('web/regra-ruim.js') && /desconhecida/.test(e)));
    assert.ok(erros.some(e => e.includes('web/eslint-ap.js') && /regra própria/.test(e)));
    assert.ok(erros.some(e => e.includes('web/geral.js') && /regra própria/.test(e)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** @param {string} arquivo @param {string} regra @param {object} [opcoes] */
function diag(arquivo, regra, { linha = 1, coluna = 1, severity = 'warning', codigo = `ap(${regra})`, mensagem = 'violação' } = {}) {
  return {
    filename: arquivo, code: codigo, severity, message: mensagem,
    labels: [{ span: { line: linha, column: coluna } }],
  };
}

/** @param {object[]} diags */
function saida(diags) {
  return {
    status: diags.some(d => d.severity === 'error') ? 1 : 0,
    stdout: JSON.stringify({ diagnostics: diags }), stderr: '',
  };
}

/** @param {object} base @param {object[]} diags @param {string[]} [argv] */
function rodarCatraca(base, diags, argv = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-catraca-'));
  const baseline = path.join(dir, 'baseline.json');
  fs.writeFileSync(baseline, JSON.stringify(base));
  try {
    const r = executarCatraca({ nome: 'teste', baseline, rodarLint: () => saida(diags), argv });
    const texto = fs.readFileSync(baseline, 'utf8');
    return { ...r, texto, gravado: JSON.parse(texto) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('catraca: contagem igual ao baseline passa', () => {
  const r = rodarCatraca({ 'a.js': { 'catch-mudo': 2 } },
    [diag('a.js', 'catch-mudo'), diag('a.js', 'catch-mudo', { linha: 4 })]);
  assert.equal(r.codigo, 0);
  assert.match(r.mensagem, /2 ocorrência\(s\) herdada\(s\)/);
});

test('catraca: arquivo/regra que piora reprova, mesmo com --update', () => {
  for (const argv of [[], ['--update']]) {
    const r = rodarCatraca({ 'a.js': { 'catch-mudo': 1 } },
      [diag('a.js', 'catch-mudo'), diag('a.js', 'catch-mudo', { linha: 3 })], argv);
    assert.equal(r.codigo, 1);
    assert.match(r.mensagem, /a\.js: catch-mudo 1 → 2/);
    assert.deepEqual(r.gravado, { 'a.js': { 'catch-mudo': 1 } });
  }
});

test('catraca: piora lista linha, coluna e mensagem só daquela regra no arquivo', () => {
  const base = { 'a.js': { 'catch-mudo': 1, relogio: 1 }, 'b.js': { 'catch-mudo': 1 } };
  const r = rodarCatraca(base, [
    diag('a.js', 'catch-mudo', { linha: 2, coluna: 5, mensagem: 'primeiro descarte' }),
    diag('a.js', 'catch-mudo', { linha: 7, coluna: 9, mensagem: 'segundo descarte' }),
    diag('a.js', 'relogio', { linha: 9, coluna: 3, mensagem: 'relógio herdado' }),
    diag('b.js', 'catch-mudo', { linha: 11, coluna: 4, mensagem: 'outro arquivo' }),
  ]);
  assert.equal(r.codigo, 1);
  assert.match(r.mensagem, /a\.js: catch-mudo 1 → 2/);
  assert.match(r.mensagem, /a\.js:2:5 catch-mudo: primeiro descarte/);
  assert.match(r.mensagem, /a\.js:7:9 catch-mudo: segundo descarte/);
  assert.doesNotMatch(r.mensagem, /relógio herdado|outro arquivo/);
  assert.doesNotMatch(r.mensagem, /a\.js:9:3|b\.js:11:4/);
});

test('catraca: baseline grava uma entrada por linha, em ordem estável, com quebra final', () => {
  const r = rodarCatraca({}, [
    diag('b.js', 'relogio'), diag('a.js', 'innerhtml'), diag('a.js', 'catch-mudo'),
  ], ['--init']);
  assert.equal(r.codigo, 0);
  assert.ok(r.texto.endsWith('\n'));
  const linhas = r.texto.trimEnd().split('\n');
  assert.deepEqual(linhas, [
    '{',
    '  "a.js": {"catch-mudo":1,"innerhtml":1},',
    '  "b.js": {"relogio":1}',
    '}',
  ]);
  assert.deepEqual(r.gravado, { 'a.js': { 'catch-mudo': 1, innerhtml: 1 }, 'b.js': { relogio: 1 } });
  const r2 = rodarCatraca(r.gravado, [
    diag('b.js', 'relogio'), diag('a.js', 'innerhtml'), diag('a.js', 'catch-mudo'),
  ], ['--update']);
  assert.equal(r2.texto, r.texto);
});

test('catraca: arquivo novo com violação reprova', () => {
  const r = rodarCatraca({}, [diag('novo.js', 'relogio')]);
  assert.equal(r.codigo, 1);
  assert.match(r.mensagem, /novo\.js: relogio 0 → 1/);
});

test('catraca: arquivo que melhora pede --update, que baixa o número', () => {
  const base = { 'a.js': { 'catch-mudo': 2 }, 'b.js': { relogio: 1 } };
  const diags = [diag('a.js', 'catch-mudo')];
  const sem = rodarCatraca(base, diags);
  assert.equal(sem.codigo, 1);
  assert.match(sem.mensagem, /--update/);
  assert.match(sem.mensagem, /b\.js: relogio 1 → 0/);
  const com = rodarCatraca(base, diags, ['--update']);
  assert.equal(com.codigo, 0);
  assert.deepEqual(com.gravado, { 'a.js': { 'catch-mudo': 1 } });
});

test('catraca: --init grava a contagem atual por arquivo e regra', () => {
  const r = rodarCatraca({}, [diag('b.js', 'relogio'), diag('a.js', 'innerhtml'), diag('a.js', 'catch-mudo')], ['--init']);
  assert.equal(r.codigo, 0);
  assert.deepEqual(r.gravado, { 'a.js': { 'catch-mudo': 1, innerhtml: 1 }, 'b.js': { relogio: 1 } });
});

test('catraca: erro comum do oxlint reprova e não grava baseline', () => {
  for (const argv of [[], ['--update'], ['--init']]) {
    const r = rodarCatraca({ 'a.js': { 'catch-mudo': 1 } }, [
      diag('a.js', 'catch-mudo'),
      diag('a.js', '', { codigo: 'eslint(no-unused-vars)', severity: 'error', mensagem: 'x não usado' }),
    ], argv);
    assert.equal(r.codigo, 1);
    assert.match(r.mensagem, /Lint teste falhou/);
    assert.deepEqual(r.gravado, { 'a.js': { 'catch-mudo': 1 } });
  }
});

test('catraca: exceção sem uso reprova e não grava baseline', () => {
  const r = rodarCatraca({ 'a.js': { 'catch-mudo': 1 } }, [
    diag('a.js', 'catch-mudo'),
    diag('a.js', 'catch-mudo', { linha: 3, mensagem: 'Exceção sem uso (linha 3): ...' }),
  ], ['--init']);
  assert.equal(r.codigo, 1);
  assert.match(r.mensagem, /Exceção sem uso/);
  assert.deepEqual(r.gravado, { 'a.js': { 'catch-mudo': 1 } });
});

test('catraca: oxlint que falha ou devolve saída inválida lança e não grava', () => {
  const falhas = [
    { status: null, stdout: JSON.stringify({ diagnostics: [] }), stderr: '' },
    { status: 1, stdout: 'Failed to parse oxlint configuration file.', stderr: '' },
    { status: 0, stdout: '{}', stderr: '' },
    { status: 1, stdout: '', stderr: 'boom' },
  ];
  for (const falha of falhas) {
    for (const argv of [[], ['--update'], ['--init']]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-catraca-falha-'));
      const baseline = path.join(dir, 'baseline.json');
      fs.writeFileSync(baseline, JSON.stringify({ 'a.js': { 'catch-mudo': 1 } }));
      try {
        assert.throws(() => executarCatraca({ nome: 'teste', baseline, rodarLint: () => falha, argv }), /oxlint/);
        assert.deepEqual(JSON.parse(fs.readFileSync(baseline, 'utf8')), { 'a.js': { 'catch-mudo': 1 } });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});
