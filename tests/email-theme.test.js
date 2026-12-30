'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  MONTH_NAMES_CAP,
  fmt,
  fmtAcct,
  esc,
  balanceTotals,
  formatDateBR,
  getTheme,
  createRenderers,
  FS,
} = require('../email/theme.js');

function relativeLuminance(hex) {
  const channels = hex.slice(1).match(/../g).map(value => {
    const channel = Number.parseInt(value, 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * channels[0]) + (0.7152 * channels[1]) + (0.0722 * channels[2]);
}

function contrastRatio(foreground, background) {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

test('MONTH_NAMES_CAP: 12 months', () => {
  assert.equal(MONTH_NAMES_CAP.length, 12);
  assert.equal(MONTH_NAMES_CAP[0], 'Janeiro');
  assert.equal(MONTH_NAMES_CAP[11], 'Dezembro');
});

test('fmt: formats BRL cents', () => {
  const s = fmt(150000);
  assert.ok(s.includes('R$'));
  assert.ok(s.includes('1.500'));
});

// Regressão: sectionTitle() escapa o título inteiro (esc() não toca o NBSP).
// fmt() já usou a entidade '&nbsp;' como separador — embutido num título de
// sectionCard, o '&' virava "&amp;nbsp;" visível (regressão observada: "Pagamentos
// recorrentes — 8 (R$&nbsp;2.942,74/mês)"). fmt() precisa devolver um
// caractere NBSP literal (imune a esc()), não a entidade em texto.
test('fmt: separador é NBSP literal, não a entidade "&nbsp;" (sobrevive a esc() sem double-encode)', () => {
  const s = fmt(150000);
  assert.ok(!s.includes('&nbsp;'), 'sem a entidade em texto');
  assert.ok(s.includes(' '), 'separador é o caractere NBSP (U+00A0)');
  assert.equal(esc(s), s, 'esc() é no-op sobre o resultado de fmt()');
});

test('fmtAcct: uses USD for USD accounts', () => {
  const s = fmtAcct(150000, 'Cartão Dólar USD');
  assert.ok(s.startsWith('$'));
  assert.ok(!s.includes('R$'));
});

test('fmtAcct: uses BRL for non-USD accounts', () => {
  const s = fmtAcct(150000, 'Conta Corrente');
  assert.ok(s.includes('R$'));
});

test('esc: escapes HTML entities', () => {
  assert.equal(esc('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.equal(esc('A & B'), 'A &amp; B');
  assert.equal(esc(`Casa "nova" d'água`), 'Casa &quot;nova&quot; d&#39;água');
});

test('esc: handles null/undefined', () => {
  assert.equal(esc(null), '—');
  assert.equal(esc(''), '—');
});

test('formatDateBR: YYYY-MM-DD to DD/MM/YYYY', () => {
  assert.equal(formatDateBR('2026-06-06'), '06/06/2026');
});

test('getTheme: superfície única, dark-only', () => {
  const t = getTheme();
  assert.equal(t.body, '#161d2e');
});

// Tokens do email devem acompanhar o web (fonte de verdade: web/app.css :root).
// Se o redesign do web mudar um token, este teste aponta o drift.
test('getTheme dark: tokens de superfície/texto/entidade iguais ao web/app.css', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.css'), 'utf8');
  const cssVar = name => {
    const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(m, `--${name} não encontrado em web/app.css`);
    return m[1].toLowerCase();
  };
  const t = getTheme();
  // `body` NÃO acompanha --bg: a folha do e-mail perdeu a moldura, e um degrau
  // de 1,08:1 entre folha e fundo não é fronteira perceptível (UI precisa de
  // 3:1) — só risco de faixa fantasma. As duas superfícies foram unificadas em
  // --surface2, que é contra o que toda a paleta foi validada.
  assert.equal(t.body,         cssVar('surface2'));
  assert.equal(t.body, t.card, 'folha e fundo são a mesma superfície');
  assert.equal(t.card,         cssVar('surface2'));
  assert.equal(t.muted,        cssVar('surface3'));
  assert.equal(t.text.primary, cssVar('text'));
  assert.equal(t.text.muted,   cssVar('muted'));
  // O degrau mais apagado legível: o --text2 clareou para virar secundário
  // (T3), e o e-mail manteve o tom — o mesmo do --nav-txt.
  assert.equal(t.text.faint,   cssVar('nav-txt'));
  assert.equal(t.accent.blue,  cssVar('accent'));
  assert.equal(t.valPos,       cssVar('green-l'));
  assert.equal(t.valNeg,       cssVar('red-h'));
  assert.equal(t.warning.accent, cssVar('amber-l'));
  assert.equal(t.seg.fixos,    cssVar('seg-fixos'));
  assert.equal(t.seg.guilt,    cssVar('seg-guilt'));
  assert.equal(t.seg.inv,      cssVar('seg-inv'));
  assert.equal(t.seg.res,      cssVar('seg-res'));
  assert.equal(t.seg.free,     cssVar('seg-free'));
  assert.equal(t.chart.barPrev, cssVar('seg-free'));
});

// Exceção intencional à paridade web↔email: a web esconde a borda de 1px do
// card sob box-shadow (--card-sh); a maioria dos clients de email descarta
// box-shadow, deixando essa mesma borda como a única aresta — o que lê como
// dura. borderSoft do email usa um tom de contraste mais baixo que --border
// do web para compensar (mockup validado com o usuário antes do fix).
test('getTheme dark: borderSoft diverge de --border do web (compensa ausência de box-shadow no email)', () => {
  const t = getTheme();
  assert.equal(t.borderSoft, '#1b2334');
});

// Cards de atenção/erro (hero negativo, alerta de cheque especial) trocam a
// borda neutra por um tom tintado quando o card inteiro pede ação; ok/sucesso
// permanece neutro. accentLight/pill.bad.border (tokens "soft") se perdiam no
// fundo escuro quando testados no email real enviado — accentDark/accent têm
// saturação suficiente para ler como sinal a distância normal de leitura.
test('getTheme dark: attnBorder expõe tons saturados o bastante para ler no email real', () => {
  const t = getTheme();
  assert.equal(t.attnBorder.warn,   t.warning.accentDark);
  assert.equal(t.attnBorder.danger, t.danger.accent);
});

test('BIG4_COLORS (email/charts.js) espelha a paleta de entidade theme.seg', () => {
  const { BIG4_COLORS } = require('../email/charts.js');
  const t = getTheme();
  assert.equal(BIG4_COLORS.fixed,      t.seg.fixos);
  assert.equal(BIG4_COLORS.investment, t.seg.inv);
  assert.equal(BIG4_COLORS.savings,    t.seg.res);
  assert.equal(BIG4_COLORS.guiltFree,  t.seg.guilt);
  assert.equal(BIG4_COLORS.other,      t.seg.other);
  assert.equal(BIG4_COLORS.rest,       t.seg.free);
});

// Escala de seis degraus da prova de 15/09/2026 (PLAN.md, T1). A anterior tinha
// xs = sm = 12, base 13, md 15, lg 16 e 4xl = 5xl = 32: degraus que diferiam 1 px
// ou nada, e título de seção a 1 px do corpo.
test('typography: seis degraus distintos, cada um ≥ 1,14× o anterior, piso de 12px', () => {
  assert.deepEqual(FS, { caption: 12, small: 14, body: 16, title: 20, figure: 24, display: 36 });
  const steps = Object.values(FS);
  for (let i = 1; i < steps.length; i++) {
    assert.ok(steps[i] / steps[i - 1] >= 1.14, `${steps[i]}px precisa se distinguir de ${steps[i - 1]}px`);
  }
});

test('getTheme: normal text tokens meet WCAG AA on every surface where they are used', () => {
  const uses = {
    primary: ['card', 'muted', 'body'],
    secondary: ['card', 'muted'],
    tertiary: ['card', 'body'],
    muted: ['card', 'muted', 'body'],
    faint: ['card', 'muted'],
    total: ['muted'],
    onMuted: ['muted'],
  };

  {
    const theme = getTheme();
    for (const [token, surfaces] of Object.entries(uses)) {
      for (const surface of surfaces) {
        const ratio = contrastRatio(theme.text[token], theme[surface]);
        assert.ok(
          ratio >= 4.5,
          `text.${token} on ${surface} has ${ratio.toFixed(2)}:1 contrast`,
        );
      }
    }
  }
});

test('createRenderers: returns all expected renderers', () => {
  const t = getTheme();
  const r = createRenderers(t);
  assert.ok(typeof r.card === 'function');
  assert.ok(typeof r.dashLink === 'function');
  assert.ok(typeof r.sectionCard === 'function');
  assert.ok(typeof r.renderCompactHeader === 'function');
  assert.ok(typeof r.renderHero === 'function');
  assert.ok(typeof r.renderWhatMatters === 'function');
  assert.ok(typeof r.renderBalancesSummary === 'function');
  assert.ok(typeof r.renderFavoriteBalances === 'function');
  assert.ok(typeof r.categoryBars === 'function');
  assert.ok(typeof r.renderFooter === 'function');
  assert.ok(typeof r.renderKpiRow === 'function');
  assert.ok(typeof r.renderEmailWrapper === 'function');
});

test('bankIcon: MP e Mercado Pago casam com o logo Mercado Pago', () => {
  const r = createRenderers(getTheme());
  for (const name of ['MP', 'MP Corrente', 'Mercado Pago Extra']) {
    const html = r.bankIcon(name);
    assert.ok(html.includes('data:image/png;base64,'), `${name}: deve embutir PNG`);
    assert.ok(html.includes('alt="Mercado Pago"'), `${name}: alt Mercado Pago`);
  }
});

test('bankIcon: bancos conhecidos rendem <img> sem borda; desconhecido cai no badge', () => {
  const r = createRenderers(getTheme());
  for (const [name, label] of [['Santander Conta', 'Santander'], ['CEF Poupança', 'Caixa'], ['BB Digital', 'Banco do Brasil'], ['BofA Checking', 'Bank of America'], ['Nubank Roxinho', 'Nubank']]) {
    const html = r.bankIcon(name);
    assert.ok(html.includes(`alt="${label}"`), `${name} → ${label}`);
    assert.ok(!html.includes('border:1px'), `${name}: PNG transparente não leva moldura`);
  }
  assert.ok(r.bankIcon('Banco Desconhecido').includes('>?<'), 'fallback badge "?"');
});

test('renderOverdraftAlert: mostra o logo do banco da conta', () => {
  const r = createRenderers(getTheme());
  const html = r.renderOverdraftAlert([
    { name: 'CEF Poupança', tier: 'critico', pct: 0.95, balance: -1699200, limit: 1000000 },
  ]);
  assert.ok(html.includes('alt="Caixa"'), 'ícone Caixa presente');
  assert.ok(html.includes('CEF Poupança'), 'nome da conta presente');
  assert.ok(html.includes('95% do limite'), 'barra de limite preservada');
});

test('renderFavoriteBalances: logo, nome e saldo assinado por conta', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderFavoriteBalances([
    { id: 'a', name: 'Nubank Roxinho', balance: 250000 },
    { id: 'b', name: 'CEF Poupança', balance: -85000 },
  ]);
  assert.ok(html.includes('alt="Nubank"'), 'logo Nubank');
  assert.ok(html.includes('alt="Caixa"'), 'logo Caixa para CEF');
  assert.ok(html.includes(fmtAcct(250000, 'Nubank Roxinho')), 'saldo positivo sem sinal');
  assert.ok(html.includes(`−${fmtAcct(85000, 'CEF Poupança')}`), 'saldo negativo com −');
  assert.ok(html.includes(t.valNeg), 'negativo veste --val-neg');
});

test('renderFavoriteBalances: banco desconhecido usa badge; lista vazia rende nada', () => {
  const r = createRenderers(getTheme());
  assert.equal(r.renderFavoriteBalances([]), '');
  assert.equal(r.renderFavoriteBalances(undefined), '');
  const html = r.renderFavoriteBalances([{ id: 'x', name: 'Corretora XP', balance: 10000 }]);
  assert.ok(html.includes('>?<'), 'fallback badge "?"');
  assert.ok(html.includes('Corretora XP'));
});

test('renderFavoriteBalances: cartão favorito exibe a bandeira, não o badge "?"', () => {
  const r = createRenderers(getTheme());
  // Caso de produção: "Cartão Visa A" não casa nenhum banco, mas é Visa.
  const html = r.renderFavoriteBalances([{ id: 'c', name: 'Cartão Visa A', balance: -1543281, isCreditCard: true }]);
  assert.ok(html.includes('alt="Visa"'), 'logo da bandeira Visa');
  assert.ok(!html.includes('>?<'), 'sem badge de fallback');
  // Sem a marca de cartão, o mesmo nome degrada ao badge (comportamento antigo).
  const semMarca = r.renderFavoriteBalances([{ id: 'c', name: 'Cartão Visa A', balance: -1543281 }]);
  assert.ok(semMarca.includes('>?<'), 'sem isCreditCard cai no badge "?"');
});

test('assets: PNGs de banco/bandeira têm canal alpha (fundo transparente)', () => {
  const fs = require('fs');
  const path = require('path');
  for (const sub of ['banks', 'cards']) {
    const dir = path.join(__dirname, '..', 'assets', sub);
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.png'));
    assert.ok(files.length > 0, `${sub}: deve haver PNGs`);
    for (const f of files) {
      // byte 25 do PNG = color type; 6 = truecolor com alpha (RGBA)
      const colorType = fs.readFileSync(path.join(dir, f))[25];
      assert.equal(colorType, 6, `${sub}/${f} deve ser RGBA`);
    }
  }
});

test('renderCompactHeader: contains wordmark with Actual+, blue plus sign and kicker; no emoji', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderCompactHeader({ kicker: 'RELATÓRIO DIÁRIO · 4 JUN' });
  assert.ok(html.includes('Actual'), 'should contain "Actual"');
  assert.ok(html.includes(t.headerAccent), '"+" do wordmark na cor --accent do tema');
  assert.ok(html.includes('RELATÓRIO DIÁRIO'), 'kicker presente');
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html), 'sem emoji no header compacto');
});

