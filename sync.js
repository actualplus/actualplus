#!/usr/bin/env node
// @ts-check
// ═══════════════════════════════════════════════════════════════════════════════
// Actual+ — Sincroniza contas do Actual Budget (servidor self-hosted),
// gera os relatórios por e-mail e envia notificações.
//
// Uso: node sync.js [flags]
//   --dry-run              Não executa syncs, apenas mostra o que seria feito (não enfileira pedido ao daemon)
//   --no-notify            Pula o envio do alerta acionável
//   --force                Equivalente a --force-*-email (todos) + sync completo
//   --import-pluggy        Apenas importa no Actual os dados já coletados e sai (early-exit)
//   --force-actual-sync    Apenas força o bank sync do Actual Budget e sai (early-exit)
//   --force-openfinance-extract  Extrai dados Open Finance via Pluggy API (early-exit)
//   --openfinance-backfill[=N]   Arquiva os N meses fechados (default 24), sem o corte de 90d (early-exit)
//   --force-morning-email  Força agenda do dia (sem sync, sem outros emails, sem Pushover)
//   --force-monthly-email  Força relatório mensal (sem sync)
//   --force-daily-email    Força resumo diário (sem sync)
//   --force-weekly-email   Força relatório semanal (sem sync)
//   --force-big4-email     Relatório Plano Consciente histórico (12 meses fechados, early-exit)
//   --verbose         Mostra logs internos do SDK do Actual Budget
//
// Saída (stdout): linhas estruturadas para parsing por agendadores externos
//   STATUS:OK | STATUS:FAIL:...
//   AB_FAIL:... | PLUGGY_FAIL:...
//   SCHEDULE_DUE:... | SCHEDULE_INCOME:... | DAY_TOTAL:... | DAY_CAT:...
//   UNCATEGORIZED:... | SAVINGS_RATE:...
//
// Logs de progresso vão para stderr para não interferir no stdout estruturado.
// ═══════════════════════════════════════════════════════════════════════════════

'use strict';

// ANTES de carregar config.js, de propósito: `WEBPUSH_ENABLE=1` sem o par de
// chaves faz a validação da config abortar, e o remédio que ela recomenda é
// justamente este comando. Também é o único que roda sem .env nenhum — gerar um
// par de chaves não depende de configuração.
if (process.argv.includes('--generate-vapid')) {
  const { generateVapidKeys } = require('./integrations/webpush/vapid.js');
  const { publicKey, privateKey } = generateVapidKeys();
  process.stdout.write(`publicKey=${publicKey}\n`);
  process.stdout.write(`privateKey=${privateKey}\n`);
  // A instrução dizia "cole as duas linhas no .env". As chaves são lidas de
  // `webpush.*` no parameters.json desde a v2.127.0 — seguir a instrução antiga
  // deixava o Web Push desligado sem erro nenhum explicando por quê.
  process.stderr.write(
    '\nAbra /configuracao → Web Push e cole os dois valores nos campos "Chave\n' +
    'pública" e "Chave privada", defina o Subject (mailto: ou https:) e ligue o\n' +
    'Web Push. Trocar este par invalida todos os aparelhos já inscritos — cada\n' +
    'um precisa ser reativado na página Sobre.\n');
  process.exit(0);
}

// Comandos que abriam o navegador/forçavam coleta no portal Pluggy foram
// removidos. Falham explicitamente em vez de cair no sync normal ou tentar
// automação web; a importação do que já foi coletado usa --import-pluggy ou
// --import-account=<id>.
{
  const argv = process.argv.slice(2);
  const removed = [
    ['--setup-pluggy', argv.includes('--setup-pluggy'), '--import-pluggy'],
    ['--force-pluggy-sync', argv.includes('--force-pluggy-sync'), '--import-pluggy'],
    ['--sync-account', argv.some(a => a === '--sync-account' || a.startsWith('--sync-account=')), '--import-account=<id>'],
  ].find(([, present]) => present);
  if (removed) {
    const [flag, , replacement] = removed;
    process.stderr.write(`${flag} foi removido: o Actual+ não força mais a coleta bancária pelo navegador. `
      + `Para importar dados já coletados use ${replacement}.\n`);
    process.stdout.write('STATUS:FAIL:COLETA_FORCADA_REMOVIDA\n');
    process.exit(1);
  }
}

