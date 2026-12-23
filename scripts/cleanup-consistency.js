#!/usr/bin/env node
'use strict';
// @ts-check
/**
 * cleanup-consistency.js — corrige referências penduradas no orçamento.
 *
 * Nenhuma correção aqui toca em VALOR: são ponteiros para linhas que não existem
 * mais. Mas várias têm efeito silencioso sobre o que o sistema enxerga, e a pior
 * é esta: transações cujo `category` aponta para uma categoria apagada escapam de
 * `category IS NULL`, então o card "Revisar sem categoria" e o auto-categorizador
 * **nunca as oferecem** — enquanto elas somem das agregações por categoria nos
 * relatórios. Invisíveis nos dois sentidos.
 *
 * **A regra do `financial_id` duplicado é o achado que vale registrar.** Quando
 * duas linhas da mesma conta carregam o mesmo id importado, a dona é aquela cujo
 * `amount` casa com o `amount` do próprio `raw_synced_data`. O caso: uma linha
 * carregando o payload de outra, de valor diferente — prova de que o fuzzy match
 * do SDK grudou id e payload na transação errada (a mesma classe de um PIX
 * absorvido).
 *
 * **A linha errada tem o id LIMPO, nunca é apagada.** A guarda de saldo diz que a
 * conta bate com a Pluggy ao centavo, então aquele valor é dinheiro que de fato
 * saiu; apagar a linha criaria exatamente a divergência que a guarda existe para
 * detectar.
 *
 * Uso:
 *   node scripts/cleanup-consistency.js            # dry-run: imprime o inventário
 *   node scripts/cleanup-consistency.js --apply    # grava
 */

const { backupBudgetDb } = require('./one-off-safety.js');
const { formatAmount: brl } = require('../lib/utils.js');
const { readBudgetMode, readRawAllocations } = require('../actual/budget-semantics.js');

/**
 * @typedef {object} Inventario
 * @property {{id: string, date: number}[]} categoriaPendurada
 * @property {{id: string}[]} payeePendurado
 * @property {{id: string}[]} schedulePendurado  reportado — o SDK ignora o campo
 * @property {{id: string}[]} filhosPendurados   reportado — split se edita pelo pai
 * @property {{id: string, amount: number, financial_id: string, conta: string}[]} idRoubado
 * @property {{id: string, conta: string}[]} semFlagInicial
 * @property {{id: string}[]} detrito  reportado — deleteTransaction recusa linha sem conta
 * @property {{id: string, name: string}[]} payeesLivres
 * @property {number} orcamentoOrfao  deixado de propósito — ver o cabeçalho
 */

const VIVA = 't.tombstone = 0';

/**
 * Linhas de orçamento apontando para categoria que não existe mais, na tabela do
 * modo ATIVO. A tabela nunca é nomeada aqui: em Envelope o Actual carrega outra,
 * e um SQL fixo em `reflect_budgets` contaria linha morta e passaria verde para
 * sempre. Os limites cobrem todo mês possível — `readRawAllocations` exige
 * inteiros de 6 dígitos nas duas pontas.
 * @param {any} db
 * @returns {number}
 */
function _orcamentoOrfao(db) {
  const vivas = new Set(db.prepare('SELECT id FROM categories').all().map(r => r.id));
  return readRawAllocations(db, readBudgetMode(db), 100001, 999912)
    .filter(row => row.category != null && !vivas.has(row.category))
    .length;
}

/**
 * Fotografa tudo que está inconsistente. Só leitura — é a mesma consulta que roda
 * em dry-run e antes da escrita, para o que se confere ser o que se executa.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {Inventario}
 */