test('renderCompactHeader: visible report name is the single h1 and period remains supporting text', () => {
  const r = createRenderers(getTheme());
  const html = r.renderCompactHeader({
    reportName: 'Resumo semanal',
    period: '20–26/07',
  });
  assert.equal((html.match(/<h1\b/g) || []).length, 1, 'exactly one h1');
  assert.match(html, /<h1\b[^>]*>Resumo semanal<\/h1>/);
  assert.ok(html.includes('20–26/07'), 'period is visible');
});

test('sectionTitle: renders an escaped h2', () => {
  const r = createRenderers(getTheme());
  const html = r.sectionTitle('<Resumo> & alertas');
  assert.match(html, /<h2\b/, 'o título continua sendo um heading de verdade');
  assert.ok(html.includes('&lt;Resumo&gt; &amp; alertas'));
});

// O traço é a marca que abre a seção. Precisa ser <div> com `background`: a
// técnica clássica de e-mail (<td bgcolor>) derruba a guarda "nenhuma seção
// pinta fundo próprio" lá embaixo.
test('sectionTitle: traço de 32×3px abre a seção, em <div>, nunca bgcolor', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.sectionTitle('Saldos');
  assert.match(html, /<div style="width:32px;height:3px;background:#[0-9a-f]{6}/i, 'traço presente');
  assert.ok(!/bgcolor=/i.test(html), 'o traço não usa bgcolor');
  assert.ok(html.indexOf('width:32px') < html.indexOf('<h2'), 'o traço vem antes do título');
});

