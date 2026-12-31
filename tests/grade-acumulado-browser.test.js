'use strict';
require('./_setup');

// A grade de 15 colunas (13 meses + Acumulado + Média) em 390 e 1440 px, cheia
// e vazia: valor de sete dígitos não corta nem sobrepõe, a coluna de rótulo fica
// fixa ao rolar no telefone e em 1440 o desktop cabe sem rolagem horizontal.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { addAppCss, chromiumLaunchOptions } = require('./_web-harness.js');
const { gradeTable } = require('../web/components.js');

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun',
  'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function paginaGrade(cheia) {
  const cols = Array.from({ length: 13 }, (_, i) => MESES[i % 12] + '/26');
  const valores = cheia
    ? [123456700, ...Array(12).fill(11850)]
    : Array(13).fill(null);
  const rows = [
    { type: 'row', label: '💰 Receita', cells: valores,
      rowCls: 'grade-row grade-row--bold grade-row--income' },
    { type: 'row', label: '🏠 Custos fixos e despesas do dia a dia bem longo', cells: valores,
      rowCls: 'grade-row grade-row--bold' },
    { type: 'row', label: 'Caixa no fechamento', cells: valores, kind: 'balance', noSum: true,
      rowCls: 'grade-row grade-row--bold' },
  ];
  const tabela = gradeTable({
    columns: cols, labelHead: 'Categoria / indicador', labelVar: '--grade-lbl', rows, from: 1,
    total: { label: 'Acumulado', note: '12 meses seguintes' },
    avg: { label: 'Média', note: '12 meses seguintes' },
  });
  return `<div id="grade-host" class="grade-host"><div class="card grade-card">`
    + `<div class="tscroll" style="--stick:140px">${tabela}</div></div></div>`;
}

