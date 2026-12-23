'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { gradeTable } = require('../web/components.js');

test('GRADE: célula plain imprime reais inteiros e o valor cheio no tooltip', () => {
  const html = gradeTable({
    columns: ['jul/26'],
    labelHead: 'Pilares',
    labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Custos Fixos', cells: [1185000] }],
  });
  assert.match(html, /class="grade-td prv"[^>]*data-tooltip="R\$ 11\.850,00"/);
  assert.match(html, />11\.850</, 'reais inteiros: um formato só na coluna (T9)');
  assert.doesNotMatch(html, />[^<]*mil</, 'sem "mil": duas unidades implícitas na mesma coluna');
  assert.doesNotMatch(html, /R\$ ?11\.850</, 'a célula não repete o símbolo da moeda');
  assert.match(html, /<div class="grade-lbl" role="columnheader">Pilares · R\$<\/div>/, 'a unidade vai no cabeçalho');
});

test('GRADE: célula null vira travessão, nunca zero', () => {
  const html = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Custos Fixos', cells: [null] }],
  });
  assert.match(html, /<div class="grade-td prv" role="cell">—<\/div>/);
  assert.doesNotMatch(html, /data-tooltip/);
});

test('GRADE: kind signed preserva o sinal do resgate', () => {
  const html = gradeTable({
    columns: ['jul/26', 'ago/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Reserva', cells: [30000, -80000], kind: 'signed' }],
  });
  assert.match(html, /class="grade-td prv val-pos"[^>]*>\+/);
  assert.match(html, /class="grade-td prv val-neg"[^>]*>−/);
});

test('GRADE: kind balance imprime negativo sem o mais no positivo', () => {
  const html = gradeTable({
    columns: ['jul/26', 'ago/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Saldo', cells: [1000, -1000], kind: 'balance' }],
  });
  assert.match(html, /class="grade-td prv val-pos"[^>]*data-tooltip="R\$ 10,00"/);
  assert.match(html, /class="grade-td prv val-neg"[^>]*data-tooltip="−R\$ 10,00"/);
});

test('GRADE: grupo aninhado emite os containers colapsáveis com data-grp', () => {
  const html = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{
      type: 'group', key: 'fixos', level: 'bucket', label: 'Custos Fixos', cells: [100],
      children: [{
        type: 'group', key: 'fixos::Moradia', level: 'group', label: 'Moradia', cells: [100],
        children: [{ type: 'row', label: 'Aluguel', cells: [100], rowCls: 'grade-sub grade-sub-cat grade-cat-row' }],
      }],
    }],
  });
  assert.match(html, /<div class="grade-grp" role="rowgroup" data-grp="fixos">/);
  assert.match(html, /<div class="grade-subgrp" role="presentation" data-grp="fixos::Moradia">/);
  assert.match(html, /class="grade-lbl grade-lbl--toggle"[^>]*aria-expanded="false"/);
  assert.match(html, /class="grade-lbl grade-g-lbl grade-lbl--gtoggle"/);
});

test('GRADE: nome de categoria é escapado', () => {
  const html = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: '<img src=x onerror=alert(1)>', cells: [100] }],
  });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('GRADE: grid-template-columns usa a variável de rótulo e uma coluna por mês', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26', 'ago/26'], labelHead: 'Pilares',
    labelVar: '--grade-lbl', rows: [],
  });
  assert.match(html, /grid-template-columns: var\(--grade-lbl\) repeat\(3, minmax\(66px, auto\)\)/);
  assert.match(html, /<div class="grade-th" role="columnheader">jun\/26<\/div>/);
});

test('GRADE: kind plain não esconde o sinal de um negativo', () => {
  const html = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Reembolsos', cells: [-50000] }],
  });
  assert.match(html, />−500</, 'reembolso líquido não pode sair como gasto');
  assert.doesNotMatch(html, /val-pos|val-neg/,
    'plain não colore — é isso que o separa de balance');
});

test('GRADE: toggle de categoria só aparece quando a linha pede', () => {
  const semToggle = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Aluguel', cells: [100] }],
  });
  assert.doesNotMatch(semToggle, /grade-cat-tog/);

  const comToggle = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Aluguel', cells: [100], toggle: { id: 'abc', off: true } }],
  });
  assert.match(comToggle, /<button type="button" class="grade-lbl grade-c-lbl grade-cat-tog" data-cat-id="abc" aria-pressed="true"/);
});