test('sectionTitle: role marca a protagonista; o resto fica neutro', () => {
  const t = getTheme();
  const r = createRenderers(t);
  assert.ok(r.sectionTitle('Prioridades', { role: 'act' }).includes(t.accent.blue), 'protagonista em --accent');
  assert.ok(r.sectionTitle('Saldos').includes(t.text.muted), 'neutro em --muted');
  assert.ok(!r.sectionTitle('Saldos').includes(t.accent.blue), 'seção neutra não usa o azul');
});

test('sectionTitle: escopo é opcional, escapado e tabular', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const semEscopo = r.sectionTitle('Saldos');
  assert.ok(!semEscopo.includes('tabular-nums'), 'sem escopo não emite a célula');
  const comEscopo = r.sectionTitle('Prioridades', { scope: '3 de 5 & cia' });
  assert.ok(comEscopo.includes('3 de 5 &amp; cia'), 'escopo escapado');
  assert.ok(comEscopo.includes('tabular-nums'), 'escopo em figura tabular');
  assert.ok(comEscopo.includes(t.text.muted), 'escopo é apoio, não manchete');
});

// Espaçamento por padding de <td>: margin em <table> o Outlook ignora, e o
// cabeçalho ficaria colado no conteúdo justamente no cliente mais rígido.
test('sectionTitle: espaçamento sai de padding, não de margin em <table>', () => {
  const r = createRenderers(getTheme());
  const html = r.sectionTitle('Saldos', { scope: 'hoje' });
  assert.ok(!/<table[^>]*style="[^"]*margin:/.test(html), 'nenhuma <table> com margin');
  assert.match(html, /<h2 style="margin:0;/, 'o h2 zera a própria margin');
});

// ─── Componentes espelhados do web (PR 2 — fundação de tema) ─────────────────

test('signedAmount: saída em valOut com −, entrada em valPos com +', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const neg = r.signedAmount(-150000);
  assert.ok(neg.includes(t.valOut) && neg.includes('−'), 'negativo');
  const pos = r.signedAmount(150000);
  assert.ok(pos.includes(t.valPos) && pos.includes('+'), 'positivo');
});

test('sectionCard: título é escapado internamente (caller não precisa chamar esc())', () => {
  const r = createRenderers(getTheme());
  const html = r.sectionCard({ title: '<b>Xfers</b> & Cia', content: '' });
  assert.ok(html.includes('&lt;b&gt;Xfers&lt;/b&gt; &amp; Cia'), 'título escapado');
  assert.ok(!html.includes('<b>Xfers</b>'), 'sem HTML não escapado do título injetado');
});

// Badge da prova de 15/09/2026 (PLAN.md, B1): o pill antigo tinha fundo contra a
// folha de 1,07:1 (bad) a 1,19:1 (mute) e borda de 1 px quase invisível — só a
// cor do texto de 12 px em caixa-alta distinguia vermelho de cinza. Agora: glifo
// + palavra, caixa normal, sem borda, fundo a 22% pré-composto.
test('pill: glifo + palavra, sem borda nem caixa-alta, cinco variantes com contraste', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const glyphs = { ok: '✓', warn: '!', bad: '✕', mute: '–', info: '' };
  for (const [variant, glyph] of Object.entries(glyphs)) {
    const html = r.pill('Em dia', variant);
    assert.ok(html.includes(`background:${t.pill[variant].bg}`) && html.includes(`color:${t.pill[variant].text}`), variant);
    assert.doesNotMatch(html, /border:|text-transform/, `${variant} sem borda e sem caixa-alta`);
    if (glyph) assert.match(html, new RegExp(`aria-hidden="true">${glyph}</span> Em dia</span>$`), `${variant} com glifo`);
    else assert.match(html, />Em dia<\/span>$/, 'info sem glifo');
    assert.ok(contrastRatio(t.pill[variant].text, t.pill[variant].bg) >= 4.5, `${variant}: texto sobre o fundo ≥ 4,5:1`);
    assert.ok(contrastRatio(t.pill[variant].bg, t.card) >= 1.4, `${variant}: fundo se destaca da folha (≥ 1,4:1)`);
  }
  assert.match(r.pill('Pago', 'mute', { glyph: '✓' }), /aria-hidden="true">✓<\/span> Pago/, 'glifo sobrescrito');
  assert.ok(r.pill('X', 'inexistente').includes(t.pill.mute.bg), 'fallback mute');
  assert.ok(r.pill('<b>').includes('&lt;b&gt;'), 'texto escapado');
});

test('emptyState: mensagem escapada, cor muted', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.emptyState('Sem dados neste período.');
  assert.ok(html.includes('Sem dados neste período.'));
  assert.ok(html.includes(t.text.muted));
});

test('renderKvRow: variantes inc/exp colorem o valor; net é extrabold', () => {
  const t = getTheme();
  const r = createRenderers(t);
  assert.ok(r.renderKvRow({ label: 'Receitas', value: 'R$ 1', variant: 'inc' }).includes(t.valPos));
  assert.ok(r.renderKvRow({ label: 'Despesas', value: 'R$ 1', variant: 'exp' }).includes(t.valNeg));
  assert.ok(r.renderKvRow({ label: 'Líquido', value: 'R$ 1', variant: 'net' }).includes('font-weight:800'));
});

test('renderDataTable: header/células da mesma lista de colunas; escapa strings; {html} passa direto', () => {
  const r = createRenderers(getTheme());
  const html = r.renderDataTable({
    columns: [{ label: 'Categoria' }, { label: 'Valor', align: 'right', width: 90 }],
    rows: [['<Casa>', { html: '<b>R$ 1</b>' }]],
  });
  assert.ok(html.includes('Categoria') && html.includes('Valor'), 'headers presentes');
  assert.ok(html.includes('&lt;Casa&gt;'), 'string escapada');
  assert.ok(html.includes('<b>R$ 1</b>'), '{html} sem escapar');
  assert.ok(html.includes('width:90px'), 'largura fixa da coluna numérica');
  assert.equal((html.match(/<th scope="col"/g) || []).length, 2, 'all headers identify their column');
});

