'use strict';
// @ts-check
require('./_setup');

/**
 * A LEI: "um assunto, um número" (ver CLAUDE.md → Regras de modularização do
 * frontend). Este teste é o que impede a duplicação de voltar pela próxima
 * feature — cada asserção abaixo corresponde a uma duplicação que EXISTIU e foi
 * removida, com a divergência que ela já tinha causado.
 *
 * Se um destes falhar, a correção é usar o código compartilhado, não afrouxar a
 * regra. Se a regra estiver realmente errada para um caso novo, mude a regra
 * aqui de forma explícita — junto do motivo.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SHARED_SCRIPTS, FMT_GLOBALS } = require('./_shared-scripts.js');

const WEB = path.join(__dirname, '..', 'web');
const PAGES = ['dashboard.js', 'contas.js', 'transacoes.js', 'plano.js',
               'relatorios.js', 'forecast.js', 'sobre.js', 'mercado.js'];
const MODELS = ['dashboard-model.js', 'contas-model.js', 'transacoes-model.js', 'plano-model.js',
                'insights-model.js', 'mercado-model.js', 'sobre-model.js'];

/** @param {string} file @returns {string} */
const read = file => fs.readFileSync(path.join(WEB, file), 'utf8');

/**
 * Roda uma proibição sobre um conjunto de arquivos.
 * @param {string[]} files
 * @param {RegExp} pattern
 * @param {string} why
 */
function forbid(files, pattern, why) {
  for (const file of files) {
    const source = read(file);
    const match = pattern.exec(source);
    // assert.ok, não assert.equal: `equal` despeja o arquivo inteiro (o objeto
    // de match carrega `input`) e a falha fica ilegível.
    assert.ok(!match,
      `${file}: ${why}\n  encontrado: ${match ? match[0].slice(0, 90) : ''}`);
  }
}

// ─── REGRA DE MOEDA ────────────────────────────────────────────────────────────

test('lei: a regra de conta USD existe uma vez só', () => {
  // Chegou a estar escrita 6 vezes — inclusive duas vezes dentro da mesma
  // página (contas.js e contas-model.js), com implementações diferentes.
  forbid([...PAGES, ...MODELS], /\( USD\|\\\(USD\\\)\)\$|\/ USD\$\/i/,
    'reimplementa a regex de conta USD — use isUSDAccount/accountCurrency');

  const shared = fs.readFileSync(path.join(__dirname, '..', 'lib', 'format-shared.js'), 'utf8');
  assert.match(shared, /function isUSDAccount/, 'lib/format-shared.js perdeu a fonte única');

  const utils = fs.readFileSync(path.join(__dirname, '..', 'lib', 'utils.js'), 'utf8');
  assert.ok(!/function isUSDAccount/.test(utils),
    'lib/utils.js voltou a reimplementar isUSDAccount em vez de reexportar');
});

// ─── FORMATAÇÃO DE DINHEIRO ────────────────────────────────────────────────────

test('lei: página não formata dinheiro', () => {
  // 13 callbacks de tooltip compunham "R$" com toLocaleString, e sem
  // maximumFractionDigits (default 3) a média recorrente imprimia 3 casas
  // enquanto o DOM imprimia 2.
  forbid(PAGES, /toLocaleString\('pt-BR',\s*\{\s*minimumFractionDigits:\s*2\s*\}\)/,
    'formata dinheiro à mão — use Charts.money (canvas) ou fmtBRL/fmtSigned (DOM)');
  forbid(PAGES, /R\$\s*'\s*\+\s*[^;]*toLocaleString/,
    'concatena "R$" com toLocaleString — use os formatadores compartilhados');
});

