'use strict';
// @ts-check
require('./_setup');

/**
 * web/components.js — markup que mais de uma página emite. Testável em Node
 * (sem browser) porque são funções puras de string: essa é a razão de o módulo
 * existir como UMD em vez de virar mais um punhado de helpers dentro de app.js.
 */
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  bankAvatar, bankLogoHtml, txnAccountHtml,
  categoryIconHtml, esc, txnCategoryBadge, txnDescription, txnLineBadge, txnScopeHtml, txnRowHtml,
  lateSeverity, schedStatusBadge, legendHtml, infoIcon, gradeCellHtml, chartCard, emptyState,
} = require('../web/components.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

// ─── esc ───────────────────────────────────────────────────────────────────────

test('noteFactsHtml: mantém cada fato em um grupo e escapa dados de texto', () => {
  const { noteFactsHtml } = require('../web/components.js');
  const html = noteFactsHtml(['Saldo: R$ 100,00.', 'Conta <Exemplo> & cartão.']);
  assert.match(html, /<span>Saldo: R\$ 100,00\.<\/span>/);
  assert.match(html, /<span>Conta &lt;Exemplo&gt; &amp; cartão\.<\/span>/);
  assert.equal(noteFactsHtml([]), '');
});

test('emptyState: a variante plain substitui o conteúdo de um card sem segunda superfície', () => {
  assert.equal(emptyState('Sem dados.'), '<div class="card empty">Sem dados.</div>');
  assert.equal(emptyState('Sem dados.', { plain: true }), '<div class="empty">Sem dados.</div>');
  assert.equal(emptyState('<b>', { plain: true }), '<div class="empty">&lt;b&gt;</div>');
});

test('esc: neutraliza os cinco caracteres perigosos', () => {
  assert.equal(esc('<img src=x onerror="a&b\'c">'),
    '&lt;img src=x onerror=&quot;a&amp;b&#39;c&quot;&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(0), '0');
});

// ─── logo de conta ──────────────────────────────────────────────────────────

test('bankAvatar: cartão usa a bandeira e conta desconhecida usa fallback', () => {
  assert.deepEqual(bankAvatar('Cartão Visa A', 'creditCard'), {
    img: '/static/cards/visa.png', label: 'Visa',
  });
  const fallback = bankAvatar('Conta desconhecida', 'savings');
  assert.equal(fallback.cls, 'acct-fb-gen');
  assert.match(fallback.svgType, /<circle cx="12" cy="12" r="9"/);
});

test('bankLogoHtml: modo compacto mantém o asset e torna a imagem decorativa', () => {
  const html = bankLogoHtml(bankAvatar('Nubank', 'checking'), {
    compact: true, decorative: true,
  });
  assert.match(html, /class="acct-logo acct-logo--sm"/);
  assert.match(html, /src="\/static\/banks\/nubank\.png"/);
  assert.match(html, /alt=""/);
});

test('txnAccountHtml: nome é escapado e acompanha o logo em uma única célula', () => {
  const html = txnAccountHtml({ accountName: '<Conta & cartão>', accountType: 'creditCard' });
  assert.match(html, /class="txn-acct"/);
  assert.match(html, /aria-label="Conta: &lt;Conta &amp; cartão&gt;"/);
  assert.match(html, /class="txn-acct" role="img"/);
  assert.match(html, /class="txn-acct-name" aria-hidden="true">&lt;Conta &amp; cartão&gt;<\/span>/);
  assert.ok(!html.includes('<Conta'));
});

// ─── badge de transação ────────────────────────────────────────────────────────

test('txnCategoryBadge: transferência mostra a contraparte com direção', () => {
  assert.equal(txnCategoryBadge({ amount: -5000, transferAccount: 'Conta destino' }),
    '<span class="txn-cat txn-transfer">'
    + '<svg width="12" height="12" fill="none" aria-hidden="true"><use href="#icon-transfer"/></svg>'
    + '<span class="ico-txt">para Conta destino</span></span>');
  assert.match(txnCategoryBadge({ amount: 5000, transferAccount: 'Conta origem' }), /de Conta origem/);
});

test('txnCategoryBadge: escapa a contraparte e o nome da categoria', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  assert.ok(!txnCategoryBadge({ amount: -1, transferAccount: hostile }).includes('<img'));
  assert.ok(!txnCategoryBadge({ amount: -1, categoryName: hostile }).includes('<img'));
});

test('txnCategoryBadge: sem categoria vira célula vazia, ou aviso quando pedido', () => {
  assert.equal(txnCategoryBadge({ amount: -1 }), '<span></span>');
  assert.equal(txnCategoryBadge({ amount: -1 }, { warnUncategorized: true }),
    '<span class="txn-cat txn-cat--warn">sem categoria</span>');
});

test('txnCategoryBadge: compactText embrulha o texto em .ico-txt para o layout estreito', () => {
  assert.equal(txnCategoryBadge({ amount: -1, categoryName: 'Mercado' }, { compactText: true }),
    '<span class="txn-cat"><span class="ico-txt">Mercado</span></span>');
  assert.equal(txnCategoryBadge({ amount: -1 }, { warnUncategorized: true, compactText: true }),
    '<span class="txn-cat txn-cat--warn"><span class="ico-txt">sem categoria</span></span>');
  // Sem a flag o HTML continua o mesmo — Contas/Dashboard não mudam.
  assert.equal(txnCategoryBadge({ amount: -1, categoryName: 'Mercado' }),
    '<span class="txn-cat">Mercado</span>');
});

test('txnCategoryBadge: tooltip (modo compacto do Dashboard) põe o rótulo no data-tooltip', () => {
  const com = txnCategoryBadge({ amount: -5000, transferAccount: 'Conta destino' }, { tooltip: true });
  assert.match(com, /<span class="txn-cat txn-transfer" role="img" aria-label="para Conta destino" data-tooltip="para Conta destino">/);
  assert.match(com, /<span class="ico-txt">para Conta destino<\/span>/, 'tooltip e .ico-txt carregam o MESMO rótulo');
  const sem = txnCategoryBadge({ amount: -5000, transferAccount: 'Conta destino' });
  assert.ok(!sem.includes('data-tooltip'),
    'sem a flag o badge não é alvo de tooltip — Transações/Contas não ganham tab stop morto');
});

test('txnCategoryBadge: compacto com tooltip nomeia categoria sem emoji e "sem categoria"', () => {
  assert.equal(
    txnCategoryBadge({ amount: -1, categoryName: 'Mercado' }, { compactText: true, tooltip: true }),
    '<span class="txn-cat" role="img" aria-label="Mercado" data-tooltip="Mercado">'
    + '<span class="ico-txt">Mercado</span></span>');
  assert.equal(
    txnCategoryBadge({ amount: -1 }, { warnUncategorized: true, compactText: true, tooltip: true }),
    '<span class="txn-cat txn-cat--warn" role="img" aria-label="sem categoria" data-tooltip="sem categoria">'
    + '<span class="ico-txt">sem categoria</span></span>');
});

test('txnCategoryBadge: o tooltip escapa a contraparte', () => {
  const hostil = txnCategoryBadge(
    { amount: -1, transferAccount: '<img src=x onerror=alert(1)>' }, { tooltip: true });
  assert.ok(!hostil.includes('<img'), 'contraparte não escapada — injeção de HTML');
  assert.match(hostil, /data-tooltip="para &lt;img src=x onerror=alert\(1\)&gt;"/);
});

// ─── ícone de categoria ───────────────────────────────────────────────────────

test('categoryIconHtml: emoji + nome sem emoji em .ico-txt, nome completo no tooltip', () => {
  assert.equal(categoryIconHtml('🚕 Transporte Urbano e Apps'),
    '<span class="cat-ico" role="img" aria-label="🚕 Transporte Urbano e Apps"'
    + ' data-tooltip="🚕 Transporte Urbano e Apps">🚕'
    + '<span class="ico-txt"> Transporte Urbano e Apps</span></span>');
  assert.equal(categoryIconHtml('🏠 Moradia'),
    '<span class="cat-ico" role="img" aria-label="🏠 Moradia" data-tooltip="🏠 Moradia">🏠'
    + '<span class="ico-txt"> Moradia</span></span>');
});

test('categoryIconHtml: emoji sem nome (só o cluster) não imprime .ico-txt', () => {
  assert.equal(categoryIconHtml('🏠 '),
    '<span class="cat-ico" role="img" aria-label="🏠 " data-tooltip="🏠 ">🏠</span>');
});

test('categoryIconHtml: sem emoji devolve vazio — o chamador decide o fallback', () => {
  assert.equal(categoryIconHtml('Mercado'), '');
  assert.equal(categoryIconHtml(''), '');
  assert.equal(categoryIconHtml(null), '');
});

test('categoryIconHtml: o tooltip escapa o nome da categoria', () => {
  const html = categoryIconHtml('🚕 <img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<img'), 'nome de categoria não escapado — injeção de HTML');
  assert.match(html, /data-tooltip="🚕 &lt;img src=x onerror=alert\(1\)&gt;"/);
});

