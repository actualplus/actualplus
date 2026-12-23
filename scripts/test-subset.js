#!/usr/bin/env node
'use strict';
// @ts-check
// Ponto de entrada do `node --test`: a suíte inteira ou uma metade dela.
//
//   node scripts/test-subset.js all       # tudo: `npm test`, `npm run coverage` e o CI
//   node scripts/test-subset.js fast      # sem navegador: lógica, servidor, e-mail em HTML
//   node scripts/test-subset.js browser   # abre Chromium/WebKit (páginas, layout, PNGs)
//   node scripts/test-subset.js pequeno [--base <ref>]
//        # PR pequeno: navegador E parte rápida pelo diff (selecionarPequeno); na dúvida roda tudo
//   node scripts/test-subset.js changed [--base <ref>]
//        # a parte rápida inteira + só os de navegador que o diff <ref>...HEAD pode afetar
//        # (padrão origin/main); regras em scripts/test-selection.js, na dúvida roda tudo
//   ... --fatia i/n [--fatia-pesos a,b,...]
//        # em qualquer modo: só a fatia i de n da lista final, dividida por arquivo e pesada
//        # pelas durações de TEST_DURACOES (regras em scripts/test-fatia.js); imprime a linha
//        # "fatia: ..." com a assinatura da divisão, que os dois lados comparam
//   ... --listar   # só imprime os arquivos que rodariam (um por linha) e sai, sem testes
//
// TEST_DURACOES_GRAVAR=<arquivo> grava a duração de cada arquivo da rodada (JSON, reporter
// scripts/test-duracoes.js), sem mudar a saída; ignorado com --test-reporter nos argumentos.
// TEST_QUARENTENA=excluir omite em all/changed/browser os testes de tests/quarentena.txt
// (exceto os que estão no diff <base>...HEAD, também em all/browser;
// se o diff falhar, nada é excluído); sem a variável nada muda.
// Argumentos extras seguem para o `node --test` depois dos padrões abaixo, e por
// isso os substituem (ex.: --test-concurrency=2, --test-reporter=dot).
// TEST_RUN_TIMEOUT_MIN muda o limite da rodada inteira (padrão: 30 min).
// Toda rodada ganha um diretório temporário próprio (TMPDIR/TMP/TEMP dos filhos) e
// ele é apagado ao fim, inclusive em falha ou interrupção. Teste novo usa
// os.tmpdir() normalmente; ACTUALPLUS_TESTES_MANTER_TMP=1 preserva a pasta e
// imprime o caminho para depuração.
// Arquivo de navegador é o que abre um pelo pool (`launchShared(`) ou passa
// pelo QA de e-mail, que abre o próprio — ele mesmo ou um helper tests/_*.js que
// ele importa (os harness por página). Arquivo novo cai sozinho no lado certo.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const selection = require('./test-selection.js');
const fatiaLib = require('./test-fatia.js');

