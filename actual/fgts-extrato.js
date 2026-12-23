'use strict';
// @ts-check
/**
 * fgts-extrato.js — validar, planejar e aplicar o extrato do FGTS (`papel: fgts`).
 *
 * O LLM só transcreve o PDF (`integrations/llm/extract-statement.js`); o que é gravado
 * passa pelo validador aritmético (`validateStatement`) duas vezes: na pré-visualização
 * e de novo no processo que aplica. O extrato tem uma linha por movimentação, com o
 * TOTAL corrente; a ordem do documento é a do TOTAL, mesmo quando as datas não estão em
 * ordem. Nada de dado pessoal (PIS, CPF, carteira, conta, empregador) entra no JSON.
 *
 * O plano é incremental: a âncora é o último lançamento do extrato já presente na conta,
 * reconhecido pela marca de idempotência (data + tipo + valor + ocorrência). Depósitos já
 * lançados pelo holerite casam por competência (tolerância de 1 centavo, e o extrato manda
 * no valor); o que não tem par fica como depósito pendente na Caixa. JAM e distribuição de
 * resultado entram como rendimento; o par de saques DEP+JAM da mesma data vira UMA saída,
 * com transferência proposta para a dívida quando o contrato tem FGTS compatível.
 *
 * Gravar é do worker: este módulo só planeja e executa o plano recebido, com o SDK que o
 * worker abriu numa pasta de dados própria.
 */

const dates = require('../lib/dates.js');
const { formatAmount } = require('../lib/utils.js');
const { fold } = require('../lib/text.js');

const MARK = 'fgts-extrato:';
const LINE_MARK = `${MARK}linha:`;
const OPENING_MARK = `${MARK}abertura:`;
const ADJUST_MARK = `${MARK}ajuste:`;
// Marca do holerite anexada à marca do extrato quando o extrato AJUSTA um depósito do
// holerite: a transação passa a pertencer ao extrato (valor e competência) sem perder a
// origem. O planejador do holerite reconhece a competência e não desfaz o valor do extrato.
const PAYSLIP_TAG = '|holerite:';
const PAYSLIP_FGTS_RE = /(?:^|\|)holerite:(\d{4}-\d{2}):(\w+):fgts(?::aj:\d+:\d+)?$/;
const TRANSFER_WINDOW_DAYS = 7;
const MAX_DEPOSIT_CENTS = 1;
const ALLOWED_KEYS = ['extratoEm', 'rescisorio', 'linhas'];
const MONTHS = {
  JANEIRO: '01', FEVEREIRO: '02', MARCO: '03', ABRIL: '04', MAIO: '05', JUNHO: '06',
  JULHO: '07', AGOSTO: '08', SETEMBRO: '09', OUTUBRO: '10', NOVEMBRO: '11', DEZEMBRO: '12',
};
const MONTH_ABBR = Object.fromEntries(Object.entries(MONTHS).map(([name, n]) => [name.slice(0, 3), n]));

/** Erro de extrato com código estável para o chamador (o app traduz). */
class FgtsStatementError extends Error {
  /** @param {'invalid'|'ledgerMismatch'} code @param {string} message @param {{errors?: string[]}} [extra] */
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    /** @type {string[]} */ this.errors = extra.errors ?? [];
  }
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v */
const isCents = v => typeof v === 'number' && Number.isSafeInteger(v);
/** @param {unknown} v @returns {v is string} */
const isIso = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && (() => { try { return dates.isoDate(dates.parseIso(v)) === v; } catch { return false; } })();

/** @param {string} text */
function normalize(text) {
  return fold(text).toUpperCase();
}