function audit(db) {
  const ids = sql => db.prepare(sql).all();

  // `parent_id IS NULL` em toda correção por `updateTransaction`: chamar
  // updateTransaction num FILHO DE SPLIT **zera o amount dele**. Custou caro
  // descobrir — um `{category: null}` num filho deixou a soma do split diferente
  // do pai e o saldo da conta errado. O verificador de saldo do próprio script pegou, e o
  // reparo foi devolver o amount. Split se edita pelo PAI, com
  // `subtransactions` — nunca linha a linha.
  const NAO_E_FILHO = 't.parent_id IS NULL';

  const categoriaPendurada = ids(`
    SELECT t.id, t.date FROM transactions t
    WHERE ${VIVA} AND ${NAO_E_FILHO} AND t.category IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = t.category)
    ORDER BY t.date`);

  const payeePendurado = ids(`
    SELECT t.id FROM transactions t
    WHERE ${VIVA} AND ${NAO_E_FILHO} AND t.description IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.id = t.description)`);

  // Filhos de split com referência pendurada: reportados, nunca corrigidos aqui.
  const filhosPendurados = ids(`
    SELECT t.id FROM transactions t
    WHERE ${VIVA} AND t.parent_id IS NOT NULL
      AND ((t.category IS NOT NULL AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = t.category))
        OR (t.description IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.id = t.description)))`);

  // `schedule` pendurado é REPORTADO, não corrigido: `updateTransaction` ignora
  // o campo em silêncio (as linhas ficam idênticas depois da
  // chamada). O agendamento é gerido pelo subsistema de schedules, não pela
  // atualização de transação.
  const schedulePendurado = ids(`
    SELECT t.id FROM transactions t
    WHERE ${VIVA} AND t.schedule IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM schedules s WHERE s.id = t.schedule AND s.tombstone = 0)`);

  // Detrito: linha sem data, sem valor e sem conta — `date` e `amount` são
  // `required` no próprio modelo do SDK. Ids `preview/…` ficam FORA: são o
  // artefato interno com que o Actual materializa agendamento futuro no
  // registro (o id carrega `preview/<scheduleId>/<data>`), não transação órfã.
  // O que sobra o `deleteTransaction` também recusa, por não ter conta — então
  // isto é inventário, não correção.
  const detrito = ids(`
    SELECT t.id FROM transactions t
    WHERE ${VIVA} AND t.date IS NULL AND t.amount IS NULL AND t.acct IS NULL
      AND t.id NOT LIKE 'preview/%'`);

  const semFlagInicial = db.prepare(`
    SELECT t.id, a.name AS conta FROM transactions t
    JOIN accounts a ON a.id = t.acct
    JOIN payees p ON p.id = t.description
    WHERE ${VIVA} AND p.name = 'Starting Balance'
      AND (t.starting_balance_flag IS NULL OR t.starting_balance_flag = 0)`).all();

  const orcamentoOrfao = _orcamentoOrfao(db);

  return {
    categoriaPendurada,
    payeePendurado,
    schedulePendurado,
    idRoubado: _idsRoubados(db),
    filhosPendurados,
    semFlagInicial,
    detrito,
    payeesLivres: _payeesLivres(db),
    orcamentoOrfao,
  };
}

/**
 * Os grupos de `financial_id` repetido — **por conta**, nunca só pelo id.
 *
 * O id importado é único dentro de uma conta, não globalmente: agrupar sem
 * `acct` acusaria como duplicata o mesmo lançamento visto de dois lados. Esta é
 * a fonte ÚNICA do agrupamento; `_idsRoubados` (que decide a correção) e
 * `assertSafe` (que decide abortar) leem daqui, senão as duas poderiam divergir
 * sobre o que é uma duplicata.
 *
 * @param {import('better-sqlite3').Database} db
 */
function _gruposDuplicados(db) {
  return db.prepare(`
    SELECT t.financial_id, t.acct, COUNT(*) AS n FROM transactions t
    WHERE ${VIVA} AND t.financial_id IS NOT NULL
    GROUP BY t.financial_id, t.acct HAVING COUNT(*) > 1`).all();
}

/**
 * Linhas que carregam um `financial_id` que não é delas.
 *
 * **O critério é o payload, não a data nem o valor absoluto.** Dentro de um grupo
 * de duplicatas, a dona legítima é a linha cujo `amount` casa com o `amount` do
 * seu próprio `raw_synced_data` — o payload que o banco mandou descreve a
 * transação que ele mandou. A que não casa está carregando dado de outra.
 *
 * Grupo em que NENHUMA linha casa, ou em que mais de uma casa, é devolvido
 * vazio: sem dona identificável não há como escolher, e escolher errado
 * apagaria a âncora de dedup da linha certa. O inventário reporta o grupo e o
 * script recusa a execução.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{id: string, amount: number, financial_id: string, conta: string}[]}
 */
function _idsRoubados(db) {
  const roubados = [];
  for (const g of _gruposDuplicados(db)) {
    const linhas = db.prepare(`
      SELECT t.id, t.amount, t.financial_id, t.raw_synced_data, a.name AS conta
      FROM transactions t JOIN accounts a ON a.id = t.acct
      WHERE ${VIVA} AND t.financial_id = ? AND t.acct = ?`).all(g.financial_id, g.acct);

    const casa = linhas.filter(l => _payloadCasa(l));
    if (casa.length !== 1) continue; // sem dona única: não dá para decidir
    for (const l of linhas) {
      if (l.id !== casa[0].id) {
        roubados.push({ id: l.id, amount: l.amount, financial_id: l.financial_id, conta: l.conta });
      }
    }
  }
  return roubados;
}

/** O `amount` da linha bate com o `amount` do payload que ela carrega? */
function _payloadCasa(linha) {
  let payload;
  try { payload = JSON.parse(linha.raw_synced_data || 'null'); } catch { return false; }
  const valor = payload?.amount ?? payload?.transactionAmount?.amount ?? null;
  if (typeof valor !== 'number') return false;
  return Math.round(valor * 100) === linha.amount;
}

