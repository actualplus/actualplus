'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rodarLintLocal, contarDiagnosticos } = require('../scripts/lint-catraca.js');
const { analisar, MENSAGEM } = require('../scripts/lint/html-escape.js');

/**
 * Grava os arquivos num projeto descartável e devolve o que a regra acusou.
 * @param {Record<string, string>} arquivos caminho → fonte
 */
function acusar(arquivos) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-html-'));
  try {
    for (const [rel, codigo] of Object.entries(arquivos)) {
      fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), codigo + '\n');
    }
    return analisar(dir).map(d => ({
      arquivo: d.filename, linha: d.labels[0].span.line, coluna: d.labels[0].span.column,
      mensagem: d.message,
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Cada caso vira um módulo isolado em `web/`. @param {Record<string, string>} casos */
function contar(casos) {
  const nomes = Object.keys(casos);
  const arquivos = Object.fromEntries(nomes.map((nome, i) =>
    [`web/c${i}.js`, `${casos[nome]}\nmodule.exports = {};`]));
  const achados = acusar(arquivos);
  return Object.fromEntries(nomes.map((nome, i) =>
    [nome, achados.filter(a => a.arquivo === `web/c${i}.js`).length]));
}

const ESC = "function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')"
  + ".replace(/>/g, '&gt;').replace(/\"/g, '&quot;').replace(/'/g, '&#39;'); }\n";

test('acusa texto de fora, qualquer que seja o nome ou o caminho até o HTML', () => {
  const casos = {
    'campo fora de qualquer lista': 'function f(row) { return `<b>${row.apelido}</b>`; }',
    'nome que parece seguro': 'function f(row) { return `<b>${row.payeeRow}</b>`; }',
    'String() não escapa': 'function f(row) { return `<b>${String(row.total)}</b>`; }',
    'variável intermediária': 'function f(row) { const x = row.memo; return `<b>${x}</b>`; }',
    'ternário': "function f(row) { return `<b>${row.ok ? row.memo : ''}</b>`; }",
    'ou': "function f(row) { return `<b>${row.memo || '—'}</b>`; }",
    'interrogação dupla': "function f(row) { return `<b>${row.memo ?? ''}</b>`; }",
    'map e join': "function f(rows) { return `<ul>${rows.map(r => `<li>${r.memo}</li>`).join('')}</ul>`; }",
    'lista montada com push': "function f(r) { const p = []; p.push(r.memo); return `<b>${p.join('')}</b>`; }",
    'concatenação': "function f(row) { return '<b>' + row.memo + '</b>'; }",
    'atributo sem tag': 'function f(row) { return ` data-nome="${row.memo}"`; }',
    'innerHTML': "function f(el, row) { el.innerHTML = 'Olá ' + row.memo; }",
    'insertAdjacentHTML': "function f(el, row) { el.insertAdjacentHTML('beforeend', 'x' + row.memo); }",
    'parâmetro de helper local': 'function b(x) { return `<b>${x}</b>`; }\nfunction f(r) { return b(r.memo); }',
    'tradução com valor cru': "function f(t, r) { return `<b>${t('ola', { nome: r.memo })}</b>`; }",
    'tradução sem escape': "function f(t) { return `<b>${t('titulo')}</b>`; }",
    'método da plataforma não casa por nome': "const json = () => 'x';\nfunction f(r) { return `<b>${r.json()}</b>`; }",
    'leitura de propriedade de modelo': "function f(M, r) { return `<b>${M.ver(r).nota}</b>`; }",
    'propriedade de HTML pronto': 'function f(r) { return { valorHtml: r.memo }; }',
  };
  for (const [nome, n] of Object.entries(contar(casos))) {
    assert.ok(n > 0, `deveria acusar: ${nome}`);
  }
});

test('passa o que é provadamente seguro', () => {
  const casos = {
    'escape': `${ESC}function f(row) { return \`<b>\${esc(row.memo)}</b>\`; }`,
    'número e booleano': 'function f(row) { return `<b>${Number(row.n)} ${row.a.length} ${!row.b}</b>`; }',
    'união de literais': "/** @param {'alta'|'baixa'} nivel */\nfunction f(nivel) { return `<b class=\"${nivel}\">x</b>`; }",
    'tradução local que escapa': `${ESC}function f(c) { const t = k => esc(c.t(k)); return \`<b>\${t('a')}</b>\`; }`,
    'tradução escapada': `${ESC}const tx = (k, p) => esc(t(k, p));\nfunction f(r) { return \`<b>\${tx('a', r)}</b>\`; }`,
    'tabela constante': "const COR = { a: 'red' };\nfunction f(k) { return `<b class=\"${COR[k]}\">x</b>`; }",
    'lista constante': "const ABAS = [{ id: 'a' }];\nfunction f() { return ABAS.map(a => `<b id=\"${a.id}\">x</b>`).join(''); }",
    'HTML de função local': `${ESC}function b(x) { return \`<i>\${esc(x)}</i>\`; }\nfunction f(r) { return \`<b>\${b(r.memo)}</b>\`; }`,
    'texto sem HTML': 'function f(row) { return `olá ${row.memo}`; }',
    'seletor CSS': 'function f(el, id) { return el.querySelector(`[data-id="${id}"]`); }',
    'soma sem HTML': "function f(row) { return 'olá ' + row.memo; }",
  };
  for (const [nome, n] of Object.entries(contar(casos))) assert.equal(n, 0, `não deveria: ${nome}`);
});

const COMPLETO = ".replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')"
  + ".replace(/\"/g, '&quot;').replace(/'/g, '&#39;')";
const MAPA = "const M = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' };\n";
const html = expr => `function f(row) { return \`<b>\${${expr}}</b>\`; }`;

/** Todos os `ruins` devem ser acusados e nenhum dos `bons`. */
function conferir(ruins, bons) {
  for (const [nome, n] of Object.entries(contar(ruins))) assert.ok(n > 0, `deveria acusar: ${nome}`);
  for (const [nome, n] of Object.entries(contar(bons))) assert.equal(n, 0, `não deveria: ${nome}`);
}

const com = corpo => `${ESC}function f(row, x) { ${corpo} }`;

test('toda forma de gravar propriedade HTML segue a origem do valor', () => {
  conferir({
    'variável com sufixo Html': com('const detailHtml = row.memo; return { html: detailHtml };'),
    'propriedade abreviada': com('const detailHtml = row.memo; return { detailHtml };'),
    'abreviada html': com('const html = row.memo; return { html };'),
    'chave entre aspas': com("return { 'html': row.memo };"),
    'chave computada literal': com("return { ['detailHtml']: row.memo };"),
    'atribuição': com('x.detailHtml = row.memo;'),
    'atribuição por colchete': com("x['detailHtml'] = row.memo;"),
    'concatena no que já existe': com('x.html += row.memo;'),
    'atribuição condicional': com('x.html ||= row.memo;'),
    'innerHTML por colchete': com("x['innerHTML'] = row.memo;"),
    'por desestruturação': com('[x.detailHtml] = [row.memo];'),
    'campo de classe': 'const v = process.env.X;\nclass A { detailHtml = v; }',
    'método do objeto': com('return { detailHtml() { return row.memo; } };'),
    'get do objeto': com('return { get detailHtml() { return row.memo; } };'),
    'função escrita no lugar': com('return { detailHtml: () => row.memo };'),
  }, {
    'variável com sufixo já escapada': com('const aHtml = esc(row.memo); return { html: aHtml };'),
    'abreviada escapada': com('const aHtml = esc(row.memo); return { aHtml };'),
    'atribuição escapada': com('x.aHtml = esc(row.memo); x.aHtml += esc(row.b);'),
    'exporta função': 'function legendHtml(a) { return a; }\nfunction f() { return { legendHtml: legendHtml }; }',
    'exporta função abreviada': 'function legendHtml(a) { return a; }\nfunction f() { return { legendHtml }; }',
    'método que escapa': com('return { aHtml() { return esc(row.memo); } };'),
    'leitura por desestruturação': com('let html; ({ html } = row); return html.length;'),
  });
});

test('forma não reconhecida não vira segura', () => {
  conferir({
    'get lido pelo nome': com('const o = { get n() { return row.memo; } }; return `<b>${o.n}</b>`;'),
    'método lido sem chamar': com('const o = { n() { return row.memo; } }; return `<b>${o.n}</b>`;'),
    'chave computada': com('const o = { [row.k]: row.memo }; return `<b>${o.a}</b>`;'),
    'chaves de um spread': com('const o = { ...row }; return `<b>${Object.keys(o)}</b>`;'),
    'atribuição lógica como valor': com('let a; return `<b>${a ||= row.memo}</b>`;'),
    'soma atribuída como valor': com("let a = row.memo; return `<b>${a += 'x'}</b>`;"),
    'variável gravada por desestruturação': com('let a; ({ a } = row); return `<b>${a}</b>`;'),
    'variável de laço já declarada': com('let a; for (a of row.l) x.push(`<b>${a}</b>`);'),
    'lista interpolada direto': com('const p = []; p.push(row.memo); return `<b>${p}</b>`;'),
    'splice na lista': com("const p = []; p.splice(0, 0, row.memo); return `<b>${p.join('')}</b>`;"),
    'fill na lista': com("const p = [1]; p.fill(row.memo); return `<b>${p.join('')}</b>`;"),
    'parâmetro rest': "function j(...p) { return `<b>${p.join('')}</b>`; }\nfunction f(r) { return j('a', r.memo); }",
    'vetor inteiro no reduce': com("return `<b>${row.l.reduce((a, b, i, todos) => a + todos, '')}</b>`;"),
    'chave do Map no forEach': com('new Map(row.l).forEach((v, k) => x.push(`<b>${k}</b>`));'),
    'gerador': "function* g(v) { yield v; }\nfunction f(r) { return `<b>${g(r.memo)}</b>`; }",
    'size de texto de fora': com('return `<b>${row.size}</b>`;'),
    'escape que veio por parâmetro': 'function f(esc, row) { return `<b>${esc(row.memo)}</b>`; }',
  }, {
    'chaves fixas': com('const o = { a: 1, b: 2 }; return `<b>${Object.keys(o)}</b>`;'),
    'comparação': com('return `<b>${row.a === row.b} ${row.a - row.b}</b>`;'),
    'size de Set': com('return `<b>${new Set(row.l).size}</b>`;'),
    'rest escapado': `${ESC}function j(...p) { return \`<b>\${p.map(esc).join('')}</b>\`; }\nfunction f(r) { return j('a', r.memo); }`,
  });
});

test('retorno cru de função que também monta HTML não some entre arquivos', () => {
  const achados = acusar({
    'web/a.js': "function rotulo(r) { if (r.ok) return '<i>ok</i>'; return r.memo; }\nmodule.exports = { rotulo };",
    'web/b.js': "const { rotulo } = require('./a.js');\nfunction f(r) { return `<b>${rotulo(r)}</b>`; }\nmodule.exports = { f };",
  });
  assert.deepEqual(achados.map(a => a.arquivo), ['web/a.js']);
});

test('em email/, propriedade que o tema não declara não passa pelo nome do parâmetro', () => {
  const achados = acusar({
    'email/theme.js': "function getTheme() { return { cor: '#fff' }; }\n"
      + 'function card(t) { return `<p>${t.apelido}</p>`; }\nmodule.exports = { getTheme, card };',
  });
  assert.equal(achados.length, 1);
});

test('replace só conta como escape quando troca tudo por texto inofensivo', () => {
  const casos = contar({
    'troca outra marcação': html("row.name.replace(/<br>/g, ' ')"),
    'só a primeira ocorrência': html("row.name.replace(/</, '&lt;')"),
    'sem aspas, fura atributo': html("row.name.replace(/</g, '&lt;')"),
    'devolve o próprio caractere': html("row.name.replace(/[<\"']/g, '<')"),
    'valor de fora no lugar': html('row.name.replace(/[<"\']/g, row.x)'),
    'função devolve o trecho': html('row.name.replace(/[<"\']/g, c => c)'),
    'desfaz depois': html(`row.name${COMPLETO}.replace(/&lt;/g, '<')`),
    'abre tag com o texto': html(`row.name${COMPLETO}.replace(/\\[(\\w+)\\]/g, '<$1>')`),
    'acrescenta texto de fora depois': html(`row.name${COMPLETO}.replace(/TOKEN/g, row.x)`),
    'função de escape que não escapa': `function esc(s) { return s; }\n${html('esc(row.name)')}`,
    'CSS.escape não é de HTML': html('CSS.escape(row.name)'),
  });
  for (const [nome, n] of Object.entries(casos)) assert.ok(n > 0, `deveria acusar: ${nome}`);
  const seguros = contar({
    'cadeia completa': html(`row.name${COMPLETO}`),
    'classe e tabela': `${MAPA}${html('row.name.replace(/[&<>"\']/g, c => M[c])')}`,
    'replaceAll com texto': html("row.name.replaceAll('<', '&lt;').replaceAll('\"', '&quot;').replaceAll(\"'\", '&#39;')"),
    'quebra de linha depois': html(`row.name${COMPLETO}.replace(/\\n/g, '<br>')`),
    'negrito depois': html(`row.name${COMPLETO}.replace(/\\*(.+?)\\*/g, '<b>$1</b>')`),
    'escape do navegador': html('encodeURIComponent(row.name)'),
  });
  for (const [nome, n] of Object.entries(seguros)) assert.equal(n, 0, `não deveria: ${nome}`);
});

test('o retorno da função passada a replace é analisado', () => {
  const casos = contar({
    'replace': html("'TOKEN'.replace(/TOKEN/, () => row.name)"),
    'replaceAll': html("'TOKEN'.replaceAll('TOKEN', () => row.name)"),
    'função declarada': 'function f(row) { const troca = () => row.name; return `<b>${\'T\'.replace(/T/, troca)}</b>`; }',
  });
  for (const [nome, n] of Object.entries(casos)) assert.ok(n > 0, `deveria acusar: ${nome}`);
  const seguros = contar({
    'literal': html("'TOKEN'.replace(/TOKEN/, () => 'ok')"),
    'trecho de texto constante': html("'a b'.replace(/b/, m => m.toUpperCase())"),
  });
  for (const [nome, n] of Object.entries(seguros)) assert.equal(n, 0, `não deveria: ${nome}`);
});

test('nome de método ou função não basta: vale o receptor e o que devolve', () => {
  const casos = contar({
    'toLocaleString de texto': html('row.name.toLocaleString()'),
    'toLocaleString de lista': html('[row.name].toLocaleString()'),
    'format de objeto qualquer': html('row.tpl.format(row.name)'),
    'ListFormat devolve o texto': html("new Intl.ListFormat('pt').format([row.name])"),
    'toString de texto com hex': html("row.name.toString('hex')"),
    'formatador desconhecido': html('row.fmt.money(row.name)'),
    'formatador de outro nome': html('formatNome(row.name)'),
    'now de objeto qualquer': html('row.now()'),
    'método do projeto com nome da plataforma':
      'function f(row) { const api = { includes: () => row.name }; return `<b>${api.includes(\'a\')}</b>`; }',
    'método do projeto com nome de texto':
      'function f(row) { const api = { trim: () => row.name }; return `<b>${api.trim()}</b>`; }',
  });
  for (const [nome, n] of Object.entries(casos)) assert.ok(n > 0, `deveria acusar: ${nome}`);
  const seguros = contar({
    'número formatado': html('Number(row.n).toLocaleString()'),
    'data formatada': html('new Date(row.d).toLocaleString()'),
    'toFixed só existe em número': html('row.n.toFixed(2)'),
    'formatador do Intl': `const dia = new Intl.DateTimeFormat('pt');\n${html('dia.format(row.d)')}`,
    'bytes em hex': html("crypto.randomBytes(8).toString('hex')"),
    'formatador do projeto': `const money = v => Number(v).toFixed(2);\n${html('money(row.n)')}`,
  });
  for (const [nome, n] of Object.entries(seguros)) assert.equal(n, 0, `não deveria: ${nome}`);
});

test('aponta o trecho cru, uma vez, com a correção na mensagem', () => {
  const achados = acusar({
    'actual/novo.js': 'function f(row) {\n  const nome = row.memo;\n  const h = `<b>${nome}</b>`;\n  return `<p>${h}</p>`;\n}\nmodule.exports = { f };',
  });
  assert.deepEqual(achados, [{ arquivo: 'actual/novo.js', linha: 2, coluna: 16, mensagem: MENSAGEM }]);
  assert.match(MENSAGEM, /esc\(\).*escapeHtml\(\).*tx\(\)/);
});

test('tradução crua acusa a chamada e também cada valor cru dentro dela', () => {
  const casos = contar({
    'sem valor': "function f(c) { return `<b>${c.t('a')}</b>`; }",
    'com valor cru': "function f(c, r) { return `<b>${c.t('a', { nome: r.memo })}</b>`; }",
  });
  assert.deepEqual(casos, { 'sem valor': 1, 'com valor cru': 2 });
});

test('em email/, o tema declarado em getTheme passa e o resto dele é acusado', () => {
  const achados = acusar({
    'email/theme.js': "function getTheme(quote) { return { cor: { texto: '#fff' }, quote }; }\n"
      + 'function card(t) { return `<p style="color:${t.cor.texto}">\n${t.quote}</p>`; }\n'
      + 'module.exports = { getTheme, card };',
  });
  assert.equal(achados.length, 1);
});

test('exceção com motivo cala; sem motivo ou sem uso reprova', () => {
  const caso = comentario => acusar({
    'web/a.js': `${comentario}\nfunction f(r) { return \`<b>\${r.memo}</b>\`; }\nmodule.exports = { f };`,
  }).map(a => a.mensagem);
  assert.deepEqual(caso('// ap-lint-disable-next-line html-sem-escape -- HTML do servidor'), []);
  assert.match(caso('// ap-lint-disable-next-line html-sem-escape').join(), /Exceção sem motivo/);
  const semUso = acusar({
    'web/a.js': '// ap-lint-disable-next-line html-sem-escape -- nada aqui\nmodule.exports = {};',
  });
  assert.match(semUso[0].mensagem, /Exceção sem uso/);
});

test('a catraca soma a regra aos diagnósticos do oxlint', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-html-catraca-'));
  try {
    fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(dir, 'node_modules'));
    fs.mkdirSync(path.join(dir, 'web'));
    fs.writeFileSync(path.join(dir, 'web', 'a.js'),
      'function f(r) { return `<b>${r.memo}</b>`; }\nmodule.exports = { f };\n');
    const { contagem } = contarDiagnosticos(rodarLintLocal(dir));
    assert.equal(contagem['web/a.js']['html-sem-escape'], 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('atributo com valor interpolado exige aspas duplas, mesmo com escape', () => {
  conferir({
    'template escapado': com('return `<i title=\'${esc(row.memo)}\'>x</i>`;'),
    'concatenação escapada': com('return "<i title=\'" + esc(row.memo) + "\'>x</i>";'),
    'número': com('return `<i data-n=\'${Number(row.n)}\'>x</i>`;'),
    'fragmento sem tag': com('return ` data-nome=\'${esc(row.memo)}\'`;'),
    'depois de texto no valor': com('return `<i class=\'a ${esc(row.c)}\'>x</i>`;'),
    'segundo valor no atributo': com('return `<i class=\'${Number(row.a)} ${Number(row.b)}\'></i>`;'),
    'template dentro da soma': com('return "<i title=\'" + `${esc(row.memo)}` + "\'></i>";'),
    'espaço em volta do = no template': com('return `<i title = \'${esc(row.memo)}\'>x</i>`;'),
    'espaço em volta do = na soma': com('return "<i title =\\n \'" + esc(row.memo) + "\'>x</i>";'),
    'maior que dentro do próprio valor': com('return `<i title=\'a > ${esc(row.memo)}\'>x</i>`;'),
    'nome de tag interpolado, depois de texto': com('return `<b>a</b><${x} title=\'${esc(row.memo)}\'>`;'),
    'depois de valor com maior que': com('return `<i a=">" title=\'${esc(row.memo)}\'>x</i>`;'),
  }, {
    'aparência de atributo em aspas duplas abertas': com('return `<i title=" id=\'${Number(row.n)}">x</i>`;'),
    'maior que e aparência de atributo no valor': com('return `<i title="a > id=\'${Number(row.n)}">x</i>`;'),
    'aspas duplas no template': com('return `<i title="${esc(row.memo)}">x</i>`;'),
    'aspas duplas na soma': com('return \'<i title="\' + esc(row.memo) + \'">x</i>\';'),
    'apóstrofo dentro de aspas duplas': com('return `<i title="d\'${esc(row.memo)}">x</i>`;'),
    'aspas simples no texto': com('return `<b>conta \'${esc(row.memo)}\'</b>`;'),
    'sinal de igual no texto': com('return `<b>o id=\'${esc(row.memo)}\'</b>`;'),
    'atributo simples já fechado': com('return `<i title=\'a\'>${esc(row.memo)}</i>`;'),
    'seletor CSS': com('return `[data-id=\'${row.id}\']`;'),
    'template lido dentro das aspas duplas da soma':
      com('return \'<i title="\' + `id=\'${Number(row.n)}` + \'">x</i>\';'),
    'o mesmo, entre parênteses':
      com('return \'<i title="\' + (`id=\'${Number(row.n)}`) + \'">x</i>\';'),
  });
});

test('aspas simples em atributo: a mensagem manda usar aspas duplas', () => {
  const achados = acusar({
    'web/a.js': 'function f(r) { return `<i title=\'${r.memo}\'></i>`; }\nmodule.exports = { f };',
  });
  assert.equal(achados.length, 1);
  assert.match(achados[0].mensagem, /aspas duplas/);
});

test('template que é parcela de soma reprova uma vez só', () => {
  const casos = contar({
    'aspa aberta no próprio template': com('return "<b>" + `<i title=\'${Number(row.n)}\'>` + "</b>";'),
    'aspa aberta na parcela anterior': com('return "<i title=\'" + (`${Number(row.n)}`) + "\'></i>";'),
    'template dentro de outro': com('return "<b>" + `${[`<i title=\'${Number(row.n)}\'>`].length}` + "</b>";'),
  });
  assert.deepEqual(Object.values(casos), [1, 1, 1]);
});