/** Competência (`AAAA-MM`) a partir de "SETEMBRO 2026", "SET/2026" ou "09/2026". @param {string} text */
function competenceOf(text) {
  const clean = normalize(text);
  const year = clean.match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1];
  if (!year) return null;
  const name = Object.keys(MONTHS).find(m => new RegExp(`\\b${m}\\b`).test(clean));
  if (name) return `${year}-${MONTHS[name]}`;
  const abbr = Object.keys(MONTH_ABBR).find(m => new RegExp(`\\b${m}\\b`).test(clean));
  if (abbr) return `${year}-${MONTH_ABBR[abbr]}`;
  const numeric = clean.match(/(?:^|\D)(\d{1,2})\s*[/.-]\s*(\d{4})(?:\D|$)/)
    ?? clean.match(/(?:^|\D)(\d{4})\s*[/.-]\s*(\d{1,2})(?:\D|$)/);
  if (!numeric) return null;
  const [m, y] = numeric[1].length === 4 ? [numeric[2], numeric[1]] : [numeric[1], numeric[2]];
  const month = Number(m);
  return month >= 1 && month <= 12 ? `${y}-${String(month).padStart(2, '0')}` : null;
}

/** Classifica a descrição transcrita. O LLM não decide o tipo; ele vem do texto. @param {string} descricao */
function classifyLine(descricao) {
  const text = normalize(descricao);
  if (text.startsWith('SALDO ANTERIOR')) return { tipo: 'saldo' };
  const deposit = text.match(/^(?:\d+\s*-\s*)?DEPOSITO\b(.*)$/);
  if (deposit) return { tipo: 'deposito', competencia: competenceOf(deposit[1]) };
  if (text.startsWith('CREDITO DE JAM')) return { tipo: 'jam' };
  if (text.startsWith('AC CRED DIST RESULTADO ANO BASE')) return { tipo: 'distribuicao' };
  const saque = text.match(/^SAQUE\s+(DEP|JAM)\b(?:\s+COD\s*(\d+))?/);
  if (saque) return { tipo: 'saque', origem: saque[1], codigo: saque[2] ?? null };
  return { tipo: 'outro' };
}

/** @param {any} line @param {number} i */
function validateLine(line, i) {
  const n = i + 1;
  if (!isRecord(line)) return [`linha ${n}: deve ser um objeto`];
  const errors = [];
  if (!isIso(line.data)) errors.push(`linha ${n}: data deve ser AAAA-MM-DD`);
  if (typeof line.descricao !== 'string' || !line.descricao.trim()) errors.push(`linha ${n}: descrição vazia`);
  if (!isCents(line.total) || line.total < 0) errors.push(`linha ${n}: total deve ser centavos inteiros ≥ 0`);
  const cls = typeof line.descricao === 'string' ? classifyLine(line.descricao) : { tipo: 'outro' };
  if (i === 0) {
    if (cls.tipo !== 'saldo') errors.push('a primeira linha deve ser SALDO ANTERIOR');
    if (line.valor != null) errors.push(`linha ${n}: SALDO ANTERIOR não tem valor`);
    return errors;
  }
  if (cls.tipo === 'saldo') errors.push(`linha ${n}: SALDO ANTERIOR só pode ser a primeira`);
  if (!isCents(line.valor)) errors.push(`linha ${n}: valor deve ser centavos inteiros`);
  else if (cls.tipo === 'saque' ? line.valor >= 0 : line.valor < 0) {
    errors.push(`linha ${n}: valor negativo só em saque`);
  }
  if (cls.tipo === 'deposito' && !cls.competencia) errors.push(`linha ${n}: lançamento sem competência (MÊS ANO)`);
  if (cls.tipo === 'saque' && !cls.codigo) errors.push(`linha ${n}: saque sem código`);
  return errors;
}

/** Valida o JSON transcrito; devolve as linhas de erro (vazio = fecha). @param {any} doc */
function validateStatement(doc) {
  if (!isRecord(doc)) return ['extrato: o documento não é um objeto'];
  const errors = [];
  for (const key of Object.keys(doc)) if (!ALLOWED_KEYS.includes(key)) errors.push(`extrato: campo desconhecido "${key}"`);
  if (!isIso(doc.extratoEm)) errors.push('extratoEm (emissão) deve ser AAAA-MM-DD');
  if (doc.rescisorio != null && (!isCents(doc.rescisorio) || doc.rescisorio < 0)) {
    errors.push('rescisorio deve ser centavos inteiros ≥ 0 ou null');
  }
  if (!Array.isArray(doc.linhas) || doc.linhas.length === 0) {
    errors.push('extrato sem linhas — o documento não parece um extrato do FGTS');
    return errors;
  }
  doc.linhas.forEach((/** @type {any} */ line, /** @type {number} */ i) => errors.push(...validateLine(line, i)));
  for (let i = 1; i < doc.linhas.length; i++) {
    const prev = doc.linhas[i - 1];
    const line = doc.linhas[i];
    if (isCents(prev.total) && isCents(line.valor) && isCents(line.total)
      && prev.total + line.valor !== line.total) {
      errors.push(`linha ${i + 1}: TOTAL anterior + VALOR não fecha (${prev.total} + ${line.valor} ≠ ${line.total})`);
    }
  }
  return errors;
}