const config = (() => {
  try { return require('./config/config.js'); }
  catch (e) { process.stderr.write(e.message + '\n'); process.exit(1); }
})();
const {
  out, log, warn,
  shouldSendFatalErrorAlert, markFatalErrorAlerted,
  acquireLock, releaseLock,
  daemonLockExists,
  getHttpRetryCount,
} = require('./lib/utils.js');
const { configure, shutdown } = require('./actual');
const pipeline = require('./orchestration/pipeline.js');

// ─── FLAGS DE LINHA DE COMANDO ───────────────────────────────────────────────
const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`
Uso: node sync.js [flags]

SYNC
  --import-pluggy               Importa no Actual os dados já coletados (sem pedir coleta à Pluggy) e sai (early-exit)
  --import-account=<id>         Importa no Actual só a conta <id> ligada à Pluggy, sem pedir coleta (early-exit)
  --force-actual-sync           Força o bank sync do Actual Budget e sai (early-exit)
  --force-openfinance-extract   Extrai dados Open Finance via Pluggy API (early-exit)
  --openfinance-backfill[=N]    Backfill do arquivo Open Finance: N meses fechados (default 24,
                                máx 120), sem o corte de 90 dias. Só transações — os snapshots
                                de accounts/investments/identity são do estado ATUAL e não podem
                                ser carimbados num mês fechado. Retomável (early-exit)

EMAILS (não atualizam Pluggy nem Actual, não disparam Pushover, não marcam state)
  --force-morning-email     Envia a agenda do dia
  --force-daily-email       Envia o resumo diário
  --force-weekly-email      Envia o relatório semanal
  --force-monthly-email     Envia o relatório executivo mensal
  --force-big4-email        Envia o relatório Plano Consciente histórico e sai (early-exit)
  --force-annual-review-email Envia a Revisão anual do último ano fechado
  --force-monthly-spending  Envia o "Orçado vs Realizado" do mês anterior fechado e sai (early-exit)
  --monthly-email-of=YYYY-MM  Envia o Executivo mensal retroativo de um mês fechado e sai (early-exit)

GLOBAL
  --force                   Sync completo + todos os emails + Pushover forçados

DAEMON (substitui cron)
  --daemon                  Modo daemon de longa duração com smart sleep
  --standalone              Força one-shot mesmo com daemon vivo (debug, child)

UTILITÁRIOS
  --dry-run                 Sem escrita: mostra o que seria feito, não envia nada
                            nem enfileira pedido ao daemon, mesmo com opções de força
  --no-notify               Suprime o alerta acionável
  --verbose                 Exibe logs internos do SDK do Actual Budget
  --hash-password           Gera hash scrypt para FRONTEND_PASSWORD_HASH e sai
  --generate-vapid          Gera o par de chaves VAPID do Web Push e sai
  --help, -h                Exibe esta ajuda
`);
  process.exit(0);
}


if (args.includes('--hash-password')) {
  const { hashPassword } = require('./daemon/session.js');
  const readline = require('readline');
  const { Writable } = require('stream');
  const MIN_LEN = 10;
  // A senha não aparece no terminal: o eco do readline passa por esta saída muda.
  let mudo = false;
  const saida = new Writable({
    write(chunk, enc, cb) { if (!mudo) process.stdout.write(chunk, enc); cb(); },
  });
  const rl = readline.createInterface({ input: process.stdin, output: saida, terminal: !!process.stdin.isTTY });
  // Iterador, e não rl.question: com stdin redirecionado as duas linhas chegam
  // juntas, e a segunda se perderia antes da segunda pergunta.
  const linhas = rl[Symbol.asyncIterator]();
  const perguntar = async rotulo => {
    process.stdout.write(rotulo);
    mudo = true;
    const { value } = await linhas.next();
    mudo = false;
    process.stdout.write('\n');
    return value ?? '';
  };
  (async () => {
    const pwd = await perguntar('Digite a senha: ');
    if (pwd.length < MIN_LEN) {
      rl.close();
      process.stderr.write(`A senha precisa de pelo menos ${MIN_LEN} caracteres.\n`);
      process.exit(1);
    }
    const repetida = await perguntar('Repita a senha: ');
    rl.close();
    if (repetida !== pwd) { process.stderr.write('As senhas não conferem.\n'); process.exit(1); }
    const hash = await hashPassword(pwd);
    // Entre aspas simples: o hash tem `$`, que o compose e o shell interpolariam.
    process.stdout.write(`FRONTEND_PASSWORD_HASH='${hash}'\n`);
    process.exit(0);
  })();
  // O prompt fica pendurado em stdin enquanto a promessa não resolve. O
  // dispatcher abaixo não pode rodar main()/runDaemon() em paralelo com ele
  // (ver guarda HASH_PASSWORD lá embaixo).
}