test('renderDataTable: mobile columns reuse the same row data and expose one table per breakpoint', () => {
  const r = createRenderers(getTheme());
  const html = r.renderDataTable({
    columns: [
      { label: 'Categoria' },
      { label: 'Status' },
      { label: 'Valor', align: 'right', width: 90 },
    ],
    rows: [
      ['Moradia', 'Dentro da meta', 'R$ 1.500'],
      ['Mercado', 'Atenção', 'R$ 900'],
    ],
    mobileColumns: [0, 2],
  });
  assert.equal((html.match(/class="email-desktop-only"/g) || []).length, 1);
  assert.equal((html.match(/class="email-mobile-only"/g) || []).length, 1);
  assert.equal((html.match(/Moradia/g) || []).length, 2, 'desktop and mobile derive from the same first row');
  assert.equal((html.match(/Mercado/g) || []).length, 2, 'desktop and mobile derive from the same second row');
  assert.equal((html.match(/<th scope="col"/g) || []).length, 5, 'desktop and mobile headers carry scope');
});

test('renderDataTable: sem linhas → empty state canônico', () => {
  const r = createRenderers(getTheme());
  assert.ok(r.renderDataTable({ columns: [{ label: 'X' }], rows: [] }).includes('Sem dados neste período.'));
});

test('renderMeter: clampa pct em [0,100]; marcador opcional', () => {
  const t = getTheme();
  const r = createRenderers(t);
  assert.ok(r.renderMeter({ pct: 150, color: t.seg.fixos }).includes('width:100%'));
  assert.ok(r.renderMeter({ pct: -5, color: t.seg.fixos }).includes('width:0%'));
  assert.ok(r.renderMeter({ pct: 50, color: t.seg.fixos, markPct: 80 }).includes('left:80%'));
  assert.ok(!r.renderMeter({ pct: 50, color: t.seg.fixos }).includes('left:'), 'sem markPct, sem marcador');
});

test('renderLegend: 1 série = sem legenda; swatch tracejado quando dashed', () => {
  const t = getTheme();
  const r = createRenderers(t);
  assert.equal(r.renderLegend([{ label: 'Só uma', color: '#fff' }]), '');
  const html = r.renderLegend([
    { label: 'Realizado', color: t.accent.blue },
    { label: 'Meta', color: t.text.faint, dashed: true },
  ]);
  assert.ok(html.includes('Realizado') && html.includes('Meta'));
  assert.ok(html.includes('dashed'), 'swatch espelha série tracejada');
});

// ─── Chrome: folha única, a caixa é sinal ────────────────────────────────────

test('card: sem attn devolve conteúdo cru — seção não tem moldura', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const plain = r.card('<p>oi</p>');
  assert.equal(plain, '<p>oi</p>', 'nada de <table>, bgcolor, borda ou radius em volta');
});

test('card: com attn vira a única caixa do e-mail, trilho e borda no mesmo token', () => {
  const t = getTheme();
  const r = createRenderers(t);

  const warn = r.card('<p>oi</p>', { attn: 'warn' });
  assert.ok(warn.startsWith('<table'), 'retorna uma <table>');
  assert.ok(warn.includes(`bgcolor="${t.warning.bg}"`), 'preenchimento sólido (fallback Outlook)');
  assert.ok(warn.includes(`border:1px solid ${t.attnBorder.warn}`), 'borda no tom do estado');
  assert.ok(warn.includes(`border-left:3px solid ${t.attnBorder.warn}`), 'trilho no MESMO tom da borda');

  const danger = r.card('<p>oi</p>', { attn: 'danger' });
  assert.ok(danger.includes(`bgcolor="${t.danger.bg}"`), 'danger troca o preenchimento');
  assert.ok(danger.includes(`border:1px solid ${t.attnBorder.danger}`), 'danger troca a borda');
  assert.ok(danger.includes(`border-left:3px solid ${t.attnBorder.danger}`), 'trilho acompanha — nunca divergem');
});

test('renderHero: sem chrome nenhum, valor em tabular-nums', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const hero = r.renderHero({ eyebrow: 'Saldo', value: 'R$ 1.000' });
  assert.ok(hero.includes('tabular-nums'), 'valor com tabular-nums');
  assert.ok(hero.includes('Saldo'), 'eyebrow presente');
  assert.ok(hero.includes('R$ 1.000'), 'valor presente');
  // Sem trilho, o hero nunca indenta — o maior elemento da página mantém o
  // mesmo eixo independentemente do dado do dia.
  assert.ok(!hero.includes('border-left'), 'sem trilho');
  assert.ok(!hero.includes('border-top'), 'sem rail de topo');
  assert.ok(!hero.includes('bgcolor'), 'sem caixa');
  assert.ok(!hero.includes('linear-gradient'), 'sem tint');
  assert.ok(!hero.includes('padding-left'), 'sem indentação');

  const withContext = r.renderHero({ eyebrow: 'X', value: 'Y', contextHtml: '+12% vs ontem' });
  assert.ok(withContext.includes('+12% vs ontem'), 'contextHtml renderizado');
});

// attn pinta o TRAÇO, não o título. Em 16px, um título vermelho seria o segundo
// elemento mais alto do e-mail e rivalizaria com o callout de ação — o único
// "faça algo" do documento. Marca veste estado, texto veste --text.
test('sectionCard: attn colore o traço, não o título nem a caixa', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const tickColor = html => (html.match(/height:3px;background:(#[0-9a-f]{6})/i) || [])[1];

  const plain = r.sectionCard({ title: 'Saldos', content: '<p>x</p>' });
  assert.equal(tickColor(plain), t.text.muted, 'traço neutro por padrão');
  assert.ok(plain.includes(`color:${t.text.primary}`), 'título sempre em --text');

  const warn = r.sectionCard({ title: 'Atrasados', content: '<p>x</p>', attn: 'warn' });
  assert.equal(tickColor(warn), t.attnBorder.warn, 'traço veste o tom do estado');
  assert.ok(warn.includes(`color:${t.text.primary}`), 'título não vira sinal');
  assert.ok(!warn.includes(`color:${t.attnBorder.warn}`), 'nenhum texto pintado de âmbar');
  assert.ok(!warn.includes('bgcolor'), 'seção em atenção continua sem caixa');

  const danger = r.sectionCard({ title: 'Atrasados', content: '<p>x</p>', attn: 'danger' });
  assert.equal(tickColor(danger), t.attnBorder.danger, 'danger escala a cor do traço');
  assert.ok(!danger.includes('bgcolor'), 'nem em danger vira caixa');

  // Status sobrepõe identidade: protagonista em atenção mostra o estado, não o azul.
  const act = r.sectionCard({ title: 'Atrasados', content: '<p>x</p>', role: 'act', attn: 'danger' });
  assert.equal(tickColor(act), t.attnBorder.danger, 'estado ganha de protagonismo');
});

test('renderWhatMatters: alias usa o novo título, mantém vazio e severidade sem emoji', () => {
  const t = getTheme();
  const r = createRenderers(t);
  assert.equal(r.renderWhatMatters([]), '');
  assert.equal(r.renderWhatMatters(undefined), '');
  const html = r.renderWhatMatters([
    { severity: 'bad', html: 'Investimentos: resgate líquido de R$ 100.' },
    { severity: 'warn', html: 'Razão fixos/receita em 62%.' },
    { severity: 'ok', html: 'Reserva completa.' },
  ]);
  assert.ok(html.includes('Prioridades'), 'novo título padrão da seção');
  assert.ok(html.includes(t.bullet.bad) && html.includes(t.bullet.warn) && html.includes(t.bullet.ok), 'cor por severidade');
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html), 'sem emoji — severidade substitui o glifo');
});

