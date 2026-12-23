// @ts-check
'use strict';
require('./_setup');

/**
 * Invariante de tabela de e-mail: o título da coluna e o conteúdo dela sempre
 * alinham. É a mesma lei do `.dtable` no web — header e linhas montados da
 * MESMA lista de colunas, tornando desalinhamento impossível por construção.
 *
 * Hoje isso vale porque quase todas as tabelas passam por `renderDataTable`
 * (email/theme.js), que deriva header e célula do mesmo `cellAttrs`. As
 * exceções são as tabelas artesanais de `big4.js`, onde o alinhamento é escrito
 * duas vezes e pode divergir sem que ninguém perceba — asserção de HTML não vê
 * coluna torta, e o render de e-mail não tem rollback.
 *
 * Este teste varre TODOS os templates e compara, por índice de coluna, o
 * text-align do <th> com o das <td> de cada linha do corpo.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const fixtures = require('../tools/screenshots/fixtures.js');
const { getTheme } = require('../email/theme.js');
const { buildMorningBriefingDocument } = require('../email/morning.js');
const { buildPeriodEmailDocument } = require('../email/period.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildBig4ReportDocument } = require('../email/big4.js');
const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { buildBudgetForecastDocument } = require('../email/budget-forecast.js');

const theme = getTheme();

/** Todos os HTMLs de e-mail que o app envia.
 * `publicUrl` é obrigatório para exercitar os CTAs: `dashLink` devolve string
 * vazia sem ele, e um teste de CTA montado sem URL passa sem testar nada —
 * foi assim que a primeira versão deste guard ficou verde sobre duas mutações.
 * @param {{publicUrl?: string}} [opts] @returns {Array<[string, string]>} */
function allEmailDocuments({ publicUrl = '' } = {}) {
  const period = (data, variant) => buildPeriodEmailDocument({
    data, theme, variant, publicUrl,
  }).html;
  return [
    ['morning', buildMorningBriefingDocument(fixtures.morning, theme, { publicUrl }).html],
    ['daily', period(fixtures.daily, 'daily')],
    ['weekly', period(fixtures.weekly, 'weekly')],
    ['executive', buildExecutiveEmailDocument(fixtures.executive, theme, { publicUrl }).html],
    ['big4', buildBig4ReportDocument(fixtures.big4, {}, theme, { publicUrl }).html],
    ['monthly-spending', buildMonthlySpendingDocument(fixtures.dashboard, { publicUrl }).html],
    ['budget-forecast', buildBudgetForecastDocument(fixtures.forecast, { publicUrl }).html],
  ];
}

/** text-align declarado no atributo style; ausente = left (default da tabela). */
function alignOf(tagHtml) {
  const m = tagHtml.match(/text-align:\s*(\w+)/);
  return m ? m[1] : 'left';
}

/** @param {string} html @returns {Array<{table: number, col: number, th: string, td: string}>} */
function misalignments(html) {
  const out = [];
  const tables = html.match(/<table[\s\S]*?<\/table>/g) || [];
  tables.forEach((table, tableIndex) => {
    const headers = [...table.matchAll(/<th[^>]*>/g)].map(m => alignOf(m[0]));
    if (headers.length === 0) return;
    const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => m[1]);
    for (const row of rows.filter(r => !/<th/.test(r))) {
      const cells = [...row.matchAll(/<td[^>]*>/g)].map(m => alignOf(m[0]));
      // Linha com contagem diferente é célula mesclada (colspan) — outra grade.
      if (cells.length !== headers.length) continue;
      headers.forEach((th, col) => {
        if (th !== cells[col]) out.push({ table: tableIndex, col, th, td: cells[col] });
      });
    }
  });
  return out;
}

test('toda tabela de e-mail alinha o título da coluna com o conteúdo', () => {
  const documents = allEmailDocuments();
  assert.equal(documents.length, 7, 'todos os templates precisam entrar na varredura');

  const falhas = [];
  for (const [name, html] of documents) {
    assert.ok(html && html.length > 0, `${name} não gerou HTML`);
    for (const m of misalignments(html)) {
      falhas.push(`${name} tabela#${m.table} coluna ${m.col}: título ${m.th}, conteúdo ${m.td}`);
    }
  }
  assert.deepEqual(falhas, [], 'colunas desalinhadas:\n  ' + falhas.join('\n  '));
});

test('a varredura enxerga desalinhamento quando existe', () => {
  // Sem esta prova, o teste acima passaria mesmo se o parser não achasse nada —
  // o modo de falha silencioso mais comum em varredura de HTML.
  const torta = `<table>
    <tr><th style="text-align:left">Mês</th><th style="text-align:right">Valor</th></tr>
    <tr><td style="text-align:left">Jun</td><td style="text-align:left">R$ 10</td></tr>
  </table>`;
  const achados = misalignments(torta);
  assert.equal(achados.length, 1);
  assert.deepEqual(achados[0], { table: 0, col: 1, th: 'right', td: 'left' });
});