const VERBOSE      = args.includes('--verbose');
const DRY_RUN      = args.includes('--dry-run');
const NO_NOTIFY    = args.includes('--no-notify');
const FORCE             = args.includes('--force');
const FORCE_IMPORT_PLUGGY = args.includes('--import-pluggy');
const FORCE_ACTUAL_SYNC = args.includes('--force-actual-sync');
const FORCE_MORNING     = args.includes('--force-morning-email') || FORCE;
const FORCE_MONTHLY     = args.includes('--force-monthly-email') || FORCE;
const FORCE_BUDGET      = args.includes('--force-budget-email')  || FORCE;
const FORCE_DAILY       = args.includes('--force-daily-email')   || FORCE;
const FORCE_WEEKLY      = args.includes('--force-weekly-email')  || FORCE;
const FORCE_BIG4               = args.includes('--force-big4-email');
const FORCE_ANNUAL             = args.includes('--force-annual-review-email');
const FORCE_MONTHLY_SPENDING   = args.includes('--force-monthly-spending');
const FORCE_OPENFINANCE_EXTRACT = args.includes('--force-openfinance-extract');
const HASH_PASSWORD            = args.includes('--hash-password');
const DAEMON            = args.includes('--daemon');
const STANDALONE        = args.includes('--standalone');

if (DAEMON && DRY_RUN) {
  process.stderr.write(
    '❌ --daemon --dry-run não é suportado: dry-run não persiste state, ' +
    'causando tight loop e spam de notificações.\n' +
    'Use: node sync.js --dry-run (one-shot) para debug.\n'
  );
  process.exit(1);
}

// --import-account=<id> — importação manual de UMA conta já ligada à Pluggy
// no orçamento. Via HTTP vira trigger 'account-import'.
const IMPORT_ACCOUNT_ARG = args.find(a => a.startsWith('--import-account='));
const IMPORT_ACCOUNT = IMPORT_ACCOUNT_ARG ? IMPORT_ACCOUNT_ARG.split('=').slice(1).join('=').trim() : null;
if (args.some(a => a === '--import-account' || a.startsWith('--import-account=')) && !IMPORT_ACCOUNT) {
  process.stderr.write('--import-account: id de conta ausente. Esperado --import-account=<id>.\n');
  process.exit(1);
}

const MONTHLY_OF_ARG = args.find(a => a.startsWith('--monthly-email-of='));
let MONTHLY_OF = null;
if (MONTHLY_OF_ARG) {
  const arg = MONTHLY_OF_ARG.split('=')[1];
  const { parseMonthlyOf } = require('./lib/utils.js');
  MONTHLY_OF = parseMonthlyOf(arg);
  if (!MONTHLY_OF) {
    process.stderr.write(`--monthly-email-of: formato inválido "${arg}". Esperado YYYY-MM.\n`);
    process.exit(1);
  }
}

// --openfinance-backfill[=N] — teto de varredura em meses fechados (default 24).
// Deliberadamente FORA de _anyForceFlag(): não vira trigger do daemon, porque
// uma varredura de duas dezenas de meses × contas seguraria o loop por minutos.
const BACKFILL_ARG = args.find(a => a === '--openfinance-backfill' || a.startsWith('--openfinance-backfill='));
let OPENFINANCE_BACKFILL = null;
if (BACKFILL_ARG) {
  const bruto = BACKFILL_ARG.includes('=') ? BACKFILL_ARG.split('=')[1] : '24';
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < 1 || n > 120) {
    process.stderr.write(`--openfinance-backfill: esperado inteiro de 1 a 120 meses, recebido "${bruto}".\n`);
    process.exit(1);
  }
  OPENFINANCE_BACKFILL = n;
}

// E-mails pedidos um a um (não pelo `--force` do sync completo). O que foi
// pedido e não saiu faz o run sair com 1 — é o que o daemon devolve ao botão
// Reenviar da página Sobre.
const EMAIL_FLAGS = /** @type {const} */ ({
  morning: '--force-morning-email',
  monthly: '--force-monthly-email',
  budget:  '--force-budget-email',
  daily:   '--force-daily-email',
  weekly:  '--force-weekly-email',
});
const REQUESTED_EMAILS = Object.entries(EMAIL_FLAGS)
  .filter(([, flag]) => args.includes(flag))
  .map(([id]) => id);
