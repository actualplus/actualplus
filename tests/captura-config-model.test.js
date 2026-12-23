'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../web/captura-config-model.js');
const { createLocaleContext } = require('../lib/i18n.js');

const CONTAS = [
  { id: 'acc-1', rotulo: 'Conta B', papel: 'cartao' },
  { id: 'acc-2', rotulo: 'Conta Corrente A', papel: 'corrente' },
];

test('estado vazio explica o que fazer, sem inventar token', () => {
  const html = M.panelHtml({ tokens: [], cartoes: [], pendentes: [], contas: CONTAS }, null, 'https://actual.example/api/captura');
  assert.match(html, /Nenhum token/);
  assert.match(html, /Nenhum cartão mapeado/);
  assert.match(html, /Nada a classificar/);
  assert.match(html, /https:\/\/actual\.example\/api\/captura/);
  assert.match(html, /Bearer/);
  assert.doesNotMatch(html, /cp_[A-Za-z0-9_-]{20}/, 'o painel não pode conter um token');
});

test('lista de tokens mostra rótulo e datas, e nunca o hash', () => {
  const html = M.tokensHtml([{ id: 't1', label: 'iPhone do dia a dia', createdAt: '2026-09-20T15:00:00.000Z',
    lastUsedAt: '2026-09-20T16:00:00.000Z', revokedAt: null }]);
  assert.match(html, /iPhone do dia a dia/);
  assert.match(html, /Último uso em/);
  assert.match(html, /data-token-id="t1"/);
  assert.doesNotMatch(html, /hash/);
  const nunca = M.tokensHtml([{ id: 't2', label: 'Novo', createdAt: '2026-09-20T15:00:00.000Z', lastUsedAt: null, revokedAt: null }]);
  assert.match(nunca, /Ainda não usado/);
});

test('token recém-criado aparece uma vez, em campo somente leitura e com botão de copiar', () => {
  const html = M.createdTokenHtml({ token: 'cp_abcdefghijklmnopqrstuvwxyz012345', label: 'iPhone' });
  assert.match(html, /readonly/);
  assert.match(html, /cp_abcdefghijklmnopqrstuvwxyz012345/);
  assert.match(html, /data-captura="copy"/);
  assert.match(html, /não aparece de novo/);
});

test('valor alto fica compacto com o exato no tooltip; valor comum fica exato', () => {
  const alto = M.amountHtml(-123456789);
  assert.match(alto, /data-tooltip="Valor exato: R\$\s?1\.234\.567,89"/);
  assert.doesNotMatch(alto, />R\$\s?1\.234\.567,89<\/span>/);
  assert.match(alto, />R\$\s?1,2\s?mi</);
  const comum = M.amountHtml(-123456);
  assert.match(comum, /R\$\s?1\.234,56/);
  assert.doesNotMatch(comum, /tooltip/);
});

test('item a classificar mostra motivo, data do aparelho e ação de mapear e lançar', () => {
  const html = M.pendingHtml([{
    id: 'p1', valor: -1234, estabelecimento: 'Padaria', cartao: 'Cartão Roxo', nome: 'Ana',
    dia: '2026-09-19', recebidoEm: '2026-09-20T15:00:00.000Z', motivo: 'cartao-sem-mapeamento',
  }], CONTAS);
  assert.match(html, /Padaria/);
  assert.match(html, /Motivo: cartão sem conta mapeada/);
  assert.match(html, /19\/09/);
  assert.match(html, /data-pending-id="p1"/);
  assert.match(html, /Mapear e lançar/);
  assert.match(html, /value="acc-1"/);
});

test('texto do iPhone é escapado antes de virar HTML', () => {
  const html = M.pendingHtml([{
    id: 'p1', valor: -1234, estabelecimento: '<img src=x onerror=alert(1)>', cartao: '"Conta B"',
    nome: '<script>', dia: null, recebidoEm: '2026-09-20T15:00:00.000Z', motivo: 'data-futura',
  }], CONTAS);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /Sem data do aparelho/);
});

test('o painel tem os três assuntos e o formulário de mapeamento', () => {
  const html = M.panelHtml({
    tokens: [{ id: 't1', label: 'iPhone', createdAt: '2026-09-20T15:00:00.000Z', lastUsedAt: null, revokedAt: null }],
    cartoes: [{ cartao: 'Cartão Roxo', contaId: 'acc-1', contaNome: 'Conta B', createdAt: '2026-09-20T15:00:00.000Z' }],
    pendentes: [],
    contas: CONTAS,
  }, null, 'https://actual.example/api/captura');
  for (const texto of ['Aparelhos', 'Cartões da Wallet', 'A classificar', 'Como montar o Atalho', 'Limitações']) {
    assert.match(html, new RegExp(texto));
  }
  assert.match(html, /data-captura="map"/);
  assert.match(html, /data-captura="remove-card"/);
});

test('erro desconhecido não vaza chave crua para a tela', () => {
  assert.equal(M.errorMessage('XPTO'), 'Falha inesperada.');
  assert.equal(M.errorMessage('load'), 'Não foi possível carregar a captura.');
});