test('lei: o sinal de menos é o tipográfico, e vem de fmtSigned', () => {
  const shared = fs.readFileSync(path.join(__dirname, '..', 'lib', 'format-shared.js'), 'utf8');
  assert.match(shared, /'−'/, 'fmtSigned perdeu o minus U+2212');
  for (const file of PAGES) {
    const source = read(file);
    assert.ok(!/\?\s*'−'\s*:\s*\(?\s*[a-z]/.test(source) || /fmtSigned|fmtMoneyReais/.test(source),
      `${file} monta o sinal à mão sem passar por fmtSigned`);
  }
});

// ─── DATA E MÊS ────────────────────────────────────────────────────────────────

test('lei: dd/MM e rótulo de mês vêm da fonte única', () => {
  // Havia 3 helpers idênticos de dd/MM (dois byte-a-byte) e 5 formas de rotular
  // mês. Uma das versões inline devolvia "undefined/undefined" para data vazia.
  forbid(PAGES, /function fmtTxnDate|function fmtDate\b/,
    'define o próprio formatador de data — use fmtDayMonth');
  forbid(PAGES, /MONTH_PT\[[^\]]+\]\s*\.slice\(0,\s*3\)/,
    'monta o rótulo curto de mês à mão — use monthLabel(ym, \'short\')');
  forbid(MODELS, /const MONTHS?_PT\s*=/,
    'tem a própria lista de meses — use Fmt.MONTH_PT');
});

test('lei: "hoje" tem uma definição só', () => {
  // A marca de lançamento pós-datado nasceu com duas cópias da mesma data de
  // hoje — uma em transacoes.js, outra dentro de txnRowHtml. Duas páginas
  // podiam discordar sobre o que já aconteceu, o que é a lei "um assunto, um
  // número" aplicada a uma fronteira que muda sozinha à meia-noite.
  forbid([...PAGES, ...MODELS, 'components.js'],
    /new Date\(\)[^;]*getFullYear\(\)[^;]*padStart\(2, ?'0'\)[^;]*getDate\(\)/s,
    'monta a data de hoje à mão — use todayISO()/isFutureDate() de format-shared');

  const shared = fs.readFileSync(path.join(__dirname, '..', 'lib', 'format-shared.js'), 'utf8');
  assert.match(shared, /function todayISO/, 'format-shared perdeu a fonte única de hoje');
  assert.match(shared, /function isFutureDate/, 'format-shared perdeu isFutureDate');
});

// ─── PERCENTUAL ────────────────────────────────────────────────────────────────

test('lei: percentual passa por pct()', () => {
  forbid(PAGES, /function pctPrecise/,
    'recriou pctPrecise — pct(num, den, decimals) cobre os dois arredondamentos');
  forbid(PAGES, /Math\.round\([^)]*\/\s*[A-Za-z_.[\]]+\s*\*\s*100\)/,
    'calcula percentual à mão — use pct()');
});

// ─── COMPONENTES DE MARKUP ─────────────────────────────────────────────────────

test('lei: markup compartilhado não é recopiado', () => {
  forbid(PAGES, /icon-transfer/,
    'monta o badge de transferência à mão — use txnCategoryBadge');
  forbid(PAGES, /class="rpt-leg"/,
    'monta legenda de gráfico à mão — use legendHtml');
  forbid(PAGES, /sched-label--(paid|pending)/,
    'monta o badge de agendamento à mão — use schedStatusBadge');
  forbid(PAGES, /class="txn-empty"/,
    'monta o empty state de extrato à mão — use emptyState()');

  const components = fs.readFileSync(path.join(WEB, 'components.js'), 'utf8');
  for (const fn of ['txnCategoryBadge', 'txnRowHtml', 'categoryIconHtml', 'schedStatusBadge',
                    'legendHtml', 'esc', 'chartCard', 'chartCardEmpty', 'chartSummary',
                    'emptyState', 'infoIcon']) {
    assert.match(components, new RegExp('function ' + fn + '\\b'),
      `web/components.js perdeu ${fn}`);
  }
});

test('lei: card de gráfico não é remontado à mão', () => {
  // O ciclo (.rpt-card > .rpt-hd + .chart-card + .rpt-legend) estava escrito 8×
  // em relatorios.js, com o título repetido também na lista de _setHistoricoState.
  forbid(PAGES, /class="card rpt-card"|class="rpt-hd"|class="rpt-title"/,
    'monta o card de gráfico à mão — use chartCard/chartCardEmpty');
  forbid(PAGES, /sr-only chart-summary/,
    'monta o resumo acessível à mão — use chartSummary (ou o `summary` do chartCard)');
  forbid(PAGES, /class="rpt-info"/,
    'monta o ícone de referência à mão — use infoIcon');
});