/** Valida e lança `invalid` com as linhas do validador. @param {any} doc */
function checkStatement(doc) {
  const errors = validateStatement(doc);
  if (errors.length) throw new FgtsStatementError('invalid', `extrato inválido:\n    ${errors.join('\n    ')}`, { errors });
  return doc;
}

/** @param {any} doc */
function statementBalance(doc) {
  return doc?.linhas?.length ? doc.linhas[doc.linhas.length - 1].total : 0;
}

/** Linha do extrato enriquecida com o tipo derivado e o índice no documento. @param {any} doc */
function parsedLines(doc) {
  return doc.linhas.map((/** @type {any} */ line, /** @type {number} */ index) => ({
    index, data: line.data, descricao: line.descricao, valor: line.valor ?? null, total: line.total,
    ...classifyLine(line.descricao),
  }));
}

/** Ocorrência da chave (data+tipo+valor) no documento: distingue linhas idênticas. @param {Map<string, number>} seen @param {string} base */
function nextOccurrence(seen, base) {
  const n = (seen.get(base) ?? 0) + 1;
  seen.set(base, n);
  return n;
}

/** Agrupa saques da mesma data num evento só; os demais viram um evento por linha. @param {any[]} lines */
function eventsOf(lines) {
  /** @type {Map<string, any>} */ const saques = new Map();
  /** @type {Map<string, number>} */ const seen = new Map();
  /** @type {any[]} */ const events = [];
  for (const line of lines) {
    if (line.tipo === 'saque') {
      const group = saques.get(line.data);
      if (group) {
        group.amount += line.valor;
        group.codes.push({ origem: line.origem, codigo: line.codigo });
        group.lastIndex = line.index;
        group.total = line.total;
        continue;
      }
      const event = { kind: 'saque', firstIndex: line.index, lastIndex: line.index, date: line.data,
        amount: line.valor, total: line.total, codes: [{ origem: line.origem, codigo: line.codigo }],
        description: line.descricao, lines: [line] };
      saques.set(line.data, event);
      events.push(event);
      continue;
    }
    // O depósito leva a competência na chave: é ela que liga a linha do extrato ao
    // lançamento do holerite, nas duas ordens de importação.
    const base = line.tipo === 'deposito'
      ? `${line.data}:deposito:${line.competencia}:${line.valor}`
      : `${line.data}:${line.tipo}:${line.valor}`;
    events.push({ kind: line.tipo, firstIndex: line.index, lastIndex: line.index, date: line.data,
      amount: line.valor, total: line.total, description: line.descricao, lines: [line],
      key: `${base}:${nextOccurrence(seen, base)}` });
  }
  /** @type {Map<string, number>} */ const saqueSeen = new Map();
  for (const event of events.filter(e => e.kind === 'saque')) {
    const base = `${event.date}:saque:${event.amount}`;
    event.key = `${base}:${nextOccurrence(saqueSeen, base)}`;
  }
  return events;
}

/** Chave de uma linha já gravada, sem a emissão (que muda a cada extrato) nem a marca do
 * holerite anexada quando o extrato ajustou um depósito. @param {string|null|undefined} importedId */
function statementKeyOf(importedId) {
  if (typeof importedId !== 'string' || !importedId.startsWith(LINE_MARK)) return null;
  const rest = importedId.slice(LINE_MARK.length);
  const key = /^\d{4}-\d{2}-\d{2}:/.test(rest) ? rest.slice(11) : rest;
  const tag = key.indexOf(PAYSLIP_TAG);
  return tag < 0 ? key : key.slice(0, tag);
}