// Sem teto: prioridade gerada é prioridade mostrada. As duas redações
// anteriores ("+2 outras prioridades" e o escopo "3 de 5") diziam que faltava
// algo sem dizer o quê, e não havia tela onde ver o que faltou — os bullets são
// calculados no builder do e-mail e descartados.
test('renderPriorityList: lista todas as prioridades, sem teto nem resumo', () => {
  const r = createRenderers(getTheme());
  assert.equal(typeof r.renderPriorityList, 'function');
  const html = r.renderPriorityList([
    { severity: 'bad', html: 'Prioridade A' },
    { severity: 'warn', html: 'Prioridade B' },
    { severity: 'ok', html: 'Prioridade C' },
    { severity: 'warn', html: 'Prioridade D' },
    { severity: 'bad', html: 'Prioridade E' },
  ]);
  assert.ok(html.includes('Prioridades'));
  for (const p of ['A', 'B', 'C', 'D', 'E'])
    assert.ok(html.includes(`Prioridade ${p}`), `Prioridade ${p} listada`);
  assert.ok(!html.includes('outras prioridades'), 'sem linha de overflow');
  assert.ok(!/\bde 5\b/.test(html), 'sem escopo de corte — não há corte');
  assert.equal(r.renderWhatMatters, r.renderPriorityList, 'legacy alias stays available during migration');
});

test('renderPriorityList: é sempre a seção protagonista', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderPriorityList([
    { severity: 'bad', html: 'Prioridade A' },
    { severity: 'warn', html: 'Prioridade B' },
  ]);
  assert.ok(html.includes(t.accent.blue), 'traço em --accent: é a seção protagonista');
});

test('dashLink: requires both public URL and an explicit destination label', () => {
  const t = getTheme();
  const rSemUrl = createRenderers(t);
  assert.equal(rSemUrl.dashLink('/contas'), '', 'sem publicUrl configurado, degrada para vazio');

  const rComUrl = createRenderers(t, { publicUrl: 'https://app.example.com' });
  assert.equal(rComUrl.dashLink('/contas'), '', 'generic dashboard detail is never the default CTA');
  assert.equal(rComUrl.dashLink('', 'Ver contas'), '', 'missing path cannot produce a link');
  const html = rComUrl.dashLink('/contas', 'Ver contas');
  assert.ok(html.includes('href="https://app.example.com/contas"'), 'href monta publicUrl + path');
  assert.ok(html.includes('Ver contas'), 'label customizado');
});

test('renderFooter: operational footer omits the quote; Big 4 can opt in', () => {
  const r = createRenderers(getTheme());
  const generatedAt = new Date('2026-07-27T12:00:00-03:00');
  const operational = r.renderFooter({ extraNote: 'Dados conciliados.', generatedAt });
  assert.ok(operational.includes('Dados conciliados.'));
  assert.doesNotMatch(operational, /—\s+(Morgan Housel|Ramit Sethi)</);

  const big4 = r.renderFooter({ includeQuote: true, generatedAt });
  assert.match(big4, /—\s+(Morgan Housel|Ramit Sethi)</);
  assert.ok(big4.includes('27/07/2026'));
});

test('renderFooter: previous string argument remains supported during migration', () => {
  const r = createRenderers(getTheme());
  const html = r.renderFooter('Nota legada');
  assert.ok(html.includes('Nota legada'));
  assert.ok(!html.includes('Ramit Sethi'));
});

test('renderBalancesSummary: kv-rows de Contas/Cartões dentro de um card', () => {
  const r = createRenderers(getTheme());
  const html = r.renderBalancesSummary({ onBudgetTotal: 150000, cardsTotal: 50000 });
  assert.ok(html.startsWith('<table'), 'é um card standalone');
  assert.ok(html.includes('Contas') && html.includes('Cartões'), 'linhas de Contas e Cartões');
  assert.ok(!html.includes('−'), 'valores positivos não ganham sinal');
});

test('renderBalancesSummary: renderiza título quando fornecido', () => {
  const r = createRenderers(getTheme());
  const semTitulo = r.renderBalancesSummary({ onBudgetTotal: 150000, cardsTotal: 50000 });
  const comTitulo = r.renderBalancesSummary({ title: 'Saldos', onBudgetTotal: 150000, cardsTotal: 50000 });
  assert.ok(!semTitulo.includes('Saldos'), 'sem title, sem cabeçalho');
  assert.ok(comTitulo.includes('Saldos'), 'com title, renderiza o cabeçalho');
});

test('renderBalancesSummary: saldo negativo preserva o sinal e veste valNeg', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderBalancesSummary({ onBudgetTotal: -85000, cardsTotal: -234000 });
  assert.ok(html.includes('−' + fmt(85000)), 'Contas negativas com −');
  assert.ok(html.includes('−' + fmt(234000)), 'fatura de cartão com − (nunca Math.abs sem sinal)');
  assert.ok(html.includes(t.valNeg), 'negativo veste --val-neg');
});

test('categoryBars: uma barra .meter por item; vazio retorna string vazia', () => {
  const t = getTheme();
  const r = createRenderers(t);
  assert.equal(r.categoryBars([]), '');
  const html = r.categoryBars([
    { label: 'Mercado', valueHtml: 'R$ 500', pct: 60, color: t.seg.fixos },
  ]);
  assert.ok(html.includes('Mercado') && html.includes('R$ 500'));
  assert.ok(html.includes(t.seg.fixos), 'barra na cor da entidade');
});

test('renderOverdraftAlert: sem emoji no label; trilho e borda âmbar em tier atenção', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderOverdraftAlert([
    { name: 'Conta Corrente A', tier: 'atencao', pct: 0.5, balance: -850000, limit: 1000000 },
  ]);
  assert.ok(html.includes('Cheque especial'), 'label sem o glifo ⚠️');
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html), 'sem emoji');
  assert.ok(html.includes(`border-left:3px solid ${t.attnBorder.warn}`), 'trilho âmbar em atenção');
  assert.ok(html.includes(`border:1px solid ${t.attnBorder.warn}`), 'borda também âmbar — mesma severidade');
});

// Regressão observada: o trilho usava um token âmbar fixo enquanto a borda já escalava
// pra danger com alguma conta em tier crítico — mesmo card saía com trilho
// âmbar + borda vermelha. Hoje _card deriva os dois do mesmo token, então a
// divergência é impossível por construção; o teste guarda a propriedade.
test('renderOverdraftAlert: tier crítico escala trilho E borda pra danger, sem mistura de cores', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderOverdraftAlert([
    { name: 'Conta Corrente A', tier: 'critico', pct: 0.95, balance: -1699200, limit: 1000000 },
  ]);
  assert.ok(html.includes(`border-left:3px solid ${t.attnBorder.danger}`), 'trilho vermelho em crítico');
  assert.ok(html.includes(`border:1px solid ${t.attnBorder.danger}`), 'borda vermelha em crítico');
  assert.ok(!html.includes(t.attnBorder.warn), 'nenhum resquício âmbar quando há conta crítica');
});

