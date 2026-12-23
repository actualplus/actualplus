'use strict';
// Divisão da suíte em fatias (scripts/test-fatia.js) e a opção --fatia do test-subset.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { Writable } = require('node:stream');
const { lerFatia, lerPesos, lerDuracoes, dividir, PESO_PADRAO } = require('../scripts/test-fatia.js');

const ROOT = path.join(__dirname, '..');

test('lerFatia aceita i/n dentro dos limites e recusa o resto', () => {
  assert.deepEqual(lerFatia('1/2'), { indice: 1, total: 2 });
  assert.deepEqual(lerFatia(' 3/3 '), { indice: 3, total: 3 });
  for (const ruim of ['', '0/2', '3/2', '1/9', '1-2', 'a/b', '1/2/3', undefined]) {
    assert.equal(lerFatia(ruim), null, String(ruim));
  }
});

test('lerPesos: vazio vale 1 para todos; quantidade errada ou peso ≤ 0 é inválido', () => {
  assert.deepEqual(lerPesos(undefined, 3), [1, 1, 1]);
  assert.deepEqual(lerPesos('1, 2.7', 2), [1, 2.7]);
  assert.equal(lerPesos('1', 2), null);
  assert.equal(lerPesos('1,0', 2), null);
  assert.equal(lerPesos('1,x', 2), null);
});

test('lerDuracoes ignora texto inválido e valores que não são ms', () => {
  assert.deepEqual(lerDuracoes(null), {});
  assert.deepEqual(lerDuracoes('{quebrado'), {});
  assert.deepEqual(lerDuracoes('[1,2]'), {});
  assert.deepEqual(lerDuracoes('{"a.test.js": 10, "b.test.js": "x", "c.test.js": -1}'), { 'a.test.js': 10 });
});

test('dividir cobre todos os arquivos, sem repetir, e mantém a ordem da lista', () => {
  const arquivos = ['a.test.js', 'b.test.js', 'c.test.js', 'd.test.js', 'e.test.js'];
  const duracoes = { 'a.test.js': 50, 'b.test.js': 400, 'c.test.js': 10, 'd.test.js': 300, 'e.test.js': 90 };
  const { fatias } = dividir({ arquivos, duracoes, total: 2 });
  assert.deepEqual([...fatias[0], ...fatias[1]].sort(), arquivos);
  for (const f of fatias) assert.deepEqual(f, arquivos.filter(n => f.includes(n)));
});

test('dividir equilibra pela capacidade: o host 3× mais rápido leva ~3/4 da carga', () => {
  const arquivos = Array.from({ length: 40 }, (_, i) => `t${String(i).padStart(2, '0')}.test.js`);
  const duracoes = Object.fromEntries(arquivos.map((n, i) => [n, 100 + i * 10]));
  const { cargas } = dividir({ arquivos, duracoes, total: 2, pesos: [1, 3] });
  const fracao = cargas[1] / (cargas[0] + cargas[1]);
  assert.ok(fracao > 0.7 && fracao < 0.8, `fração ${fracao}`);
});

test('dividir é determinística: mesma entrada, mesma divisão e assinatura; entrada diferente muda a assinatura', () => {
  const arquivos = ['x.test.js', 'y.test.js', 'z.test.js'];
  const a = dividir({ arquivos, duracoes: { 'x.test.js': 5 }, total: 2, pesos: [1, 2.7] });
  const b = dividir({ arquivos: [...arquivos], duracoes: { 'x.test.js': 5 }, total: 2, pesos: [1, 2.7] });
  assert.deepEqual(a, b);
  const c = dividir({ arquivos, duracoes: { 'x.test.js': 5 }, total: 2, pesos: [1, 1] });
  assert.notEqual(a.assinatura, c.assinatura);
});

test('dividir sem histórico usa o peso padrão do tipo; com histórico, a mediana do tipo', () => {
  const navegador = ['n1.test.js', 'n2.test.js'];
  const semHistorico = dividir({ arquivos: ['n1.test.js', 'r1.test.js'], navegador, total: 1 });
  assert.equal(semHistorico.cargas[0], PESO_PADRAO.navegador + PESO_PADRAO.rapido);
  const comHistorico = dividir({
    arquivos: ['n1.test.js', 'n2.test.js', 'r1.test.js'], navegador, total: 1,
    duracoes: { 'n1.test.js': 1000, 'r9.test.js': 20 },
  });
  assert.equal(comHistorico.cargas[0], 1000 + 1000 + 20);
});

/** Ambiente sem as variáveis que a rodada de fora (validador) passa: quarentena e durações. */
function semAmbienteDaRodada() {
  const env = { ...process.env };
  for (const k of ['TEST_QUARENTENA', 'TEST_DURACOES', 'TEST_DURACOES_GRAVAR']) delete env[k];
  return env;
}

/** Roda o test-subset.js com --listar: imprime a divisão e sai, sem abrir teste. */
function rodarSubset(args, env = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test-subset.js'), ...args, '--listar'], {
    cwd: ROOT, encoding: 'utf8', env: { ...semAmbienteDaRodada(), ...env }, timeout: 60_000,
  });
}