/**
 * Payees seguros de apagar: sem nenhuma transação viva, sem `transfer_acct` e
 * sem aparecer em regra nenhuma.
 *
 * As três exclusões são load-bearing. Payee de transferência é criado e mantido
 * pelo próprio Actual — apagá-lo à mão é mexer na contabilidade interna do SDK.
 * E payee usado por regra não é órfão: apagá-lo quebra a regra em silêncio.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{id: string, name: string}[]}
 */
function _payeesLivres(db) {
  const candidatos = db.prepare(`
    SELECT p.id, p.name FROM payees p
    WHERE p.tombstone = 0 AND p.transfer_acct IS NULL
      AND NOT EXISTS (SELECT 1 FROM transactions x WHERE x.description = p.id AND x.tombstone = 0)`).all();
  let regras = [];
  try { regras = db.prepare('SELECT conditions, actions FROM rules WHERE tombstone = 0').all(); }
  catch { regras = []; }
  const blob = JSON.stringify(regras);
  return candidatos.filter(p => !blob.includes(p.id));
}

/**
 * As recusas. Um grupo de duplicatas sem dona identificável é o único caso que
 * aborta: os outros itens simplesmente não têm o que corrigir.
 * @param {import('better-sqlite3').Database} db
 * @returns {{ok: boolean, motivos: string[]}}
 */
function assertSafe(db) {
  const motivos = [];
  const grupos = _gruposDuplicados(db);
  const resolvidos = new Set(_idsRoubados(db).map(r => r.financial_id));
  for (const g of grupos) {
    if (!resolvidos.has(g.financial_id)) {
      motivos.push(`financial_id ${String(g.financial_id).slice(0, 12)}… tem ${g.n} linhas e`
        + ' nenhuma dona identificável pelo payload — decida à mão qual mantém o id');
    }
  }
  return { ok: motivos.length === 0, motivos };
}

/** @param {Inventario} inv */
function formatPlan(inv) {
  const L = [];
  const item = (rot, n, obs) => L.push('  ' + String(n).padStart(5) + '  ' + rot + (obs ? `  ${obs}` : ''));
  L.push('INVENTÁRIO — nenhuma correção abaixo altera valor de transação');
  item('category → categoria inexistente  ⇒ category: null', inv.categoriaPendurada.length);
  item('payee → payee inexistente         ⇒ payee: null', inv.payeePendurado.length);
  item('financial_id de outra linha       ⇒ imported_id/raw: null', inv.idRoubado.length);
  for (const r of inv.idRoubado) L.push(`         ${r.conta}: ${brl(r.amount)} (id ${r.id.slice(0, 8)})`);
  item('Starting Balance sem o flag       ⇒ flag: true', inv.semFlagInicial.length);
  item('payees livres                     ⇒ apagar', inv.payeesLivres.length);
  L.push('');
  L.push('  REPORTADO, sem caminho pelo SDK — inventário, não correção:');
  item('schedule pendurado (updateTransaction ignora o campo)', inv.schedulePendurado.length);
  item('filho de split com referência pendurada (edita-se pelo pai)', inv.filhosPendurados.length);
  item('linha sem data/valor/conta (deleteTransaction recusa)', inv.detrito.length);
  item('linha de orçamento órfã (setBudgetAmount exige categoria viva)', inv.orcamentoOrfao);
  return L.join('\n');
}

/** Total de correções — zero significa que não há o que fazer. */
function totalCorrecoes(inv) {
  return inv.categoriaPendurada.length + inv.payeePendurado.length
    + inv.idRoubado.length + inv.semFlagInicial.length + inv.payeesLivres.length;
}

