'use strict';
// @ts-check
const fs   = require('fs');
const path = require('path');
const { isUSDAccount, overdraftChanges } = require('../lib/utils.js');
const { overdraftInUseAccounts } = require('../lib/alert-types.js');
const { matchLogo } = require('../lib/bank-logos-shared.js');
const FormatShared = require('../lib/format-shared.js');
const { formatBRL, fmtMonths, pillarStatus, pillarLabel, fmtPercent, isNoCommitmentPillar } = FormatShared;
const { getRandomQuote } = require('./quotes.js');
const { FONT_SANS, FS, FW, LH, WRAP, fontFaceCss } = require('./typography.js');

// ─── SHARED CONSTANTS ────────────────────────────────────────────────────────

// Marca o bloco de rodapé para que _buildEmailWrapperHtml o renderize no canvas,
// fora da folha. Comentário HTML: invisível em qualquer cliente.
const FOOTER_MARK = '<!--ap-footer-->';

// Pesos embutidos no <head> de cada e-mail: ~12 KB de woff2 cada, ~32 KB em base64
// no total. Gmail corta HTML acima de ~102 KB; teto de 90 KB testado em
// tests/email-responsive.test.js.
const EMAIL_FONT_WEIGHTS = [400, 700];

// Selo comemorativo de aumento: o mesmo dourado do .hol-raise da web
// (--amber-l/--amber-ink), sólido porque e-mail não tem gradiente.
const RAISE_BADGE = Object.freeze({ bg: '#fbbf24', ink: '#2b1b00' });

const MONTH_NAMES_CAP = [
  'Janeiro','Fevereiro','Março','Abril','Maio','Junho',
  'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro',
];

// ─── HELPERS DE FORMATAÇÃO ───────────────────────────────────────────────────