test('GRADE: semântica de tabela associa valor a mês e categoria sem perder os toggles', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26'], labelHead: 'Pilares', labelVar: '--grade-lbl',
    avg: { label: 'Média' },
    rows: [
      { type: 'row', label: 'Custos Fixos', cells: [1000, 2000] },
      { type: 'section', label: 'Consumo' },
      {
        type: 'group', key: 'fixos', level: 'bucket', label: 'Fixos', cells: [1000, 2000],
        children: [{ type: 'row', label: 'Aluguel', cells: [1000, 2000] }],
      },
      { type: 'row', label: 'Categoria', cells: [1000, 2000], toggle: { id: 'abc', off: false } },
    ],
  });

  assert.match(html, /class="grade"[^>]*role="table"/);
  assert.match(html, /class="grade-row grade-row--hdr" role="row"/);
  assert.match(html, /class="grade-th" role="columnheader"/);
  assert.match(html, /class="grade-lbl" role="columnheader"[^>]*>Pilares · R\$/);
  assert.match(html, /class="grade-lbl" role="rowheader"[^>]*>Custos Fixos</);
  assert.match(html, /class="grade-td prv"[^>]*role="cell"/);
  // O cabeçalho do grupo é ele mesmo o `rowheader`, filho direto da linha; o
  // controle de expansão continua nele (aria-expanded), sem um invólucro
  // `display:contents` que sumiria da árvore de layout e dos seletores de linha.
  assert.match(html,
    /class="grade-row buck" role="row"><div class="grade-lbl grade-lbl--toggle" role="rowheader" tabindex="0" aria-expanded="false"/);
  assert.match(html,
    /role="rowheader" style="display:contents"><button type="button" class="grade-lbl grade-c-lbl grade-cat-tog" data-cat-id="abc" aria-pressed="false"/);
  assert.match(html, /class="grade-row grade-row--section" role="row"/);
  assert.match(html, /role="rowgroup"[^>]*data-grp="fixos"/);
});

test('GRADE: rótulo de grupo é filho direto da linha, sem invólucro transparente', () => {
  // Regressão: envolver o rótulo do grupo num `<div role="rowheader"
  // style="display:contents">` mantinha os roles, mas tirava
  // `.grade-row > .grade-lbl` do DOM — o CSS da marca do pilar (`border-left`)
  // e os seletores de linha deixavam de casar, e a Projeção perdia linhas e
  // marcas. O rótulo tem de ser o item da grade. Só o toggle de categoria, que
  // precisa de `aria-pressed` (proibido em papel de célula), usa o invólucro.
  const html = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [
      {
        type: 'group', key: 'inv', level: 'bucket', label: 'Investimentos', cells: [100],
        rowCls: 'grade-row grade-pillar grade-pillar--inv',
        children: [{ type: 'row', label: 'Ações', cells: [100], toggle: { id: 'acoes', off: false } }],
      },
    ],
  });
  assert.match(html,
    /class="grade-row grade-pillar grade-pillar--inv" role="row"><div class="grade-lbl grade-lbl--toggle" role="rowheader" tabindex="0" aria-expanded="false"/,
    'o rótulo do pilar é o primeiro filho (item) da linha, não um neto');
  assert.match(html,
    /role="rowheader" style="display:contents"><button type="button" class="grade-lbl grade-c-lbl grade-cat-tog" data-cat-id="acoes" aria-pressed="false"/,
    'o toggle de categoria mantém o botão nativo e o estado em aria-pressed');
});

test('GRADE: coluna Média (opt-in) acrescenta header e track ao grid', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    avg: { label: 'Média' },
    rows: [{ type: 'row', label: 'Receita', cells: [1000000, 500000] }],
  });
  assert.match(html, /grid-template-columns: var\(--grade-lbl\) repeat\(3, minmax\(66px, auto\)\)/);
  assert.match(html, /<div class="grade-th" role="columnheader">Média<\/div>/);
});