async function main() {
  const apply = process.argv.slice(2).includes('--apply');
  const Database = require('better-sqlite3');
  const { findBudgetDbPath } = require('../actual/db.js');
  const dbPath = findBudgetDbPath();

  const db0 = new Database(dbPath, { readonly: true });
  let inv, seguro, saldosAntes;
  try {
    inv = audit(db0);
    seguro = assertSafe(db0);
    saldosAntes = db0.prepare(`SELECT a.id, a.name, COALESCE(SUM(t.amount), 0) v
      FROM accounts a LEFT JOIN transactions t ON t.acct = a.id AND t.tombstone = 0
        AND (t.isParent IS NULL OR t.isParent = 0)
      WHERE a.tombstone = 0 GROUP BY a.id`).all();
  } finally { db0.close(); }

  process.stdout.write(formatPlan(inv) + '\n\n');
  if (!seguro.ok) {
    process.stderr.write('ABORTADO:\n' + seguro.motivos.map(m => `  • ${m}`).join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  if (totalCorrecoes(inv) === 0) {
    process.stdout.write('nada a corrigir — o orçamento está consistente.\n');
    return;
  }
  if (!apply) {
    process.stdout.write('dry-run — nada foi escrito. Use --apply para gravar.\n');
    return;
  }

  const destino = backupBudgetDb(dbPath, 'cleanup-consistency');
  process.stdout.write(`backup: ${destino}\n\n`);

  const { loadActualAPI, shutdown } = require('../actual/sdk.js');
  const ab = await loadActualAPI();
  try {
    // Cada correção é CONFERIDA no banco depois de aplicada. A primeira versão
    // deste script imprimia "✓ 6 schedule → null" e "✓ 2 detrito apagado" sobre
    // chamadas que o SDK ignorou em silêncio — afirmar sucesso sem medir é a
    // mesma falha muda que o resto deste repositório passa o tempo todo
    // caçando. `coluna` é o campo que precisa ter ficado nulo (ou verdadeiro).
    const aplicar = async (linhas, campos, coluna, rotulo) => {
      if (!linhas.length) return;
      for (const l of linhas) await ab.updateTransaction(l.id, campos);
      const db = new Database(dbPath, { readonly: true });
      let pegou = 0;
      try {
        const st = db.prepare(`SELECT ${coluna} AS v FROM transactions WHERE id = ?`);
        for (const l of linhas) {
          const v = st.get(l.id)?.v;
          if (campos.starting_balance_flag ? Boolean(v) : v === null) pegou++;
        }
      } finally { db.close(); }
      const marca = pegou === linhas.length ? '✓' : '✗';
      process.stdout.write(`  ${marca} ${pegou}/${linhas.length} ${rotulo}\n`);
      if (pegou !== linhas.length) naoPegou.push(`${rotulo}: ${linhas.length - pegou} sem efeito`);
    };
    const naoPegou = [];

    await aplicar(inv.categoriaPendurada, { category: null }, 'category', 'categoria pendurada → null');
    await aplicar(inv.payeePendurado, { payee: null }, 'description', 'payee pendurado → null');
    // O payload estrangeiro sai junto com o id: deixá-lo manteria a linha
    // afirmando ser uma transação que ela não é.
    await aplicar(inv.idRoubado, { imported_id: null, raw_synced_data: null }, 'financial_id', 'id roubado → limpo');
    await aplicar(inv.semFlagInicial, { starting_balance_flag: true }, 'starting_balance_flag', 'Starting Balance → flag');

    let payeesApagados = 0;
    for (const p of inv.payeesLivres) {
      try { await ab.deletePayee(p.id); payeesApagados++; } catch { /* já apagado */ }
    }
    if (inv.payeesLivres.length) {
      const db = new Database(dbPath, { readonly: true });
      let vivos = 0;
      try {
        const st = db.prepare('SELECT tombstone FROM payees WHERE id = ?');
        for (const p of inv.payeesLivres) if (st.get(p.id)?.tombstone === 0) vivos++;
      } finally { db.close(); }
      const marca = vivos === 0 ? '✓' : '✗';
      process.stdout.write(`  ${marca} ${payeesApagados}/${inv.payeesLivres.length} payee(s) livre(s) apagado(s)`
        + (vivos ? ` — ${vivos} ainda vivo(s)` : '') + '\n');
      if (vivos) naoPegou.push(`payees: ${vivos} sobreviveram ao delete`);
    }

    await ab.sync();

    if (naoPegou.length) {
      process.stderr.write('\n⚠️  correções sem efeito (o SDK ignorou):\n'
        + naoPegou.map(m => `  • ${m}`).join('\n') + '\n');
      process.exitCode = 1;
    }

    // Nada acima toca valor, então o teste é binário: qualquer diferença é bug.
    const depois = new Database(dbPath, { readonly: true });
    let divergentes = 0;
    try {
      for (const c of saldosAntes) {
        const v = depois.prepare(`SELECT COALESCE(SUM(amount), 0) v FROM transactions
          WHERE acct = ? AND tombstone = 0 AND (isParent IS NULL OR isParent = 0)`).get(c.id).v;
        if (v !== c.v) {
          divergentes++;
          process.stderr.write(`  ✗ ${c.name}: era ${brl(c.v)}, ficou ${brl(v)}\n`);
        }
      }
    } finally { depois.close(); }

    if (divergentes) {
      process.stderr.write(`\n${divergentes} conta(s) com saldo divergente — restaure ${destino}\n`);
      process.exitCode = 1;
    } else {
      process.stdout.write(`\n✓ saldo intocado nas ${saldosAntes.length} contas.\n`);
    }
  } finally {
    await shutdown();
  }
}

module.exports = { audit, assertSafe, formatPlan, totalCorrecoes, _payloadCasa, _payeesLivres, _idsRoubados };

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}