// NBSP literal (não a entidade '&nbsp;'): sectionTitle() escapa título E escopo
// (esc() não toca o caractere NBSP), então um separador construído com a entidade vira texto
// visível "&amp;nbsp;" onde quer que fmt() seja embutido num dos dois — hoje o
// caso vivo é o escopo de "Pagamentos recorrentes" ("5 · R$ 205,50/mês"), que
// era parte do próprio título até o cabeçalho ganhar o slot de escopo.
// O caractere NBSP renderiza idêntico em HTML e não sofre esse double-encode.
const fmt  = v => formatBRL(Math.abs(v) / 100, { sep: ' ' });
// Magnitude com o menos preservado — a regra `plain` de web/components.js.
// `fmt` é absoluto por contrato e o chamador põe o sinal; valor que PODE ser
// negativo sem ser saldo (categoria com reembolso maior que o gasto) passa por
// aqui, senão "−R$ 600,00" sai como "R$ 600,00".
const fmtPlain = v => (v < 0 ? '−' : '') + fmt(v);
// Percentual inteiro com o menos tipográfico ("−3%", nunca o hífen de `${-3}%`)
// e diferença em pontos percentuais com sinal explícito ("+3 p.p.", "−100 p.p.").
/** @param {number} n */
const fmtPct = n => `${n < 0 ? '−' : ''}${Math.abs(n)}%`;
/** @param {number} n */
const fmtPp = n => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)} p.p.`;
// Versão moeda-aware para saldos por conta. Actual Budget não tem multi-currency
// nativo: contas com sufixo " USD" são tratadas como dólar.
const fmtAcct = (v, accountName) => isUSDAccount(accountName)
  ? '$' + (Math.abs(v) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  : fmt(v);
const fmtD = d => { const s = String(d); return s.slice(6) + '/' + s.slice(4, 6); };
const esc  = s => String(s || '—').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const formatDateBR = s => { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };

/** Formatação legada pt-BR — exportações sem contexto continuam idênticas. */
const LEGACY_FORMATTERS = Object.freeze({
  fmt, fmtPlain, fmtAcct, fmtD, formatDate: formatDateBR,
  fmtDecimal: FormatShared.fmtDecimal,
  dateShort: iso => formatDateBR(iso).slice(0, 5),
  isoDayMonth: iso => formatDateBR(iso).slice(0, 5),
  overdueDate: iso => new Date(iso + 'T12:00:00').toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }),
  generatedAt: d => d.toLocaleString('pt-BR'),
  pillarLabel,
  pillarStatus,
  fmtMonths,
  fmtPercent,
});
const _legacyTr = (_key, legacy, values) => values
  ? String(legacy).replace(/\{\{(\w+)\}\}/g, (_match, name) => String(values[name] ?? ''))
  : legacy;
/** Tradutor de um namespace para helpers exportados que recebem contexto. */
const _nsTr = (context, namespace) => context
  ? (key, legacy, values) => context.t(namespace + ':' + key, values)
  : _legacyTr;

/** Formatação vinculada ao contexto (inglês troca separadores/datas, não valores). */
function createFormatters(context) {
  if (!context || context.locale !== 'en') return LEGACY_FORMATTERS;
  const c = context.fmt;
  const shared = FormatShared.createForLocale(context);
  return {
    fmt: v => c.fmtBRL(v),
    fmtPlain: v => (v < 0 ? '−' : '') + c.fmtBRL(Math.abs(v)),
    fmtDecimal: shared.fmtDecimal,
    fmtAcct: (v, accountName) => isUSDAccount(accountName)
      ? '$' + (Math.abs(v) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : c.fmtBRL(v),
    fmtD: d => {
      const s = String(d);
      const iso = /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s;
      return c.fmtDayMonth(iso);
    },
    formatDate: iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }),
    dateShort: iso => c.fmtDayMonth(iso),
    isoDayMonth: iso => c.fmtDayMonth(iso),
    overdueDate: iso => c.fmtDayMonth(iso),
    generatedAt: d => d.toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }),
    pillarLabel: shared.pillarLabel,
    pillarStatus: shared.pillarStatus,
    fmtMonths: shared.fmtMonths,
    fmtPercent: shared.fmtPercent,
    monthLabel: shared.monthLabel,
  };
}

// ─── TEMA ────────────────────────────────────────────────────────────────────
// Tokens semânticos, dark-only. Toda cor que
// aparece nos templates passa por aqui — não há cor hex inline nas funções de
// render. Cores semânticas (success/danger/warning) compartilham accent saturado
// entre os temas, variando apenas o bg/text para garantir contraste WCAG.
// Paleta dark = tokens do web/app.css :root (redesign 2026-07, PRs #447–#460).
// Emails exigem cor sólida (bgcolor/Outlook): valores rgba(...) do web foram
// pré-compostos sobre --surface2 #161d2e — comentado token a token.
// Dark-only, como o resto do produto (CLAUDE.md: "design/QA apenas em dark").
// O modo claro existia como derivação funcional que nunca passou pelo QA de
// dataviz — cor validada contra --surface2 #161d2e não vale sobre branco.
//
// `body` e `card` são a MESMA cor de propósito: a folha do e-mail não tem
// moldura, e um degrau de 1,08:1 entre as duas superfícies não é uma fronteira
// perceptível (UI precisa de 3:1) — só um risco de faixa fantasma em clientes
// que reprocessam cor. Unificadas em --surface2, que é a superfície contra a
// qual toda a paleta foi validada.
// `generatedAt` e `quote` existem para o gerador de screenshots: o documento do
// e-mail é montado no Node, fora do clock falso que o Playwright instala nas
// páginas web, e o rodapé do Plano Consciente sorteia a citação. Sem injetar os dois, cada
// rodada reescreve os PNGs de e-mail sem que uma linha de código tenha mudado.
// Produção nunca passa nada: segue lendo o relógio e sorteando.
/** @param {{generatedAt?: Date, quote?: {text: string, author: string}}} [options] */
function getTheme({ generatedAt, quote } = {}) {
  const t = {
    body:        '#161d2e',   // --surface2 (folha e fundo são a mesma superfície)
    card:        '#161d2e',   // --surface2
    muted:       '#1a2338',   // --surface3
    mutedAlt:    '#1e293e',   // --border como fill (linha de total)
    borderSoft:  '#1b2334',   // trilho do medidor: --border aliviado (sem box-shadow no client)
    text: {
      primary:   '#dde6f2',   // --text
      secondary: '#a8b5c8',   // --text2 (nomes, texto de apoio)
      tertiary:  '#899fbe',   // --muted
      muted:     '#899fbe',   // --muted (eyebrows/labels)
      faint:     '#7392b8',   // --nav-txt (menor texto legível; era o --text2 até ele clarear)
      total:     '#899fbe',
      onMuted:   '#899fbe',
    },
    success: {
      bg:     '#172e33',      // --green-bg sobre surface2
      bgSoft: '#172e33',
      text:   '#4ade80',      // --green-txt
      border: '#183b37',      // --green-bord sobre surface2
      accent: '#22c55e',                          // --green
    },
    danger: {
      bg:     '#272030',      // --red-bg sobre surface2
      text:   '#fca5a5',      // --red-txt
      accent: '#f87171',      // --red-h (= --val-neg)
    },
    warning: {
      bg:          '#2c2a2b', // --amber-bg sobre surface2
      text:        '#fcd34d', // --amber-txt
      text2:       '#dde6f2', // corpo do alerta: texto neutro, status só no accent
      accent:      '#fbbf24', // --amber-l (meio-termo é âmbar, nunca cinza)
      accentDark:  '#f59e0b', // --amber
    },
    headerAccent:   '#6f8bfa',                    // "+" do wordmark — mesma cor nos 2 temas (nav é sempre escura no web)
    progressBg:    '#263450',  // --border2 (track do .meter no web)
    progressGoal:  '#6f8bfa',                     // .meter-fill é chapado no web, sem gradiente
    accent: {
      blue:   '#6f8bfa',                          // --accent
      indigo: '#a78bfa',                          // --purple-l
      red:    '#f87171',       // --red-h
      slate:  '#899fbe',                          // --muted
    },
    // Paleta categórica canônica (--seg-*): a mesma entidade veste a MESMA cor
    // em todo o app — email incluso. seg.free é slot de de-emphasis, nunca
    // identidade. Fixa entre temas (validada CVD contra dark; light herda).
    seg: {
      fixos: '#5b8bf7',
      guilt: '#c25fb5',
      inv:   '#219e68',
      res:   '#bd8226',
      other: '#8b6fc7',
      free:  '#3d567f',
    },
    // Badges de fallback de bankIcon() quando não há PNG de banco real
    // (investimento/carteira/desconhecido) — fixos entre temas, como seg.*.
    bankFallback: {
      investimento: { bg: '#1E3A5F', fg: '#10B981' },
      carteira:     { bg: '#78350F', fg: '#FCD34D' },
      default:      { bg: '#64748B', fg: '#ffffff' },
    },
    tealL:   '#2dd4bf',                           // --teal-l
    purpleL: '#a78bfa',                           // --purple-l
    valPos:  '#4ade80',        // --val-pos (--green-l)
    valNeg:  '#f87171',        // --val-neg (--red-h): só problema
    valOut:  '#dba3a7',        // --val-out: saída comum
    // Badge de status. Fundo = tom do status a 22% sobre --surface2, já composto
    // em hex (Outlook não faz alpha): ok --green, warn --amber-l, bad --red-h,
    // info --accent, mute --muted. Texto --green-txt/--amber-txt/--red-txt ou
    // --text — nenhuma cor nova. Contraste (prova de 15/09/2026): texto ≥ 6,3:1
    // sobre o fundo; fundo ≥ 1,40:1 contra a folha, contra 1,07–1,19:1 do pill
    // anterior, cuja borda de 1 px era o que sobrava para desenhar a forma.
    pill: {
      ok:   { bg: '#194239', text: '#4ade80' },
      warn: { bg: '#48412c', text: '#fcd34d' },
      bad:  { bg: '#482f3d', text: '#fca5a5' },
      info: { bg: '#2a355b', text: '#dde6f2' },
      mute: { bg: '#2f3a4e', text: '#dde6f2' },
    },
    chart: {
      bg:            '#161d2e', // gráfico vive no card (--surface2), não em painel próprio
      cardBg:        '#161d2e', // paridade com t.card (era #f8fafc — card duplo removido no F1)
      grid:          '#1e293e', // --border
      tickPrimary:   '#899fbe',
      tickSecondary: '#7392b8',
      legend:        '#899fbe',
      donutBorder:   '#161d2e',
      // Atual = --accent; anterior = --seg-free (slot de de-emphasis do web,
      // substitui o cinza Tableau — referência esbatida, ênfase no atual).
      // Tinta de rótulo DENTRO de segmento colorido: --bg dá 5,68:1 sobre
      // --seg-fixos, 4,91:1 sobre --seg-guilt, 5,39:1 sobre --seg-inv e 5,59:1
      // sobre --seg-res, contra 3,24–3,75:1 do branco. Sobre --seg-free (2,49:1)
      // e sobre segmento esmaecido, o branco continua.
      labelInkDark:  '#0f1420',
      labelInkLight: '#ffffff',
      barCurr:       '#6f8bfa',
      barPrev:       '#3d567f',
    },
  };
  // Cor do marcador quadrado de 6px de renderPriorityList, por severidade.
  t.bullet = { bad: t.valNeg, warn: t.warning.accent, ok: t.valPos };
  // Sinal de atenção. Serve a dois consumidores desde o redesign "sem caixas":
  // a borda do único callout encaixotado do e-mail e a cor do título de uma
  // seção em estado ruim. accentLight/pill.bad.border (tokens "soft", pensados
  // p/ tints quase invisíveis) se perdiam quando testados no email real —
  // accentDark/accent têm saturação para ler como sinal a distância normal de
  // leitura. ok/sucesso não tem entrada de propósito: só pede sinal quem pede
  // ação.
  t.attnBorder = { warn: t.warning.accentDark, danger: t.danger.accent };
  t.raise = RAISE_BADGE; // selo de aumento: dourado da web, sólido no e-mail
  // Instante de geração do documento — rodapé de todos os e-mails e a nota de
  // dados parciais do Plano Consciente leem daqui, para haver um só relógio por documento.
  t.generatedAt = generatedAt || new Date(); t.quote = quote || null;
  return t;
}

// ─── HTML WRAPPER ─────────────────────────────────────────────────────────────
// <meta color-scheme> + x-apple-disable-message-reformatting evita inversão
// automática de cores em iOS Mail e dá hint para Fastmail/Apple Mail.
// Folha única: a coluna de 608px é UMA superfície e as seções caem direto nela,
// separadas por régua + respiro. O degrau de cor entre fundo e card — que antes
// desenhava uma caixa por seção — deixou de existir. Espaçamento por
// <tr><td padding>, nunca margin (Outlook ignora margin em <table>).
//
// A folha NÃO tem borda, radius nem sombra: a moldura fazia o e-mail parecer um
// card flutuando dentro do cliente de e-mail, que já é um contêiner. O que
// separa folha de fundo é só o degrau de cor (t.card sobre t.body).
function _buildEmailWrapperHtml(t, title, preheader, blocks, lang = 'pt-BR') {
  const all = blocks.flat().filter(Boolean);
  // Rodapé vive no canvas, fora da folha (colofão). Marcado explicitamente por
  // renderFooter em vez de "último bloco" — convenção posicional quebra calada
  // no dia em que um builder acrescentar algo depois dele.
  const sheet  = all.filter(b => !b.startsWith(FOOTER_MARK));
  const canvas = all.filter(b => b.startsWith(FOOTER_MARK));
  // Seções separadas por RESPIRO, não por régua. A régua de 1px em --border2
  // dava 1,35:1 sobre a folha — a mesma faixa do degrau de 1,08:1 que fazia a
  // folha "flutuar" e que já saiu por não ser fronteira perceptível.
  //
  // Proximidade continua sendo o mecanismo de agrupamento, mas o espaço deixou
  // de trabalhar sozinho: o cabeçalho de seção agora abre com traço e título de
  // 16px, e é ele quem anuncia a fronteira. Por isso 22+22 = 44px, e não os
  // 32+32 = 64px de quando o título era 12px muted e o espaço tinha de fazer
  // todo o serviço — 64px ali viravam buraco entre dois cabeçalhos fortes.
  // O contraste com o ritmo interno (título→conteúdo, 14px) segue ~3:1.
  const rows = sheet.map((block, i) => {
    const top    = i === 0 ? 0 : 22;
    const bottom = i === sheet.length - 1 ? 0 : 22;
    return `<tr><td style="padding:${top}px 0 ${bottom}px">${block}</td></tr>`;
  }).join('');
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="supported-color-schemes" content="dark light">
<meta name="x-apple-disable-message-reformatting">
<title>${esc(title)}</title>
<style>
  /* O motor Word do Outlook desktop não herda font-family para dentro de
     tabela a partir do corpo do documento — cai em Times New Roman. Uma
     regra de estilo no head é lida por esse motor e aplica por seletor de
     elemento, cobrindo o conteúdo inteiro (montado em tabelas) sem tocar
     célula por célula. O font-family inline do corpo (abaixo) fica como
     cobertura para clientes que descartam estilo de head. Ver
     tests/frontend-tipografia.test.js. Este comentário evita sintaxe de tag
     de propósito: testes de e-mail varrem a saída HTML inteira com regex
     simples (não um parser DOM), e nome de elemento entre sinais de menor/
     maior neste texto vira falso positivo de tag encontrada. */
  td, th, div, p, span, a, li { font-family: ${FONT_SANS}; }
  /* Fonte da marca embutida (400 e 700; 500/600/800 resolvem para a face mais
     próxima). Dentro de media screen porque o motor Word do Outlook desktop não
     lê essa regra e, sem ela, continua na cauda de sistema. */
  @media screen { ${fontFaceCss(EMAIL_FONT_WEIGHTS)} }
  .email-shell { width:100% !important; max-width:608px !important; }
  .email-kpi-cell { vertical-align:top; }
  .email-mobile-only { display:none; max-height:0; overflow:hidden; }
  @media only screen and (max-width:480px) {
    .email-outer { padding:14px 8px !important; }
    .email-sheet { padding:20px 16px !important; }
    .email-kpi-cell { display:inline-block !important; width:50% !important; box-sizing:border-box; padding:4px !important; }
    /* Empilhado, a calha horizontal de 8px vira indentação: os trilhos da
       coluna direita saem 8px à direita dos da esquerda. Some com a calha e
       troca por respiro vertical. */
    .email-stack { display:block !important; width:100% !important; box-sizing:border-box; padding-left:0 !important; padding-right:0 !important; padding-bottom:14px !important; }
    .email-desktop-only { display:none !important; max-height:0 !important; overflow:hidden !important; }
    .email-mobile-only { display:table !important; max-height:none !important; overflow:visible !important; width:100% !important; }
  }
  @media only screen and (max-width:319px) {
    .email-kpi-cell { width:100% !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${t.body};font-family:${FONT_SANS};-webkit-font-smoothing:antialiased;color-scheme:dark light">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">
  ${esc(preheader)}
</div>
<table width="100%" cellpadding="0" cellspacing="0" role="presentation" bgcolor="${t.body}" style="background:${t.body}">
<tr><td align="center" class="email-outer" style="padding:28px 16px">
<table width="100%" class="email-shell" cellpadding="0" cellspacing="0" role="presentation" bgcolor="${t.card}" style="width:100%;max-width:608px;background:${t.card}">
<tr><td class="email-sheet" style="padding:26px 28px">
<table width="100%" cellpadding="0" cellspacing="0" role="presentation">
${rows}
</table>
</td></tr>
</table>
<table width="100%" class="email-shell" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;max-width:608px">
<tr><td>${canvas.join('')}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// A única caixa do e-mail. Sem `attn` devolve o conteúdo cru: a seção cai
// direto na folha, separada da anterior por régua + respiro (ver
// _buildEmailWrapperHtml). Com `attn`, encaixota — e só o callout que pede ação
// usa isso. Preenchimento sólido via bgcolor (Outlook nunca sobrescreve) já
// pré-composto sobre --surface2, que é exatamente a cor da folha.
// Trilho e borda saem do MESMO token: severidades divergentes no mesmo card
// (trilho âmbar + borda vermelha) foram um bug com conta em tier crítico.
/**
 * @param {object} t
 * @param {string} content
 * @param {{ pad?: string, attn?: 'warn'|'danger' }} [opts]
 */
function _card(t, content, { pad = '16px 18px', attn } = {}) {
  if (!attn) return content;
  const fill = attn === 'danger' ? t.danger.bg : t.warning.bg;
  const sign = t.attnBorder[attn];
  return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" bgcolor="${fill}" style="background:${fill};border:1px solid ${sign};border-left:3px solid ${sign};border-radius:10px"><tr><td style="padding:${pad}">${content}</td></tr></table>`;
}