test('test-subset.js --fatia: fatias complementares cobrem a lista e têm a mesma assinatura', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fatia-'));
  const duracoes = path.join(dir, 'duracoes.json');
  fs.writeFileSync(duracoes, '{"test-fatia.test.js": 5}');
  const arquivos = (/** @type {string} */ out) => out.split('\n').filter(l => l.startsWith('tests/')).sort();
  // A lista de arquivos é lida do disco a cada chamada. Sob a suíte inteira ela já variou entre
  // as chamadas (arquivos reais ausentes numa delas): só vale a tentativa em que a lista inteira
  // é a mesma antes e depois das duas fatias.
  let tentativa;
  for (let n = 0; n < 3; n++) {
    const antes = arquivos(rodarSubset(['all']).stdout);
    const lados = [1, 2].map(i => rodarSubset(['all', '--fatia', `${i}/2`, '--fatia-pesos', '1,2.7'], { TEST_DURACOES: duracoes }));
    const depois = arquivos(rodarSubset(['all']).stdout);
    tentativa = { antes, lados, depois };
    if (JSON.stringify(antes) === JSON.stringify(depois)) break;
  }
  const { antes, lados, depois } = /** @type {NonNullable<typeof tentativa>} */ (tentativa);
  assert.deepEqual(depois, antes, 'a lista de arquivos de teste mudou durante as três tentativas');
  for (const [i, r] of lados.entries()) {
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^fatia: ${i + 1}/2, \\d+/\\d+ arquivos \\(pesos 1,2.7, com histórico\\)`, 'm'));
  }
  const assinaturas = lados.map(r => /assinatura (\w+)/.exec(r.stdout)?.[1]);
  assert.ok(assinaturas[0]);
  assert.equal(assinaturas[0], assinaturas[1]);
  const [f1, f2] = lados.map(r => arquivos(r.stdout));
  const juntas = [...f1, ...f2].sort();
  const faltam = antes.filter(n => !juntas.includes(n));
  assert.deepEqual(juntas, antes, `fora das duas fatias: ${faltam.slice(0, 10).join(', ')}`
    + ` (fatia 1: ${f1.length}, fatia 2: ${f2.length}, lista: ${antes.length})`);
  // A divisão equilibra o peso, não a contagem: só se exige que nenhuma fatia saia vazia.
  assert.ok(f1.length > 0 && f2.length > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Roda o script numa cópia isolada da raiz, com stdout num pipe lido com atraso. */
function rodarEmPipe(raiz, args) {
  return new Promise((resolve, reject) => {
    const filho = spawn(process.execPath, [path.join(raiz, 'scripts', 'test-subset.js'), ...args], {
      cwd: raiz, env: semAmbienteDaRodada(), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    // O consumidor lento mantém o pipe sob backpressure, como sob carga: com
    // process.exit() logo após as escritas, o buffer pendente se perde.
    const destino = new Writable({
      highWaterMark: 1024,
      write(pedaco, _codificacao, callback) {
        setTimeout(() => { stdout += pedaco.toString('utf8'); callback(); }, 10);
      },
    });
    let status = null;
    let consumido = false;
    const concluir = () => {
      if (status === null || !consumido) return;
      resolve({ status, stdout, stderr });
    };
    filho.stdout.pipe(destino);
    filho.stderr.setEncoding('utf8').on('data', pedaco => { stderr += pedaco; });
    filho.on('error', reject);
    filho.on('close', codigo => { status = codigo; concluir(); });
    destino.on('error', reject);
    destino.on('finish', () => { consumido = true; concluir(); });
  });
}

test('test-subset.js --listar entrega todas as linhas com a saída em pipe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subset-pipe-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.mkdirSync(path.join(dir, 'tests'));
    for (const arquivo of ['test-subset.js', 'test-selection.js', 'test-selection-analise.js', 'test-fatia.js']) {
      fs.copyFileSync(path.join(ROOT, 'scripts', arquivo), path.join(dir, 'scripts', arquivo));
    }
    const nomes = Array.from({ length: 4000 }, (_, i) => `pipe-${String(i).padStart(4, '0')}-${'x'.repeat(80)}.test.js`);
    for (const nome of nomes) fs.writeFileSync(path.join(dir, 'tests', nome), '');
    const resultado = await rodarEmPipe(dir, ['all', '--listar']);
    assert.equal(resultado.status, 0, resultado.stderr);
    const linhas = resultado.stdout.split('\n').filter(Boolean);
    assert.deepEqual(linhas, nomes.map(nome => path.join('tests', nome)).sort());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('test-subset.js recusa --fatia inválida e --fatia-pesos sem --fatia', () => {
  assert.equal(rodarSubset(['fast', '--fatia', '3/2']).status, 2);
  assert.equal(rodarSubset(['fast', '--fatia', '1/2', '--fatia-pesos', '1']).status, 2);
  assert.equal(rodarSubset(['fast', '--fatia-pesos', '1,2']).status, 2);
});