/** Emissão embutida na marca (`linha`, `abertura` ou `ajuste`). @param {string|null|undefined} importedId */
function statementEmission(importedId) {
  if (typeof importedId !== 'string' || !importedId.startsWith(MARK)) return null;
  let value = null;
  if (importedId.startsWith(LINE_MARK)) value = importedId.slice(LINE_MARK.length, LINE_MARK.length + 10);
  else if (importedId.startsWith(OPENING_MARK)) value = importedId.split(':').at(-1) ?? null;
  else if (importedId.startsWith(ADJUST_MARK)) value = importedId.slice(ADJUST_MARK.length, ADJUST_MARK.length + 10);
  return value && isIso(value) ? value : null;
}

/** @param {string|null|undefined} importedId */
const fromStatement = importedId => typeof importedId === 'string' && importedId.startsWith(MARK);
/** @param {string|null|undefined} importedId */
const fromPayslip = importedId => typeof importedId === 'string' && importedId.startsWith('holerite:');

/** Marca de um evento: emissão para a data do ajuste, chave estável para a idempotência. */
const eventId = (emission, event) => `${LINE_MARK}${emission}:${event.key ?? `${event.date}:saque:${event.amount}:1`}`;

/** @param {any[]} ledger */
function sumLedger(ledger) {
  return ledger.reduce((s, r) => s + (Number(r.amount) || 0), 0);
}

/** @param {any[]} ledger @param {string} date */
function sumLedgerUntil(ledger, date) {
  return ledger.filter(r => r.date <= date).reduce((s, r) => s + (Number(r.amount) || 0), 0);
}

/** @param {any[]} lines @param {string} date */
function lastLineIndexAtOrBefore(lines, date) {
  let found = -1;
  for (const line of lines) if (line.data <= date) found = line.index;
  return found;
}

/** Eventos até a linha `index` (inclusive). @param {any[]} events @param {number} index */
function eventIndexAtOrBefore(events, index) {
  let found = -1;
  for (let i = 0; i < events.length; i++) if (events[i].firstIndex <= index) found = i;
  return found;
}

/** Depósitos do holerite na conta, por competência — inclusive os AJUSTES da mesma marca
 * (`…:fgts:aj:<n>:<alvo>`) e os depósitos que o extrato ajustou (marca do extrato com a marca
 * do holerite anexada). @param {any[]} ledger */
function payslipDeposits(ledger) {
  /** @type {Map<string, any[]>} */ const groups = new Map();
  for (const row of ledger) {
    const m = typeof row.importedId === 'string' && row.importedId.match(PAYSLIP_FGTS_RE);
    if (!m) continue;
    groups.set(m[1], [...(groups.get(m[1]) ?? []), { ...row, tipo: m[2], competence: m[1] }]);
  }
  return groups;
}

/** Competências com depósito em TODO o extrato (não só nas linhas novas). @param {any[]} lines */
function statementCompetences(lines) {
  return new Set(lines.filter(l => l.tipo === 'deposito').map(l => l.competencia));
}

/** @param {any[]} lines */
function statementDepositTargets(lines) {
  /** @type {Map<string, number>} */ const targets = new Map();
  for (const line of lines) if (line.tipo === 'deposito') targets.set(line.competencia, (targets.get(line.competencia) ?? 0) + line.valor);
  return targets;
}

/** @param {any[]} lines @returns {any[]} */
function pendingDeposits(lines, ledger) {
  const covered = statementCompetences(lines);
  // O SALDO ANTERIOR consolida tudo o que aconteceu antes da primeira linha: competência
  // anterior a ele já está no saldo de abertura, mesmo que o documento novo seja mais curto.
  const startCompetence = typeof lines[0]?.data === 'string' ? lines[0].data.slice(0, 7) : null;
  const out = [];
  for (const [competence, rows] of payslipDeposits(ledger)) {
    if (covered.has(competence)) continue;
    // Depósito que um extrato anterior liquidou carrega a marca do extrato: já foi
    // conciliado e nunca é pendência de um extrato novo.
    if (rows.some(r => fromStatement(r.importedId))) continue;
    if (startCompetence && competence <= startCompetence) continue;
    out.push({ competence, tipo: rows[0].tipo, date: rows.map(r => r.date).sort().at(-1) ?? null,
      amount: rows.reduce((s, r) => s + r.amount, 0), transactionId: rows[0].id ?? null });
  }
  return out.sort((a, b) => String(a.competence).localeCompare(String(b.competence)));
}