function _buildOverdraftAlertHtml(t, listed, iconFor, f = LEGACY_FORMATTERS, tr = _legacyTr) {
  const accounts = overdraftInUseAccounts(listed);
  if (accounts.length === 0) return '';
  const total = accounts.filter(a => !isUSDAccount(a.name)).reduce((s, a) => s + Math.abs(a.balance), 0);
  const items = accounts.map(a => {
    const bal = f.fmtAcct(Math.abs(a.balance), a.name);
    let barRow = '';
    if (a.limit && a.pct !== null) {
      const pctNum   = Math.round(a.pct * 100);
      const barColor = a.tier === 'critico' ? t.danger.accent : a.tier === 'atencao' ? t.warning.accentDark : t.warning.accent;
      const barWidth = Math.min(100, Math.max(2, pctNum));
      barRow = `<tr><td colspan="3" style="padding:0 0 8px">
        <div style="width:100%;height:6px;background:${t.borderSoft};border-radius:3px;overflow:hidden"><div style="width:${barWidth}%;height:100%;background:${barColor}"></div></div>
        <div style="margin-top:2px;font-size:${FS.caption}px;color:${t.warning.text2}">${pctNum}% ${tr('overdraft.limit', 'do limite')} ${f.fmt(a.limit)}</div>
      </td></tr>`;
    }
    return `<tr>
      <td width="52" style="padding:8px 12px 4px 0;width:52px;vertical-align:middle">${iconFor(a.name)}</td>
      <td style="${WRAP}padding:8px 0 4px;font-size:${FS.body}px;color:${t.warning.text2};vertical-align:middle">${esc(a.name)}</td>
      <td style="padding:8px 0 4px 12px;font-size:${FS.body}px;color:${t.warning.text2};text-align:right;font-variant-numeric:tabular-nums;font-weight:${FW.extrabold};vertical-align:middle;white-space:nowrap">−${bal}</td>
    </tr>${barRow}`;
  }).join('');
  // Com UMA conta o total é o saldo da própria linha logo abaixo — imprimi-lo
  // aqui era o mesmo número duas vezes a ~40px de distância, dentro do mesmo
  // card. Com VÁRIAS o total é agregado e as linhas não o mostram, então fica.
  const headerLine = accounts.length === 1
    ? tr('overdraft.single', 'Cheque especial em uso na conta abaixo.')
    : tr('overdraft.multiple', 'Cheque especial em uso em {{count}} contas. Total no negativo: {{total}}.',
      { count: accounts.length, total: `<b>−${f.fmt(total)}</b>` });
  const content = `
    <p style="margin:0 0 4px;font-size:${FS.caption}px;color:${t.warning.text};text-transform:uppercase;letter-spacing:0.08em;font-weight:${FW.extrabold}">${esc(tr('overdraft.title', 'Cheque especial'))}</p>
    <p style="margin:0 0 10px;font-size:${FS.body}px;color:${t.warning.text2};line-height:${LH.normal}">${headerLine} ${esc(tr('overdraft.interest', 'Custo de juros corre enquanto o saldo estiver abaixo de zero — priorize quitar.'))}</p>
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse">
      ${items}
    </table>`;
  // Severidade única: qualquer conta em tier crítico escala o callout inteiro
  // para danger. _card deriva trilho e borda do mesmo token, então não há como
  // divergirem.
  const attn = accounts.some(a => a.tier === 'critico') ? 'danger' : 'warn';
  return _card(t, content, { attn });
}

// Cache global de PNGs de banco (assets/banks) e bandeira de cartão
// (assets/cards), ~25KB total. Carregamento lazy; só os que casam com alguma
// conta entram no e-mail. Independe do tema: são RGBA com cantos transparentes
// — badge na cor da marca embutido no próprio PNG, legível em dark e light.
// Regerar: node scripts/generate-bank-icons.js
let _bankIconCache = null;
function _loadBankIcons() {
  if (_bankIconCache) return _bankIconCache;
  _bankIconCache = {};
  for (const sub of ['banks', 'cards']) {
    const dir = path.join(__dirname, '..', 'assets', sub);
    let files = [];
    try { files = fs.readdirSync(dir); } catch { /* diretório ausente — fallback para badge */ }
    for (const f of files) {
      if (!f.endsWith('.png')) continue;
      try {
        _bankIconCache[f.slice(0, -4)] = fs.readFileSync(path.join(dir, f)).toString('base64');
      } catch { /* ícone ilegível — fallback para badge */ }
    }
  }
  return _bankIconCache;
}

// Detecção nome de conta → logo: compartilhada com o frontend web via
// lib/bank-logos-shared.js (UMD-lite). Cada match traz file ('banks/x.png')
// e label (alt text); a chave do cache é o basename sem extensão.
const _iconKey = m => m.file.slice(m.file.indexOf('/') + 1, -'.png'.length);

// ─── PRIMITIVAS DE RENDERIZAÇÃO (factory com tema embutido) ──────────────────
// `createRenderers(theme, opts)` retorna todas as primitivas curried com o
// tema. Cada `buildXxxEmailHtml` chama `const r = createRenderers(theme)` no
// topo e usa `r.card`, `r.sectionCard`, `r.renderKpiRow` etc. — sem precisar
// passar `theme` em cada chamada. Como geração de email é serial, o closure é
// estável.

/** Legenda HTML (.rpt-legend): swatch espelha a série. 1 série = sem legenda.
 * @param {any} t */
function _makeLegendRenderer(t) {
  return items => {
    if (!items || items.length < 2) return '';
    const chips = items.map(it =>
      `<span style="display:inline-block;margin:0 12px 4px 0;font-size:${FS.caption}px;color:${t.chart.legend};white-space:nowrap"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${it.color};vertical-align:-1px;margin-right:5px;${it.dashed ? `border:1px dashed ${it.color};background:transparent;` : ''}"></span>${esc(it.label)}</span>`
    ).join('');
    return `<div style="margin-top:8px;text-align:center">${chips}</div>`;
  };
}

/** Selo comemorativo do aumento do salário base, perto do cabeçalho. Dourado como o
 * .hol-raise da web, mas estático e em tabela/estilo inline: e-mail não tem tooltip,
 * então a frase abaixo carrega o de → para, o percentual e a diferença. Rótulo no
 * degrau 3 da escala monetária (16px), nunca maior que o cabeçalho.
 * @param {any} t @param {any} f @param {any} tr
 * @param {{from: number, to: number, ratio: number, diff: number}|null|undefined} raise */
