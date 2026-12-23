#!/usr/bin/env node
'use strict';
// @ts-check
// =============================================================
//  PONTE DE MIGRAÇÃO — .env  →  parameters.json
// =============================================================
//
// One-shot, roda no servidor antes do restart que sobe o código novo. Lê o
// `.env` atual, aplica os MESMOS parsers que `config/config.js` usava até a
// migração e escreve `~/.cache/actualplus/parameters.json`.
//
// Os parsers estão duplicados aqui de propósito. Eles saíram do `config.js`
// (o JSON já entrega array e número, não há o que parsear), e este script é o
// único lugar que ainda precisa entender o formato antigo. Importá-los de volta
// para o caminho quente só para servir a este arquivo seria manter um formato
// morto vivo — que é justamente o que o corte seco quer evitar.
//
//   node scripts/migrate-env-to-parameters.js --dry-run   # imprime, não grava
//   node scripts/migrate-env-to-parameters.js             # grava
//
// Sai com código 1 quando encontra inconsistência que exige decisão humana —
// é para isso que o `--dry-run` do passo de deploy existe.

const fs   = require('fs');
const { parseEnvFile, ENV_PATH, parametersFile, saveParameters } = require('../lib/parameters.js');
const { defaultFor } = require('../config/config-schema.js');

const DRY_RUN = process.argv.includes('--dry-run');

// ─── Parsers do formato antigo ───────────────────────────────────────────────

/** @param {Record<string,string>} e @param {string} name @param {string} [fallback] */
const str = (e, name, fallback = '') => (e[name] || fallback);

/** @param {Record<string,string>} e @param {string} name @param {number} fallback */
function num(e, name, fallback) {
  const raw = e[name];
  if (!raw || !/^-?\d+(\.\d+)?$/.test(raw.trim())) return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
}

/** @param {string} raw @returns {string[]} */
const csv = raw => (raw || '').split(',').map(s => s.trim()).filter(Boolean);

/** Reais → centavos, sem erro de ponto flutuante. @param {number} reais */
const centavos = reais => Math.round(reais * 100);

/**
 * DAEMON_SYNC_WINDOWS / DAEMON_LIGHT_SYNC_WINDOWS: CSV ("7,13") e intervalo
 * ("8-18"); "off" desliga. Mesma lógica do `_parseSyncWindows` original.
 * @param {string} raw @param {number[]} def @returns {number[]}
 */
function parseSyncWindows(raw, def) {
  if (String(raw).trim().toLowerCase() === 'off') return [];
  if (!raw) return def;
  const horas = [];
  for (const parte of raw.split(',')) {
    const faixa = parte.trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (faixa) {
      const [ini, fim] = [Number(faixa[1]), Number(faixa[2])];
      if (ini < 0 || fim > 23) continue;
      for (let h = ini; h <= fim; h++) horas.push(h);
      continue;
    }
    const n = parseInt(parte.trim(), 10);
    if (!isNaN(n) && n >= 0 && n <= 23) horas.push(n);
  }
  if (horas.length === 0) return def;
  return [...new Set(horas)].sort((a, b) => a - b);
}

/** OVERDRAFT_ACCOUNTS: "Nome" ou "Nome:limite_em_reais". @param {string} raw */
function parseOverdraft(raw) {
  /** @type {Record<string, number>} */
  const limites = {};
  for (const entry of (raw || '').split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colon = trimmed.lastIndexOf(':');
    if (colon > 0) {
      const nome = trimmed.slice(0, colon).trim();
      const lim  = Number(trimmed.slice(colon + 1).trim());
      // Sem limite válido a conta continua sendo cheque especial, só que sem
      // monitoramento de utilização — 0 marca exatamente isso.
      if (nome) limites[nome] = Number.isFinite(lim) && lim > 0 ? centavos(lim) : 0;
    } else {
      limites[trimmed] = 0;
    }
  }
  return limites;
}

/** FORECAST_CADENCE_FOLLOWS: "Categoria:padrão". @param {string} raw */
function parseCadence(raw) {
  return csv(raw).map(par => {
    const i = par.lastIndexOf(':');
    if (i <= 0) return null;
    return { category: par.slice(0, i).trim(), schedule: par.slice(i + 1).trim() };
  }).filter(/** @returns {p is {category:string,schedule:string}} */ p => Boolean(p && p.category && p.schedule));
}

