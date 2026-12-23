'use strict';
// @ts-check
// Tokens de tipografia compartilhados por todos os templates de email e gráficos.
// Fonte única de verdade — nenhum template deve usar font-family/size/weight literais.
const fs   = require('fs');
const path = require('path');
const { FONT_FAMILY } = require('../lib/format-shared.js');

// Stack sans da marca. O <head> de todo e-mail embute Plus Jakarta Sans 400/700
// (fontFaceCss, DE1 de 15/09/2026): Apple Mail, Outlook para Mac e Thunderbird a
// usam; Gmail e Outlook para Windows ignoram @font-face e caem na cauda de sistema
// (Segoe UI/Arial). Os gráficos são renderizados no servidor e usam a mesma fonte.
//
// Cauda deliberadamente diferente de Fmt.FONT_STACK (web/app.css, site/site.css):
// sem system-ui/-apple-system/Roboto, que resolvem por engine de renderização do
// SO e não por cliente de email — Segoe UI/Arial é o que cobre Outlook/Gmail/Apple
// Mail de fato. Divergência de decisão, não acidente — não alinhar com a stack web.
const FONT_SANS = FONT_FAMILY + ",'Segoe UI',Arial,Helvetica,sans-serif";

// Escala de tamanhos em px — e-mail exige tamanho absoluto. Seis degraus, cada um
// ≥ 1,14× o anterior, com nome de PAPEL e não de tamanho: a escala anterior tinha
// xs = sm = 12, base 13, md 15, lg 16 e 4xl = 5xl = 32, e o título de seção ficava
// a 1 px do corpo (prova de 15/09/2026, PLAN.md T1).
//
//   caption  cabeçalho de tabela, nota, rótulo de KPI, badge — o menor texto
//   small    linha de tabela, contexto, período, texto de apoio
//   body     corpo: lista de prioridades, linha label+valor, link
//   title    título de seção, número de comparação, wordmark, valor de KPI em linha
//   figure   valor de card (um por linha no telefone)
//   display  manchete do e-mail
const FS = {
  caption: 12,
  small: 14,
  body: 16,
  title: 20,
  figure: 24,
  display: 36,
};
const FW = { normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800 };

// @font-face da fonte da marca em base64, lida de web/fonts/ (a mesma cópia que o
// app serve). Fonte única para o Chromium dos gráficos (email/charts.js) e para o
// <head> dos e-mails (email/theme.js). Cache por conjunto de pesos: o woff2 não
// muda durante o processo.
const FONTS_DIR = path.join(__dirname, '..', 'web', 'fonts');
/** @type {Map<string, string>} */
const _fontFaceCache = new Map();
/** @param {number[]} weights @returns {string} */
function fontFaceCss(weights) {
  const key = weights.join(',');
  const cached = _fontFaceCache.get(key);
  if (cached) return cached;
  const css = weights.map(w => {
    const b64 = fs.readFileSync(path.join(FONTS_DIR, `plus-jakarta-sans-${w}.woff2`)).toString('base64');
    return `@font-face{font-family:'Plus Jakarta Sans';font-style:normal;font-weight:${w};`
      + `font-display:swap;src:url(data:font/woff2;base64,${b64}) format('woff2');}`;
  }).join('');
  _fontFaceCache.set(key, css);
  return css;
}
const LH = { tight: 1.15, snug: 1.4, normal: 1.5, relaxed: 1.6 };

// Célula de texto com dado importado (favorecido, categoria, conta) pode trazer
// nome sem espaço nem hífen. Sem ponto de quebra, a célula fica com a largura do
// nome inteiro e a tabela leva o e-mail além da tela do telefone, que o leitor
// do iPhone desarruma. `anywhere` é o que reduz a largura mínima da célula — o
// `break-word` de overflow-wrap não reduz, e a tabela cresce mesmo assim; o
// `word-break` fica de reserva para WebKit antigo. Número nunca leva isto: dinheiro
// é `nowrap` e não quebra.
const WRAP = 'overflow-wrap:anywhere;word-break:break-word;';

module.exports = { FONT_SANS, FS, FW, LH, WRAP, fontFaceCss };