test('lei: expandir/recolher passa por initCollapsibles', () => {
  // Três implementações do mesmo trio (toggle de .open, aria-expanded, botão
  // "Expandir tudo"); só uma sincronizava o rótulo do botão.
  for (const file of ['contas.js', 'plano.js', 'forecast.js']) {
    const source = read(file);
    assert.match(source, /initCollapsibles\(/,
      `${file} não usa initCollapsibles`);
    assert.ok(!/classList\.toggle\('open'\)/.test(source),
      `${file} alterna .open à mão — use initCollapsibles/setCollapsibleOpen`);
    assert.ok(!/'Recolher tudo'/.test(source),
      `${file} controla o rótulo do "Expandir tudo" à mão`);
  }
});

// ─── CICLO DE VIDA ─────────────────────────────────────────────────────────────

test('lei: o ciclo de vida de página não é recopiado', () => {
  const withLifecycle = PAGES.filter(f => f !== 'sobre.js');
  for (const file of withLifecycle) {
    const source = read(file);
    assert.match(source, /createPageLoader\(/,
      `${file} não usa createPageLoader — o bloco de load/erro/offline voltou a ser copiado`);
    assert.ok(!/json\.status === 401/.test(source),
      `${file} voltou a checar json.status === 401 — código morto: cache.js já intercepta`);
    assert.ok(!/classList\.remove\('reveal'\)/.test(source),
      `${file} reimplementa o reveal do hero — use revealContent`);
  }
});

test('lei: navegação de mês entrega o mês resolvido, não a direção', () => {
  forbid(PAGES, /onChange:\s*function\s*\(\s*dir/,
    'voltou a resolver prev/next/today na página — mountMonthNav entrega o mês pronto');
  const pageJs = fs.readFileSync(path.join(WEB, 'lib', 'page.js'), 'utf8');
  assert.match(pageJs, /function mountMonthChrome/, 'lib/page.js perdeu mountMonthChrome');
});

// ─── FONTE ÚNICA, DE FATO ──────────────────────────────────────────────────────

test('lei: app.js reexporta a fonte única em vez de reimplementá-la', () => {
  const appJs = read('app.js');
  const shared = require('../lib/format-shared.js');
  for (const name of Object.keys(shared)) {
    if (['formatBRL', 'formatBRLCompact', 'accountCurrency', 'fmtMoneyReais'].includes(name)) continue;
    assert.ok(!new RegExp('function ' + name + '\\s*\\(').test(appJs),
      `app.js reimplementa ${name} — a fonte é lib/format-shared.js`);
  }
});

test('lei: os harnesses reexpõem TUDO que app.js reexpõe', () => {
  // A lista de globais dos harnesses (_shared-scripts.js, usada pelo de browser
  // e pelo de node:vm) é uma cópia à mão da lista de reexportação de app.js.
  // Quando as duas divergem, a página de teste levanta ReferenceError no
  // primeiro render e TODO locator do arquivo espera os 30s do Playwright —
  // 20 minutos de suíte para descobrir um nome faltando numa lista. Aconteceu
  // com `isFutureDate`, e o sintoma não apontava para a causa em lugar nenhum.
  const appJs = read('app.js');
  const reexported = [...appJs.matchAll(/^const (\w+)\s*=\s*Fmt\.(\w+);/gm)]
    .map(([, local, source]) => {
      assert.equal(local, source,
        `app.js renomeia ${source} para ${local} ao reexportar — o harness casa por nome`);
      return source;
    });
  assert.ok(reexported.length > 10, 'a varredura da lista de reexportação de app.js não achou nada');

  const exposed = new Set(FMT_GLOBALS);
  const missing = reexported.filter(name => !exposed.has(name));
  assert.deepEqual(missing, [],
    `tests/_shared-scripts.js não reexpõe ${missing.join(', ')} — as páginas usam esses nomes como global`);
});

test('lei: os harnesses de teste carregam o módulo real, não uma cópia', () => {
  // Os testes de browser reescreviam fmtBRL/fmtSigned/liveNetWorth à mão, e por
  // isso podiam passar verdes sobre uma implementação divergente da real.
  assert.ok(SHARED_SCRIPTS.includes('lib/format-shared.js'), 'os harnesses pararam de injetar a fonte única');
  assert.ok(SHARED_SCRIPTS.includes('web/components.js'), 'os harnesses pararam de injetar os componentes reais');
  for (const file of ['_web-harness.js', '_page-vm-harness.js', '_shared-scripts.js']) {
    const harness = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.ok(!/w\.fmtBRL\s*=\s*(cents|value)\s*=>/.test(harness),
      `${file} voltou a stubar fmtBRL — injete lib/format-shared.js`);
  }
});

test('`.tscroll` não convive com track flexível (`fr`)', () => {
  // `min-width:max-content` (de `.tscroll > *`) faz todo track `fr` resolver
  // para max-content: o dimensionamento é escrito e não vale. Foi assim que três
  // tabelas da Projeção empurraram a coluna de dinheiro para fora da tela — a
  // descrição da tabela de 60 dias resolvia 201px onde devia resolver 79px.
  //
  // A primeira versão desta regra proibia `--cols-sm` dentro de `.tscroll`. Era
  // um proxy: pegava os três casos porque todos usavam `minmax(0,1fr)`, mas
  // deixava passar um `1fr` no `--cols` (que Divergências tinha, e que quebrava
  // a coluna fixa no desktop) e proibia `--cols-sm` em px fixo, que é seguro e é
  // a única forma de dropar coluna dentro de um scroller. A regra correta é
  // sobre a UNIDADE, não sobre qual custom property a declara.
  //
  // Asserção sintática: pega a reincidência, não toda forma de errar. Quem prova
  // comportamento é tests/forecast-browser.test.js (overflow e largura a 390px).
  const JANELA = 700; // basta para o `.dtable` que segue o wrapper na mesma expressão
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    let i = src.indexOf('class="tscroll"');
    while (i !== -1) {
      const trecho = src.slice(i, i + JANELA);
      for (const decl of trecho.match(/--cols(?:-sm)?:[^;"']+/g) || []) {
        assert.ok(!/\d*\.?\d*fr\b/.test(decl),
          `${file}: track flexível dentro de .tscroll — ${decl.trim().slice(0, 80)}\n`
          + '  o min-width:max-content resolve `fr` para max-content e anula a largura. '
          + 'Dentro de .tscroll use px fixo; fora dele, `fr` à vontade.');
      }
      i = src.indexOf('class="tscroll"', i + 1);
    }
  }
});

// ─── Configuração: a linha é irmã da .kv-row ─────────────────────────────────

test('.cfg-row não diverge dos tokens da .kv-row', () => {
  const css = read('app.css');
  const bloco = re => (css.match(re) || [''])[0];
  const kv  = bloco(/\.kv-row \{[^}]*\}/);
  const cfg = bloco(/\.cfg-row \{[^}]*\}/);
  assert.ok(cfg, '.cfg-row sumiu');
  for (const token of ['var(--type-body)', 'var(--border)']) {
    assert.ok(kv.includes(token),  `.kv-row perdeu ${token}`);
    assert.ok(cfg.includes(token), `.cfg-row divergiu de .kv-row em ${token}`);
  }
});

test('o layout da configuração usa @container, nunca @media', () => {
  const css = read('app.css');
  const achados = [...css.matchAll(/@media[^{]*\{(?:[^{}]|\{[^{}]*\})*?\.cfg-row/g)];
  assert.deepEqual(achados.map(m => m[0].slice(0, 48)), [],
    'layout da configuração tem que usar @container — .cfg-form já declara container-type, '
    + 'e a sidebar colapsa de 220px para 52px');
});