const ANY_EMAIL_FLAG = REQUESTED_EMAILS.length > 0;
const SKIP_SYNC = ANY_EMAIL_FLAG && !FORCE;
const MORNING_ONLY = args.includes('--force-morning-email') && !FORCE;

configure({ verbose: VERBOSE, dryRun: DRY_RUN });

pipeline.setFlags({
  DRY_RUN, SKIP_SYNC, FORCE,
  FORCE_MORNING, FORCE_MONTHLY, FORCE_BUDGET, FORCE_DAILY, FORCE_WEEKLY,
  NO_NOTIFY, ANY_EMAIL_FLAG, REQUESTED_EMAILS, MORNING_ONLY,
  DAEMON,
});

// ─── MAIN ─────────────────────────────────────────────────────────────────────

async function main() {
  const startTime = Date.now();

  // Fail-fast, ao contrário do daemon: aqui não há UI para servir, e um sync
  // com config pela metade escreveria estado (fingerprint, gates de e-mail)
  // derivado de uma configuração que o usuário não quis.
  config.assertConfigured('Este comando');

  if (MONTHLY_OF)               return pipeline.runMonthlyRetroactive(MONTHLY_OF.year, MONTHLY_OF.month);
  if (FORCE_BIG4)               return pipeline.runBig4Report();
  if (FORCE_ANNUAL)             return pipeline.runAnnualReview();
  if (FORCE_MONTHLY_SPENDING)   return pipeline.runMonthlySpendingReport();
  if (FORCE_IMPORT_PLUGGY)      return pipeline.runPluggyImportOnly();
  if (IMPORT_ACCOUNT)           return pipeline.runAccountImportOnly(IMPORT_ACCOUNT);
  if (FORCE_ACTUAL_SYNC)        return pipeline.runActualSyncOnly();
  if (FORCE_OPENFINANCE_EXTRACT) return pipeline.runOpenFinanceExtractOnly();
  if (OPENFINANCE_BACKFILL)     return pipeline.runOpenFinanceBackfillOnly(OPENFINANCE_BACKFILL);

  if (!acquireLock()) {
    warn('⚠️  Outro sync em execução. Saindo.');
    out('STATUS:LOCKED');
    process.exit(0);
  }
  process.on('exit', releaseLock);

  log('🚀 Iniciando sync do orçamento...');
  /** @type {SyncCtx} */
  const ctx        = /** @type {any} */ ({ warnings: [] });
  const phaseTimes = /** @type {Record<string, string>} */ ({});

  await pipeline.runPhases(pipeline.PHASES, ctx, phaseTimes);

  pipeline.doStructuredOutput(ctx);

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  log(`\n✅ Concluído em ${elapsed}s`);

  out(`METRIC:sync_duration_s:${elapsed}`);
  for (const phase of pipeline.PHASES) out(`METRIC:phase:${phase.name}:${phaseTimes[phase.name] ?? '0.0'}s`);
  out(`METRIC:llm_tokens_in:${ctx.tokensIn}`);
  out(`METRIC:llm_tokens_out:${ctx.tokensOut}`);
  out(`METRIC:http_retries:${getHttpRetryCount()}`);
  out(`METRIC:ab_failures:${ctx.abFailed.length}`);
  out(`METRIC:pluggy_failures:${ctx.pluggyFailed.length}`);

  await pipeline.doErrorNotifications(ctx);
  await pipeline.doNotifications(ctx);
  await shutdown();
}

// ─── ERROR HANDLER ────────────────────────────────────────────────────────────