// ─── Montagem ────────────────────────────────────────────────────────────────

/**
 * @param {Record<string,string>} e
 * @returns {{parameters: Record<string, any>, problemas: string[], avisos: string[]}}
 */
function build(e) {
  const problemas = [];
  const avisos    = [];

  // Roster: AB_ACCOUNTS é a única lista chaveada por ID, e vira a espinha.
  const roster = csv(str(e, 'AB_ACCOUNTS')).map(entry => {
    const [id, ...rest] = entry.split(':');
    return { id: id.trim(), rotulo: rest.join(':').trim() };
  }).filter(c => c.id && c.rotulo);

  if (roster.length === 0) problemas.push('AB_ACCOUNTS está vazio ou ilegível — sem ele não há o que migrar.');

  const porRotulo = new Map(roster.map(c => [c.rotulo, c]));

  /**
   * As outras seis listas casam por NOME. Um nome que não existe em
   * AB_ACCOUNTS hoje é ignorado em silêncio pelo código — a conta simplesmente
   * não é classificada. Migrar esse silêncio seria carregar o bug para o
   * formato novo, então aqui ele vira erro que exige decisão.
   * @param {string} varName @param {string} raw @returns {string[]}
   */
  function resolver(varName, raw) {
    const nomes = csv(raw);
    const bons  = [];
    for (const nome of nomes) {
      if (porRotulo.has(nome)) bons.push(nome);
      else problemas.push(`${varName}: "${nome}" não aparece em AB_ACCOUNTS. Corrija o .env (ou remova o nome) antes de migrar.`);
    }
    return bons;
  }

  const cartoes    = new Set(resolver('CREDIT_CARD_ACCOUNTS', str(e, 'CREDIT_CARD_ACCOUNTS')));
  const emprestimos = new Set(resolver('LOAN_ACCOUNTS', str(e, 'LOAN_ACCOUNTS')));
  const iliquidas  = new Set(resolver('NON_LIQUID_ACCOUNTS', str(e, 'NON_LIQUID_ACCOUNTS')));

  // PLUGGY_ACCOUNTS só marca contas do Actual no caminho Pluggy do bank sync.
  // Nomes fora do AB_ACCOUNTS não têm mais destino (a coleta forçada via
  // navegador saiu) e viram aviso, sem erro de migração.
  const pluggyLista = csv(str(e, 'PLUGGY_ACCOUNTS'));
  const pluggyCtas  = new Set(pluggyLista.filter(nome => porRotulo.has(nome)));
  for (const nome of pluggyLista) {
    if (!porRotulo.has(nome)) {
      avisos.push(`PLUGGY_ACCOUNTS: "${nome}" não é conta do AB_ACCOUNTS — ignorado na marcação de contas.`);
    }
  }

  const overdraft = parseOverdraft(str(e, 'OVERDRAFT_ACCOUNTS'));
  for (const nome of Object.keys(overdraft)) {
    if (!porRotulo.has(nome)) problemas.push(`OVERDRAFT_ACCOUNTS: "${nome}" não aparece em AB_ACCOUNTS.`);
  }

  const nomeInvestimento = str(e, 'INVESTMENT_ACCOUNT_NAME', 'Investimentos');
  const nomeReserva      = str(e, 'SAVINGS_ACCOUNT_NAME',    'Economias');
  for (const [varName, nome] of [['INVESTMENT_ACCOUNT_NAME', nomeInvestimento], ['SAVINGS_ACCOUNT_NAME', nomeReserva]]) {
    if (!porRotulo.has(nome)) problemas.push(`${varName}="${nome}" não aparece em AB_ACCOUNTS — o pilar correspondente sairia zerado.`);
  }

  // `papel` é exclusivo: uma conta não é cartão E empréstimo. Ordem de
  // precedência declarada, e conflito vira aviso para o usuário conferir.
  /** @param {string} rotulo */
  function papelDe(rotulo) {
    const candidatos = [];
    if (rotulo === nomeInvestimento) candidatos.push('investimento');
    if (rotulo === nomeReserva)      candidatos.push('reserva');
    if (cartoes.has(rotulo))         candidatos.push('cartao');
    if (emprestimos.has(rotulo))     candidatos.push('emprestimo');
    if (candidatos.length > 1) {
      avisos.push(`"${rotulo}" se encaixava em mais de um papel (${candidatos.join(', ')}); ficou como "${candidatos[0]}".`);
    }
    if (candidatos.length >= 1) return candidatos[0];
    // Ilíquida sem outro papel é patrimônio (imóvel, veículo).
    return iliquidas.has(rotulo) ? 'patrimonio' : 'corrente';
  }

  const contas = roster.map(({ id, rotulo }) => {
    const papel = papelDe(rotulo);
    /** @type {Record<string, any>} */
    const conta = { id, rotulo, papel };
    if (Object.prototype.hasOwnProperty.call(overdraft, rotulo)) conta.chequeEspecial = overdraft[rotulo];
    if (pluggyCtas.has(rotulo)) conta.pluggy = true;
    return conta;
  });

  const provider = str(e, 'LLM_PROVIDER', 'anthropic');

  return {
    problemas,
    avisos,
    parameters: {
      actual: {
        serverUrl:  str(e, 'AB_SERVER_URL'),
        password:   str(e, 'AB_PASSWORD'),
        budgetId:   str(e, 'AB_BUDGET_ID'),
        budgetName: str(e, 'AB_BUDGET_NAME'),
      },
      contas,
      categorias: {
        // A herança categoria←conta do `.env` é materializada aqui: no formato
        // novo as duas são chaves independentes, sem fallback cruzado.
        investimento:      str(e, 'INVESTMENT_CATEGORY_NAME', nomeInvestimento),
        reserva:           str(e, 'SAVINGS_CATEGORY_NAME',    nomeReserva),
        fixos:             csv(str(e, 'FIXED_CATEGORIES')),
        gastoLivre:        csv(str(e, 'GUILT_FREE_CATEGORIES')),
        receitaRecorrente: csv(str(e, 'RECURRING_INCOME_CATEGORIES', '💼 Salário Líquido')),
        transferencia:     csv(str(e, 'TRANSFER_GROUP_PATTERNS', 'xfer')).map(s => s.toLowerCase()),
      },
      plano: {
        fixedRatioMax:       num(e, 'FIXED_RATIO_MAX', 0.70),
        guiltFreeRatioMax:   num(e, 'GUILT_FREE_RATIO_MAX', 0.20),
        reserveTargetMonths: num(e, 'RESERVE_TARGET_MONTHS', 6),
        investmentTarget:    centavos(num(e, 'INVESTMENT_TARGET', 0)),
        savingsTarget:       centavos(num(e, 'SAVINGS_TARGET', 0)),
      },
      forecast: {
        cadenceFollows: parseCadence(str(e, 'FORECAST_CADENCE_FOLLOWS')),
      },
      autotransferencia: {
        documentos: csv(str(e, 'SELF_TRANSFER_DOCUMENTS')),
        modo:       str(e, 'SELF_TRANSFER_LINK', 'off').toLowerCase(),
      },
      pushover: {
        user:  str(e, 'PUSHOVER_USER'),
        token: str(e, 'PUSHOVER_TOKEN'),
      },
      llm: {
        provider,
        anthropic: {
          apiKey:        str(e, 'ANTHROPIC_API_KEY'),
          model:         str(e, 'CLAUDE_MODEL', defaultFor('llm.anthropic.model')),
          fallbackModel: str(e, 'CLAUDE_FALLBACK_MODEL'),
        },
        openai: {
          apiKey:        str(e, 'OPENAI_API_KEY'),
          model:         str(e, 'OPENAI_MODEL'),
          fallbackModel: str(e, 'OPENAI_FALLBACK_MODEL'),
          baseUrl:       str(e, 'OPENAI_BASE_URL', 'https://api.openai.com/v1'),
        },
        autoCategorize:              str(e, 'LLM_AUTO_CATEGORIZE', 'off').toLowerCase(),
        autoCategorizeMinConfidence: str(e, 'LLM_AUTO_CATEGORIZE_MIN_CONFIDENCE', 'alta').toLowerCase(),
        suggestPayees:               str(e, 'LLM_SUGGEST_PAYEES', 'off').toLowerCase() === 'on',
      },
      email: {
        smtpHost: str(e, 'EMAIL_SMTP_HOST'),
        smtpPort: num(e, 'EMAIL_SMTP_PORT', 587),
        smtpUser: str(e, 'EMAIL_SMTP_USER'),
        smtpPass: str(e, 'EMAIL_SMTP_PASS'),
        from:     str(e, 'EMAIL_FROM'),
        to:       str(e, 'EMAIL_TO'),
      },
      pluggy: {
        clientId:     str(e, 'PLUGGY_CLIENT_ID'),
        clientSecret: str(e, 'PLUGGY_CLIENT_SECRET'),
        itemIds:      [],
      },
      notify: {
        errors:   str(e, 'NOTIFY_ERRORS',   'pushover'),
        morning:  str(e, 'NOTIFY_MORNING',  'email'),
        daily:    str(e, 'NOTIFY_DAILY',    'email'),
        weekly:   str(e, 'NOTIFY_WEEKLY',   'email'),
        monthly:  str(e, 'NOTIFY_MONTHLY',  'email'),
        big4:     str(e, 'NOTIFY_BIG4',     'email'),
        spending: str(e, 'NOTIFY_SPENDING', 'email'),
        budget:   str(e, 'NOTIFY_BUDGET',   'email'),
      },
      daemon: {
        // Os dois defaults chegavam por caminhos diferentes no `.env`, e é
        // preciso reproduzir cada um: a janela cheia caía numa lista default
        // (`optional(…, '')` + `[7,13,19,22]`), enquanto a leve caía numa
        // STRING default (`optional(…, '8-18')`) que só então era expandida.
        // Passar `[]` como default da leve desligaria o tick leve em silêncio.
        syncWindows:      parseSyncWindows(str(e, 'DAEMON_SYNC_WINDOWS'), [7, 13, 19, 22]),
        lightSyncWindows: parseSyncWindows(str(e, 'DAEMON_LIGHT_SYNC_WINDOWS', '8-18'), []),
      },
      frontend: {
        sessionDays: num(e, 'FRONTEND_SESSION_DAYS', 7),
        publicUrl:   str(e, 'FRONTEND_PUBLIC_URL').replace(/\/$/, ''),
      },
      webpush: {
        enable:     str(e, 'WEBPUSH_ENABLE', '0') === '1',
        publicKey:  str(e, 'WEBPUSH_VAPID_PUBLIC_KEY'),
        privateKey: str(e, 'WEBPUSH_VAPID_PRIVATE_KEY'),
        subject:    str(e, 'WEBPUSH_SUBJECT'),
        detail:     str(e, 'WEBPUSH_DETAIL', 'full'),
      },
    },
  };
}