// O alerta é a ÚNICA caixa que sobra no e-mail. Se um dia outra seção voltar a
// se encaixotar, a raridade que dá sentido ao sinal se perde — e este teste cai.
test('e-mail inteiro tem no máximo uma caixa: o callout de ação', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderEmailWrapper({
    title: 'Teste',
    blocks: [
      r.renderHero({ eyebrow: 'A pagar hoje', value: 'R$ 100' }),
      r.sectionCard({ title: 'Atrasados', content: '<p>x</p>', attn: 'danger' }),
      r.renderOverdraftAlert([{ name: 'Conta Corrente A', tier: 'atencao', pct: 0.5, balance: -850000, limit: 1000000 }]),
      r.renderBalancesSummary({ title: 'Saldos', onBudgetTotal: 100, cardsTotal: -50 }),
      r.renderFooter(),
    ],
  });
  const boxes = (html.match(/border-left:3px solid (?:#[0-9a-f]{3,8})/gi) || [])
    .filter(m => m.includes(t.attnBorder.warn) || m.includes(t.attnBorder.danger));
  assert.equal(boxes.length, 1, 'só o callout de cheque especial vira caixa');
});

test('renderEmailWrapper: folha única sobre o canvas, seções separadas por régua', () => {
  const t = getTheme();
  const r = createRenderers(t);
  // Um dos blocos é uma seção de verdade (com cabeçalho): a varredura de
  // `bgcolor` abaixo só vale se o markup do cabeçalho passar por ela. Antes eram
  // três `card()` crus, e um traço pintado com <td bgcolor> teria escapado.
  const html = r.renderEmailWrapper({
    title: 'Teste',
    blocks: [r.card('<p>A</p>'), '', r.sectionCard({ title: 'Saldos', content: '<p>B</p>' }), r.card('<p>C</p>')],
  });
  assert.ok(html.includes(`bgcolor="${t.body}"`), 'canvas externo usa t.body');
  // A superfície agora é UMA só: a coluna de 608px carrega o chrome, e as
  // seções caem dentro dela sem moldura própria.
  assert.ok(html.includes('class="email-shell"'), 'shell tem classe estável');
  assert.ok(new RegExp(`class="email-shell"[^>]*bgcolor="${t.card}"`).test(html), 'a folha carrega bgcolor=t.card');
  // Uma superfície só, agora literalmente: canvas e folha compartilham a MESMA
  // cor (t.body === t.card). Contar ocorrências deixou de medir isso — o que
  // mede é não existir nenhum OUTRO preenchimento de fundo, que seria a volta
  // do card duplo por seção.
  assert.equal(t.body, t.card, 'canvas e folha são a mesma superfície');
  const outrosFills = [...html.matchAll(/bgcolor="(#[0-9a-fA-F]{6})"/g)]
    .map(m => m[1].toLowerCase())
    .filter(cor => cor !== t.card.toLowerCase());
  assert.deepEqual(outrosFills, [], 'nenhuma seção pinta fundo próprio');

  // Seções separadas por RESPIRO, não por régua: a linha dava 1,35:1 sobre a
  // folha — não é fronteira perceptível, e proximidade agrupa melhor que traço.
  // 3 blocos ⇒ 2 espaçamentos internos; o primeiro não leva padding acima nem o
  // último abaixo, para a folha não ganhar margem morta.
  //
  // 44px, e não os 64px de quando o título era 12px muted: o cabeçalho de seção
  // (traço + título de 16px) passou a anunciar a fronteira, e o espaço só
  // confirma. Contra o ritmo interno (título→conteúdo, 14px) segue ~3:1.
  const rules = (html.match(/border-top:1px solid/g) || []).length;
  assert.equal(rules, 0, 'régua de seção não pode voltar — quem separa é o espaço');
  const gaps = (html.match(/padding:22px 0 22px/g) || []).length;
  assert.equal(gaps, 1, 'só o bloco do meio leva respiro dos dois lados');
  assert.match(html, /padding:0px 0 22px/, 'primeiro bloco: respiro só abaixo');
  assert.match(html, /padding:22px 0 0px/, 'último bloco: respiro só acima');
});

test('renderEmailWrapper: rodapé vive no canvas, fora da folha', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderEmailWrapper({
    title: 'Teste',
    blocks: [r.card('<p>A</p>'), r.renderFooter()],
  });
  const sheetOpen  = html.indexOf('class="email-sheet"');
  const sheetClose = html.indexOf('</table>', html.indexOf('class="email-sheet"'));
  const footerAt   = html.indexOf('Gerado por Actual+');
  assert.ok(sheetOpen > -1 && footerAt > -1, 'folha e rodapé presentes');
  assert.ok(footerAt > sheetClose, 'rodapé sai depois do fechamento da folha');
  // Só uma régua: entre a seção e nada. O rodapé não conta como seção.
  const rules = (html.match(/border-top:1px solid/g) || []).length;
  assert.equal(rules, 0, 'bloco único dentro da folha ⇒ nenhuma régua');
  assert.ok(!html.includes('<!--ap-footer-->') || html.indexOf('<!--ap-footer-->') > sheetClose,
    'o marcador não vaza para dentro da folha');
});

test('renderEmailWrapper: hidden escaped preheader follows body and shell stays fluid', () => {
  const r = createRenderers(getTheme());
  const html = r.renderEmailWrapper({
    title: 'Resumo',
    preheader: '<strong>Prioridades & próximos passos</strong>',
    blocks: [r.card('Conteúdo')],
  });
  assert.match(
    html,
    /<body[^>]*>\s*<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">\s*&lt;strong&gt;Prioridades &amp; próximos passos&lt;\/strong&gt;\s*<\/div>/,
  );
  assert.match(html, /<table width="100%" class="email-shell"[^>]*>/);
  assert.ok(html.includes('max-width:608px !important'));
  assert.ok(!html.includes('width="608"'), 'fixed-width shell is gone');
});

test('shared layout tables use presentation roles without hiding data-table semantics', () => {
  const r = createRenderers(getTheme());
  const html = r.renderEmailWrapper({
    title: 'Resumo',
    preheader: 'Resumo acessível.',
    blocks: [
      r.renderCompactHeader({ reportName: 'Resumo', period: '27/07' }),
      r.renderKpiRow([
        { label: 'A', value: '1', color: '#fff' },
        { label: 'B', value: '2', color: '#fff' },
      ]),
      r.renderPriorityList([{ severity: 'ok', html: 'Tudo certo.' }]),
      r.renderFooter(),
    ],
  });
  const tables = html.match(/<table\b[^>]*>/g) || [];
  assert.ok(tables.length > 0);
  for (const table of tables) assert.match(table, /\brole="presentation"/);

  const dataTable = r.renderDataTable({
    columns: [{ label: 'Categoria' }, { label: 'Valor' }],
    rows: [['Moradia', 'R$ 1.500']],
  });
  assert.ok(!/<table\b[^>]*role="presentation"/.test(dataTable), 'data table stays semantic');
});

// O documento de e-mail é montado no Node, fora do clock falso que o gerador de
// screenshots instala nas páginas web. Sem injetar o instante, cada rodada de
// `tools/screenshots/generate.js` reescreve os seis PNGs de e-mail só porque o
// rodapé carimba a data real — diff sem mudança de código.
test('getTheme: generatedAt injetado manda no rodapé', () => {
  const quando = new Date('2026-06-12T14:00:00');
  const r = createRenderers(getTheme({ generatedAt: quando }));

  const rodape = r.renderFooter();

  assert.match(rodape, /Gerado por Actual\+ • 12\/06\/2026/);
});

test('getTheme: sem injeção o rodapé segue lendo o relógio', () => {
  const antes = Date.now();
  const r = createRenderers(getTheme());

  const carimbo = r.renderFooter().match(/Gerado por Actual\+ • ([^<]+)</)[1].trim();

  // pt-BR não tem segundos garantidos na comparação, então basta a data de hoje.
  const hoje = new Date(antes).toLocaleDateString('pt-BR');
  assert.ok(carimbo.startsWith(hoje), `carimbo ${carimbo} deveria começar em ${hoje}`);
});

test('getTheme: chamada explícita ao renderFooter vence o instante do tema', () => {
  const r = createRenderers(getTheme({ generatedAt: new Date('2026-06-12T14:00:00') }));

  const rodape = r.renderFooter({ generatedAt: new Date('2026-01-31T09:00:00') });

  assert.match(rodape, /Gerado por Actual\+ • 31\/01\/2026/);
});

test('getTheme: quote injetada substitui o sorteio, com o autor dela', () => {
  const r = createRenderers(getTheme({
    quote: { text: 'Citação fixa para screenshot.', author: 'Morgan Housel' },
  }));

  const rodape = r.renderFooter({ includeQuote: true });

  assert.match(rodape, /Citação fixa para screenshot\./);
  assert.match(rodape, /— Morgan Housel/);
});

test('getTheme: sem injeção a citação continua saindo do catálogo, com atribuição', () => {
  const { QUOTES } = require('../email/quotes.js');
  const r = createRenderers(getTheme());

  const rodape = r.renderFooter({ includeQuote: true });
  // Sem aspas retas ao redor do texto (F4/revisão de tipografia): o `border-top`
  // já marca a citação, e a fonte não tem face itálica.
  const citacao = QUOTES.find(q => rodape.includes(`${esc(q.text)}<br>`) && rodape.includes(`— ${esc(q.author)}`));

  assert.ok(citacao, 'a citação renderizada deveria vir do catálogo e trazer o autor');
  assert.doesNotMatch(rodape, /font-style:\s*italic/, 'a citação do rodapé não pode voltar ao itálico sintético');
});

// ─── Saldos: "Contas" nunca soma cartão ───────────────────────────────────────
// Quatro builders tinham a própria soma; o Orçado vs Realizado somava a fatura
// dentro de "Contas" (um valor diferente dos demais).
test('balanceTotals: cartão sai de "Contas", USD sai dos dois, lista vazia é null', () => {
  const accounts = [
    { name: 'Conta Corrente A', balance: -1500000 },
    { name: 'Conta C', balance: 5000 },
    { name: 'Cartão Visa A', balance: -1200000, isCreditCard: true },
    { name: 'Wise USD', balance: 99999 },
  ];
  assert.deepEqual(balanceTotals(accounts), { onBudgetTotal: -1495000, cardsTotal: -1200000 },
    'sem lista própria, os cartões marcados viram a linha Cartões');
  assert.deepEqual(
    balanceTotals(accounts, [{ name: 'Cartão Visa A', balance: -1200000 }, { name: 'Cartão MC B', balance: 10000 }]),
    { onBudgetTotal: -1495000, cardsTotal: -1190000 },
    'com lista própria, ela é a fonte dos cartões',
  );
  assert.deepEqual(balanceTotals([{ name: 'Conta Corrente A', balance: 100 }]), { onBudgetTotal: 100, cardsTotal: undefined });
  assert.equal(balanceTotals([]), null);
  assert.equal(balanceTotals(undefined), null);
});

// ─── Destino da despesa em HTML ───────────────────────────────────────────────
// Caso: um reembolso de −R$ 400,00 em ❤️ Saúde baixou o
// total para R$ 2.000,00, o PNG escalou a barra por ele e os grupos positivos
// (R$ 2.400,00) passaram do fim — Compras cortada, Moradia sumida.
const SAMPLE_WEEK_GROUPS = [
  { name: '🍽️ Alimentação', total: 80000 },
  { name: '🚗 Transporte', total: 75000 },
  { name: '🛍️ Compras', total: 45000 },
  { name: '🏠 Moradia', total: 37000 },
  { name: '👤 Pessoal', total: 2500 },
  { name: '📋 Encargos', total: 500 },
  { name: '❤️ Saúde', total: -40000 },
  { name: '🔄 Xfers', total: 99999 },
];
const SAMPLE_WEEK_BUCKETS = {
  '🚗 Transporte': 'fixed', '🍽️ Alimentação': 'guiltFree', '🛍️ Compras': 'guiltFree',
  '🏠 Moradia': 'fixed', '👤 Pessoal': 'guiltFree', '📋 Encargos': 'fixed', '❤️ Saúde': 'guiltFree',
};

function segmentWidths(html) {
  return [...html.matchAll(/<td width="([\d.]+)%" height="14"/g)].map(m => Number(m[1]));
}

test('renderDestinoSection: barra reparte só os grupos positivos e cabe inteira', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderDestinoSection({ groups: SAMPLE_WEEK_GROUPS, buckets: SAMPLE_WEEK_BUCKETS, periodPhrase: 'na semana' });
  const widths = segmentWidths(html);
  assert.equal(widths.length, 6, 'seis grupos positivos, sem Saúde e sem Xfers');
  assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < 0.05, 'larguras somam 100%');
  assert.ok(html.includes('🏠 Moradia'), 'Moradia não some');
  assert.ok(!html.includes('Xfers'), 'grupo técnico fica fora');
  assert.ok(!/<img/.test(html), 'sem PNG');
  assert.match(html, /R\$\s2\.000,00/, 'escopo = despesa líquida, o mesmo número do hero');
  assert.match(html, /abatimento maior que o gasto na semana: ❤️ Saúde −R\$\s400,00/);
  assert.match(html, /role="img" aria-label="Despesa de R\$\s2\.000,00 dividida por grupo: 🍽️ Alimentação 33%/);
  assert.ok(html.includes(t.seg.guilt) && html.includes(t.seg.fixos), 'cor segue o bucket');
});