test('toda coluna numérica usa figura tabular', () => {
  // Metade da lei `.num` do web que faltava atravessar: alinhar à direita não
  // basta. Sem `tabular-nums` os dígitos têm larguras diferentes e a vírgula
  // não alinha na vertical — a coluna encosta certo na borda e mesmo assim
  // parece torta. Achado olhando "R$ 55,90 / R$ 99,90 / R$ 21,90" empilhados.
  // Só células que de fato imprimem número: alinhar um pill à direita é
  // legítimo e figura tabular ali não quer dizer nada.
  const falhas = [];
  for (const [name, html] of allEmailDocuments()) {
    for (const m of html.matchAll(/<td([^>]*text-align:right[^>]*)>([\s\S]*?)<\/td>/g)) {
      const [, attrs, content] = m;
      // "É um valor", não "contém dígito": o cabeçalho do e-mail também é uma
      // célula à direita com data dentro, e não é coluna numérica.
      const texto = content.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      const ehNumero = /^[−+-]?\s*(?:R\$|US\$)?\s*[\d.,]+\s*(?:%|\/dia|meses?|mês\(es\)|OK)?$/.test(texto);
      if (ehNumero && !/font-variant-numeric:\s*tabular-nums/.test(attrs)) {
        falhas.push(`${name}: "${texto.trim().slice(0, 28)}" à direita sem tabular-nums`);
      }
    }
  }
  assert.deepEqual([...new Set(falhas)], []);
});

test('a varredura de figura tabular ignora pill e pega número', () => {
  /** @type {Array<{html: string, deveFalhar: boolean}>} */
  const casos = [
    { html: '<td style="text-align:right">R$ 10,00</td>', deveFalhar: true },
    { html: '<td style="text-align:right;font-variant-numeric:tabular-nums">R$ 10,00</td>', deveFalhar: false },
    { html: '<td style="text-align:right">Pendente</td>', deveFalhar: false },
    { html: '<td style="text-align:right">Executivo mensal Maio 2026</td>', deveFalhar: false },
    { html: '<td style="text-align:right">45%</td>', deveFalhar: true },
  ];
  for (const { html, deveFalhar } of casos) {
    const m = [...html.matchAll(/<td([^>]*text-align:right[^>]*)>([\s\S]*?)<\/td>/g)][0];
    const texto = m[2].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    const ehValor = /^[−+-]?\s*(?:R\$|US\$)?\s*[\d.,]+\s*(?:%|\/dia|meses?|mês\(es\)|OK)?$/.test(texto);
    const falha = ehValor && !/font-variant-numeric:\s*tabular-nums/.test(m[1]);
    assert.equal(falha, deveFalhar, html);
  }
});

test('todo CTA é tocável, legível e distinguível sem depender de cor', () => {
  // Três medidas que falhavam juntas antes: 12px (abaixo do corpo), alvo de
  // toque de ~14px (contra 44px de WCAG 2.5.5) e cor como único indicador de
  // link — o azul dá 2,47:1 contra o texto ao redor, e a WCAG pede ≥3:1 para
  // cor sozinha distinguir. Sublinhado não depende de contraste nem some na
  // inversão de cor de alguns clientes.
  let vistos = 0;
  for (const [name, html] of allEmailDocuments({ publicUrl: 'https://actual.test' })) {
    for (const m of html.matchAll(/<a [^>]*href="[^"]*\/(?:dashboard|contas|plano|relatorios|transacoes|forecast)"[^>]*style="([^"]*)"/g)) {
      vistos++;
      const estilo = m[1];
      assert.match(estilo, /text-decoration:\s*underline/, `${name}: CTA sem sublinhado`);
      // inline-block (link solto) ou block (linha da lista de destinos): nos dois o
      // padding pertence à caixa do link e vira alvo de toque.
      assert.match(estilo, /display:\s*(inline-)?block/, `${name}: CTA sem caixa própria — padding não vira alvo de toque`);
      const pad = Number((estilo.match(/padding:\s*(\d+)px/) || ['', 0])[1]);
      const fs  = Number((estilo.match(/font-size:\s*(\d+)px/) || ['', 0])[1]);
      assert.ok(fs >= 15, `${name}: CTA em ${fs}px, abaixo do corpo (15px)`);
      assert.ok(pad * 2 + fs * 1.2 >= 44, `${name}: alvo de toque ${Math.round(pad * 2 + fs * 1.2)}px, abaixo de 44px`);
    }
  }
  assert.ok(vistos >= 6, `esperava CTAs em vários templates, vi ${vistos} — laço vazio passa sem testar`);
});

test('a folha do e-mail não tem moldura', () => {
  // A borda + radius + sombra faziam o e-mail parecer um card flutuando dentro
  // do cliente de e-mail, que já é um contêiner. O que separa folha de fundo é
  // só o degrau de cor (t.card sobre t.body).
  for (const [name, html] of allEmailDocuments()) {
    const shell = (html.match(/<table[^>]*class="email-shell"[^>]*>/g) || [])[0];
    assert.ok(shell, `${name}: folha não encontrada`);
    assert.ok(!/border\s*:/.test(shell), `${name}: folha voltou a ter borda`);
    assert.ok(!/border-radius/.test(shell), `${name}: folha voltou a ter radius`);
    assert.ok(!/box-shadow/.test(shell), `${name}: folha voltou a ter sombra`);
  }
});

test('a varredura cobre as tabelas artesanais do big4, não só renderDataTable', () => {
  // big4.js monta <th>/<td> à mão (grade de 4 pilares + linha "% OK"), que é o
  // único lugar onde o alinhamento é escrito duas vezes e pode divergir.
  const html = buildBig4ReportDocument(fixtures.big4, {}, theme).html;
  const comHeader = (html.match(/<table[\s\S]*?<\/table>/g) || [])
    .filter(t => /<th/.test(t)).length;
  assert.ok(comHeader >= 2, 'esperava ao menos as duas tabelas (desktop e mobile) do big4');
});