test('txnDescription: transferência sem descrição ganha rótulo, despesa ganha travessão', () => {
  assert.equal(txnDescription({ transferAccount: 'X', description: null }), 'Transferência');
  assert.equal(txnDescription({ transferAccount: 'X', description: 'Pix' }), 'Pix');
  assert.equal(txnDescription({ description: '' }), '—');
  assert.equal(txnDescription({ description: 'Mercado' }), 'Mercado');
});

// ─── linha de transação ────────────────────────────────────────────────────────

test('txnRowHtml: entrada e saída com sinal, classe e data', () => {
  const saida = txnRowHtml({ date: '2026-08-02', amount: -123456, description: 'Mercado' });
  assert.match(saida, /<span class="txn-date">02\/08<\/span>/);
  assert.match(saida, /<span class="txn-val prv val-out">−R\$ 1\.234,56<\/span>/);

  const entrada = txnRowHtml({ date: '2026-08-02', amount: 123456, description: 'Salário' });
  assert.match(entrada, /<span class="txn-val prv val-pos">\+R\$ 1\.234,56<\/span>/);
});

test('txnRowHtml: lançamento pós-datado é marcado; o de hoje não', () => {
  // Datas relativas a hoje de propósito: a lista abre por data desc, então em
  // qualquer dia do mês o topo pode ser uma parcela que ainda não saiu da conta.
  const iso = offsetDays => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const ontem  = txnRowHtml({ date: iso(-1), amount: -80000, description: 'Mercado' });
  const hoje   = txnRowHtml({ date: iso(0),  amount: -80000, description: 'Mercado' });
  const amanha = txnRowHtml({ date: iso(1),  amount: -80000, description: 'Loja de Pneus Delta 3/3' });

  assert.ok(!ontem.includes('txn-future'));
  assert.ok(!hoje.includes('txn-future'), 'o que acontece hoje já aconteceu');
  assert.match(amanha, /<span class="txn-future">futura<\/span>/);
  assert.match(amanha,
    /<span class="txn-date">[^<]+<span class="txn-future">futura<\/span><\/span><span class="txn-desc"><span class="txn-desc-text">Loja de Pneus Delta 3\/3<\/span>/,
    'a tag futura fica na célula da data, abaixo (ou ao lado) dela');
  assert.ok(!amanha.includes('<span class="txn-desc"><span class="txn-desc-text">Loja de Pneus Delta 3/3</span><span class="txn-future"'),
    'a descrição não carrega mais a marca');
});