test('renderDestinoSection: aspas no nome do grupo saem escapadas no aria-label e o nome original fica visível', () => {
  const r = createRenderers(getTheme());
  const name = `Casa "nova" d'água`;
  const html = r.renderDestinoSection({
    groups: [{ name, total: 100000 }],
    buckets: {},
    periodPhrase: 'no mês',
  });
  const ariaMatch = html.match(/role="img" aria-label="([^"]*)"/);
  assert.ok(ariaMatch, 'aria-label íntegro no atributo');
  assert.ok(ariaMatch[1].includes('Casa &quot;nova&quot; d&#39;água 100%'),
    `aspas escapadas no aria-label: ${ariaMatch[1]}`);
  assert.ok(!ariaMatch[1].includes(name), 'nome cru não fecha o atributo');
  const rendered = html
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  assert.ok(rendered.includes(`>${name}</td>`), 'legenda mostra o nome original');
});

test('renderDestinoSection: sem grupo negativo não há nota; sem positivo não há seção', () => {
  const r = createRenderers(getTheme());
  const positive = SAMPLE_WEEK_GROUPS.filter(g => g.total > 0 && !g.name.includes('Xfers'));
  assert.ok(!r.renderDestinoSection({ groups: positive, buckets: SAMPLE_WEEK_BUCKETS, periodPhrase: 'no mês' }).includes('abatimento'));
  assert.equal(r.renderDestinoSection({ groups: [{ name: '❤️ Saúde', total: -40000 }], buckets: {}, periodPhrase: 'no mês' }), '');
});