function _raiseBadgeHtml(t, f, tr, raise) {
  if (!raise) return '';
  const percent = f.fmtDecimal(raise.ratio * 100, 1);
  const badge = tr('raise.badge', '🎉 Aumento! {{percent}}', { percent: `+${percent}%` });
  const text = tr('raise.text', 'Salário base: {{from}} → {{to}} (+{{percent}}%, +{{diff}})', {
    from: f.fmt(raise.from), to: f.fmt(raise.to), percent, diff: f.fmt(raise.diff),
  });
  return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr><td>
    <span style="display:inline-block;background:${t.raise.bg};color:${t.raise.ink};border-radius:999px;padding:6px 12px;font-size:${FS.body}px;font-weight:${FW.bold};line-height:${LH.snug};white-space:nowrap">${esc(badge)}</span>
    <p style="margin:6px 0 0;font-size:${FS.small}px;color:${t.text.secondary};line-height:${LH.snug}">${esc(text)}</p>
  </td></tr></table>`;
}

/** Cor de lançamento (docs/DESIGN.md): entrada verde, saída `valOut`;
 * transferência e zero sem cor. @param {any} t @param {number} value @param {boolean} transfer */
function _flowColor(t, value, transfer) {
  if (transfer || value === 0) return t.text.primary;
  return value < 0 ? t.valOut : t.valPos;
}

/** `keepWords`: quebra só entre palavras — `anywhere` deixa a coluna encolher
 * até partir "Jan/27" e "Alimentação" no meio. @param {{keepWords?: boolean}} col */
function _wrapFor(col) {
  return col.keepWords ? 'overflow-wrap:break-word;word-break:normal;' : WRAP;
}

function _makeBaseRenderers(t, publicUrl = '', f = LEGACY_FORMATTERS, tr = _legacyTr, context = null) {
  const { fmt, fmtPlain, fmtD } = f, card = (content, opts) => _card(t, content, opts);

  // '' sem publicUrl configurado (F1 não fia essa var — ver config/config.js,
  // fio real fica para F2). Todo call site em F1 chama sem link ou com link
  // vazio; a função já degrada para '' sozinha.
  // Três coisas ao mesmo tempo, e cada uma por um motivo medido:
  //
  // `display:inline-block` + padding de 14px dá alvo de toque de ~46px de
  // altura. Sem isso o clicável era a caixa de linha do texto — ~14px, contra
  // os 44×44px de WCAG 2.5.5 e do HIG. É o elemento que o dedo precisa acertar
  // no celular, e era o menor da tela.
  //
  // --fs-md (15px) é o tamanho do corpo: link abaixo do corpo é o oposto da
  // hierarquia que ele pede.
  //
  // `underline` volta porque a cor sozinha não distinguia: o azul do link
  // contra o texto ao redor dá 2,47:1, e a WCAG exige ≥3:1 para cor ser o
  // único indicador. Sublinhado é o distintivo que não depende de contraste
  // nem sobrevive à inversão de cor de alguns clientes.
  const dashLink = (dashPath, label) => {
    if (!publicUrl || !dashPath || !label) return '';
    return `<p style="margin:4px 0 0"><a href="${publicUrl}${dashPath}" style="display:inline-block;padding:14px 0;font-size:${FS.body}px;color:${t.accent.blue};text-decoration:underline;font-weight:${FW.semibold}">${esc(label)}</a></p>`;
  };

  // Destinos do fim do e-mail numa lista só. Cada link em linha própria de folha
  // ficava a ~90 px do seguinte e lia como seção (prova de 15/09/2026, P9). Mesmo
  // alvo de toque (~46 px), tamanho de corpo e sublinhado de dashLink; alinhado à
  // esquerda em todos os e-mails.
  /** @param {Array<{ path: string, label: string }>} links */
  const renderLinks = links => {
    const valid = publicUrl ? (links || []).filter(link => link.path && link.label) : [];
    if (valid.length === 0) return '';
    const rows = valid.map(link => `<tr><td><a href="${publicUrl}${link.path}" style="display:block;padding:13px 0;font-size:${FS.body}px;color:${t.accent.blue};text-decoration:underline;font-weight:${FW.semibold}">${esc(link.label)}</a></td></tr>`).join('');
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;">${rows}</table>`;
  };

  // Cabeçalho de seção: traço curto + título em corpo de texto + escopo.
  //
  // O título era 12px caixa-alta em --muted, e o e-mail saltava de 32px (hero)
  // direto para ele — dois degraus de tipografia para um documento inteiro, que
  // é o que fazia a folha única parecer rasa. Agora são três: 32 → 16 → 15.
  //
  // A hierarquia sai de tamanho e peso, não de cor nem de superfície, porque é o
  // único canal que sobrevive a cliente de e-mail: `letter-spacing` some, web
  // font some, `<div>` de 3px pode inflar — tamanho e peso não.
  //
  // `role: 'act'` marca a ÚNICA seção protagonista do e-mail (a que responde a
  // manchete). O resto fica neutro. --muted e não --seg-free porque marca
  // pequena pede contraste alto: 6,2:1 contra a folha, e --seg-free (2,3:1) foi
  // dimensionado para trilho longo, não para 32×3px.
  const TICK = { act: t.accent.blue, info: t.text.muted };

  // O traço é <div> com `background`, NUNCA <td bgcolor>: a guarda "nenhuma
  // seção pinta fundo próprio" varre bgcolor e só tolera t.card. É o mesmo
  // desenho que renderPriorityList (bullet 6×6) e renderMeter já usam.
  // font-size/line-height zerados impedem o Outlook de inflar os 3px.
  const tick = color =>
    `<div style="width:32px;height:3px;background:${color};border-radius:1px;font-size:0;line-height:0">&nbsp;</div>`;

  // O título continua sendo um <h2> de verdade: a estrutura do documento é o que
  // o leitor de tela navega, e `email-responsive` exige ao menos um por e-mail.
  // Todo espaçamento sai de padding de <td> — margin em <table> o Outlook ignora.
  /**
   * @param {string} label
   * @param {{ scope?: string, role?: 'act'|'info', attn?: 'warn'|'danger' }} [opts]
   */
  const sectionTitle = (label, { scope, role = 'info', attn } = {}) => {
    // Status sobrepõe identidade: seção em atenção veste o tom do estado no
    // traço mesmo quando é a protagonista.
    const color = attn ? t.attnBorder[attn] : (TICK[role] || TICK.info);
    const scopeCell = scope
      ? `<td style="padding:0 0 14px 12px;text-align:right;vertical-align:bottom;font-size:${FS.caption}px;color:${t.text.muted};font-variant-numeric:tabular-nums;white-space:nowrap">${esc(scope)}</td>`
      : '';
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr><td colspan="${scope ? 2 : 1}" style="padding:0 0 10px">${tick(color)}</td></tr>
      <tr><td style="padding:0 0 14px"><h2 style="margin:0;font-size:${FS.title}px;color:${t.text.primary};font-weight:${FW.bold};letter-spacing:-0.01em;line-height:${LH.snug}">${esc(label)}</h2></td>${scopeCell}</tr>
    </table>`;
  };

  // Card com título .rpt-hd + conteúdo + link opcional para o dashboard —
  // substitui o padrão `<tr><td>${sectionTitle(X)}${content}</td></tr>` que
  // cada builder repetia inline antes do F1.
  //
  // Seção em estado de atenção NÃO vira caixa: quem sinaliza é o TRAÇO, que
  // troca --muted pelo tom do estado. Sinalizar pelo título era o desenho
  // anterior e caiu junto com o título miúdo: em 16px, um título vermelho seria
  // o segundo elemento mais alto do e-mail e rivalizaria com o callout de ação —
  // que é o único "faça algo" do documento. Marca veste estado, texto veste
  // --text; é a mesma lei que o web segue ("o juízo mora na borda, não no
  // número"). A caixa fica reservada ao callout (renderOverdraftAlert) — se toda
  // seção ruim virasse caixa, um dia ruim empilharia três delas e a caixa
  // deixaria de significar "olhe aqui".
  /** @param {{ title: string, content: string, scope?: string, role?: 'act'|'info', link?: { path: string, label?: string }, attn?: 'warn'|'danger' }} args */
  const sectionCard = ({ title, content, scope, role, link, attn }) => {
    const linkHtml = link ? dashLink(link.path, link.label) : '';
    return sectionTitle(title, { scope, role, attn }) + content + linkHtml;
  };

  // Procedência do dado: relatório enviado fora da janela pretendida, ou com o
  // Open Finance sem sincronizar. NÃO vira caixa — pela mesma lei de sectionCard
  // acima, a caixa é do callout de ação, e isto é metadado do relatório: informa
  // por que o número pode divergir, não pede providência. Linha muda, logo abaixo
  // do header, some por completo quando não há o que dizer.
  /** @param {{ pluggyStale?: boolean, late?: boolean }} [notice] */
  const renderDataNotice = (notice) => {
    if (!notice) return '';
    const parts = [];
    if (notice.late) parts.push(tr('dataNotice.late', 'enviado fora do horário habitual'));
    if (notice.pluggyStale) parts.push(tr('dataNotice.pluggyStale', 'Open Finance não sincronizou — saldos podem estar desatualizados'));
    if (parts.length === 0) return '';
    const text = parts.join(' · ');
    return `<p style="margin:0;font-size:${FS.caption}px;color:${t.text.muted};line-height:${LH.snug}">${esc(text)}</p>`;
  };

  // Header compacto e transparente (sem chrome de card): wordmark à esquerda,
  // kicker (eyebrow) à direita — substitui o header-gradiente antigo.
  /** @param {{ reportName?: string, period?: string, kicker?: string }} [args] */
  const renderCompactHeader = ({ reportName, period, kicker } = {}) => {
    const visibleName = reportName || kicker || tr('report', 'Relatório');
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
      <td style="text-align:left;vertical-align:middle;font-size:${FS.title}px;font-weight:${FW.extrabold};letter-spacing:-0.02em;color:${t.text.primary}">Actual<span style="color:${t.headerAccent}">+</span></td>
      <td style="text-align:right;vertical-align:middle;padding-left:16px">
        <h1 style="margin:0;font-size:${FS.body}px;color:${t.text.primary};font-weight:${FW.bold};line-height:${LH.snug}">${esc(visibleName)}</h1>
        ${period ? `<p style="margin:2px 0 0;font-size:${FS.caption}px;color:${t.text.muted};line-height:${LH.snug}">${esc(period)}</p>` : ''}
      </td>
    </tr></table>`;
  };

  // Destaque do topo: eyebrow + número grande + contexto, sem chrome nenhum.
  //
  // Não tem `tone` nem `attn` de propósito. Mesma lei do web ("cor no hero
  // codifica juízo, não sinal", commit 3f3ca37): o juízo que esses argumentos
  // carregavam já está escrito em `contextHtml`, uma linha abaixo do número
  // ("1 atrasado", "+52% vs ontem"), e repetido na lista de prioridades — um
  // trilho aqui seria a terceira codificação do mesmo fato. Pior: como só
  // aparecia nos dias em que disparava, indentava 14px e fazia o maior
  // elemento da página trocar de eixo conforme o dado. Severidade de atraso
  // vive no título da seção que a descreve (ver sectionCard).
  // Cor do número sai do que está IMPRESSO, nunca do tipo do valor: vermelho só
  // acompanhando um menos (a codificação secundária que verde/vermelho exigem),
  // "—" esmaecido, o resto em --text. "Despesa média R$ 5.000,00" saía vermelha
  // sem sinal nenhum e o hero da Projeção, verde (prova de 15/09/2026, P4) — o
  // juízo mora no badge e no contexto, não na tinta do número.
  const valueInk = value => {
    const plain = String(value).replace(/<[^>]*>/g, '').trim();
    if (plain === '—') return t.text.muted;
    return plain.startsWith('−') ? t.valNeg : t.text.primary;
  };

  /** @param {{ eyebrow: string, value: string, contextHtml?: string, note?: string }} args */
  const renderHero = ({ eyebrow, value, contextHtml = '', note = '' }) => {
    return `<div>
      <p style="margin:0 0 6px;font-size:${FS.caption}px;color:${t.text.muted};text-transform:uppercase;letter-spacing:0.08em;font-weight:${FW.bold}">${esc(eyebrow)}</p>
      <p style="margin:0;font-size:${FS.display}px;font-weight:${FW.extrabold};letter-spacing:-0.03em;font-variant-numeric:tabular-nums;white-space:nowrap;line-height:${LH.tight};color:${valueInk(value)}">${value}</p>
      ${(contextHtml || note) ? `<p style="margin:8px 0 0;font-size:${FS.small}px;color:${t.text.secondary}">${contextHtml}${note ? `<span style="display:block;margin-top:4px;font-size:${FS.caption}px;color:${t.text.muted};line-height:${LH.snug}">${esc(note)}</span>` : ''}</p>` : ''}
    </div>`;
  };

  // Lista de prioridades: TODAS. O nome antigo permanece como alias durante a
  // migração dos builders.
  //
  // É a seção protagonista de cinco dos seis e-mails — a que responde a
  // manchete —, então o `role: 'act'` sai daqui e não de cada builder. O Plano Consciente,
  // que não tem lista de prioridades, marca a sua na mão.
  //
  // Havia um teto de 3, e o resto era resumido ("+2 outras prioridades", depois
  // "3 de 5" no escopo). As duas redações diziam que faltava algo sem dizer o
  // quê, e não havia tela onde ver o que faltou: os bullets são calculados aqui
  // e descartados. Contar o que o leitor não pode ler não é triagem, é
  // suspense. Se um item merece ser prioridade, ele aparece; se não merece, o
  // conserto é não gerar o bullet — não escondê-lo depois de gerado.
  // `role` existe porque a mesma lista de bullets serve a duas seções de papel
  // oposto: prioridades (protagonista) e conquistas. Protagonista é UMA por
  // e-mail — se as duas viessem em --accent, nenhuma seria.
  // `link` existe para o bullet que RESUME um conjunto: sem destino, um resumo
  // conta o que o leitor não pode ler — o beco que derrubou o teto de 3.
  /**
   * @param {Array<{severity?: string, html: string, text?: string}>} bullets
   * @param {{ title?: string, role?: 'act'|'info', link?: { path: string, label?: string } }} [opts]
   */
  const renderPriorityList = (bullets, { title = tr('priorities', 'Prioridades'), role = 'act', link } = {}) => {
    if (!bullets || bullets.length === 0) return '';
    const rows = bullets.map(b => `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:8px"><tr>
      <td width="14" style="padding-top:3px;vertical-align:top"><div style="width:6px;height:6px;border-radius:1px;background:${t.bullet[b.severity] || t.bullet.warn}"></div></td>
      <td style="${WRAP}font-size:${FS.body}px;color:${t.text.secondary};line-height:${LH.snug}">${b.html}</td>
    </tr></table>`).join('');
    return sectionCard({ title, content: rows, role, link });
  };
  const renderWhatMatters = renderPriorityList;

  const imgTag = (buf, alt) => buf
    ? `<img src="data:image/png;base64,${buf.toString('base64')}" alt="${esc(alt)}" width="552" style="width:100%;display:block;border-radius:8px">`
    : '';

  const renderFooter = (options = {}) => {
    const normalized = typeof options === 'string' ? { extraNote: options } : options;
    const {
      extraNote = '',
      includeQuote = false,
      generatedAt = t.generatedAt,
    } = normalized || {};
    const q = t.quote || getRandomQuote(context);
    const quoteHtml = includeQuote
      ? `<p style="margin:14px 0 0;padding-top:12px;font-size:${FS.small}px;color:${t.text.tertiary};line-height:${LH.normal}">${esc(q.text)}<br><span style="font-size:${FS.caption}px;font-weight:${FW.bold};color:${t.text.muted}">— ${esc(q.author)}</span></p>`
      : '';
    return `${FOOTER_MARK}<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr><td style="padding:20px 8px 4px;text-align:center">
      <p style="margin:0;font-size:${FS.caption}px;color:${t.text.muted}">${esc(tr('generatedBy', 'Gerado por Actual+ • {{date}}', { date: f.generatedAt(generatedAt) }))}</p>
      ${extraNote ? `<p style="margin:4px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${esc(extraNote)}</p>` : ''}
      ${quoteHtml}
    </td></tr></table>`;
  };

  const renderEmailWrapper = ({ title, preheader = title, blocks, lang = 'pt-BR' }) =>
    _buildEmailWrapperHtml(t, title, preheader, blocks, lang);

  // Stat tile do web: superfície aninhada + borda 1px + rail de identidade de
  // 3px à esquerda (identidade junto a texto entra por rail, nunca colorindo
  // o texto — o valor só veste vermelho quando imprime um menos, via valueInk).
  const renderKpiRow = cards => {
    const w = Math.floor(100 / cards.length);
    const cell = (c, idx) => {
      const padding = idx === 0 ? 'padding-right:8px' : idx === cards.length - 1 ? 'padding-left:8px' : 'padding:0 4px';
      return `<td width="${w}%" class="email-kpi-cell" style="${padding};vertical-align:top">
        <div style="border-left:3px solid ${c.color};padding:2px 0 2px 12px">
          <p style="margin:0 0 5px;font-size:${FS.caption}px;color:${t.text.muted};text-transform:uppercase;letter-spacing:0.08em;font-weight:${FW.bold}">${esc(c.label)}</p>
          <p style="margin:0;font-size:${FS.title}px;font-weight:${FW.extrabold};color:${valueInk(c.value)};letter-spacing:-0.02em;white-space:nowrap">${c.value}</p>
          ${c.sublabel ? `<p style="margin:4px 0 0;font-size:${FS.caption}px;color:${t.text.muted}">${c.sublabel}</p>` : ''}
        </div>
      </td>`;
    };
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>${cards.map((c, i) => cell(c, i)).join('')}</tr></table>`;
  };

  // Tabela de dados no padrão .dtable do web (header sem fundo, 1ª coluna
  // muted, coluna de dinheiro right-align com largura fixa).
  const renderTopTransactions = (transactions, label = tr('transactions.title', 'Maiores transações')) => {
    if (!transactions || transactions.length === 0) return '';
    const table = renderDataTable({
      columns: [
        { label: tr('transactions.date', 'Data'), width: 48 },
        { label: tr('transactions.payee', 'Favorecido') },
        { label: tr('transactions.category', 'Categoria') },
        { label: tr('transactions.amount', 'Valor'), align: 'right', width: 92 },
      ],
      rows: transactions.map(tx => {
        const note = tx.notes && tx.notes !== tx.payee ? tx.notes : '';
        const favorecido = note
          ? { html: `${esc(tx.payee)}<br><span style="font-size:${FS.caption}px;color:${t.text.muted}">${esc(note)}</span>` }
          : tx.payee;
        return [
          fmtD(tx.date),
          favorecido,
          { html: `<span style="color:${t.text.secondary}">${esc(tx.categoria)}</span>` },
          { html: `<span style="font-weight:${FW.bold};color:${t.text.primary}">${fmt(tx.valor)}</span>` },
        ];
      }),
      // No telefone a Categoria (metadado textual) sai: com favorecido, nota e
      // categoria reais, as quatro colunas pediam 354 px numa folha de 342 px e
      // levavam o e-mail a 402 px. Dinheiro nunca é a coluna que cai.
      mobileColumns: [0, 1, 3],
    });
    return sectionCard({ title: label, content: table });
  };

  // Barras de progresso finas via HTML/CSS puro (trilho <div> + width:%), mesmo
  // padrão de _buildOverdraftAlertHtml — Chart.js não vale a pena aqui: mesma
  // fragilidade que quebrou as barras do web em containers pequenos, e sem
  // benefício visual sobre uma trilha simples.
  const renderProgressBars = (label, bars) => {
    if (!bars || bars.length === 0) return '';
    const rows = bars.map(b => {
      const pct   = Math.min(100, Math.max(0, Number(b.pct) || 0));
      const color = b.color || t.accent.blue;
      return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:12px">
        <tr>
          <td style="${WRAP}font-size:${FS.caption}px;font-weight:${FW.bold};color:${t.text.primary}">${esc(b.label)}</td>
          <td style="text-align:right;font-variant-numeric:tabular-nums;font-size:${FS.caption}px;color:${t.text.muted}">${esc(b.detail || '')}</td>
        </tr>
        <tr><td colspan="2" style="padding-top:5px">
          <div style="width:100%;height:8px;background:${t.progressBg};border-radius:4px;overflow:hidden">
            <div style="width:${pct}%;height:100%;background:${color};border-radius:4px"></div>
          </div>
        </td></tr>
      </table>`;
    }).join('');
    return sectionCard({ title: label, content: rows });
  };

  // ── Componentes espelhados do web (padrão de tabelas/dataviz 2026-07) ──────

  // Valor monetário com sinal — semântica única +/- (--val-pos/--val-neg).
  const signedAmount = (v, { transfer = false } = {}) =>
    `<span style="color:${_flowColor(t, v, transfer)};font-weight:${FW.bold};white-space:nowrap">${v < 0 ? '−' : '+'}${fmt(v)}</span>`;

  // Badge de status: glifo + palavra, caixa normal, sem borda. O glifo é a
  // codificação secundária (a cor nunca é o único canal) e sai do tom — ✓ ok,
  // ! atenção, ✕ fora, – não se aplica; `info` não tem glifo. `glyph` sobrescreve
  // quando a palavra pede outro ("Pago" é mute com ✓). Meio-termo é âmbar, nunca
  // cinza: cinza é "não se aplica".
  const PILL_GLYPH = { ok: '✓', warn: '!', bad: '✕', mute: '–', info: '' };
  /**
   * @param {string} label
   * @param {'ok'|'warn'|'bad'|'mute'|'info'|string} [variant]
   * @param {{ glyph?: string }} [opts]
   */
  const pill = (label, variant = 'mute', { glyph } = {}) => {
    const tone = t.pill[variant] ? variant : 'mute';
    const p = t.pill[tone];
    const mark = glyph ?? PILL_GLYPH[tone];
    const glyphHtml = mark ? `<span aria-hidden="true">${esc(mark)}</span> ` : '';
    return `<span style="display:inline-block;padding:3px 9px 3px 7px;border-radius:999px;background:${p.bg};color:${p.text};font-size:${FS.caption}px;font-weight:${FW.bold};line-height:16px;white-space:nowrap">${glyphHtml}${esc(label)}</span>`;
  };

  // Card de pilar do Plano Consciente (semanal e Executivo): rótulo, número, valor, barra
  // e o badge com a frase de `pillarStatus` — a mesma da página Plano ("R$ X
  // até o limite" no mês corrente, "R$ X abaixo do limite" no fechado). O badge
  // mora embaixo do conteúdo, e não ao lado do rótulo: "Excedeu R$ 1.000,00 até
  // agora" não cabe junto de "Gasto livre" num card de ~170 px.
  // `ok == null` é pilar não medido (FIXED_CATEGORIES vazio já acusou meta furada
  // com `null%` e R$ 0,00): some o número e a barra, entra o motivo.
  /**
   * @param {{ label: string, item: any, segColor: string, mode: 'cap'|'floor', isCurrent: boolean, income?: number|null }} args
   */
  const renderPillarCard = ({ label, item, segColor, mode, isCurrent, income }) => {
    const status = (f.pillarStatus || pillarStatus)(item, { mode, isCurrent, income });
    const badge = `<p style="margin:10px 0 0">${pill(status.text, status.tone)}</p>`;
    const head = `<p style="margin:0;font-size:${FS.caption}px;font-weight:${FW.bold};color:${t.text.muted};text-transform:uppercase;letter-spacing:0.08em">${esc(label)}</p>`;
    const open = `<div style="border-left:3px solid ${segColor};padding:1px 0 1px 12px">${head}`;
    if (item.ok == null) {
      return `${open}
        <p style="margin:4px 0 0;font-size:${FS.figure}px;font-weight:${FW.extrabold};color:${t.text.muted}">—</p>
        <p style="margin:3px 0 0;font-size:${FS.caption}px;color:${t.text.onMuted}">${esc(item.detail || 'indisponível')}</p>
        ${badge}</div>`;
    }
    if (isNoCommitmentPillar(item, mode)) {
      return `${open}
        <p style="margin:4px 0 0;font-size:${FS.figure}px;font-weight:${FW.extrabold};color:${t.text.primary}">${Number.isFinite(item.amount) ? fmtPlain(item.amount) : '—'}</p>
        ${badge}</div>`;
    }
    const barPct = item.target > 0 ? Math.min(100, Math.round(item.pct / item.target * 100)) : 0;
    return `${open}
      <p style="margin:4px 0 0;font-size:${FS.figure}px;font-weight:${FW.extrabold};color:${t.text.primary}">${fmtPct(item.pct)}<span style="font-size:${FS.caption}px;font-weight:${FW.medium};color:${t.text.muted}"> / ${item.target}%</span></p>
      ${Number.isFinite(item.amount) ? `<p style="margin:3px 0 8px;font-size:${FS.caption}px;color:${t.text.onMuted}">${fmtPlain(item.amount)}</p>` : '<div style="height:8px"></div>'}
      ${renderMeter({ pct: barPct, color: item.ok ? segColor : t.valNeg })}
      ${badge}</div>`;
  };

  // Empty state canônico — mesma voz do web/app.js emptyState(msg).
  const emptyState = msg =>
    `<p style="margin:0;padding:20px 0;text-align:center;font-size:${FS.body}px;color:${t.text.muted}">${esc(msg)}</p>`;

  // Linha label+valor (.kv-row). variant: 'inc' | 'exp' | 'net' | undefined.
  /** @param {{ label: string, value: string, variant?: 'inc'|'exp'|'net', bold?: boolean }} args */
  const renderKvRow = ({ label, value, variant, bold = false }) => {
    const color = variant === 'inc' ? t.valPos
                : variant === 'exp' ? t.valNeg
                : t.text.primary;
    const weight = bold || variant === 'net' ? FW.extrabold : FW.bold;
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
      <td style="${WRAP}padding:6px 0;font-size:${FS.body}px;color:${t.text.secondary};">${esc(label)}</td>
      <td style="padding:6px 0;font-size:${FS.body}px;color:${color};font-weight:${weight};text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;">${value}</td>
    </tr></table>`;
  };

  // Card condensado de saldos (Contas/Cartões) — versão resumida usada por
  // todos os builders (substituiu as antigas tabelas completas por conta).
  /** @param {{ title?: string, onBudgetTotal: number, cardsTotal?: number, cardLines?: Array<{name: string, numbers: any}>, link?: { path: string, label?: string } }} args */
  const renderBalancesSummary = ({ title, onBudgetTotal, cardsTotal, cardLines, link }) => {
    // Saldo negativo (cheque especial, fatura aberta) preserva o sinal e veste
    // --val-neg — nunca Math.abs() sem sinal em saldo.
    const balRow = (label, v) => renderKvRow({
      label,
      value:   fmtPlain(v),
      variant: v < 0 ? 'exp' : undefined,
    });
    const titleHtml = title ? sectionTitle(title) : '';
    const cardsHtml = cardLines && cardLines.length > 0
      ? cardRowsHtml(cardSummaryLines(cardLines, f, tr), t, balRow)
      : (cardsTotal != null ? balRow(tr('cards', 'Cartões'), cardsTotal) : '');
    const rows = balRow(tr('accounts', 'Contas'), onBudgetTotal) + cardsHtml;
    return titleHtml + rows + (link ? dashLink(link.path, link.label) : '');
  };

  // Tabela de dados (.dtable): header e linhas montados da MESMA lista de
  // colunas — desalinhamento header/valor impossível por construção.
  // columns: [{ label, align?: 'right', width?: px }]
  // rows: matriz de células; string = escapada; { html } = passa direto.
  const renderDataTable = ({ columns, rows, note = '', mobileColumns = null }) => {
    if (!rows || rows.length === 0) return emptyState(tr('noData', 'Sem dados neste período.'));
    // Coluna alinhada à direita é coluna numérica — e número precisa de figura
    // tabular, senão os dígitos têm larguras diferentes e a vírgula não alinha
    // na vertical: a coluna encosta certo na borda e mesmo assim parece torta.
    // É a lei `.num` do web (right-align + tabular-nums + nowrap), que até aqui
    // só tinha atravessado pela metade. `num` sai em cellAttrs, e não solto no
    // template, para continuar valendo a regra de uma fonte só por coluna.
    const cellAttrs = (col, i) => {
      const align = col.align === 'right' ? 'text-align:right;white-space:nowrap;' : `text-align:left;${_wrapFor(col)}`;
      const num   = col.align === 'right' ? 'font-variant-numeric:tabular-nums;' : '';
      const width = col.width ? `width:${col.width}px;` : '';
      const pad   = i === 0 ? 'padding:6px 8px 6px 0' : 'padding:6px 0 6px 8px';
      return { align, num, width, pad };
    };
    const renderTable = (tableColumns, tableClass = '') => {
      const header = tableColumns.map((col, i) => {
        const a = cellAttrs(col, i);
        return `<th scope="col" style="${a.pad};${a.align}${a.width}font-size:${FS.caption}px;color:${t.text.muted};font-weight:${FW.semibold};">${esc(col.label)}</th>`;
      }).join('');
      const body = rows.map(cells => `<tr>${tableColumns.map((col, i) => {
        const cell = cells[col.sourceIndex];
        const a = cellAttrs(col, i);
        const content = (cell && typeof cell === 'object' && 'html' in cell) ? cell.html : esc(cell);
        // 1ª coluna muted em fs-sm (regra dos dois tamanhos), demais fs-md.
        const font = i === 0 ? `font-size:${FS.caption}px;color:${t.text.secondary}` : `font-size:${FS.small}px;color:${t.text.primary}`;
        return `<td style="${a.pad};${a.align}${a.num}${a.width}${font};vertical-align:middle">${content}</td>`;
      }).join('')}</tr>`).join('');
      const classAttr = tableClass ? ` class="${tableClass}"` : '';
      return `<table width="100%"${classAttr} cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>${header}</tr>${body}</table>`;
    };
    const desktopColumns = columns.map((col, sourceIndex) => ({ ...col, sourceIndex }));
    const noteHtml = note ? `<p style="margin:0 0 8px;font-size:${FS.caption}px;color:${t.text.muted}">${esc(note)}</p>` : '';
    if (!mobileColumns) return noteHtml + renderTable(desktopColumns);
    const selectedColumns = mobileColumns.map(column => {
      const sourceIndex = typeof column === 'number' ? column : column.index;
      return { ...columns[sourceIndex], ...(typeof column === 'object' ? column : {}), sourceIndex };
    });
    return `${noteHtml}${renderTable(desktopColumns, 'email-desktop-only')}${renderTable(selectedColumns, 'email-mobile-only')}`;
  };

  // Barra de progresso única do app (.meter): track --border2, fill chapado,
  // marcador opcional na posição do orçamento (.meter-mark). O marcador usa
  // position:absolute — degrada invisível no Outlook, aceitável (o valor
  // impresso é a codificação primária; a barra é secundária).
  const renderMeter = ({ pct, color, markPct = null }) => {
    const width = Math.min(100, Math.max(0, Number(pct) || 0));
    const mark = markPct !== null && markPct >= 0 && markPct <= 100
      ? `<div style="position:absolute;left:${markPct}%;top:-3px;bottom:-3px;width:2px;border-radius:1px;background:${t.text.faint}"></div>`
      : '';
    return `<div style="position:relative;width:100%;height:8px;background:${t.progressBg};border-radius:2px">
      <div style="width:${width}%;height:100%;background:${color || t.accent.blue};border-radius:2px"></div>${mark}
    </div>`;
  };

  // Barras finas por categoria (label + valor + .meter) — substitui a lista de
  // categorias quando F2 wirea "Onde foi o dinheiro" em period.js. Não fiado
  // em nenhum builder no F1; só a primitiva + teste. items: [{label, valueHtml,
  // pct, color}].
  const categoryBars = items => {
    if (!items || items.length === 0) return '';
    const rows = items.map(it => `<div style="margin-bottom:10px">
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
        <td style="${WRAP}font-size:${FS.caption}px;color:${t.text.secondary}">${esc(it.label)}</td>
        <td style="text-align:right;font-variant-numeric:tabular-nums;font-size:${FS.caption}px;color:${t.text.primary};font-weight:${FW.bold}">${it.valueHtml}</td>
      </tr></table>
      <div style="margin-top:4px">${renderMeter({ pct: it.pct, color: it.color })}</div>
    </div>`).join('');
    return rows;
  };

  // Cor da entidade pelo bucket do grupo (--seg-*). Fora de fixed/guiltFree
  // cai no slot de de-emphasis — nunca uma cor inventada.
  const bucketColor = bucket => bucket === 'fixed' ? t.seg.fixos
    : bucket === 'guiltFree' ? t.seg.guilt : t.seg.free;

  // Destino da despesa, em HTML (recorte em `destinoSplit`). O PNG escalava
  // pelo total LÍQUIDO: quando os positivos passam da escala, uma barra sai
  // cortada e outra some. Tabela e não canvas: texto
  // vivo escala com o cliente (o rótulo do PNG chegava a ~6 px no telefone) e
  // nada mora dentro do segmento.
  /**
   * @param {{ groups: Array<{name:string,total:number}>, buckets?: Record<string,string>, periodPhrase: string }} args
   */
  const renderDestinoSection = ({ groups, buckets = {}, periodPhrase }) => {
    const { positive, negative, base, net, shown, rest, restTotal, restLabel, share } = destinoSplit(groups, tr);
    if (positive.length === 0) return '';

    const ariaParts = shown.map(g => `${g.name} ${share(g.total)}%`);
    if (rest.length > 0) ariaParts.push(`${restLabel} ${share(restTotal)}%`);
    const cells = positive.map((g, i) => {
      const color = bucketColor(buckets[g.name]);
      const gap = i < positive.length - 1 ? `border-right:2px solid ${t.card};` : '';
      const width = (g.total / base * 100).toFixed(2);
      return `<td width="${width}%" height="14" bgcolor="${color}" style="width:${width}%;height:14px;background:${color};${gap}font-size:0;line-height:0">&nbsp;</td>`;
    }).join('');
    // O rótulo acessível mora no <div>: tabela de layout é sempre
    // role="presentation" (guarda em tests/email-responsive.test.js).
    const aria = tr('destino.aria', 'Despesa de {{amount}} dividida por grupo: {{parts}}', {
      amount: fmtPlain(net), parts: ariaParts.join(', '),
    });
    const bar = `<div role="img" aria-label="${esc(aria)}"><table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;table-layout:fixed"><tr>${cells}</tr></table></div>`;

    const legendRow = (swatch, label, total) => `<tr>
      <td style="${WRAP}padding:7px 0;font-size:${FS.small}px;color:${t.text.secondary}">${swatch}${esc(label)}</td>
      <td style="padding:7px 0 7px 8px;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:${FS.small}px;color:${t.text.primary};font-weight:${FW.bold}">${fmt(total)}</td>
      <td width="40" style="width:40px;padding:7px 0 7px 12px;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:${FS.small}px;color:${t.text.muted}">${esc(share(total))}%</td>
    </tr>`;
    const swatch = color => `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${color};vertical-align:-1px;margin-right:8px"></span>`;
    const legendRows = shown.map(g => legendRow(swatch(bucketColor(buckets[g.name])), g.name, g.total)).join('')
      + (rest.length > 0 ? legendRow(swatch(t.seg.free), restLabel, restTotal) : '');
    const legend = `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-top:10px;border-collapse:collapse">${legendRows}</table>`;

    const present = new Set(positive.map(g => buckets[g.name] || 'other'));
    const bucketKey = renderLegend([
      ...(present.has('fixed')     ? [{ label: tr('destino.fixed', 'Fixos'),       color: t.seg.fixos }] : []),
      ...(present.has('guiltFree') ? [{ label: tr('destino.guilt', 'Gasto livre'), color: t.seg.guilt }] : []),
      ...(present.has('other')     ? [{ label: tr('destino.other', 'Outros'),      color: t.seg.free }]  : []),
    ]);
    const note = negative.length > 0
      ? `<p style="margin:10px 0 0;font-size:${FS.caption}px;color:${t.text.muted};line-height:${LH.snug}">${esc(tr('destino.negativeNote', 'abatimento maior que o gasto {{period}}: {{items}}', {
        period: periodPhrase,
        items: negative.map(g => `${g.name} ${fmtPlain(g.total)}`).join(' · '),
      }))}</p>`
      : '';
    return sectionCard({ title: tr('destino.title', 'Destino da despesa'), scope: fmtPlain(net), content: bar + legend + bucketKey + note });
  };

  // Maiores categorias contra o período anterior, em HTML. Duas barras finas
  // por categoria na MESMA escala (o maior valor dos dois períodos), cada uma
  // com o valor impresso ao lado — o PNG de 800 px reduzido a 358 px deixava
  // o rótulo do eixo com ~6 px. Sem gasto anterior a frase diz isso, não "R$ 0,00".
  /**
   * @param {{ rows: Array<{name:string,curr:number,prev:number}>, labelCurr: string, labelPrev: string }} args
   */
  const renderCategoryComparison = ({ rows, labelCurr, labelPrev }) => {
    if (!rows || rows.length === 0) return '';
    const scale = Math.max(...rows.map(row => Math.max(row.curr, row.prev)));
    const pctOf = v => scale > 0 ? v / scale * 100 : 0;
    const meterRow = (value, color, valueHtml) => `<tr>
      <td style="padding-top:4px;vertical-align:middle">${renderMeter({ pct: pctOf(value), color })}</td>
      <td width="96" style="width:96px;padding:4px 0 0 10px;text-align:right;white-space:nowrap;vertical-align:middle;font-variant-numeric:tabular-nums">${valueHtml}</td>
    </tr>`;
    const items = rows.map(row => `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:12px">
      <tr><td colspan="2" style="${WRAP}font-size:${FS.small}px;color:${t.text.secondary}">${esc(row.name)}</td></tr>
      ${meterRow(row.curr, t.chart.barCurr, `<span style="font-size:${FS.small}px;font-weight:${FW.bold};color:${t.text.primary}">${fmtPlain(row.curr)}</span>`)}
      ${meterRow(row.prev, t.chart.barPrev, `<span style="font-size:${FS.caption}px;color:${t.text.muted}">${row.prev > 0 ? fmt(row.prev) : `<span style="display:inline-block;white-space:normal">${tr('category.noPreviousSpending', 'sem gasto na semana anterior')}</span>`}</span>`)}
    </table>`).join('');
    const key = renderLegend([
      { label: labelCurr, color: t.chart.barCurr },
      { label: labelPrev, color: t.chart.barPrev },
    ]);
    return `${items}${key}`;
  };

  const renderLegend = _makeLegendRenderer(t);

  return { card, dashLink, renderLinks, sectionTitle, sectionCard, renderCompactHeader, renderHero,
           renderDataNotice, renderRaiseBadge: raise => _raiseBadgeHtml(t, f, tr, raise),
           renderPriorityList, renderWhatMatters, imgTag, renderFooter, renderEmailWrapper,
           renderKpiRow, renderTopTransactions,
           renderProgressBars, renderBalancesSummary, categoryBars,
           signedAmount, pill, emptyState, renderKvRow, renderDataTable,
           renderMeter, renderLegend, bucketColor, renderPillarCard, renderDestinoSection, renderCategoryComparison };
}

/**
 * Leitura escrita pelo LLM (semanal e Executivo). Entra escapada — o modelo
 * nunca injeta markup — e com o "R$" grudado no valor, como no resto do e-mail,
 * para a quebra de linha não separá-los. Sem texto, o bloco não existe.
 * @param {any} t @param {(opts: any) => string} sectionCard
 * @returns {(title: string, text: string|null|undefined) => string}
 */
function _makeReadingRenderer(t, sectionCard) {
  return (title, text) => (text
    ? sectionCard({
        title,
        content: `<p style="margin:0;color:${t.text.primary};font-size:${FS.body}px;line-height:${LH.relaxed}">${esc(text.replace(/R\$ /g, 'R$\u00a0'))}</p>`,
      })
    : '');
}

function _makeAccountRenderers(t, f = LEGACY_FORMATTERS, tr = _legacyTr) {
  const { fmtAcct } = f;
  // Sem borda nem moldura: os PNGs têm alpha (cantos transparentes) e o badge
  // colorido já vem no próprio asset — qualquer borda de tema viraria sujeira.
  const bankImg = (b64, alt) =>
    `<img src="data:image/png;base64,${b64}" width="40" height="32" alt="${esc(alt)}" style="display:block;border-radius:4px">`;

  const bankBadge = (bg, fg, label) => {
    const len = [...label].length;
    const fontSize = len === 1 ? 18 : len === 2 ? 14 : 11;
    return `<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse">
      <tr><td width="40" height="32" align="center" valign="middle" bgcolor="${bg}" style="width:40px;height:32px;background-color:${bg};border-radius:4px;font-family:${FONT_SANS};font-size:${fontSize}px;font-weight:${FW.extrabold};line-height:32px;text-align:center;color:${fg};mso-line-height-rule:exactly"><span style="color:${fg};font-weight:${FW.extrabold}">${esc(label)}</span></td></tr>
    </table>`;
  };

  // `accountType` opcional: cartão de crédito tenta a bandeira primeiro (mesma
  // regra da página Contas, via matchLogo) — "Cartão Visa A" exibe Visa, não "?".
  const bankIcon = (name, accountType) => {
    const icons = _loadBankIcons();
    const m = matchLogo(name, accountType);
    if (m && icons[_iconKey(m)]) return bankImg(icons[_iconKey(m)], m.label);
    const n = (name || '').toLowerCase();
    if (/investiment/.test(n))
      return bankBadge(t.bankFallback.investimento.bg, t.bankFallback.investimento.fg, 'I$');
    if (/carteira|wallet|cash|dinheiro/.test(n))
      return bankBadge(t.bankFallback.carteira.bg, t.bankFallback.carteira.fg, '$');
    return bankBadge(t.bankFallback.default.bg, t.bankFallback.default.fg, '?');
  };

  const renderOverdraftAlert = accounts => _buildOverdraftAlertHtml(t, accounts, bankIcon, f, tr);

  // Lista de contas favoritas (página Contas) para a agenda do dia: logo do
  // banco + nome + saldo assinado. Espelha as linhas de _buildOverdraftAlertHtml
  // sem a barra de limite. Devolve só a <table> — o card é montado pelo chamador
  // (email/morning.js), como schedulesHtml/overdueHtml.
  const renderFavoriteBalances = favorites => {
    if (!favorites || favorites.length === 0) return '';
    const rows = favorites.map(a => {
      const neg      = a.balance < 0;
      const value    = (neg ? '−' : '') + fmtAcct(Math.abs(a.balance), a.name);
      const valColor = neg ? t.valNeg : t.text.primary;
      const icon     = bankIcon(a.name, a.isCreditCard ? 'creditCard' : undefined);
      return `<tr>
        <td width="52" style="padding:8px 12px 4px 0;width:52px;vertical-align:middle">${icon}</td>
        <td style="${WRAP}padding:8px 0 4px;font-size:${FS.body}px;color:${t.text.primary};vertical-align:middle">${esc(a.name)}</td>
        <td style="padding:8px 0 4px 12px;font-size:${FS.body}px;color:${valColor};text-align:right;font-variant-numeric:tabular-nums;font-weight:${FW.bold};vertical-align:middle;white-space:nowrap">${value}</td>
      </tr>`;
    }).join('');
    return `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse">${rows}</table>`;
  };

  return { bankImg, bankBadge, bankIcon, renderFavoriteBalances, renderOverdraftAlert };
}

/**
 * Os três números de cada cartão (fatura atual, limite usado, disponível) e o
 * aviso de conciliação, em texto — fonte única do HTML e da versão texto.
 * @param {Array<{name: string, numbers: any, balance?: number}>} cardLines @param {any} f @param {any} tr
 * @returns {Array<{label: string, value: number|null, detail: string, warning: string}>}
 */
function cardSummaryLines(cardLines, f, tr) {
  return cardLines.map(({ name, numbers, balance }) => {
    const bill = numbers?.currentBill ?? null;
    const estimated = bill?.source === 'estimated';
    const label = bill ? `${name} · ${tr(estimated ? 'cardBillEstimated' : 'cardBill',
      estimated ? 'Fatura atual (vence {{due}}, estimada)' : 'Fatura atual (vence {{due}})',
      { due: bill.due ? f.dateShort(bill.due) : '--' })}` : name;
    const used = numbers?.used ?? null;
    const available = numbers?.available ?? null;
    const staleNote = available?.stale
      ? ` (${tr('cardCollected', 'coleta {{time}}', { time: FormatShared.fmtCollected(available.collectedAt, true) })})` : '';
    const detail = [
      used ? tr('cardUsed', 'Limite usado {{amount}}', { amount: f.fmt(used.amount) }) : null,
      available ? tr('cardAvailable', 'disponível {{amount}}', { amount: f.fmt(available.amount) }) + staleNote : null,
    ].filter(Boolean).join(' · ') || (bill ? '' : tr('cardNoData', 'sem fatura nem limite coletados'));
    const rec = numbers?.reconciliation ?? null;
    const warning = rec ? tr('cardReconcile',
      'Razão e banco divergem: razão {{ledger}} · banco {{bank}} · coleta {{time}}', {
        ledger: f.fmt(rec.ledger), bank: f.fmt(rec.bank),
        time: FormatShared.fmtCollected(rec.collectedAt, false),
      }) : '';
    // Sem números coletados, o valor conhecido do razão continua na linha do
    // cartão — a dívida não some só porque não há fatura nem limite do banco.
    const value = bill ? -bill.amount
      : numbers ? null : (Number.isFinite(balance) ? balance : null);
    return { label, value, detail, warning };
  });
}

/** Linhas do resumo de saldos por cartão: a fatura atual (via `valueRow`), o detalhe do limite e o
 * aviso. Sem `cardLines` (mês fechado, cartão sem coleta), o resumo mantém a linha única "Cartões".
 * @param {Array<{label: string, value: number|null, detail: string, warning: string}>} lines
 * @param {any} t tema @param {(label: string, value: number) => string} valueRow */
function cardRowsHtml(lines, t, valueRow) {
  const noteRow = (/** @type {string} */ text, /** @type {string} */ color) => text
    ? `<div style="padding:0 0 6px;font-size:${FS.caption}px;color:${color};">${esc(text)}</div>` : '';
  return lines.map(line => (line.value === null
    ? `<div style="padding:6px 0;font-size:${FS.body}px;color:${t.text.secondary};">${esc(line.label)}</div>`
    : valueRow(line.label, line.value))
    + noteRow(line.detail, t.text.muted) + noteRow(line.warning, t.text.secondary)).join('');
}

/** Versão texto dos três números por cartão, no idioma do contexto.
 * @param {Array<{name: string, numbers: any}>} cardLines @param {any} [context] @returns {string[]} */
function cardTextLines(cardLines, context = null) {
  const f = createFormatters(context);
  return cardSummaryLines(cardLines, f, _nsTr(context, 'email')).map(line => [
    line.value === null ? line.label : `${line.label}: ${f.fmtPlain(line.value)}`,
    line.detail, line.warning,
  ].filter(Boolean).join(' — '));
}

function createRenderers(theme, { publicUrl = '', context = null } = {}) {
  const t = theme;
  const f = createFormatters(context);
  const tr = context ? (key, legacy, values) => context.t('email:' + key, values) : _legacyTr;
  const base = _makeBaseRenderers(t, publicUrl, f, tr, context);
  const account = _makeAccountRenderers(t, f, tr);
  return { theme: t, ...base, ...account, formatters: f, tr,
    renderReading: _makeReadingRenderer(t, base.sectionCard) };
}

// Um pilar do Plano Consciente com `ok == null` NÃO falhou — não foi medido. O snapshot
// marca `state:'unavailable'` com `reason` e `detail` (ex.: FIXED_CATEGORIES
// vazio ⇒ "custos fixos indisponíveis"). Tratar null como falso fazia o e-mail
// acusar uma meta que ninguém mediu, e imprimir `null%` como se fosse número.
//
// A regra mora aqui porque havia QUATRO renderizadores independentes de pilar
// (period.js, executive.js, monthly-spending.js e big4.js): o #711 consertou um
// e os outros três seguiram quebrados.
const isPillarUnavailable = item => !item || item.ok == null;

// "Contas" e "Cartões" do resumo de saldos. Cartão nunca entra em "Contas" e
// conta em dólar não entra em nenhum dos dois (a soma é em reais). Existia uma
// cópia por builder, e a do Orçado vs Realizado somava a fatura dentro de
// "Contas": um valor diferente dos outros e-mails do mesmo dia.
// `creditCards` é a lista própria de cartões quando o chamador tem uma; sem ela,
// os cartões marcados em `accounts` (`isCreditCard`, por ID) fazem a linha.
/**
 * @param {Array<{name:string, balance:number, isCreditCard?:boolean, cardNumbers?:any}>|undefined} accounts
 * @param {Array<{name:string, balance:number}>} [creditCards]
 * @returns {{onBudgetTotal:number, cardsTotal:number|undefined, cardLines?:Array<{name:string, numbers:any, balance:number}>}|null}
 */
function balanceTotals(accounts, creditCards = []) {
  if (!accounts || accounts.length === 0) return null;
  const brl = list => list.filter(a => !isUSDAccount(a.name));
  const sum = list => list.reduce((total, a) => total + a.balance, 0);
  const onBudgetTotal = sum(brl(accounts).filter(a => !a.isCreditCard));
  const cards = creditCards.length > 0 ? brl(creditCards) : brl(accounts).filter(a => a.isCreditCard);
  // Com números de cartão em algum cartão, a linha deixa de somar saldos com
  // corte de hoje: cada cartão mostra a fatura atual e o limite (`cardLines`).
  const totals = { onBudgetTotal, cardsTotal: cards.length > 0 ? sum(cards) : undefined };
  if (!cards.some(a => hasCollectedCardNumbers(a.cardNumbers))) return totals;
  return { ...totals, cardLines: cards.map(a => ({
    name: a.name,
    numbers: hasCollectedCardNumbers(a.cardNumbers) ? a.cardNumbers : null,
    balance: a.balance,
  })) };
}

/** Números "vazios" (`buildCardNumbers` sem fatura nem perfil) não são coleta:
 * eles não podem trocar a soma de "Cartões" por uma linha sem valor. */
function hasCollectedCardNumbers(numbers) {
  return !!numbers && (numbers.currentBill != null || numbers.used != null || numbers.available != null);
}

const DESTINO_LEGEND_MAX = 6;

// Recorte do Destino da despesa, fonte única do HTML e do texto. Mesma regra de
// `web/mes.js`: a despesa é líquida (`actual/fluxo.js`), um grupo fica negativo
// quando o reembolso supera o gasto, e segmento negativo não se desenha — a
// barra reparte só o positivo (`base`) e a nota nomeia o resto, de modo que
// base + negativos = `net` = o total do hero. Grupo técnico (Xfers) fica fora.
/**
 * @param {Array<{name:string,total:number,own?:boolean}>|undefined} groups `own`: nunca entra em
 *   "outros grupos"
 * @param {(key: string, legacy: string, values?: Record<string, any>) => string} [tr]
 */
function destinoSplit(groups, tr = _legacyTr) {
  const operational = (groups || []).filter(g => !/xfer/i.test(String(g.name || '')));
  const positive = operational.filter(g => g.total > 0).sort((a, b) => b.total - a.total);
  const negative = operational.filter(g => g.total < 0);
  const base = positive.reduce((sum, g) => sum + g.total, 0);
  const net = operational.reduce((sum, g) => sum + g.total, 0);
  const shown = positive.filter((g, i) => i < DESTINO_LEGEND_MAX || g.own);
  const rest = positive.filter(g => !shown.includes(g));
  const restTotal = rest.reduce((sum, g) => sum + g.total, 0);
  const restLegacy = `${rest.length} ${rest.length === 1 ? 'outro grupo' : 'outros grupos'}`;
  const restLabel = tr === _legacyTr ? restLegacy : tr('destino.rest', restLegacy, { count: rest.length });
  // Valor real nunca sai como "0%": abaixo de meio ponto vira "<1%".
  const share = total => {
    const pct = base > 0 ? total / base * 100 : 0;
    return pct > 0 && pct < 0.5 ? '<1' : String(Math.round(pct));
  };
  return { positive, negative, base, net, shown, rest, restTotal, restLabel, share };
}

/** Linhas de texto puro do Destino, com a mesma nota do HTML. @param {Array<{name:string,total:number,own?:boolean}>|undefined} groups @param {string} periodPhrase @param {any} [context] */
function destinoTextLines(groups, periodPhrase, context = null) {
  const tr = _nsTr(context, 'email');
  const local = createFormatters(context);
  const split = destinoSplit(groups, tr);
  if (split.positive.length === 0) return [tr('destino.empty', 'Sem despesas por grupo neste período.')];
  const lines = split.shown.map(g => `${g.name}: ${local.fmt(g.total)} (${split.share(g.total)}%)`);
  if (split.rest.length > 0) lines.push(`${split.restLabel}: ${local.fmt(split.restTotal)} (${split.share(split.restTotal)}%)`);
  if (split.negative.length > 0) {
    lines.push(tr('destino.negativeNote', 'Abatimento maior que o gasto {{period}}: {{items}}.', {
      period: periodPhrase,
      items: split.negative.map(g => `${g.name} ${local.fmtPlain(g.total)}`).join(' · '),
    }));
  }
  return lines;
}

/** Faixas de uso do limite (`overdraftTier`), como o texto as nomeia. */
const OVERDRAFT_TIER_TEXT = { ok: 'menos de 30%', atencao: '30% a 70%', critico: '70% a 100%', estouro: 'acima de 100%' };

/**
 * Linhas de fato da MUDANÇA no cheque especial no período (`overdraftChanges`):
 * entrou em uso, saiu do uso ou trocou de faixa do limite. Uso que seguiu na
 * mesma faixa não gera linha — cheque especial crônico não vira a abertura de
 * toda leitura. @param {any[]} current @param {any[]} atStart @returns {string[]}
 */
function overdraftChangeLines(current, atStart, context = null) {
  const tr = _nsTr(context, 'email');
  const formatters = createFormatters(context);
  return overdraftChanges(overdraftInUseAccounts(current), overdraftInUseAccounts(atStart)).map(change => {
    if (change.kind === 'saiu') return tr('overdraftChange.left', 'Cheque especial saiu do uso em {{name}}.', { name: change.name });
    const balance = tr('overdraftChange.balance', 'saldo −{{amount}}', {
      amount: formatters.fmtAcct(Math.abs(change.balance), change.name),
    });
    if (change.kind === 'entrou') return tr('overdraftChange.entered', 'Cheque especial entrou em uso em {{name}} — {{balance}}.', { name: change.name, balance });
    const from = tr('overdraftTier.' + change.from, OVERDRAFT_TIER_TEXT[/** @type {keyof typeof OVERDRAFT_TIER_TEXT} */ (change.from)]);
    const to = tr('overdraftTier.' + change.to, OVERDRAFT_TIER_TEXT[/** @type {keyof typeof OVERDRAFT_TIER_TEXT} */ (change.to)]);
    const verb = change.kind === 'piorou' ? tr('overdraftChange.up', 'subiu') : tr('overdraftChange.down', 'desceu');
    return tr('overdraftChange.moved', 'Cheque especial em {{name}} {{verb}} de {{from}} para {{to}} do limite — {{balance}}.', {
      name: change.name, verb, from, to, balance,
    });
  });
}

/**
 * Cobertura da Reserva, "4,2/6 meses": a casa decimal e a vírgula de `fmtMonths`.
 * @param {number} current @param {number} target @returns {string}
 */
function fmtReserveCoverage(current, target, context = null) {
  // Só o número: a unidade sai uma vez, concordando com o alvo ("0,0/1 mês").
  const months = (context?.fmt?.fmtMonths || fmtMonths)(current);
  const value = String(months).replace(/\s+\p{L}+$/u, '');
  if (context) return context.t('email:reserveCoverage', { value, target, count: target });
  return `${value}/${target} ${target === 1 ? 'mês' : 'meses'}`;
}

module.exports = {
  createFormatters,
  isPillarUnavailable,
  fmtReserveCoverage,
  fmtMonths,
  balanceTotals,
  cardTextLines,
  destinoSplit,
  destinoTextLines,
  overdraftChangeLines,
  MONTH_NAMES_CAP,
  fmt,
  fmtPlain,
  fmtPct,
  fmtPp,
  fmtAcct,
  esc,
  formatDateBR,
  getTheme,
  createRenderers,
  FONT_SANS,
  FS,
  FW,
  LH,
  WRAP,
};