const ROOT = path.join(__dirname, '..');
const BROWSER = /launchShared\(|scripts\/email-qa\.js/;

// Sem limite, um teste preso travava a rodada para sempre. Dois limites:
// - por teste, com folga larga sobre o mais lento (~33 s, WebKit sob carga);
// - da rodada: teste que estoura o seu ou termina com servidor/timer vivo deixa
//   o processo do arquivo de pé, e só matar o grupo inteiro o encerra. O
//   `--test-force-exit` encerraria o arquivo, mas sob carga some com testes da
//   contagem sem falha nem skip.
// Todo processo de teste nasce com o bootstrap de tests/_setup.js (cache
// temporário por processo, ACTUALPLUS_TEST=1), mesmo arquivo que não o importa.
const DEFAULTS = ['--test-timeout=180000', '--require', path.join(ROOT, 'tests', '_setup.js')];
const RUN_TIMEOUT_MIN = Number(process.env.TEST_RUN_TIMEOUT_MIN || 30);

const kind = process.argv[2];
if (!['all', 'fast', 'browser', 'changed', 'pequeno'].includes(kind)) {
  console.error('uso: node scripts/test-subset.js all|fast|browser|changed|pequeno [--base <ref>]'
    + ' [--fatia i/n [--fatia-pesos a,b]] [--listar] [args do node --test]');
  process.exit(2);
}
if (!(RUN_TIMEOUT_MIN > 0)) {
  const raw = process.env.TEST_RUN_TIMEOUT_MIN;
  console.error(`TEST_RUN_TIMEOUT_MIN inválido: "${raw}" (minutos, maior que 0)`);
  process.exit(2);
}
const QUARENTENA_MODO = process.env.TEST_QUARENTENA || '';
if (QUARENTENA_MODO !== '' && QUARENTENA_MODO !== 'excluir') {
  console.error(`TEST_QUARENTENA inválido: "${QUARENTENA_MODO}" (use "excluir" ou deixe vazio)`);
  process.exit(2);
}
let extraArgs = process.argv.slice(3);
/** Tira `<opção> <valor>` dos argumentos extras; undefined se a opção não veio. */
const tirarOpcao = (/** @type {string} */ opcao) => {
  const i = extraArgs.indexOf(opcao);
  if (i < 0) return undefined;
  const valor = extraArgs[i + 1] ?? '';
  extraArgs = [...extraArgs.slice(0, i), ...extraArgs.slice(i + 2)];
  return valor;
};
const listar = extraArgs.includes('--listar');
extraArgs = extraArgs.filter(a => a !== '--listar');
const fatiaTexto = tirarOpcao('--fatia');
const pesosTexto = tirarOpcao('--fatia-pesos');
const fatia = fatiaTexto === undefined ? null : fatiaLib.lerFatia(fatiaTexto);
if (fatiaTexto !== undefined && !fatia) {
  console.error(`--fatia inválida: "${fatiaTexto}" (use i/n, 1 ≤ i ≤ n ≤ 8)`);
  process.exit(2);
}
const pesosFatia = fatia ? fatiaLib.lerPesos(pesosTexto, fatia.total) : null;
if (fatia && !pesosFatia) {
  console.error(`--fatia-pesos inválido: "${pesosTexto}" (${fatia.total} números > 0, separados por vírgula)`);
  process.exit(2);
}
if (!fatia && pesosTexto !== undefined) {
  console.error('--fatia-pesos só vale com --fatia');
  process.exit(2);
}
let base = 'origin/main';
if (kind === 'changed' || kind === 'pequeno') {
  const i = extraArgs.indexOf('--base');
  if (i >= 0) {
    base = extraArgs[i + 1] ?? '';
    if (!base || base.startsWith('-')) {
      console.error('--base pede uma referência git (ex.: --base origin/main)');
      process.exit(2);
    }
    extraArgs = [...extraArgs.slice(0, i), ...extraArgs.slice(i + 2)];
  }
}
/** Mudanças do diff `<base>...HEAD`, ou null se o git falhou (base inexistente, fora de repo). */
const changes = () => {
  const r = spawnSync('git', ['diff', '--name-status', `${base}...HEAD`], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? selection.lerMudancas(r.stdout) : null;
};
// Ancestral comum resolvido uma vez: é o mesmo ponto que o `diff` de três
// pontos usa. Ler o texto antigo da ponta da base pegaria o texto da main,
// que pode ter avançado desde a divergência. Sem ele, a seleção roda tudo.
const lerAntes = kind === 'changed' || kind === 'pequeno' ? selection.leitorDaBase(ROOT, base) : null;
/** Versão do arquivo no disco. */
const lerDepois = (/** @type {string} */ arquivo) => fs.readFileSync(path.join(ROOT, arquivo), 'utf8');
/** Até 4 motivos, o resto vira "+N". */
function shortReasons(/** @type {string[]} */ reasons) {
  const shown = reasons.slice(0, 4).join(', ');
  return reasons.length > 4 ? `${shown}, +${reasons.length - 4}` : shown || 'só a parte rápida';
}
const readTest = (/** @type {string} */ name) => fs.readFileSync(path.join(ROOT, 'tests', name), 'utf8');
const HELPER = /require\('\.\/(_[\w.-]+?)(?:\.js)?'\)/g;
const isBrowser = (/** @type {string} */ name) => {
  const text = readTest(name);
  return BROWSER.test(text)
    || [...text.matchAll(HELPER)].some(m => BROWSER.test(readTest(m[1] + '.js')));
};
const allTests = fs.readdirSync(path.join(ROOT, 'tests')).filter(name => name.endsWith('.test.js')).sort();
const browserTests = allTests.filter(isBrowser);
const browserSet = new Set(browserTests);
/** @type {string[] | null} */
let diff = null;
let names;
if (kind === 'changed') {
  const mudancas = lerAntes ? changes() : null;
  diff = mudancas?.arquivos ?? null;
  const pick = selection.selecionar({
    diff, navegador: browserTests, ...selection.lerGrafo(ROOT), removidos: mudancas?.removidos,
    lerAntes, lerDepois,
  });
  const chosen = new Set(pick.selecionados);
  names = pick.completa ? allTests : allTests.filter(n => !browserSet.has(n) || chosen.has(n));
  console.log(pick.completa
    ? `seleção: completa (motivo: ${pick.motivo})`
    : `seleção: ${pick.selecionados.length}/${browserTests.length} arquivos de navegador`
      + ` (${shortReasons(pick.motivos)})`);
} else if (kind === 'pequeno') {
  const mudancas = changes();
  diff = mudancas?.arquivos ?? null;
  const pick = selection.selecionarPequeno({
    diff, testes: allTests, navegador: browserTests, ...selection.lerGrafo(ROOT), removidos: mudancas?.removidos,
  });
  names = pick.completa ? allTests : pick.selecionados;
  console.log(pick.completa
    ? `seleção: completa (motivo: ${pick.motivo})`
    : `seleção: pequeno, ${names.length}/${allTests.length} arquivos de teste`
      + ` (${names.filter(n => browserSet.has(n)).length}/${browserTests.length} de navegador; ${shortReasons(pick.motivos)})`);
} else {
  names = allTests.filter(name => kind === 'all' || browserSet.has(name) === (kind === 'browser'));
}
if (QUARENTENA_MODO === 'excluir' && kind !== 'fast') {
  if (diff === null) {
    diff = changes()?.arquivos ?? null;
    if (diff === null) {
      console.warn(`quarentena: git diff ${base}...HEAD falhou; nada excluído (na dúvida, roda)`);
    }
  }
  const text = fs.readFileSync(path.join(ROOT, 'tests', 'quarentena.txt'), 'utf8');
  const quarantine = selection.lerQuarentena(text);
  const unknown = quarantine.filter(n => !allTests.includes(n));
  if (unknown.length > 0) {
    console.error(`tests/quarentena.txt cita arquivo inexistente: ${unknown.join(', ')}`);
    process.exit(2);
  }
  const result = selection.aplicarQuarentena({ arquivos: names, quarentena: quarantine, diff });
  names = result.executar;
  if (result.excluidos.length > 0) console.log(`quarentena: excluídos ${result.excluidos.join(', ')}`);
}
if (fatia) {
  const arquivoDuracoes = process.env.TEST_DURACOES || '';
  let textoDuracoes = null;
  try {
    if (arquivoDuracoes) textoDuracoes = fs.readFileSync(arquivoDuracoes, 'utf8');
  } catch {
    textoDuracoes = null;
  }
  const duracoes = fatiaLib.lerDuracoes(textoDuracoes);
  const divisao = fatiaLib.dividir({
    arquivos: names, duracoes, navegador: browserTests, total: fatia.total, pesos: pesosFatia ?? undefined,
  });
  const minha = divisao.fatias[fatia.indice - 1];
  const historico = Object.keys(duracoes).length > 0 ? 'com histórico' : 'sem histórico';
  console.log(`fatia: ${fatia.indice}/${fatia.total}, ${minha.length}/${names.length} arquivos`
    + ` (pesos ${(pesosFatia ?? []).join(',')}, ${historico}), assinatura ${divisao.assinatura}`);
  names = minha;
}
if (listar) {
  const lista = names.map(name => `${path.join('tests', name)}\n`).join('');
  process.stdout.write(lista, () => process.exit(0));
} else if (names.length === 0) {
  // Sem arquivo, o `node --test` descobre e roda os padrões dele (a suíte inteira): seleção vazia
  // (diff só de documentação, quarentena que esvazia a lista, fatia vazia) só imprime o resumo zerado.
  const resumo = ['seleção vazia: nenhum arquivo de teste a rodar',
    ...['tests', 'pass', 'fail', 'skipped'].map(k => `ℹ ${k} 0`)].join('\n') + '\n';
  process.stdout.write(resumo, () => process.exit(0));
} else {
  const files = names.map(name => path.join('tests', name));
  // Durações da rodada num segundo reporter: o primeiro continua o spec na saída de sempre.
  const gravarDuracoes = process.env.TEST_DURACOES_GRAVAR || '';
  const reporterDuracoes = gravarDuracoes && !extraArgs.some(a => a.startsWith('--test-reporter'))
    ? ['--test-reporter=spec', '--test-reporter-destination=stdout',
      `--test-reporter=${path.join(__dirname, 'test-duracoes.js')}`, `--test-reporter-destination=${gravarDuracoes}`]
    : [];
  const args = ['--test', ...DEFAULTS, ...reporterDuracoes, ...extraArgs, ...files];
  // A rodada inteira usa um tmpdir próprio: os testes chamam os.tmpdir() normalmente,
  // mas TMPDIR/TMP/TEMP apontam para cá (inclusive os perfis e artefatos do
  // Playwright). No fim a pasta é apagada — sucesso, falha, SIGINT ou SIGTERM.
  // ACTUALPLUS_TESTES_MANTER_TMP=1 preserva a pasta para depuração.
  const MANTER_TMP = process.env.ACTUALPLUS_TESTES_MANTER_TMP === '1';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-testes-'));
  if (MANTER_TMP) {
    console.log(`temporários preservados em ${tmpDir} (ACTUALPLUS_TESTES_MANTER_TMP=1)`);
  }
  let tmpDirRemovido = false;
  const limparTmp = () => {
    if (tmpDirRemovido) return;
    tmpDirRemovido = true;
    if (MANTER_TMP) return;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (error) {
      console.error(`falha ao apagar o diretório temporário ${tmpDir}: ${/** @type {Error} */ (error).message}`);
    }
  };
  // Roda em qualquer saída: o handler do child chama process.exit e os sinais
  // terminam o filho, cujo exit chega aqui. Idempotente.
  process.on('exit', limparTmp);
  // Grupo de processos próprio: o `node --test` e um filho por arquivo caem juntos.
  // Um ACTUALPLUS_CACHE_DIR herdado (o da produção, no servidor) seria o mesmo
  // para todos os arquivos: sem ele, cada processo cria o seu.
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir };
  delete env.ACTUALPLUS_CACHE_DIR;
  const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit', detached: true });
  const killGroup = (/** @type {NodeJS.Signals} */ signal) => {
    try {
      process.kill(-(/** @type {number} */ (child.pid)), signal);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ESRCH') throw error;
    }
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    console.error(`\nRodada interrompida: passou do limite de ${RUN_TIMEOUT_MIN} min`
      + ' (TEST_RUN_TIMEOUT_MIN). Algum arquivo de teste não terminou;'
      + ' os processos da rodada foram encerrados.');
    killGroup('SIGKILL');
  }, RUN_TIMEOUT_MIN * 60_000);
  // Fora do grupo do terminal, o Ctrl-C não chega aos testes sem este repasse.
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
    process.on(signal, () => killGroup(signal));
  }
  child.on('exit', code => {
    clearTimeout(timer);
    process.exit(timedOut ? 124 : code ?? 1);
  });
}