test('txnRowHtml: formatador de moeda alternativo (contas em USD)', () => {
  const { fmtUSD } = require('../lib/format-shared.js');
  const row = txnRowHtml({ date: '2026-08-02', amount: -123456, description: 'Amazon' }, { fmt: fmtUSD });
  assert.match(row, /−US\$\u00A01,234\.56/);
});

test('txnRowHtml: descrição hostil não escapa do escape', () => {
  const row = txnRowHtml({ date: '2026-08-02', amount: -1, description: '<img src=x onerror=alert(1)>' });
  assert.ok(!row.includes('<img'), 'descrição não escapada — injeção de HTML');
  assert.match(row, /&lt;img/);
});

test('txnRowHtml: showCategory:false imprime célula vazia, não remove a coluna', () => {
  const row = txnRowHtml(
    { date: '2026-08-02', amount: -123456, description: 'Mercado', categoryName: 'Mercado' },
    { showCategory: false },
  );
  assert.match(row, /<span class="txn-cat"><\/span>/, 'célula vazia mantém o grid de 4 colunas');
  assert.ok(!row.includes('txn-cat">Mercado'), 'categoria não deve aparecer na célula');
  const semFlag = txnRowHtml({ date: '2026-08-02', amount: -123456, description: 'Mercado', categoryName: 'Mercado' });
  assert.match(semFlag, /<span class="txn-cat">Mercado<\/span>/, 'sem a flag, comportamento antigo intacto');
});

test('txnRowHtml: categoryIcon preenche a célula com o emoji + .ico-txt, à esquerda do valor', () => {
  const row = txnRowHtml(
    { date: '2026-08-02', amount: -123456, description: 'Uber', categoryName: '🚕 Transporte Urbano e Apps' },
    { showCategory: false, categoryIcon: true },
  );
  assert.match(row, /<span class="cat-ico" role="img" aria-label="🚕 Transporte Urbano e Apps" data-tooltip="🚕 Transporte Urbano e Apps">🚕<span class="ico-txt"> Transporte Urbano e Apps<\/span><\/span>/);
  // O nome aparece três vezes no markup — nome acessível, tooltip e .ico-txt —
  // e nunca como texto solto: o esconder em tela estreita é CSS sobre o .ico-txt.
  assert.equal(row.match(/Transporte Urbano e Apps/g).length, 3);
  assert.ok(row.indexOf('cat-ico') < row.indexOf('txn-val'), 'ícone à esquerda do valor');
});