// As 14 colunas de Relatórios (12 meses + Acumulado + Média) comportam um
// rótulo maior que as 15 da Projeção na mesma largura. Em 1440px com a sidebar
// aberta o degrau próprio de Relatórios mantém os nomes de grupo da demo
// inteiros (o nome de grupo é um `.trunc` do toggle e corta com reticências
// quando não cabe; o de categoria, em `.grade-lbl`, quebra linha) e a tabela
// sem rolagem; a Projeção continua em 140px, também sem rolar.
test('GRADE: Relatórios a 1440px com a sidebar aberta mostra os grupos da demo sem corte', async t => {
  const { GROUPS } = require('../tools/screenshots/demo/catalog.js');
  const grupos = GROUPS.filter(([id]) => id !== 'g_receitas' && id !== 'g_xfers')
    .map(([, nome]) => nome);
  const doze = MESES.map(m => m + '/26');
  const treze = doze.concat('jan/27');
  const vals12 = Array(12).fill(1185000);
  const vals13 = Array(13).fill(1185000);
  const rowsRel = [{
    type: 'group', key: 'fixos', level: 'bucket', label: 'Fixos', cells: vals12,
    children: grupos.map((nome, i) => ({
      type: 'group', key: 'fixos::' + i, level: 'group', label: nome, cells: vals12,
      children: [{
        type: 'row', label: 'Categoria ' + i, cells: vals12,
        rowCls: 'grade-row grade-sub grade-sub-cat grade-cat-row', labelCls: 'grade-c-lbl',
      }],
    })),
  }];
  const rowsProj = [{ type: 'row', label: 'Receita', cells: vals13,
    rowCls: 'grade-row grade-row--bold grade-row--income' }];
  const relTabela = gradeTable({
    columns: doze, labelHead: 'Categoria / indicador', labelVar: '--grade-lbl', rows: rowsRel,
    total: { label: 'Acumulado' }, avg: { label: 'Média' },
  });
  const projTabela = gradeTable({
    columns: treze, labelHead: 'Categoria / indicador', labelVar: '--grade-lbl', rows: rowsProj,
    total: { label: 'Acumulado', note: '12 meses seguintes' },
    avg: { label: 'Média', note: '12 meses seguintes' }, from: 1,
  });

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent(`<html><body><div style="display:flex">
    <aside style="width:220px;flex:none"></aside>
    <main class="db-main"><div class="db-scroll"><div class="db-inner">
      <div id="rel-grade" class="grade-host"><div class="card grade-card">
        <div class="tscroll" style="--stick:140px">${relTabela}</div></div></div>
      <div id="fc-grade" class="grade-host"><div class="card grade-card">
        <div class="tscroll" style="--stick:140px">${projTabela}</div></div></div>
    </div></div></main></div></body></html>`);
  await addAppCss(page);
  await page.evaluate(() => {
    document.querySelectorAll('.grade-grp, .grade-subgrp').forEach(el => {
      el.classList.add('open');
      const toggle = el.querySelector('.grade-lbl--toggle, .grade-lbl--gtoggle');
      if (toggle) toggle.setAttribute('aria-expanded', 'true');
    });
  });

  const medida = await page.evaluate(() => {
    const medir = sel => {
      const host = /** @type {HTMLElement} */ (document.querySelector(sel));
      const sc = /** @type {HTMLElement} */ (host.querySelector('.tscroll'));
      const grade = /** @type {HTMLElement} */ (host.querySelector('.grade'));
      const lbl = /** @type {HTMLElement} */ (host.querySelector('.grade-row:not(.grade-row--hdr) .grade-lbl'));
      const toggles = [...host.querySelectorAll('.grade-lbl--toggle .trunc, .grade-lbl--gtoggle .trunc')]
        .filter(el => el.getClientRects().length)
        .map(el => ({ nome: el.textContent.trim(), cortado: el.scrollWidth > el.clientWidth + 1 }));
      return {
        track: Math.round(parseFloat(getComputedStyle(grade).gridTemplateColumns.split(' ')[0])),
        larguraLbl: Math.round(lbl.getBoundingClientRect().width),
        scrollPadding: Math.round(parseFloat(getComputedStyle(sc).scrollPaddingLeft)),
        rolagem: sc.scrollWidth - sc.clientWidth,
        toggles,
      };
    };
    return { rel: medir('#rel-grade'), proj: medir('#fc-grade') };
  });

  assert.equal(medida.rel.track, 232, 'Relatórios usa o degrau próprio de 232px');
  assert.equal(medida.rel.larguraLbl, 232, 'a célula de Relatórios ocupa o track');
  assert.equal(medida.rel.scrollPadding, 232, 'o scroll-padding de Relatórios acompanha o rótulo');
  assert.ok(medida.rel.rolagem <= 1,
    `a grade de Relatórios rola ${medida.rel.rolagem}px a 1440 com a sidebar aberta`);
  const nomes = medida.rel.toggles.map(x => x.nome);
  assert.ok(nomes.includes('📱 Contas da casa'), 'o cenário precisa dos nomes de grupo da demo');
  assert.ok(nomes.includes('✂️ Cuidados pessoais'), 'o cenário precisa dos nomes de grupo da demo');
  assert.deepEqual(medida.rel.toggles.filter(x => x.cortado), [],
    'nenhum nome de grupo da demo é cortado em Relatórios a 1440');
  assert.equal(medida.proj.track, 140, 'a Projeção continua em 140px a 1440 com a sidebar aberta');
  assert.equal(medida.proj.larguraLbl, 140, 'a célula da Projeção ocupa o track');
  assert.ok(medida.proj.rolagem <= 1,
    `a grade da Projeção rola ${medida.proj.rolagem}px a 1440 com a sidebar aberta`);
});

