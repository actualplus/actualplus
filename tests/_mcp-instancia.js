'use strict';
// Processo filho de `mcp-isolamento-orcamentos.test.js`: uma instância do daemon com o seu
// próprio orçamento sintético, cache e senha. Cada orçamento é uma instância, e a configuração
// é um singleton do processo, por isso um processo para cada.

require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { writeParameters } = require('./_setup');

const [label, secret] = process.argv.slice(2);
const budgetDb = path.join(process.env.ACTUALPLUS_CACHE_DIR, 'actual-budget', label, 'db.sqlite');
process.env.AB_DIRECT_DB_PATH = budgetDb;

fs.mkdirSync(path.dirname(budgetDb), { recursive: true });
const db = new Database(budgetDb);
db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, 0, 0, 1)')
  .run(`conta-${label}`, `Conta do orçamento ${label}`);
db.prepare(`INSERT INTO transactions (id, acct, amount, date, sort_order, isParent, isChild)
  VALUES (?, ?, -1000, 20260610, 1, 0, 0)`).run(`lancamento-${label}`, `conta-${label}`);
db.close();
writeParameters({ contas: [{ id: `conta-${label}`, rotulo: `Conta do orçamento ${label}`, papel: 'corrente' }] });

async function main() {
  const { startTestServer } = require('./_http-helpers.js');
  const server = await startTestServer();
  const config = require('../config/config.js');
  config.mcp.enabled = true;
  config.mcp.publicUrl = '';
  config.frontend.publicUrl = `https://${label}.exemplo.com`;
  const services = require('../daemon/mcp-http.js').services();
  const client = services.store.saveClient({ name: label, redirectUris: ['https://claude.ai/api/mcp/auth_callback'], kind: 'dcr' });
  const tokens = services.store.issueTokens({ clientId: client.id, resource: `https://${label}.exemplo.com/mcp` });
  const { defaultSources } = require('../daemon/mcp-tool-calls.js');
  services.sources = { ...defaultSources(), forecast: () => { throw new Error(`falha com ${secret}`); } };
  process.send({ port: server.port, token: tokens.access_token });
  process.on('message', async () => {
    await server.stop();
    process.exit(0);
  });
}

main().catch(error => { console.error(error); process.exit(1); });
