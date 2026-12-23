// @ts-check
'use strict';
require('./_setup');

/**
 * Guardião do cabeçalho de página (`.phead`) — substituto do hero + glassrow.
 *
 * Cada asserção corresponde a uma lei do redesign de 2026-08 e ao problema que
 * ela evita. Quando um teste daqui falhar, a correção é obedecer a lei, não
 * afrouxá-la.
 *
 * O hero saiu porque, com fixture sintético, ele consumia 62% da primeira
 * tela em média (563px de 844 no Dashboard) e ao menos 10 dos ~22 glass cards
 * reafirmavam um dado que já aparecia numa seção da mesma página.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { localizeTemplate } = require('../lib/localized-template');
const { createLocaleContext } = require('../lib/i18n');

const WEB = path.join(__dirname, '..', 'web');
const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
// Sem comentários: a prosa do CSS cita o hero de propósito (registrar POR QUE a
// regra existe é o padrão deste repo). O que não pode voltar é a *definição*.
const cssRules = css.replace(/\/\*[\s\S]*?\*\//g, '');
const appJs = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');

const PAGES = ['dashboard', 'contas', 'transacoes', 'plano', 'relatorios', 'forecast'];
const PAGES_COM_MES = new Set(['dashboard', 'contas', 'transacoes', 'plano', 'relatorios', 'holerite']);
const PAGES_COM_NAV = new Set(['dashboard', 'contas', 'transacoes', 'plano', 'relatorios']);
const PAGES_SEM_MES = new Set(['agendamentos', 'automacao', 'configuracao', 'insights', 'mais', 'mercado', 'sobre']);
const PAGES_COM_PERIODO = new Set(['forecast']);
const PAGES_JS = PAGES.map(n => [n, fs.readFileSync(path.join(WEB, `${n}.js`), 'utf8')]);

// ─── COMPONENTE ──────────────────────────────────────────────────────────────

test('helpers canônicos do cabeçalho definidos em app.js', () => {
  for (const fn of ['function renderHeadline(', 'function mountPageHead(']) {
    assert.ok(appJs.includes(fn), fn + ' ausente em app.js');
  }
});

test('app.js expõe as regras de dinheiro/mês da fonte única, sem reimplementá-las', () => {
  // fmtSigned/fmtBRL/monthLabel/liveNetWorth… vivem em lib/format-shared.js
  // (mesma função que o Node usa via lib/utils.js). app.js só as reexpõe ao
  // escopo global dos scripts de página.
  const shared = require('../lib/format-shared.js');
  for (const name of ['fmtBRL', 'fmtUSD', 'fmtSigned', 'monthLabel', 'fmtDayMonth',
                      'liveNetWorth', 'isUSDAccount', 'prevMonth', 'nextMonth', 'todayMonth']) {
    assert.equal(typeof shared[name], 'function', `${name} ausente em lib/format-shared.js`);
    assert.match(appJs, new RegExp(`const ${name}\\s*=\\s*Fmt\\.${name};`),
      `${name} não é reexportado de Fmt em app.js`);
    assert.ok(!appJs.includes(`function ${name}(`),
      `${name} foi reimplementado em app.js — a fonte única é lib/format-shared.js`);
  }
});

test('mountPageHead não reescreve o .phead-month — lá mora o month-nav', () => {
  // O nav é montado por mountMonthChrome e sobrevive aos re-renders; reescrever
  // o bloco inteiro mataria os listeners de navegação de mês.
  const body = appJs.slice(appJs.indexOf('function mountPageHead('));
  const corpo = body.slice(0, body.indexOf('\n}'));
  assert.ok(!/phead-month/.test(corpo),
    'mountPageHead tocando no .phead-month destrói o nav montado por mountMonthChrome');
  assert.ok(/phead-r/.test(corpo) && /phead-ctx/.test(corpo),
    'mountPageHead precisa preencher .phead-r e .phead-ctx');
});

test('o valor da manchete passa por esc() — unidade é campo próprio', () => {
  const body = appJs.slice(appJs.indexOf('function renderHeadline('));
  const corpo = body.slice(0, body.indexOf('\n}'));
  assert.match(corpo, /esc\(o\.value\)/, 'o.value interpolado sem esc()');
  assert.match(corpo, /o\.unit \? '<small>' \+ esc\(o\.unit\)/,
    'a unidade ("/dia") precisa de campo próprio, senão o value carregaria HTML');
});

// ─── O CABEÇALHO NÃO É CARD ──────────────────────────────────────────────────

test('o cabeçalho não é card — sem fundo, sem borda de caixa, sem gradiente', () => {
  const bloco = css.slice(css.indexOf('.phead {'), css.indexOf('.phead-top'));
  assert.ok(!/background/.test(bloco), '.phead com background volta a ser card');
  assert.ok(!/border-radius/.test(bloco), '.phead com border-radius volta a ser card');
  assert.ok(!/backdrop-filter/.test(bloco), '.phead com backdrop-filter volta a ser card');
  const ateSkel = css.slice(css.indexOf('.phead {'), css.indexOf('.skel-head'));
  assert.ok(!/linear-gradient/.test(ateSkel),
    'o gradiente que tingia o hero não pode voltar no cabeçalho — ele fazia saldo '
    + 'levemente negativo ler como emergência');
});

test('a manchete é sempre um degrau acima do mês', () => {
  const tamanho = (regra) => {
    const m = css.match(new RegExp('\\' + regra.replace('.', '.') + '\\s*\\{([^}]*)\\}'));
    const t = m && m[1].match(/font-size:\s*var\((--type-[\w-]+)\)/);
    return t ? t[1] : null;
  };
  assert.equal(tamanho('.phead-month'), '--type-control-lg');
  assert.equal(tamanho('.phead-val'), '--type-balance');

  const mobile = css.slice(css.indexOf('@media (max-width: 768px)', css.indexOf('.phead {')));
  const mMes = mobile.match(/\.phead-month\s*\{[^}]*font-size:\s*var\((--type-[\w-]+)\)/);
  const mVal = mobile.match(/\.phead-val\s*\{[^}]*font-size:\s*var\((--type-[\w-]+)\)/);
  assert.ok(mMes && mVal, 'mobile precisa redefinir os dois tamanhos, nunca só um');
  assert.equal(mMes[1], '--type-control-lg');
  assert.equal(mVal[1], '--type-balance');

  // A marca do topbar NÃO entra nesta regra, de propósito. Ela mantém o tamanho
  // canônico do .sb-logo-wm e empata com a manchete — aceitável, porque fundo
  // próprio da barra, alinhamento oposto e cor --nav-active já separam as duas.
  //
  // Duas tentativas de encolhê-la falharam por motivos opostos: --fs-lg deixou
  // a identidade do app menor que os glifos de 15px dos ícones da própria
  // barra, e --fs-xl seguiu pequena demais. A escala não tem degrau entre 16 e
  // 22, então não há meio-termo — e o elemento errado era o MÊS, inflado de
  // 14px para 22px ao ser fundido no cabeçalho. Se este teste te trouxe aqui
  // querendo encolher a marca: o problema é outro.
  assert.ok(!/\.tb-brand \.sb-logo-wm\s*\{[^}]*font-size/.test(css),
    'a marca do topbar não leva override de tamanho — ver comentário acima');
});test('.phead-val consome os tokens tipográficos, sem px literal', () => {
  const m = css.match(/\.phead-val\s*\{([^}]*)\}/);
  assert.ok(m, '.phead-val não encontrado');
  assert.match(m[1], /letter-spacing:\s*var\(--ls-value-sm\)/);
  assert.match(m[1], /font-variant-numeric:\s*tabular-nums/);
  assert.ok(!/font-size:\s*\d+px/.test(m[1]), 'font-size em px literal fora de :root');
});

test('valores do cabeçalho não truncam no mobile — quebram linha', () => {
  assert.match(css, /@media \(max-width: 768px\)[\s\S]*?\.phead-val\s*\{[^}]*overflow-wrap:\s*anywhere/,
    'no mobile o valor quebra linha; esconder número é proibido no projeto');
});

test('reveal do page-load migrou para o cabeçalho', () => {
  assert.ok(css.includes('.phead.reveal'), '.phead.reveal ausente');
  assert.ok(css.includes('@keyframes phead-reveal'), 'keyframes do reveal ausente');
});

// ─── DIVISOR NEUTRO ──────────────────────────────────────────────────────────
// O cabeçalho usa a mesma hairline sutil de Contas em todas as páginas. Sinal e
// estado pertencem ao conteúdo; o divisor só separa áreas.

test('o divisor inferior é sempre a hairline neutra', () => {
  assert.match(css, /\.phead\s*\{[^}]*border-bottom:\s*1px solid var\(--border2\)/,
    'todas as páginas usam hairline 1px --border2');
  assert.ok(!/\.phead--(?:pos|neg)\s*\{/.test(css),
    'estado não altera a cor ou a espessura do divisor');
  assert.ok(!/\.phead-val\.kc-[gr]/.test(css),
    '.phead-val nunca veste kc-g/kc-r');
});

test('nenhuma página pinta a manchete de verde/vermelho', () => {
  for (const [nome, src] of PAGES_JS) {
    const blocos = src.match(/mountPageHead\([\s\S]{0,900}?\}\);/g) || [];
    for (const bloco of blocos) {
      assert.ok(!/valueCls|['"]kc-[gr]['"]/.test(bloco),
        `${nome}.js: manchete colorida — o valor veste --text`);
    }
  }
});

test('Contas, Plano e Projeção-sem-runway não calculam juízo de cabeçalho', () => {
  for (const nome of ['contas', 'plano']) {
    const src = PAGES_JS.find(([n]) => n === nome)[1];
    assert.match(src, /judgment:\s*null/,
      `${nome}.js: patrimônio positivo (ou despesa) não é meta nem limite`);
    assert.ok(!/judgment:\s*['"](pos|neg)['"]/.test(src),
      `${nome}.js: juízo fixo onde não há o que julgar vira decoração`);
  }
});

test('Projeção calcula juízo só para runway definitivo', () => {
  const src = PAGES_JS.find(([n]) => n === 'forecast')[1];
  const field = src.match(/judgment:\s*([^,\n]+),/);
  assert.ok(field, 'forecast.js precisa declarar o julgamento do cabeçalho');
  const judgment = (R, budgetHorizonIncomplete) => vm.runInNewContext(
    `(${field[1]})`, { R, cen: { budgetHorizonIncomplete } });

  assert.equal(judgment({ estouro: '2026-08-20' }, false), 'neg',
    'crossing diário definitivo codifica risco');
  assert.equal(judgment({ estouro: { ym: 202608 } }, false), 'neg',
    'crossing mensal definitivo também codifica risco');
  assert.equal(judgment({ estouro: null }, false), 'pos',
    'runway completo sem crossing codifica preservação');
  assert.equal(judgment({ estouro: null }, true), null,
    'lacuna antes de um crossing deixa a borda neutra, não positiva');
  assert.equal(judgment(null, false), null,
    'sem runway não há juízo financeiro a codificar');
  assert.ok(!/judgment:[^,]*saldoFimAno/.test(src));
});

test('Dashboard, Transações e Relatórios calculam o juízo', () => {
  for (const nome of ['dashboard', 'transacoes', 'relatorios']) {
    const src = PAGES_JS.find(([n]) => n === nome)[1];
    // O Dashboard julga pelo número exibido (`cashJudgment`, testado no modelo).
    const re = nome === 'dashboard' ? /judgment:\s*DM\.cashJudgment\(/ : /judgment:[^,\n]*['"](pos|neg)['"]/;
    assert.match(src, re, `${nome}.js: resultado vs zero e poupança vs meta são juízos reais`);
  }
});

// ─── MANCHETE DE CAIXA ───────────────────────────────────────────────────────

test('cota diária só existe com folga positiva', () => {
  // Com `available` muito negativo a
  // manchete saía "POSSO GASTAR HOJE" com um valor diário negativo. Dividir um buraco
  // pelos dias restantes não descreve nada — ninguém gasta menos de zero por
  // dia. Sem folga a manchete vira o próprio buraco, sem divisão.
  const { folgaView } = require('../web/dashboard-model.js');
  const folga = (available, perDay) => ({
    mode: 'tracking', available, perDay, daysRemaining: 11, until: '2026-08-25', untilSalary: true,
    salaryOverdue: false, partial: false,
    components: { bankBalance: available + 100000, commitments: 100000, bills: 0, aportes: 0, essentials: 0,
      margin: null, creditLimit: 0, undatedCards: 0 },
  });
  const negativo = folgaView(folga(-3601370, null));
  assert.equal(negativo.unit, undefined, 'sem folga não há unidade "/dia"');
  assert.equal(negativo.label, 'falta até o salário', 'o rótulo precisa nomear o buraco');
  assert.match(negativo.value.replace(/ /g, ' '), /^R\$ 36\.013,70$/); // "Falta" já carrega o sentido: sem "−" (sem dupla negação)
  const positivo = folgaView(folga(1100000, 100000));
  assert.deepEqual([positivo.label, positivo.unit], ['posso gastar hoje', '/dia']);

  // Envelope: o ramo do pool negativo, em web/dashboard.js, segue a mesma lei.
  const src = PAGES_JS.find(([n]) => n === 'dashboard')[1];
  const body = src.slice(src.indexOf('function _cashHeadline('));
  const corpo = body.slice(0, body.indexOf('\n}'));
  const negRamo = corpo.slice(corpo.indexOf('< 0'), corpo.indexOf('const perDay'));
  assert.ok(!/unit/.test(negRamo), 'pool negativo não pode carregar unidade "/dia"');
  assert.match(negRamo, /head\.shortfall|descoberto até/, 'o rótulo precisa nomear o buraco');
});

// ─── O HERO NÃO SOBREVIVEU ───────────────────────────────────────────────────

test('nem hero nem glassrow sobreviveram em lugar nenhum', () => {
  // `.sobre-hero*` (página Sobre) é outro componente e não casa com estas
  // strings — a checagem é intencionalmente por hífen.
  for (const morto of ['hero-shell', 'hero-in', 'hero-eyebrow', 'hero-value', 'hero-sub',
                       'hero-decompose', 'glass-row', 'glass-card', 'glass-lbl',
                       'glass-val', 'glass-sub', 'glass-spark', '--fs-hero', 'skel-hero']) {
    assert.ok(!cssRules.includes(morto), 'app.css ainda define ' + morto);
  }
  for (const fn of ['function renderHeroIn(', 'function mountHero(',
                    'function glassCard(', 'function renderGlassRowEl(']) {
    assert.ok(!appJs.includes(fn), 'app.js ainda define ' + fn);
  }
  const partials = path.join(WEB, 'partials');
  for (const f of fs.readdirSync(partials)) {
    const html = fs.readFileSync(path.join(partials, f), 'utf8');
    assert.ok(!html.includes('hero-shell'), f + ' ainda tem hero-shell');
    assert.ok(!html.includes('glass-row'), f + ' ainda tem glass-row');
  }
});

test('todo partial de página traz o cabeçalho canônico completo', () => {
  const partials = path.join(WEB, 'partials');
  for (const page of PAGES) {
    const html = fs.readFileSync(path.join(partials, `${page}.html`), 'utf8');
    assert.match(html, /class="phead"/, `${page}.html sem <header class="phead">`);
    assert.match(html, /class="phead-top"/, `${page}.html sem .phead-top`);
    assert.match(html, /class="phead-r"/, `${page}.html sem .phead-r (mountPageHead escreve aqui)`);
    assert.match(html, /class="phead-ctx"/, `${page}.html sem .phead-ctx`);
    assert.match(html, /class="phead-month/, `${page}.html sem .phead-month`);
    assert.match(html, /skel-head/, `${page}.html ainda usa o skeleton antigo`);
  }
});

test('o bloco do topo tem altura fixa e alinha título, mês e manchete pela mesma linha', () => {
  const topo = css.match(/\.phead-top\s*\{([^}]*)\}/);
  assert.ok(topo, '.phead-top não encontrado');
  assert.match(topo[1], /min-height:\s*var\(--phead-top-h\)/,
    'a altura mínima do topo precisa vir do token único --phead-top-h');
  assert.match(topo[1], /align-items:\s*center/,
    'sem centralizar, a manchete mais alta (Plano) empurra o mês para baixo e cada página começa em outra altura');
  assert.match(css, /:root\s*\{[^}]*--phead-top-h:\s*3\.5rem/,
    '--phead-top-h precisa caber rótulo + manchete + ação');
});

test('a manchete ocupa a sobra e a ação "Ver cálculo" divide a linha do valor', () => {
  const r = css.match(/\.phead-r\s*\{([^}]*)\}/);
  assert.ok(r, '.phead-r não encontrado');
  assert.match(r[1], /display:\s*flex/,
    'o .phead-r precisa ser flex para colocar valor e ação na mesma linha');
  assert.match(r[1], /flex-wrap:\s*wrap/);
  assert.match(r[1], /flex:\s*1 1 0/,
    'sem crescer, o .phead-r encolhe ao conteúdo e não sobra largura para a ação');
  assert.match(css, /\.phead-r\s*>\s*\.phead-lbl\s*\{[^}]*flex:\s*0 0 100%/,
    'o rótulo ocupa a linha inteira; valor e ação ficam abaixo');
});

test('todo partial segue o mesmo cabeçalho, com mês só onde o assunto é um mês', () => {
  const partials = path.join(WEB, 'partials');
  for (const page of [...PAGES_COM_MES, ...PAGES_SEM_MES, ...PAGES_COM_PERIODO]) {
    const html = fs.readFileSync(path.join(partials, `${page}.html`), 'utf8');
    assert.match(html, /class="phead"/, `${page}.html sem .phead`);
    assert.match(html, /class="phead-top"/, `${page}.html sem .phead-top`);
    assert.match(html, /class="phead-r[" ]/, `${page}.html sem .phead-r`);
    assert.match(html, /class="phead-ctx"/, `${page}.html sem .phead-ctx`);
    if (PAGES_SEM_MES.has(page)) {
      assert.match(html, /<h1 class="phead-month/,
        `${page}.html sem <h1 class="phead-month">: o título estático é o h1 da página`);
      assert.ok(!/month-group/.test(html), `${page}.html não tem month-nav`);
    } else if (PAGES_COM_NAV.has(page)) {
      assert.match(html, /class="phead-month[^"]*month-group/,
        `${page}.html precisa do month-nav no slot esquerdo`);
    } else {
      assert.match(html, /class="phead-month/,
        `${page}.html sem o slot esquerdo do cabeçalho`);
    }
  }
});

test('o título do topbar não repete o h1 que já está no corpo', () => {
  assert.match(css, /\.db-main:has\(h1\.phead-month\)\s+\.db-page-title\s*\{[^}]*display:\s*none/,
    'no tablet recolhido o nome apareceria na barra e de novo no corpo');
});

test('o ponto verde do mês em andamento tem legenda no tooltip e no rótulo acessível', () => {
  const trecho = appJs.slice(appJs.indexOf('function _currentMonthDot('));
  const corpo = trecho.slice(0, trecho.indexOf('\n}'));
  assert.match(corpo, /monthPicker\.currentMonth/, 'o ponto verde precisa de legenda localizada');
  assert.match(corpo, /data-tooltip=/, 'sem data-tooltip o toque/hover não explica o ponto');
  assert.match(corpo, /aria-label=/, 'o ponto precisa de nome acessível');
});

test('páginas não montam o cabeçalho na mão — só app.js emite as classes', () => {
  const pages = fs.readdirSync(WEB).filter(f => f.endsWith('.js') && f !== 'app.js');
  for (const f of pages) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8');
    for (const cls of ['phead-lbl', 'phead-val', 'phead-top']) {
      assert.ok(!src.includes(cls), f + ' emite ' + cls + ' manualmente');
    }
  }
});

// ─── SEM MONTH-NAV (Insights, Mercado) ───────────────────────────────────────
// O assunto dessas duas páginas não é um mês, então não há month-nav. O título
// estático ocupa o mesmo slot/escala do mês (precedente: #fc-period da Projeção)
// e a manchete precisa continuar na borda direita, como nas demais páginas.

test('sem month-nav a manchete vai para a borda direita', () => {
  assert.match(css,
    /\.phead-top\s*>\s*\.phead-r:first-child\s*\{[^}]*flex:\s*1/,
    'sem .phead-month o .phead-r precisa ocupar a linha (flex:1), senão o '
    + 'text-align:right alinha a manchete na caixa encolhida colada à esquerda');
});

test('Insights e Mercado trazem o título estático no slot esquerdo', () => {
  const esperado = { insights: 'Insights', mercado: 'Mercado' };
  for (const [page, texto] of Object.entries(esperado)) {
    const html = localizeTemplate(
      fs.readFileSync(path.join(WEB, 'partials', `${page}.html`), 'utf8'),
      createLocaleContext('pt-BR'));
    assert.match(html, new RegExp(`class="phead-month"[^>]*>${texto}<`),
      `${page}.html sem título "${texto}" no slot esquerdo`);
    assert.ok(!/phead-nav|month-group/.test(html),
      `${page}.html não tem month-nav — o slot é título estático, não controle`);
  }
});

test('renderHeadline omite o eyebrow quando o rótulo é vazio', () => {
  const body = appJs.slice(appJs.indexOf('function renderHeadline('));
  const corpo = body.slice(0, body.indexOf('\n}'));
  assert.match(corpo, /o\.label \?/, 'rótulo vazio deve omitir o .phead-lbl');
});

test('Mercado não repete "Mercado" dentro do cabeçalho', () => {
  const src = fs.readFileSync(path.join(WEB, 'mercado.js'), 'utf8');
  assert.match(src, /label:\s*''/, 'o eyebrow do Mercado precisa ficar vazio — o '
    + 'título já ocupa o slot esquerdo');
  assert.match(src, /value:\s*''/, 'o Mercado não tem manchete — "Indicadores" à direita '
    + 'lia como um segundo título');
});

test('renderHeadline omite a manchete quando o valor é vazio', () => {
  const body = appJs.slice(appJs.indexOf('function renderHeadline('));
  const corpo = body.slice(0, body.indexOf('\n}'));
  assert.match(corpo, /if \(!o\.value\) return lbl;/);
});