test('guia campo a campo mostra a propriedade da Entrada do Atalho e a data ISO', () => {
  const html = M.fieldsHtml();
  for (const campo of ['origem', 'valor', 'estabelecimento', 'cartao', 'nome', 'data']) {
    assert.match(html, new RegExp('<code>' + campo + '</code>'));
  }
  assert.doesNotMatch(html, /<code>id<\/code>/, 'o Atalho não monta mais o id da compra');
  assert.match(html, /Entrada do Atalho → propriedade de valor \(provável Valor\/Amount\)/);
  assert.match(html, /Entrada do Atalho → propriedade do favorecido \(provável Estabelecimento\/Merchant\)/);
  assert.match(html, /Entrada do Atalho → propriedade do cartão \(provável Cartão\/Card\)/);
  assert.match(html, /Data Atual → Formatar Data → ISO 8601/);
  assert.match(html, /Gere uma vez e reenvie igual/);
});

test('roteiro offline manda conferir os resultados e mantém as recusadas no arquivo', () => {
  const pt = M.instructionsHtml('https://actual.example/api/captura', '');
  assert.match(pt, /resultados/);
  assert.match(pt, /ok/);
  assert.match(pt, /recusadas/i);
  assert.doesNotMatch(pt, /apague o arquivo/i);
  const en = M.createForLocale(createLocaleContext('en')).instructionsHtml('https://actual.example/api/captura', '');
  assert.match(en, /resultados/);
  assert.match(en, /rejected/i);
  assert.doesNotMatch(en, /delete the file/i);
});

test('guia principal usa o fluxo do iOS 27 e cita o caminho antigo como alternativa', () => {
  const pt = M.instructionsHtml('https://actual.example/api/captura', '');
  assert.match(pt, /Novo Atalho/);
  assert.match(pt, /Carteira/);
  assert.match(pt, /Adicionar Gatilho/);
  assert.match(pt, /iOS 17.26/);
  const en = M.createForLocale(createLocaleContext('en')).instructionsHtml('https://actual.example/api/captura', '');
  assert.match(en, /New Shortcut/);
  assert.match(en, /Wallet/);
  assert.match(en, /iOS 17.26/);
});

test('URL e cabeçalho aparecem com botões de copiar', () => {
  const html = M.instructionsHtml('https://actual.example/api/captura', '');
  assert.match(html, /id="cfg-captura-url">https:\/\/actual\.example\/api\/captura</);
  assert.match(html, /Authorization: Bearer SEU_TOKEN/);
  assert.equal((html.match(/data-captura="copy-value"/g) || []).length, 2);
  assert.match(html, /data-copy-target="#cfg-captura-url"/);
  assert.match(html, /data-copy-target="#cfg-captura-header"/);
});

test('painel oferece o download do Atalho pronto antes do guia', () => {
  const html = M.panelHtml({ tokens: [], cartoes: [], pendentes: [], contas: CONTAS }, null, 'https://actual.example/api/captura');
  assert.match(html, /href="\/atalhos\/actualplus-captura\.shortcut"/);
  assert.match(html, /Baixar Atalho pronto/);
  assert.match(html, /Adicionar Atalho/);
  assert.match(html, /Qualquer Cartão/);
  assert.ok(html.indexOf('Baixar Atalho pronto') < html.indexOf('Como montar o Atalho'),
    'o download vem acima do guia');
});

test('download do Atalho pronto em inglês usa o mesmo arquivo e o passo a passo traduzido', () => {
  const en = M.createForLocale(createLocaleContext('en'));
  const html = en.panelHtml({ tokens: [], cartoes: [], pendentes: [], contas: CONTAS }, null, 'https://actual.example/api/captura');
  assert.match(html, /href="\/atalhos\/actualplus-captura\.shortcut"/);
  assert.match(html, /Download ready-made Shortcut/);
  assert.match(html, /tap Add Shortcut/);
  assert.match(html, /Any Card/);
});

test('atalho pronto só aparece quando há link do iCloud validado no estado', () => {
  const sem = M.installHtml('');
  assert.equal(sem, '');
  const com = M.installHtml('https://www.icloud.com/shortcuts/abc123');
  assert.match(com, /href="https:\/\/www\.icloud\.com\/shortcuts\/abc123"/);
  assert.match(com, /Instalar Atalho pronto/);
  assert.match(com, /Perguntas de Importação/);
});

test('guia e instalação em inglês usam os mesmos caminhos do iPhone', () => {
  const en = M.createForLocale(createLocaleContext('en'));
  const html = en.fieldsHtml();
  assert.match(html, /Shortcut Input → amount property \(likely Amount\/Valor\)/);
  assert.match(html, /Shortcut Input → merchant property \(likely Merchant\/Estabelecimento\)/);
  assert.match(html, /Current Date → Format Date → ISO 8601/);
  assert.match(html, /Generate it once and resend it unchanged/);
  assert.doesNotMatch(html, /<code>id<\/code>/, 'the Shortcut no longer builds the purchase id');
  assert.match(en.installHtml('https://www.icloud.com/shortcuts/abc'), /Install ready-made Shortcut/);
  assert.match(en.installHtml('https://www.icloud.com/shortcuts/abc'), /Import Questions/);
  assert.equal((en.instructionsHtml('https://actual.example/api/captura', '').match(/data-captura="copy-value"/g) || []).length, 2);
});

test('link do atalho é escapado antes de virar HTML', () => {
  const html = M.installHtml('https://www.icloud.com/shortcuts/x" onmouseover="alert(1)');
  assert.doesNotMatch(html, /onmouseover="alert/);
  assert.match(html, /&quot; onmouseover=&quot;alert\(1\)/);
});