for (const cheia of [true, false]) {
  for (const [viewport, sidebar] of [[390, 0], [1440, 220]]) {
    test(`GRADE 15 COLUNAS: ${cheia ? 'cheia' : 'vazia'} em ${viewport}px sem corte nem sobreposição`, async t => {
      const browser = await launchShared(chromium, chromiumLaunchOptions());
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: viewport, height: 900 } });
      await page.setContent(`<html><body><div style="display:flex">
        <aside style="width:${sidebar}px;flex:none"></aside>
        <main class="db-main"><div class="db-scroll"><div class="db-inner">
        ${paginaGrade(cheia)}
        </div></div></main></div></body></html>`);
      await addAppCss(page);

      const medida = await page.evaluate(() => {
        const sc = /** @type {HTMLElement} */ (document.querySelector('.tscroll'));
        const grade = /** @type {HTMLElement} */ (document.querySelector('.grade'));
        const cortadas = [...document.querySelectorAll('.grade-td, .grade-th')]
          .filter(el => el.scrollWidth > el.clientWidth + 1)
          .map(el => el.textContent.trim());
        const sobrepostas = [];
        for (const linha of grade.querySelectorAll('.grade-row:not(.grade-row--section)')) {
          const itens = [...linha.children].filter(el => el.getClientRects().length);
          for (let i = 1; i < itens.length; i++) {
            const a = itens[i - 1].getBoundingClientRect();
            const b = itens[i].getBoundingClientRect();
            if (a.right > b.left + 1) sobrepostas.push([itens[i - 1].textContent, itens[i].textContent]);
          }
        }
        const sete = [...grade.querySelectorAll('.grade-td')]
          .some(el => el.textContent.replace(/\u00a0/g, ' ').trim() === '1.234.567');
        const lbl = /** @type {HTMLElement} */ (grade.querySelector('.grade-lbl'));
        const td = /** @type {HTMLElement} */ (grade.querySelector('.grade-td'));
        const totalTh = /** @type {HTMLElement} */ (grade.querySelector('.grade-row--hdr .grade-col-total'));
        const avgTh = /** @type {HTMLElement} */ (grade.querySelector('.grade-row--hdr .grade-col-avg'));
        const totalTd = /** @type {HTMLElement} */ (grade.querySelector('.grade-td.grade-col-total'));
        const avgTd = /** @type {HTMLElement} */ (grade.querySelector('.grade-td.grade-col-avg'));
        const mesTd = /** @type {HTMLElement} */ (grade.querySelector('.grade-td:not(.grade-col-total):not(.grade-col-avg)'));
        const estilo = (el) => {
          const cs = getComputedStyle(el);
          return { borderLeft: cs.borderLeftWidth, bg: cs.backgroundColor };
        };
        const bloco = {
          totalTh: estilo(totalTh), avgTh: estilo(avgTh),
          totalTd: estilo(totalTd), avgTd: estilo(avgTd), mesTd: estilo(mesTd),
        };
        const antes = { x: lbl.getBoundingClientRect().left, td: td.getBoundingClientRect().left };
        sc.scrollLeft = 320;
        const depois = { x: lbl.getBoundingClientRect().left, td: td.getBoundingClientRect().left };
        return {
          scWidth: sc.clientWidth, scScroll: sc.scrollWidth,
          cortadas, sobrepostas, sete, bloco,
          sticky: getComputedStyle(lbl).position,
          antes, depois, rolou: sc.scrollLeft > 0,
        };
      });

      assert.deepEqual(medida.cortadas, [], 'nenhuma célula corta o valor');
      assert.deepEqual(medida.sobrepostas, [], 'nenhuma célula invade a vizinha');
      assert.equal(medida.bloco.totalTh.borderLeft, '1px', 'cabeçalho do Acumulado abre o bloco');
      assert.equal(medida.bloco.totalTd.borderLeft, '1px', 'célula do Acumulado abre o bloco');
      assert.equal(medida.bloco.avgTh.borderLeft, '0px', 'Média fica dentro do bloco');
      assert.equal(medida.bloco.avgTd.borderLeft, '0px', 'Média não ganha outra borda');
      assert.equal(medida.bloco.mesTd.borderLeft, '0px', 'mês não ganha borda de bloco');
      assert.equal(medida.bloco.totalTd.bg, medida.bloco.avgTd.bg,
        'Acumulado e Média compartilham o fundo do bloco');
      assert.notEqual(medida.bloco.totalTd.bg, medida.bloco.mesTd.bg,
        'o bloco se distingue dos meses');
      if (cheia) assert.ok(medida.sete, 'o valor de sete dígitos está na grade');
      assert.equal(medida.sticky, 'sticky', 'a coluna de rótulo continua fixa');
      if (viewport === 1440) {
        assert.ok(medida.scScroll <= medida.scWidth + 1,
          `a grade de 15 colunas rola ${medida.scScroll - medida.scWidth}px a 1440`);
      } else {
        assert.ok(medida.rolou, 'no telefone a grade rola horizontalmente');
        assert.ok(Math.abs(medida.depois.x - medida.antes.x) <= 1,
          'o rótulo fica parado ao rolar a grade');
        assert.ok(medida.depois.td < medida.antes.td - 100,
          'as colunas de valor andam ao rolar');
      }
    });
  }
}