/** Distribui um delta num grupo de lançamentos do holerite (reduz os maiores primeiro). @param {any[]} rows @param {number} delta */
function splitAdjustment(rows, delta) {
  if (delta > 0) {
    const row = rows[rows.length - 1];
    return [{ row, from: row.amount, to: row.amount + delta, delta }];
  }
  let remaining = delta;
  const out = [];
  for (const row of [...rows].sort((a, b) => b.amount - a.amount)) {
    if (remaining === 0) break;
    const take = Math.min(row.amount, -remaining);
    if (take <= 0) continue;
    out.push({ row, from: row.amount, to: row.amount - take, delta: -take });
    remaining += take;
  }
  if (remaining !== 0) throw new FgtsStatementError('invalid', 'lançamento do holerite menor que o ajuste pedido pelo extrato');
  return out;
}

/** Ajustes dos depósitos do holerite para o valor do extrato. O depósito ajustado passa a
 * carregar a marca da linha do extrato (a competência vai nela) seguida da marca do holerite:
 * o extrato é a autoridade do saldo e o holerite não desfaz o ajuste ao ser reaplicado.
 * @param {any[]} newLines @param {any[]} allLines @param {any[]} ledger @param {string} emission */
function planDepositAdjustments(newLines, allLines, ledger, emission) {
  const groups = payslipDeposits(ledger);
  const allTargets = statementDepositTargets(allLines);
  const depositEvents = eventsOf(allLines).filter(e => e.kind === 'deposito');
  /** O evento do extrato que representa a competência (o último, se houver mais de um). @param {string} competence */
  const eventOf = competence => depositEvents.filter(e => e.lines[0].competencia === competence).at(-1) ?? null;
  const newComps = new Set(newLines.filter(l => l.tipo === 'deposito').map(l => l.competencia));
  const adjustments = [];
  const covered = new Set();
  for (const competence of newComps) {
    const rows = groups.get(competence);
    if (!rows?.length) continue;
    covered.add(competence);
    const target = allTargets.get(competence) ?? 0;
    const current = rows.reduce((s, r) => s + r.amount, 0);
    const delta = target - current;
    if (delta === 0) continue;
    const event = eventOf(competence);
    for (const change of splitAdjustment(rows, delta)) {
      adjustments.push({ transactionId: change.row.id, date: change.row.date, from: change.from, to: change.to,
        delta: change.delta, competence,
        importedId: event ? `${eventId(emission, event)}${PAYSLIP_TAG}${competence}:${change.row.tipo}:fgts` : null,
        notes: `FGTS ${competence} ajustado ao extrato` });
    }
  }
  return { adjustments, covered };
}

/** Contrato de dívida com FGTS compatível com o saque (valor ±1 centavo, data ±7 dias). @param {number} ledgerAmount */
function transferFor(ledgerAmount, date, contas, contracts) {
  const alvo = -ledgerAmount;
  let best = null;
  for (const conta of contas.filter(c => c.papel === 'emprestimo')) {
    const record = contracts?.contas?.[conta.id];
    for (const p of record?.prestacoes ?? []) {
      if (p.fgts == null || Math.abs(p.fgts - alvo) > 1) continue;
      const day = p.pagamento ?? p.vencimento;
      if (!isIso(day)) continue;
      const diff = Math.abs(dates.daysBetween(day, date));
      if (diff > TRANSFER_WINDOW_DAYS) continue;
      if (!best || diff < best.diff) best = { accountId: conta.id, accountName: conta.rotulo ?? conta.id, date: day, diff };
    }
  }
  return best ? { accountId: best.accountId, accountName: best.accountName, date: best.date } : null;
}

/** Saques (códigos e origem) numa nota que só MOSTRA os códigos. @param {any[]} codes */
function withdrawalNote(codes) {
  const parts = codes.map(c => `COD ${c.codigo} (${c.origem})`);
  return `Saque FGTS ${parts.join(' + ')}`;
}