// ─── Execução ────────────────────────────────────────────────────────────────

function main() {
  if (!fs.existsSync(ENV_PATH)) {
    console.error(`❌ Não achei o .env em ${ENV_PATH}. Nada a migrar.`);
    process.exit(1);
  }

  const { parameters, problemas, avisos } = build(parseEnvFile(ENV_PATH));

  for (const aviso of avisos) console.warn(`⚠️  ${aviso}`);

  if (problemas.length) {
    console.error(`\n❌ ${problemas.length} problema(s) impedem a migração:\n`);
    for (const p of problemas) console.error(`  • ${p}`);
    console.error('\nEsses nomes hoje são ignorados em silêncio pelo código. Corrija o .env e rode de novo.');
    process.exit(1);
  }

  const destino = parametersFile();

  if (DRY_RUN) {
    console.log(JSON.stringify(parameters, null, 2));
    console.error(`\n✅ Dry-run. Gravaria em ${destino} (${parameters.contas.length} contas).`);
    return;
  }

  if (fs.existsSync(destino)) {
    console.error(`❌ ${destino} já existe. Remova-o à mão se a intenção é regravar do zero.`);
    process.exit(1);
  }

  saveParameters(parameters);
  console.log(`✅ ${destino} criado (${parameters.contas.length} contas, modo 0600).`);
  console.log('   O .env continua no lugar — é o caminho de rollback. Depois de um ciclo estável,');
  console.log('   rode `node scripts/prune-env.js --dry-run` e depois sem a flag para deixar só as 9 de bootstrap.');
}

if (require.main === module) main();

module.exports = { build, parseSyncWindows, parseOverdraft, parseCadence };