test('GRADE: média é a das células não-nulas, em centavos inteiros, com tooltip', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    avg: { label: 'Média' },
    rows: [{ type: 'row', label: 'Receita', cells: [1000000, 500000] }],
  });
  assert.match(html, /data-tooltip="média de 2 meses: R\$\u00A07\.500,00"/);
  assert.match(html, />7\.500</, 'reais inteiros, como o resto da grade');
});

test('GRADE: mês sem dado fica fora do divisor; N=1 usa tooltip default', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    avg: { label: 'Média' },
    rows: [{ type: 'row', label: 'Receita', cells: [2000, null] }],
  });
  assert.doesNotMatch(html, /média de 1 mês/);
  const media = html.slice(html.lastIndexOf('class="grade-td'));
  assert.match(media, /data-tooltip="R\$\u00A020,00"/);
  assert.match(media, />20</);
});

test('GRADE: linha toda sem dado tem média travessão, sem tooltip', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    avg: { label: 'Média' },
    rows: [{ type: 'row', label: 'Receita', cells: [null, null] }],
  });
  assert.equal(html.match(/class="grade-td/g).length, 3, '2 meses + média');
  assert.doesNotMatch(html, /data-tooltip/);
});

test('GRADE: média de linha assinada preserva o sinal do resgate líquido', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    avg: { label: 'Média' },
    rows: [{ type: 'row', label: 'Reserva', cells: [30000, -80000], kind: 'signed' }],
  });
  const media = html.slice(html.lastIndexOf('class="grade-td'));
  assert.match(media, /val-neg/);
  assert.match(media, /data-tooltip="média de 2 meses: −R\$\u00A0250,00"/);
  assert.match(media, />−250</);
});

test('GRADE: média também sai na linha de bucket e nas categorias', () => {
  const html = gradeTable({
    columns: ['jun/26', 'jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    avg: { label: 'Média' },
    rows: [{
      type: 'group', key: 'fixos', level: 'bucket', label: 'Custos Fixos', cells: [10000, 30000],
      children: [{ type: 'row', label: 'Aluguel', cells: [10000, 30000], rowCls: 'grade-sub grade-sub-cat' }],
    }],
  });
  assert.equal(html.match(/>200</g).length, 2, 'média do bucket e da categoria');
});

test('GRADE: centavos que arredondam para zero não levam sinal', () => {
  const html = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Reserva', cells: [-30], kind: 'signed' }],
  });
  assert.match(html, /data-tooltip="−R\$\u00A00,30">0</, 'o valor exato fica no tooltip');
});

test('GRADE: o título de seção carrega o span que o mantém fixo na rolagem', () => {
  const html = gradeTable({
    columns: ['jul/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'section', label: 'Despesas do dia a dia' }],
  });
  // A célula ocupa a grade inteira (`grid-column: 1 / -1`), então fixá-la não
  // a moveria; quem gruda é o span. Sem ele o título sai da tela ao rolar, e
  // o CSS sozinho não tem em que se apoiar.
  assert.match(html, /<div class="grade-lbl" role="rowheader"><span class="grade-section-txt">Despesas do dia a dia<\/span><\/div>/);
});

test('gradeCellHtml: zero não leva sinal nem cor em nenhuma variante', () => {
  const { gradeCellHtml } = require('../web/components.js');
  for (const kind of ['signed', 'balance', 'gap', 'plain']) {
    const html = gradeCellHtml(0, kind, '');
    assert.doesNotMatch(html, /val-(pos|neg)/, kind);
    assert.match(html, />0<\/div>$/, kind);
  }
  assert.match(gradeCellHtml(40, 'signed', ''), /^<div class="grade-td prv" role="cell" data-tooltip="[^"]*">0<\/div>$/,
    'centavos que arredondam a zero também ficam neutros');
});

test('GRADE: kind transfer mostra o sentido sem cor de ganho ou gasto', () => {
  const html = gradeTable({
    columns: ['jul/26', 'ago/26'], labelHead: 'x', labelVar: '--grade-lbl',
    rows: [{ type: 'row', label: 'Transferências', cells: [30000, -80000], kind: 'transfer' }],
  });
  assert.match(html, /class="grade-td prv" role="cell"[^>]*>\+300</);
  assert.match(html, /class="grade-td prv" role="cell"[^>]*>−800</);
  assert.doesNotMatch(html, /val-(pos|neg)/);
});