async function _handleFatalError(e) {
  warn('⚠️  Erro fatal: ' + e.message);
  out('STATUS:FAIL:' + (e.code || e.constructor?.name || 'Error'));
  try {
    if (DRY_RUN) {
      warn('⚠️  Aviso de erro fatal omitido em dry-run');
    } else if (config.pushover.user && config.pushover.token) {
      if (shouldSendFatalErrorAlert()) {
        markFatalErrorAlerted();
        const errMsg  = e.message || `(erro sem mensagem — ${e.constructor?.name || 'Error'})`;
        const errBody = `${errMsg}\n${e.stack?.slice(0, 500) || ''}`.trim();
        const { sendErrorAlert } = require('./integrations/notify.js');
        const { createLocaleContext } = require('./lib/i18n.js');
        const context = createLocaleContext(config.localization?.locale === 'en' ? 'en' : 'pt-BR');
        await sendErrorAlert(
          context.t('notifications:errors.crash.title'),
          context.t('notifications:errors.crash.body', {
            details: errBody || context.t('notifications:errors.crash.noDetails'),
          }),
        );
      } else {
        warn('⚠️  Alerta de crash suprimido (circuit breaker — cooldown de 5min ativo)');
      }
    }
  } catch (notifyErr) { warn('⚠️  Pushover de erro fatal falhou: ' + notifyErr.message); }
  try { await shutdown(); }
  catch (shutdownErr) { warn('⚠️  Falha ao encerrar SDK: ' + shutdownErr.message); }
  process.exit(1);
}

// ─── DISPATCHER ───────────────────────────────────────────────────────────────

function _anyForceFlag() {
  return FORCE || FORCE_IMPORT_PLUGGY || FORCE_ACTUAL_SYNC || FORCE_OPENFINANCE_EXTRACT
      || FORCE_MORNING || FORCE_MONTHLY || FORCE_BUDGET || FORCE_DAILY || FORCE_WEEKLY || FORCE_BIG4
      || FORCE_MONTHLY_SPENDING || FORCE_ANNUAL || MONTHLY_OF || IMPORT_ACCOUNT;
}

function _writeTriggerForCurrentFlags() {
  const { writeTrigger } = require('./daemon/trigger.js');
  let type, triggerArgs = {};
  if (MONTHLY_OF)                   { type = 'monthly-email-of'; triggerArgs = MONTHLY_OF; }
  else if (IMPORT_ACCOUNT)          { type = 'account-import'; triggerArgs = { accountId: IMPORT_ACCOUNT }; }
  else if (FORCE)                   type = 'force-sync';
  else if (FORCE_IMPORT_PLUGGY)     type = 'import-pluggy';
  else if (FORCE_ACTUAL_SYNC)       type = 'force-actual-sync';
  else if (FORCE_OPENFINANCE_EXTRACT) type = 'force-openfinance-extract';
  else if (FORCE_BIG4)              type = 'force-big4-email';
  else if (FORCE_MONTHLY_SPENDING)  type = 'force-monthly-spending';
  else if (FORCE_ANNUAL)            type = 'force-annual-review-email';
  else if (FORCE_MORNING)           type = 'force-morning-email';
  else if (FORCE_MONTHLY)      type = 'force-monthly-email';
  else if (FORCE_BUDGET)       type = 'force-budget-email';
  else if (FORCE_DAILY)        type = 'force-daily-email';
  else if (FORCE_WEEKLY)       type = 'force-weekly-email';
  try {
    writeTrigger(type, triggerArgs);
    log(`🎯 Daemon detectado — trigger "${type}" enfileirado.`);
    out('STATUS:QUEUED:' + type);
    process.exit(0);
  } catch (e) {
    warn(`⚠️  Falha ao enfileirar trigger: ${e.message}`);
    process.exit(1);
  }
}

// --hash-password já registrou o prompt acima (callback sai com o hash).
// Nenhum outro caminho pode rodar em paralelo: main() dispararia o sync
// inteiro e runDaemon() abriria o SDK do daemon, ambos concorrendo com o
// prompt. O readline mantém o event loop vivo até a resposta.
if (HASH_PASSWORD) {
  // o prompt acima é o único trabalho deste processo
} else if (DAEMON) {
  const { runDaemon, runDemoDaemon } = require('./daemon/daemon.js');
  require('./lib/update-check.js').startUpdateChecks();
  (require('./lib/demo.js').enabled() ? runDemoDaemon : runDaemon)().catch(_handleFatalError);
} else if (!STANDALONE && !DRY_RUN && daemonLockExists() && _anyForceFlag()) {
  // dry-run nunca vira pedido ao daemon: com o daemon no ar, um trigger faria a
  // sincronização ou o envio de verdade, contrariando a promessa de não escrever
  // nem enviar nada. Roda localmente no main(), que respeita DRY_RUN.
  _writeTriggerForCurrentFlags();
} else {
  main().catch(_handleFatalError);
}