test('txnRowHtml: showAccount põe a conta depois da descrição e antes da categoria', () => {
  const row = txnRowHtml({
    date: '2026-08-02', amount: -123456, description: 'Mercado',
    accountName: 'Conta B', accountType: 'checking', categoryName: '🛒 Mercado',
  }, { showAccount: true, showCategory: false, categoryIcon: true });
  assert.match(row, /class="txn-row txn-row--account"/);
  assert.ok(row.indexOf('txn-desc') < row.indexOf('txn-acct'));
  assert.ok(row.indexOf('txn-acct') < row.indexOf('cat-ico'));
  assert.ok(row.indexOf('cat-ico') < row.indexOf('txn-val'));
});

test('txnRowHtml: categoryIcon em transferência mantém o badge de contraparte', () => {
  const row = txnRowHtml(
    { date: '2026-08-02', amount: -100, description: 'Pix', transferAccount: 'Poupança', categoryName: '🔄 Xfers' },
    { showCategory: false, categoryIcon: true },
  );
  assert.match(row, /txn-transfer/, 'contraparte continua valendo');
  assert.match(row, /<span class="ico-txt">para Poupança<\/span>/, 'rótulo da contraparte no .ico-txt');
  assert.ok(!row.includes('cat-ico'), 'transferência nunca ganha ícone');
});

test('txnRowHtml: só o modo compacto do Dashboard põe tooltip no badge de transferência', () => {
  const t = { date: '2026-08-02', amount: -100, description: 'Pix', transferAccount: 'Poupança' };
  const compacto = txnRowHtml(t, { showCategory: false, categoryIcon: true });
  assert.match(compacto, /<span class="txn-cat txn-transfer" role="img" aria-label="para Poupança" data-tooltip="para Poupança">/);
  const contas = txnRowHtml(t);
  assert.ok(!contas.includes('data-tooltip'),
    'fora do modo compacto o badge não é alvo de tooltip (Transações/Contas)');
});

test('txnRowHtml: categoryIcon sem categoria ou sem emoji mantém a célula vazia', () => {
  const semCategoria = txnRowHtml(
    { date: '2026-08-02', amount: -100, description: 'Sem categoria' },
    { showCategory: false, categoryIcon: true },
  );
  assert.match(semCategoria, /<span class="txn-cat"><\/span>/);
  assert.ok(!semCategoria.includes('cat-ico'));
  const semEmoji = txnRowHtml(
    { date: '2026-08-02', amount: -100, description: 'Sem emoji', categoryName: 'Mercado' },
    { showCategory: false, categoryIcon: true },
  );
  assert.match(semEmoji, /<span class="txn-cat"><\/span>/);
  assert.ok(!semEmoji.includes('cat-ico'));
});

test('txnRowHtml: categoria visível sem emoji ganha inicial compactável e tooltip', () => {
  const row = txnRowHtml(
    { date: '2026-08-02', amount: -100, description: 'Compra', categoryName: 'Mercado' },
    { categoryIcon: true },
  );
  assert.match(row, /class="txn-cat cat-initial" role="img" aria-label="Mercado" data-tooltip="Mercado"/);
  assert.match(row, /class="cat-initial-glyph" aria-hidden="true">M<\/span>/);
  assert.match(row, /class="ico-txt">Mercado<\/span>/);
});

// ─── agendamentos ──────────────────────────────────────────────────────────────

test('lateSeverity: >7 dias é crítico, ≤7 é atenção, 1 dia é singular', () => {
  assert.deepEqual(lateSeverity(1), { cls: 'pill--warn', label: '1 dia' });
  assert.deepEqual(lateSeverity(7), { cls: 'pill--warn', label: '7 dias' });
  assert.deepEqual(lateSeverity(8), { cls: 'pill--bad', label: '8 dias' });
  assert.deepEqual(lateSeverity(undefined), { cls: 'pill--warn', label: '0 dias' });
});