/** Notas de JAM, distribuição e linhas desconhecidas. @param {any} line */
function noteOf(line) {
  if (line.tipo === 'jam') return 'Rendimento FGTS (JAM)';
  if (line.tipo === 'distribuicao') return `Rendimento FGTS: distribuição de resultado (${line.descricao})`;
  if (line.tipo === 'deposito') return `FGTS ${line.competencia}`;
  return `FGTS: ${line.descricao}`;
}

/** Eventos depois do índice dado, com as linhas de depósito que sobram. @param {any[]} events @param {number} index */
const eventsAfter = (events, index) => events.slice(index + 1);

/** @param {any[]} events @param {number} index @param {Set<string>} covered */
function linesAfter(events, index, covered) {
  return eventsAfter(events, index).flatMap(e => e.lines).map(l => ({ ...l, covered: covered.has(l.competencia) }));
}

/** Monta a entrada de um evento, sem depósito já coberto pelo holerite. @param {any} event @param {string} emission @param {any} ctx */
function entryOf(event, emission, ctx) {
  const line = event.lines[0];
  // SALDO ANTERIOR é cabeçalho, não movimentação: quem representa o saldo inicial é a
  // abertura (ou o razão já conciliado), qualquer que seja a data escolhida para ela.
  if (event.kind === 'saldo') return null;
  if (event.kind === 'deposito' && ctx.covered.has(line.competencia)) return null;
  const transfer = event.kind === 'saque' ? transferFor(event.amount, event.date, ctx.contas, ctx.contracts) : null;
  return {
    key: event.key ?? `${event.date}:saque:${event.amount}:1`,
    kind: event.kind, date: event.date, amount: event.amount,
    notes: event.kind === 'saque' ? withdrawalNote(event.codes) : noteOf(line),
    importedId: eventId(emission, event), transfer,
    transferConfirmed: transfer
      ? (ctx.transfers?.[event.key ?? `${event.date}:saque:${event.amount}:1`] === undefined
        ? null : Boolean(ctx.transfers[event.key]))
      : false,
    lines: event.lines.length,
  };
}

/** @param {any[]} events @param {number} index @param {string} emission @param {any} ctx */
function entriesAfter(events, index, emission, ctx) {
  return eventsAfter(events, index).map(e => entryOf(e, emission, ctx)).filter(Boolean);
}

/** @param {any} plan */
function summarizePlan(plan) {
  return {
    emission: plan.emission,
    statementBalance: plan.balances.statement,
    accountBalance: plan.balances.current,
    projectedBalance: plan.balances.projected,
    pendingBalance: plan.balances.pending,
    expectedBalance: plan.balances.expected,
    difference: plan.balances.difference,
    reconciledDifference: plan.balances.reconciledDifference,
    appBalance: plan.balances.app,
    appDifference: plan.balances.appDifference,
    opening: plan.opening && { date: plan.opening.date, target: plan.opening.target, ledger: plan.opening.ledger,
      amount: plan.opening.amount, importedId: plan.opening.importedId, notes: plan.opening.notes },
    entries: plan.entries.map(e => ({ key: e.key, kind: e.kind, date: e.date, amount: e.amount, notes: e.notes,
      importedId: e.importedId, transfer: e.transfer, transferConfirmed: e.transferConfirmed })),
    adjustments: plan.adjustments.map(a => ({ transactionId: a.transactionId, date: a.date, from: a.from,
      to: a.to, delta: a.delta, competence: a.competence, notes: a.notes })),
    pending: plan.pending.map(p => ({ competence: p.competence, tipo: p.tipo, date: p.date, amount: p.amount })),
    transfers: plan.entries.filter(e => e.transfer).map(e => ({ key: e.key, date: e.date, amount: e.amount,
      accountId: e.transfer.accountId, accountName: e.transfer.accountName, transferConfirmed: e.transferConfirmed })),
    appAdjustment: plan.appAdjustment && { date: plan.appAdjustment.date, amount: plan.appAdjustment.amount,
      notes: plan.appAdjustment.notes, importedId: plan.appAdjustment.importedId },
    unreconciled: plan.unreconciled ?? null,
    canApply: plan.canApply,
  };
}