test('renderDestinoSection: legenda lista os seis maiores e resume o resto sem esconder o valor', () => {
  const r = createRenderers(getTheme());
  const groups = Array.from({ length: 9 }, (_, i) => ({ name: `Grupo ${i + 1}`, total: (9 - i) * 10000 }));
  const html = r.renderDestinoSection({ groups, buckets: {}, periodPhrase: 'no mês' });
  assert.ok(html.includes('Grupo 6') && !html.includes('Grupo 7'));
  assert.match(html, /3 outros grupos/);
  assert.match(html, /R\$\s600,00/, 'soma de 3+2+1 × R$ 100,00');
});

test('renderCategoryComparison: par de barras na mesma escala, valores impressos, frase sem anterior', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const html = r.renderCategoryComparison({
    rows: [
      { name: '🔧 Manutenção Veicular', curr: 75000, prev: 0 },
      { name: '🧹 Doméstica', curr: 40000, prev: 240000 },
    ],
    labelCurr: 'Semana', labelPrev: 'Semana anterior',
  });
  assert.match(html, /R\$\s750,00/);
  assert.match(html, /R\$\s2\.400,00/);
  assert.match(html, />sem gasto na semana anterior</, 'sem gasto anterior não imprime R$ 0,00');
  assert.ok(html.includes('width:100%;height:100%;background:' + t.chart.barPrev), 'maior valor ocupa a escala inteira');
  assert.ok(html.includes('Semana anterior'), 'legenda HTML das duas séries');
  assert.ok(!/<img/.test(html));
  assert.equal(r.renderCategoryComparison({ rows: [], labelCurr: 'a', labelPrev: 'b' }), '');
});

test('destino: grupo com gasto que arredonda para 0% sai como "<1%", nunca "0%"', () => {
  const r = createRenderers(getTheme());
  const html = r.renderDestinoSection({ groups: SAMPLE_WEEK_GROUPS, buckets: SAMPLE_WEEK_BUCKETS, periodPhrase: 'na semana' });
  assert.match(html, /R\$\s5,00<\/td>\s*<td[^>]*>&lt;1%<\/td>/, '📋 Encargos, R$ 5,00 de R$ 2.400,00');
  assert.doesNotMatch(html, />0%</);
  const { destinoTextLines } = require('../email/theme.js');
  assert.ok(destinoTextLines(SAMPLE_WEEK_GROUPS, 'na semana').includes('📋 Encargos: R$\u00a05,00 (<1%)'));
});

// P4: "Despesa média" saía vermelha sem sinal
// e o hero da Projeção verde. Cor do valor segue o próprio valor: vermelho só
// acompanhando um menos, "—" esmaecido, o resto em --text. O juízo mora no badge.
test('renderHero e renderKpiRow: cor do valor sai do sinal impresso, não do tipo', () => {
  const t = getTheme();
  const r = createRenderers(t);
  const heroPositive = r.renderHero({ eyebrow: 'Margem projetada', value: '+R$ 1.234,56' });
  assert.ok(heroPositive.includes(`color:${t.text.primary}">+R$ 1.234,56`));
  const heroNegative = r.renderHero({ eyebrow: 'Déficit', value: '−R$ 20.000,00' });
  assert.ok(heroNegative.includes(`color:${t.valNeg}">−R$ 20.000,00`));
  const kpis = r.renderKpiRow([
    { label: 'Despesa média', value: 'R$ 50.000,00', color: t.accent.blue },
    { label: 'Margem média', value: '−R$ 10.000,00', color: t.accent.blue },
    { label: 'Patrimônio', value: '—', color: t.purpleL },
  ]);
  assert.ok(kpis.includes(`color:${t.text.primary};letter-spacing:-0.02em;white-space:nowrap">R$ 50.000,00`));
  assert.ok(kpis.includes(`color:${t.valNeg};letter-spacing:-0.02em;white-space:nowrap">−R$ 10.000,00`));
  assert.ok(kpis.includes(`color:${t.text.muted};letter-spacing:-0.02em;white-space:nowrap">—`));
});

// DE1 (15/09/2026): a fonte da marca vai embutida no <head>, só 400 e 700, dentro
// de @media screen — o motor Word do Outlook desktop não lê a regra e segue na
// cauda de sistema. Nenhuma requisição externa: o woff2 é base64.
test('wrapper embute Plus Jakarta Sans 400 e 700 em base64, dentro de @media screen', () => {
  const r = createRenderers(getTheme());
  const html = r.renderEmailWrapper({ title: 'x', blocks: ['<p>x</p>'] });
  const head = html.slice(0, html.indexOf('</head>'));
  const faces = [...head.matchAll(/@font-face\{font-family:'Plus Jakarta Sans';font-style:normal;font-weight:(\d+);font-display:swap;src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\('woff2'\);\}/g)];
  assert.deepEqual(faces.map(m => m[1]), ['400', '700']);
  assert.match(head, /@media screen\s*\{\s*@font-face/, 'dentro de @media screen');
  assert.doesNotMatch(head, /https?:\/\//, 'nenhuma URL externa no head');
});

// P9: dois links do semanal ficavam em linhas próprias da folha, a ~90 px um do
// outro, parecendo duas seções. renderLinks junta os destinos numa lista no fim,
// com o mesmo alvo de toque e sublinhado de dashLink.
test('renderLinks: lista única de destinos, sublinhada, e nada sem URL pública', () => {
  const t = getTheme();
  const withUrl = createRenderers(t, { publicUrl: 'https://a.example' });
  const html = withUrl.renderLinks([
    { path: '/relatorios', label: 'Abrir relatório semanal' },
    { path: '/transacoes', label: 'Ver transações da semana' },
  ]);
  assert.equal((html.match(/<a /g) || []).length, 2);
  assert.equal((html.match(/<table/g) || []).length, 1, 'uma lista só');
  assert.match(html, /href="https:\/\/a\.example\/relatorios"[^>]*text-decoration:underline/);
  assert.doesNotMatch(html, /text-align:center/);
  assert.equal(createRenderers(t).renderLinks([{ path: '/x', label: 'X' }]), '');
  assert.equal(withUrl.renderLinks([]), '');
});

// Sem divisória de 1px entre linhas, em nenhum e-mail. O fio `#1b2334` era
// quase invisível sobre a folha, mas o Fastmail no iPhone o recolore para
// claro, e ele aparecia como sublinhado em algumas seções e não em outras.
// Linhas se separam por espaçamento, como em Contas favoritas.
test('nenhum e-mail desenha divisória de 1px entre linhas', () => {
  const fixtures = require('../tools/screenshots/fixtures.js');
  const theme = getTheme();
  const docs = {
    morning: require('../email/morning.js').buildMorningBriefingDocument(fixtures.morning, theme),
    daily: require('../email/period.js').buildPeriodEmailDocument({ data: fixtures.daily, theme, variant: 'daily' }),
    weekly: require('../email/period.js').buildPeriodEmailDocument({ data: fixtures.weekly, theme, variant: 'weekly' }),
    executive: require('../email/executive.js').buildExecutiveEmailDocument(fixtures.executive, theme),
    big4: require('../email/big4.js').buildBig4ReportDocument(fixtures.big4, {}, theme),
    spending: require('../email/monthly-spending.js').buildMonthlySpendingDocument(fixtures.dashboard),
    forecast: require('../email/budget-forecast.js').buildBudgetForecastDocument(fixtures.forecast),
  };
  for (const [name, doc] of Object.entries(docs)) {
    assert.doesNotMatch(doc.html, /border-(top|bottom):1px solid/, `${name}: divisória de 1px`);
  }
});