test('schedStatusBadge: atraso, pago e pendente — mesma regra, pele configurável', () => {
  assert.equal(schedStatusBadge({ daysLate: 9 }),
    '<span class="sched-label pill--bad">9 dias</span>');
  assert.equal(schedStatusBadge({ daysLate: 9 }, { cls: 'pill pill--sm' }),
    '<span class="pill pill--sm pill--bad">9 dias</span>');
  assert.equal(schedStatusBadge({ status: 'paid' }),
    '<span class="sched-label sched-label--paid">pago</span>');
  assert.equal(schedStatusBadge({ status: 'pending' }),
    '<span class="sched-label sched-label--pending">pendente</span>');
  assert.equal(schedStatusBadge({}), '');
});

test('schedStatusBadge: atraso vence status — um item atrasado nunca lê como pendente comum', () => {
  assert.match(schedStatusBadge({ status: 'pending', daysLate: 3 }), /3 dias/);
});

// ─── legenda ───────────────────────────────────────────────────────────────────

test('legendHtml: ponto, traço tracejado, esbatido e texto puro', () => {
  assert.equal(legendHtml([{ label: 'Investimentos', color: '#219e68' }]),
    '<span class="rpt-leg"><span class="rpt-dot" style="background:#219e68"></span>'
    + '<span class="rpt-leg-lbl">Investimentos</span></span>');
  assert.match(legendHtml([{ label: 'Meta: 20%/mês', dash: true }]),
    /tl-leg-sw--dash" style="border-top-color:var\(--muted\)"/);
  assert.match(legendHtml([{ label: 'Projeção', color: 'var(--red-h)', faded: true }]),
    /background:var\(--red-h\);opacity:\.38/);
  assert.equal(legendHtml([{ label: '* mês parcial' }]),
    '<span class="rpt-leg"><span class="rpt-leg-lbl">* mês parcial</span></span>');
});

test('legendHtml: swatch hachurado veste a cor da entidade, não uma cor de status', () => {
  // Resgate é fonte, não uso: textura diz a direção, cor diz quem é. Trocar a
  // cor faria a parcela mudar de identidade entre a barra e o gráfico abaixo.
  const html = legendHtml([{ label: 'Reserva', color: 'var(--seg-res)', hatch: true }]);
  assert.match(html, /class="rpt-dot rpt-dot--hatch" style="--sw:var\(--seg-res\)"/);
  assert.equal(html.includes('background:'), false);
});

test('legendHtml: tooltip explica a série sem ocupar a linha', () => {
  const html = legendHtml([{
    label: 'Não alocado', color: 'var(--seg-free)',
    tooltip: 'receita-base menos o uso realizado',
  }]);
  assert.match(html, /data-tooltip="receita-base menos o uso realizado"/);
});

test('legendHtml: itens falsy somem — o chamador usa `cond && {...}`', () => {
  assert.equal(legendHtml([
    { label: 'A', color: '#000' },
    false,
    null,
    undefined,
    { label: 'B', color: '#fff' },
  ]).match(/class="rpt-leg"/g).length, 2);
  assert.equal(legendHtml([]), '');
  assert.equal(legendHtml(undefined), '');
});

test('legendHtml: rótulo é escapado', () => {
  assert.ok(!legendHtml([{ label: '<img src=x>' }]).includes('<img'));
});

test('legendHtml: o valor não leva .prv — dinheiro é mascarado automaticamente', () => {
  // Percentual de legenda precisa continuar visível (escopo: só dinheiro). O
  // dinheiro da legenda sempre tem R$/US$ e o motor cobre sem marca explícita.
  const html = legendHtml([{ label: 'Poupança', value: 'R$ 10,00' }]);
  assert.match(html, /<span class="rpt-leg-val">R\$ 10,00<\/span>/);
  assert.equal(html.includes('rpt-leg-val prv'), false);
});

// ─── infoIcon ──────────────────────────────────────────────────────────────────

test('infoIcon aceita nome acessível próprio, e mantém o default', () => {
  const semLabel = infoIcon('Como se calcula.');
  assert.match(semLabel, /aria-label="Referência"/);

  const comLabel = infoIcon('URL do servidor.', 'Sobre Servidor');
  assert.match(comLabel, /aria-label="Sobre Servidor"/);
  assert.match(comLabel, /data-tooltip="URL do servidor\./);
});

test('infoIcon escapa o nome acessível', () => {
  const html = infoIcon('t', 'Sobre "Aspas" & cia');
  assert.ok(!html.includes('"Aspas"'), 'aspas cruas quebrariam o atributo');
  assert.match(html, /&amp;/);
});

test('gradeCellHtml: célula nula mantém o motivo no tooltip', () => {
  assert.equal(
    gradeCellHtml(null, 'plain', '', 'capacidade definida mês a mês'),
    '<div class="grade-td prv" role="cell" data-tooltip="capacidade definida mês a mês">—</div>',
  );
});

// ─── chartCard ────────────────────────────────────────────────────────────────

test('chartCard: after é emitido depois do chart-card e antes da legenda', () => {
  const html = chartCard({
    title: 'Transferências',
    canvasId: 'xf-canvas',
    ariaLabel: 'Transferências por mês',
    after: '<details class="glist-more" id="after-marker">composição</details>',
    legend: [{ label: 'x', color: '#000' }],
  });
  const canvasIdx = html.indexOf('xf-canvas');
  const closeIdx  = html.indexOf('</div>', html.indexOf('</canvas>'));
  const afterIdx  = html.indexOf('after-marker');
  const legendIdx = html.indexOf('rpt-legend');
  assert.ok(canvasIdx >= 0 && afterIdx > closeIdx,
    'o after tem que ficar FORA do .chart-card (depois do </div> que fecha o canvas)');
  assert.ok(legendIdx > afterIdx, 'a legenda continua depois do after');
});

// ─── paginação ────────────────────────────────────────────────────────────────

const { paginationWindow, paginationControls } = require('../web/components.js');

test('paginationWindow: corta em páginas cheias e a última leva a sobra', () => {
  assert.deepEqual(paginationWindow(27, 0, 15),
    { page: 0, pages: 2, from: 1, to: 15, hasPrevious: false, hasNext: true });
  assert.deepEqual(paginationWindow(27, 1, 15),
    { page: 1, pages: 2, from: 16, to: 27, hasPrevious: true, hasNext: false });
});

test('paginationWindow: total exato de páginas não cria página vazia', () => {
  assert.deepEqual(paginationWindow(30, 1, 15),
    { page: 1, pages: 2, from: 16, to: 30, hasPrevious: true, hasNext: false });
});

test('paginationWindow: total zero e total que cabe numa página', () => {
  assert.deepEqual(paginationWindow(0, 0, 15),
    { page: 0, pages: 1, from: 1, to: 0, hasPrevious: false, hasNext: false });
  assert.deepEqual(paginationWindow(15, 0, 15),
    { page: 0, pages: 1, from: 1, to: 15, hasPrevious: false, hasNext: false });
});

test('paginationWindow: página fora da faixa é presa na borda, sem from/to invertidos', () => {
  assert.equal(paginationWindow(27, 9, 15).page, 1);
  assert.equal(paginationWindow(27, 9, 15).to, 27);
  assert.equal(paginationWindow(27, -3, 15).page, 0);
  assert.equal(paginationWindow(27, -3, 15).from, 1);
  assert.equal(paginationWindow(27, NaN, 15).page, 0, 'NaN cai na primeira página');
  assert.equal(paginationWindow(5, 0, 0).pages, 5, 'tamanho 0 vira 1 (sem divisão por zero)');
});

test('paginationControls: sem controles quando o total cabe numa página', () => {
  const base = {
    size: 15, attr: 'prj-go', controls: 'fc-prj-table',
    label: 'Páginas', previous: 'Anterior', next: 'Próxima', status: '1–15 de 15',
  };
  assert.equal(paginationControls({ ...base, count: 15 }), '');
  assert.equal(paginationControls({ ...base, count: 0 }), '');
});

test('paginationControls: markup acessível compartilhado por Insights e Projeção', () => {
  const html = paginationControls({
    count: 27, size: 15, attr: 'prj-go', controls: 'fc-prj-table',
    label: 'Páginas do saldo', previous: 'Anterior', next: 'Próxima', status: '1–15 de 27',
  });
  assert.match(html, /class="ins-pagination"/);
  assert.match(html, /role="group" aria-label="Páginas do saldo"/);
  assert.match(html, /data-prj-go="-1" aria-controls="fc-prj-table" disabled>Anterior</);
  assert.match(html, /<span class="ins-page-status" role="status" aria-live="polite" aria-atomic="true">1–15 de 27<\/span>/);
  assert.match(html, /data-prj-go="1" aria-controls="fc-prj-table">Próxima</);
  assert.ok(!html.includes('data-prj-go="1" aria-controls="fc-prj-table" disabled'),
    'a primeira página não começa com Próxima desabilitada');
});

test('paginationControls: rótulos externos são escapados', () => {
  const html = paginationControls({
    count: 2, size: 1, attr: 'x', controls: 't"id',
    label: '<Páginas>', previous: 'A & B', next: 'C', status: '1–1 de 2',
  });
  assert.match(html, /aria-label="&lt;Páginas&gt;"/);
  assert.match(html, /A &amp; B/);
  assert.match(html, /aria-controls="t&quot;id"/);
});

// ─── tooltips da grade em blocos ────────────────────────────────────────────

test('gradeShareTip: valor e base na composição, percentual no resultado', () => {
  const { gradeShareTip } = require('../web/components.js');
  const tip = gradeShareTip('fixos', 400000, { label: 'Jul/26', receita: 1000000, despesa: 800000 });
  const [composition, result] = tip.replace(/\u00a0/g, ' ').split('\n\n');
  assert.match(composition, /Jul\/26/);
  assert.match(composition, /R\$ 4\.000,00/);
  assert.match(composition, /R\$ 8\.000,00/);
  assert.match(composition, /despesa/);
  assert.match(result, /50%/);
  assert.equal(tip.replace(/\u00a0/g, ' ').split('\n\n').length, 2);
});

test('gradeShareTip: zero explícito continua e base ausente vira nota, não zero', () => {
  const { gradeShareTip } = require('../web/components.js');
  const zero = gradeShareTip('res', 0, { label: 'Ago/26', receita: 1000000, despesa: 800000 });
  assert.match(zero.replace(/\u00a0/g, ' '), /R\$ 0,00/);
  const semBase = gradeShareTip('inv', 50000, { label: 'Set/26', receita: null, despesa: null });
  const text = semBase.replace(/\u00a0/g, ' ');
  assert.match(text, /R\$ 500,00/);
  assert.doesNotMatch(text, /indisponível.*R\$ 0,00/);
  assert.match(text.split('\n\n').at(-1), /indisponível/i);
});

test('gradeShareTip: itens fora do cenário e saldo da Reserva entram no tooltip', () => {
  const { gradeShareTip } = require('../web/components.js');
  const tip = gradeShareTip('res', 40000, { label: 'Jul/26', receita: 1000000, despesa: 800000 }, {
    notes: ['R$ 120,00 fora do cenário'], reserve: true, reservaSaldo: -50000,
  }).replace(/\u00a0/g, ' ');
  const [, result, notes] = tip.split('\n\n');
  assert.match(result, /4% da receita de Jul\/26 · saldo no fechamento: −R\$ 500,00/);
  assert.match(notes, /fora do cenário/);
  const semSaldo = gradeShareTip('res', 40000, { label: 'Jul/26', receita: 1000000, despesa: 800000 }, {
    reserve: true, reservaSaldo: null,
  }).replace(/\u00a0/g, ' ');
  assert.match(semSaldo, /saldo no fechamento: indisponível/);
  assert.doesNotMatch(semSaldo, /R\$ 0,00/);
});

test('gradeFreeTip: mês e valor na composição; referência no resultado; ausência vira nota', () => {
  const { gradeFreeTip } = require('../web/components.js');
  const tip = gradeFreeTip(970000, -5000, { label: 'orçado', missing: 'sem orçamento' }, 'Jul/26')
    .replace(/\u00a0/g, ' ');
  const [composition, result] = tip.split('\n\n');
  assert.match(composition, /Jul\/26/);
  assert.match(composition, /\+R\$ 9\.700,00/);
  assert.match(result, /orçado: −R\$ 50,00/);

  const semRef = gradeFreeTip(0, null, { label: 'projetado', missing: 'sem projeção' }, 'Ago/26')
    .replace(/\u00a0/g, ' ');
  assert.match(semRef.split('\n\n')[0], /R\$ 0,00/);
  assert.match(semRef.split('\n\n').at(-1), /sem projeção/);
});

test('gradeReservaTip: saldo da Reserva vira bloco de nota, sem transformar ausência em zero', () => {
  const { gradeReservaTip } = require('../web/components.js');
  const comSaldo = gradeReservaTip('R$ 40,00 · 4% da receita', -50000).replace(/\u00a0/g, ' ');
  assert.match(comSaldo.split('\n\n').at(-1), /saldo no fechamento: −R\$ 500,00/);
  const semSaldo = gradeReservaTip('R$ 40,00 · 4% da receita', null).replace(/\u00a0/g, ' ');
  assert.match(semSaldo.split('\n\n').at(-1), /saldo no fechamento: indisponível/);
  assert.doesNotMatch(semSaldo, /R\$ 0,00/);
});

// ─── linha unificada: Dashboard e Transações ────────────────────────────────────

const usdOff = { amount: -2500, accountName: 'Wise USD', currency: 'USD', offBudget: true };

test('txnLineBadge: emoji da categoria vence', () => {
  const html = txnLineBadge({ amount: -1, categoryName: '🛒 Mercado' });
  assert.match(html, /class="txn-cat"/);
  assert.match(html, /🛒/);
});

test('txnLineBadge: transferência mostra a contraparte, mesmo com categoria técnica', () => {
  const html = txnLineBadge({ amount: -1, transferAccount: 'Poupança', categoryName: '🛒 X' });
  assert.match(html, /txn-transfer/);
  assert.match(html, /para Poupança/);
});

test('txnLineBadge: USD sem categoria vira bandeira com tooltip da conta em dólar', () => {
  const html = txnLineBadge(usdOff, { cls: 'dash-today-icon' });
  assert.match(html, /class="dash-today-icon"/);
  assert.match(html, /🇺🇸/);
  assert.match(html, /data-tooltip="Conta em dólar \(USD\)"/);
  assert.doesNotMatch(html, /sem categoria/);
});

test('txnLineBadge: BRL sem categoria mostra o aviso', () => {
  const html = txnLineBadge({ amount: -1, accountName: 'Conta B', currency: 'BRL' });
  assert.match(html, /txn-cat--warn/);
  assert.match(html, /sem categoria/);
});

test('txnLineBadge: categoria sem emoji usa a inicial só quando pedido', () => {
  const t = { amount: -1, categoryName: 'Saúde' };
  assert.match(txnLineBadge(t, { initial: true }), /cat-initial/);
  assert.doesNotMatch(txnLineBadge(t), /cat-initial/);
  assert.match(txnLineBadge(t), /Saúde/);
});

test('txnScopeHtml: fora do orçamento sempre; "USD" só quando não há bandeira', () => {
  const withFlag = txnScopeHtml(usdOff);
  assert.match(withFlag, /trx-scope--off">fora do orçamento</);
  assert.doesNotMatch(withFlag, />USD</);
  const categorized = txnScopeHtml({ ...usdOff, categoryName: '🛒 Mercado' });
  assert.match(categorized, />USD</);
  assert.equal(txnScopeHtml({ amount: 1, accountName: 'Conta B' }), '');
});

test('txnDescription: descrição → favorecido (se pedido) → transferência → travessão', () => {
  assert.equal(txnDescription({ description: 'Café', payeeName: 'Padaria' }, { payeeFallback: true }), 'Café');
  assert.equal(txnDescription({ payeeName: 'Padaria' }, { payeeFallback: true }), 'Padaria');
  assert.equal(txnDescription({ payeeName: 'Padaria' }), '—');
  assert.equal(txnDescription({ transferAccount: 'X', payeeName: 'Padaria' }), 'Transferência');
  assert.equal(txnDescription({ description: '' }, { payeeFallback: true }), '—');
});

test('pagamento de dívida classificado como despesa mostra a categoria, não o selo de transferência', () => {
  const pagamento = { date: '2026-08-02', amount: -45000, description: 'Parcela', categoryName: 'Juros',
    transferAccount: 'Empréstimo Fictício', flowKind: 'despesa' };
  for (const html of [txnRowHtml(pagamento), txnLineBadge(pagamento)]) {
    assert.doesNotMatch(html, /txn-transfer/);
    assert.match(html, /Juros/);
  }
});

// Coluna de largura fixa não comporta "dd/MM/aaaa": data de outro ano só pela
// célula compartilhada. Ficam de fora as classes de largura livre.
test('nenhuma célula de data escreve fmtDayMonth direto no HTML', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const web = path.join(__dirname, '..', 'web');
  const celula = /class="(?!uncat-date|conc-tx-date)(?:cell-mut|[\w-]*-date)\b[^"]*"[^\n]{0,20}fmtDayMonth\(/;
  const achados = fs.readdirSync(web, { recursive: true }).map(String)
    .filter(file => file.endsWith('.js'))
    .flatMap(file => fs.readFileSync(path.join(web, file), 'utf8').split('\n')
      .flatMap((line, i) => celula.test(line) ? [`${file}:${i + 1}`] : []));
  assert.deepEqual(achados, [], 'use dateCellHtml (web/components.js)');
});

test('dateCellHtml: ano só no tooltip quando difere; sem data, travessão', () => {
  const { dateCellHtml } = require('../web/components.js');
  const ano = new Date().getFullYear();
  assert.equal(dateCellHtml(`${ano}-08-02`, 'x'), '<span class="x">02/08</span>');
  assert.equal(dateCellHtml(`${ano + 1}-08-02`, 'x'),
    `<span class="x" data-tooltip="02/08/${ano + 1}">02/08</span>`);
  assert.equal(dateCellHtml(null, 'x'), '<span class="x">—</span>');
});