/** Recusa gravar quando o razão já divergiu do extrato e não há saldo do app para o ajuste
 * explícito: a emissão não pode ser registrada como conciliada com o saldo errado.
 * @param {any} plan */
function assertReconciled(plan) {
  const difference = plan?.balances?.reconciledDifference ?? 0;
  if (plan?.balances?.app != null || difference === 0) return plan;
  throw new FgtsStatementError('ledgerMismatch',
    `a conta não fecha com o extrato: diferença de ${formatAmount(Math.abs(difference))}`
    + ' — corrija o lançamento divergente ou informe o saldo do app FGTS; o extrato NÃO foi conciliado');
}

/** @param {any} input @returns {any} */
function planStatement({ doc, contaId, ledger: inputLedger = [], today, openingDate, appBalance, contas = [], contracts = { contas: {} }, transfers = {}, recordedEmission = null }) {
  checkStatement(doc);
  // SQLite e SDK podem listar o mesmo razão em ordens diferentes. Na mesma data,
  // a marca do depósito original precede a dos seus ajustes.
  const ledger = [...inputLedger].sort((a, b) => a.date.localeCompare(b.date)
    || String(a.importedId ?? '').localeCompare(String(b.importedId ?? ''))
    || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  const lines = parsedLines(doc);
  const events = eventsOf(lines);
  const emission = doc.extratoEm;
  const statementFinal = statementBalance(doc);
  const openingRow = ledger.find(r => typeof r.importedId === 'string' && r.importedId.startsWith(OPENING_MARK));
  const present = new Set(ledger.map(r => statementKeyOf(r.importedId)).filter(Boolean));
  let anchor = -1;
  events.forEach((e, i) => { if (present.has(e.key)) anchor = i; });
  const firstImport = !openingRow && anchor < 0;
  let opening = null;
  let after = anchor;
  if (firstImport) {
    const date = openingDate ?? `${today.slice(0, 4)}-01-01`;
    const targetIndex = lastLineIndexAtOrBefore(lines, date);
    after = eventIndexAtOrBefore(events, targetIndex);
    const target = targetIndex >= 0 ? lines[targetIndex].total : 0;
    opening = { date, target, ledger: sumLedgerUntil(ledger, date), amount: 0,
      importedId: `${OPENING_MARK}${date}:${emission}`, notes: `Saldo de abertura FGTS em ${date} (extrato de ${emission})` };
  } else if (openingRow) {
    after = Math.max(after, eventIndexAtOrBefore(events, lastLineIndexAtOrBefore(lines, openingRow.date)));
  }
  const pending = pendingDeposits(lines, ledger);
  const newLines = linesAfter(events, after, new Set());
  const deposits = planDepositAdjustments(newLines, lines, ledger, emission);
  const entries = entriesAfter(events, after, emission, { covered: deposits.covered, contas, contracts, transfers });
  const current = sumLedger(ledger);
  const pendingTotal = pending.reduce((s, p) => s + p.amount, 0);
  const entriesSum = entries.reduce((s, e) => s + e.amount, 0);
  const adjustmentsSum = deposits.adjustments.reduce((s, a) => s + a.delta, 0);
  if (opening) {
    opening.amount = statementFinal + pendingTotal - current - entriesSum - adjustmentsSum;
    if (opening.amount === 0) opening = null;
  }
  const beforeApp = current + (opening?.amount ?? 0) + entriesSum + adjustmentsSum;
  const appDifference = appBalance == null ? null : appBalance - beforeApp;
  const appAdjustment = appDifference == null || appDifference === 0 ? null : {
    date: today, amount: appDifference,
    notes: `Ajuste para o saldo do app FGTS em ${today}: ${formatAmount(Math.abs(appDifference))}`,
    importedId: `${ADJUST_MARK}${emission}:${today}:${appBalance}`,
  };
  const projected = beforeApp + (appAdjustment?.amount ?? 0);
  const reconciledDifference = beforeApp - (statementFinal + pendingTotal);
  // Sem o saldo do app não há ajuste explícito para uma diferença conciliada: gravar assim
  // registraria a emissão como conciliada com o razão já divergente do extrato.
  const unreconciled = appBalance == null && reconciledDifference !== 0 ? { difference: reconciledDifference } : null;
  const plan = {
    contaId, emission, opening, entries, adjustments: deposits.adjustments, pending, appAdjustment,
    balances: { statement: statementFinal, current, projected, pending: pendingTotal,
      expected: statementFinal + pendingTotal, difference: current - statementFinal,
      reconciledDifference, app: appBalance ?? null, appDifference },
    unreconciled,
    // Mesmo sem lançamento, uma emissão mais nova que a registrada precisa ser confirmada:
    // é o registro dela que mantém o aviso de 90 dias correto. Extrato anterior não volta
    // a data para trás.
    canApply: !unreconciled && Boolean(opening || entries.length || deposits.adjustments.length || appAdjustment
      || !recordedEmission || emission > recordedEmission),
  };
  plan.summary = summarizePlan(plan);
  return plan;
}

/** Identifica o razão e o plano, independentemente da ordem em que o SDK lista o razão.
 * @param {any[]} ledger @param {any} plan */
function previewRevision(ledger, plan) {
  const rows = ledger.map(r => JSON.stringify([r.id, r.date, r.amount, r.importedId ?? null, r.notes ?? null])).sort();
  return require('node:crypto').createHash('sha256').update(JSON.stringify([rows, plan])).digest('hex');
}

/** Extrato do FGTS como razão pelo SDK. @param {any} api @param {string} contaId */
async function ledgerFromSdk(api, contaId) {
  const rows = await api.getTransactions(contaId, '1900-01-01', '9999-12-31');
  return rows.map((/** @type {any} */ t) => ({ id: t.id, date: t.date, amount: t.amount,
    importedId: t.imported_id ?? null, notes: t.notes ?? null }));
}

/** Grava o plano: ajustes de depósito, abertura, entradas e ajuste do app. @param {{plan: any, api: any}} input */
async function applyPlan({ plan, api }) {
  let written = 0;
  try {
    const txs = [];
    if (plan.opening) txs.push({ date: plan.opening.date, amount: plan.opening.amount, notes: plan.opening.notes,
      imported_id: plan.opening.importedId, cleared: true });
    const payees = plan.entries.some(e => e.transferConfirmed && e.transfer) ? await api.getPayees() : [];
    for (const e of plan.entries) {
      const tx = { date: e.date, amount: e.amount, notes: e.notes, imported_id: e.importedId, cleared: true };
      if (e.transferConfirmed && e.transfer) {
        const payee = payees.find((/** @type {any} */ p) => p.transfer_acct === e.transfer.accountId);
        if (!payee) throw Object.assign(new Error('Conta de destino da transferência indisponível'), { code: 'previewChanged' });
        tx.payee = payee.id;
      }
      txs.push(tx);
    }
    if (plan.appAdjustment) txs.push({ date: plan.appAdjustment.date, amount: plan.appAdjustment.amount,
      notes: plan.appAdjustment.notes, imported_id: plan.appAdjustment.importedId, cleared: true });
    for (const a of plan.adjustments) {
      const patch = { amount: a.to };
      // O depósito ajustado passa a pertencer ao extrato (a marca guarda a competência) sem
      // perder a marca do holerite: reaplicar o holerite não desfaz o valor do extrato.
      if (a.importedId) patch.imported_id = a.importedId;
      await api.updateTransaction(a.transactionId, patch);
      written++;
    }
    if (txs.length) {
      const runTransfers = txs.some(t => t.payee);
      await api.addTransactions(plan.contaId, txs, runTransfers ? { runTransfers: true } : undefined);
      written += txs.length;
    }
    return written;
  } catch (e) {
    /** @type {any} */ (e).written = written > 0;
    throw e;
  }
}

module.exports = {
  MARK, OPENING_MARK, ADJUST_MARK, PAYSLIP_TAG, TRANSFER_WINDOW_DAYS, MAX_DEPOSIT_CENTS,
  FgtsStatementError, validateStatement, checkStatement, statementBalance, classifyLine, competenceOf,
  parsedLines, eventsOf, statementKeyOf, statementEmission, fromStatement, fromPayslip,
  planStatement, previewRevision, summarizePlan, assertReconciled, ledgerFromSdk, applyPlan,
};
