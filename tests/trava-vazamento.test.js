'use strict';
require('./_setup');

// Trava: valor de fora não sai cru. E-mails com marcador em todo texto; todas as rotas de
// escrita com segredo e documento no pedido; todas as rotas com o banco falhando.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const { instalarDuble } = require('./_sdk-duble.js');
const escritasSdk = instalarDuble();
global.fetch = async () => { throw new Error('rede desligada no teste'); };

const { retrato, mudancas } = require('./_retrato.js');
const { semear } = require('./_semente.js');
semear();
const { startTestServer, req, login } = require('./_http-helpers.js');
const { apiPaths } = require('./_rotas.js');
const { deformar, MARCA, SEGREDO, DOCUMENTO } = require('./_marcadores.js');

test('nenhum e-mail leva HTML ou aspas de fora sem escape', () => {
  const fixtures = require('../tools/screenshots/fixtures.js');
  for (const [key, value] of Object.entries(fixtures)) fixtures[key] = deformar(value);
  const { responsiveReportDocuments, annualReviewReportDocument } = require('./_email-report-documents.js');
  const { buildBig4ChartsHtml } = require('../email/charts.js');
  const documentos = [...responsiveReportDocuments(), annualReviewReportDocument(deformar)];

  const emailDir = path.join(__dirname, '..', 'email');
  const montadores = fs.readdirSync(emailDir).flatMap(file => Object.keys(require(path.join(emailDir, file)))
    .filter(name => /^build\w*Document$/.test(name) && name !== 'buildEmailDocument'));
  const exercitados = fs.readFileSync(path.join(__dirname, '_email-report-documents.js'), 'utf8');
  assert.deepEqual(montadores.filter(name => !exercitados.includes(`${name}(`)), [], 'e-mail novo sem fixture');

  const saidas = [...documentos.map(([nome, doc]) => [nome, doc.html]),
    ['graficos', buildBig4ChartsHtml(fixtures.big4, require('../email/theme.js').getTheme())]];
  let comMarca = 0;
  for (const [nome, html] of saidas) {
    assert.ok(!html.includes('<x-zz'), `${nome}: ${html.slice(html.indexOf('<x-zz') - 120, html.indexOf('<x-zz') + 40)}`);
    // Aspas escapadas viram `&quot;`; aspas cruas depois do nome são um atributo de verdade.
    assert.doesNotMatch(html, /<[^<>]*\szz-inj="/, `${nome}: aspas abrem atributo`);
    if (html.includes('x-zz')) comMarca++;
  }
  assert.ok(comMarca >= 6, `marcador chegou a poucos documentos: ${comMarca}`);
});

/** Encerram o processo ou a própria sessão do teste. */
const FORA = new Set(['/api/restart', '/api/sessions/revoke-all']);
const PEDIDO = { id: MARCA, name: MARCA, notes: `${MARCA} ${DOCUMENTO}`, cpf: DOCUMENTO,
  password: SEGREDO, token: SEGREDO, apiKey: SEGREDO, clientSecret: SEGREDO, cookie: SEGREDO };

/** @param {(texto: () => string) => Promise<void>} run */
async function capturandoLog(run) {
  const partes = [];
  const { writeSync } = fs;
  const { write } = process.stderr;
  process.stderr.write = /** @type {any} */ (chunk => { partes.push(String(chunk)); return true; });
  fs.writeSync = /** @type {any} */ ((fd, value, ...rest) => {
    if (fd !== 2) return writeSync(fd, value, ...rest);
    partes.push(String(value));
    return Buffer.byteLength(value);
  });
  try { await run(() => partes.join('')); }
  finally {
    process.stderr.write = write;
    fs.writeSync = writeSync;
  }
}

test('pedido inválido em toda rota de escrita: nada é gravado e o segredo não volta nem vai ao log', async () => {
  const { port, stop } = await startTestServer();
  const falhas = [];
  try {
    const cookie = await login(port);
    await capturandoLog(async log => {
      for (const pathname of apiPaths().filter(p => !FORA.has(p))) {
        for (const method of ['POST', 'PUT']) {
          const antes = retrato();
          escritasSdk.length = 0;
          const r = await req(port, pathname, { method, body: JSON.stringify(PEDIDO),
            headers: { Cookie: cookie, 'Content-Type': 'application/json' } });
          const rota = `${method} ${pathname}`;
          if (r.body.includes(SEGREDO)) falhas.push(`${rota}: segredo na resposta`);
          // Um 500 registra a própria falha de propósito (última falha do download).
          if (r.status >= 400 && r.status < 500) {
            const efeitos = [...mudancas(antes, retrato()), ...escritasSdk];
            if (efeitos.length) falhas.push(`${rota} → ${r.status} e gravou ${efeitos}`);
          }
        }
      }
      assert.ok(!log().includes(SEGREDO), `segredo no log: ${linha(log(), SEGREDO)}`);
      assert.ok(!log().includes(DOCUMENTO), `documento no log: ${linha(log(), DOCUMENTO)}`);
    });
  } finally { await stop(); }
  assert.deepEqual(falhas, []);
});

/** JSON autenticado, mostrado pela tela como texto. A lista só diminui. */
const DECLARAM_MOTIVO = new Set(['/api/config/sources', '/api/import-integrity/status']);

const linha = (texto, trecho) => texto.split('\n').find(l => l.includes(trecho));

test('banco falhando: a mensagem do erro não chega à resposta de rota nenhuma', async () => {
  const { port, stop } = await startTestServer();
  const { prepare } = Database.prototype;
  const falhas = [];
  try {
    const cookie = await login(port);
    Database.prototype.prepare = function falhar(sql) {
      if (/sessoes|importacoes_legado/.test(sql)) return prepare.call(this, sql);
      throw new Error(`falha em ${MARCA} token=${SEGREDO} CPF ${DOCUMENTO}`);
    };
    let erros = 0;
    await capturandoLog(async () => {
      for (const pathname of apiPaths().filter(p => !FORA.has(p))) {
        const r = await req(port, pathname, { headers: { Cookie: cookie } });
        if (r.status >= 500) erros++;
        // Estas declaram o motivo da falha no campo `error`: só o segredo é proibido.
        const marcas = DECLARAM_MOTIVO.has(pathname) ? [SEGREDO] : ['x-zz', SEGREDO, DOCUMENTO];
        for (const marca of marcas) {
          if (r.body.includes(marca)) falhas.push(`GET ${pathname} → ${r.status}: ${marca}`);
        }
      }
    });
    assert.ok(erros > 0, 'a falha injetada não alcançou rota nenhuma');
  } finally {
    Database.prototype.prepare = prepare;
    await stop();
  }
  assert.deepEqual(falhas, []);
});
