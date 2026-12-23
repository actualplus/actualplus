'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// A lei "um assunto, um número" (CLAUDE.md) já é guardada para CÁLCULO duplicado
// por tests/frontend-codigo-compartilhado.test.js. Este arquivo guarda a outra
// metade, que passou despercebida por mais tempo: **DEFINIÇÃO duplicada** — o
// mesmo rótulo entregando conceitos diferentes por superfície.
//
// O caso que originou o teste: "Poupança" tinha três fórmulas. A web e o
// Pushover mostravam aportes/receita (a definição do README); o e-mail de gasto
// mensal mostrava sobra/receita; o executivo mostrava saldo operacional/receita
// total. Um fixture de regressão fazia a web dizer 3% e o e-mail −165% no
// mesmo mês — 168 pontos de diferença sob a mesma palavra.

function readFiles(dirs, filter = /\.js$/) {
  const out = [];
  for (const dir of dirs) {
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, entry.name);
        if (entry.isDirectory()) {
          if (!/node_modules|icons|partials/.test(p)) walk(p);
        } else if (filter.test(entry.name)) {
          out.push({ rel: path.relative(ROOT, p), src: fs.readFileSync(p, 'utf8') });
        }
      }
    };
    walk(path.join(ROOT, dir));
  }
  return out;
}

test('taxa de poupança só é CALCULADA em actual/insights.js', () => {
  // Fora da função canônica, `savingsRate` só pode ser lida, repassada ou
  // recebida — nunca derivada. Divisão do lado direito de uma atribuição a
  // savingsRate é a assinatura de uma fórmula reimplementada.
  const offenders = [];
  for (const { rel, src } of readFiles(['web', 'email', 'actual', 'daemon', 'lib', 'orchestration'])) {
    if (rel === path.join('actual', 'insights.js')) continue;
    src.split('\n').forEach((line, i) => {
      if (!/\bsavingsRate\s*=[^=]/.test(line)) return;
      const rhs = line.slice(line.indexOf('=') + 1);
      if (/\//.test(rhs)) offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [],
    'taxa de poupança calculada fora de computeSavingsRate — use a função canônica:\n'
    + offenders.join('\n'));
});

test('nenhuma superfície rotula "Poupança" sobre a sobra do mês', () => {
  // Sobra (receita − despesa) é número legítimo e os dois e-mails já a estampam
  // no hero, em reais. O que não pode é a sobra reaparecer como percentual sob o
  // nome "Poupança", que no vocabulário Ramit deste projeto significa aporte.
  const offenders = [];
  for (const { rel, src } of readFiles(['web', 'email'])) {
    src.split('\n').forEach((line, i) => {
      if (!/Poupança/.test(line)) return;
      if (/\bdeficit\b|\bsaldo\b|\bsobra\b/i.test(line) && /savingsRate|%/.test(line)) {
        offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [],
    '"Poupança" apresentada sobre sobra/saldo — é aporte, não o que sobrou:\n'
    + offenders.join('\n'));
});

test('a descrição do patrimônio vem da fonte única, não de literal por página', () => {
  // Relatórios dizia "soma de todas as contas" (falso: USD fica de fora, em
  // lib/format-shared.js liveNetWorth e em lib/state.js buildMonthlyReport) e
  // Contas dizia "excluindo USD" sem citar imóvel e financiamento. Mesmo número,
  // duas descrições, cada uma omitindo o que a outra afirmava.
  const shared = fs.readFileSync(path.join(ROOT, 'lib', 'format-shared.js'), 'utf8');
  assert.match(shared, /NET_WORTH_SCOPE\s*=/, 'a descrição canônica sumiu de format-shared.js');

  // O tooltip de patrimônio de Relatórios passou para o modelo, então o literal
  // também não pode reaparecer lá — e o consumo canônico é exigido no modelo.
  for (const page of ['relatorios', 'relatorios-model', 'contas']) {
    const src = fs.readFileSync(path.join(ROOT, 'web', `${page}.js`), 'utf8');
    const tips = src.match(/tooltip:\s*['"`][^'"`]*patrim[^'"`]*['"`]/gi) || [];
    assert.deepEqual(tips, [],
      `${page}.js descreve patrimônio com literal próprio — use NET_WORTH_SCOPE`);
  }
  const relatoriosModel = fs.readFileSync(path.join(ROOT, 'web', 'relatorios-model.js'), 'utf8');
  const contasModel = fs.readFileSync(path.join(ROOT, 'web', 'contas-model.js'), 'utf8');
  for (const [name, src] of [['relatorios-model', relatoriosModel], ['contas-model', contasModel]]) {
    assert.match(src, /NET_WORTH_SCOPE/, `${name}.js parou de consumir a descrição canônica`);
  }
  // O texto tem que afirmar o tratamento de USD que o código realmente faz.
  assert.match(shared, /Contas em dólar só entram quando há cotação oficial \(PTAX\)/,
    'a descrição precisa declarar a condição de conversão de USD pela PTAX');
  const ptCommon = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'pt-BR', 'common.json'), 'utf8'));
  const enCommon = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'en', 'common.json'), 'utf8'));
  assert.match(ptCommon.netWorthScope, /dólar.*PTAX/,
    'netWorthScope em pt-BR precisa citar dólar e PTAX');
  assert.match(enCommon.netWorthScope, /Dollar.*PTAX/,
    'netWorthScope em en precisa citar Dollar e PTAX');
});

test('helper exportado para teste tem call site em produção', () => {
  // `_savingCopy` (v2.107.1) e `incomeProgress` eram funções corretas, testadas e
  // nunca chamadas. No primeiro caso havia um template resolvendo a mesma coisa
  // errado ao lado; o teste passava verde sobre a tela mostrando o contrário.
  // O escopo de DEFINIÇÃO nasceu só em `web/`, e foi por isso que
  // `buildProjectedByZone` (`actual/forecast.js`) sobreviveu exportada, testada
  // e sem nenhum call site enquanto o CLAUDE.md descrevia a terceira barra do
  // Dashboard como se ela existisse. O guarda não tinha como vê-la.
  const files = readFiles(['web', 'actual', 'daemon']);
  // O corpus de CALL SITE é maior que o de definição de propósito: função de
  // `actual/` é chamada de `orchestration/`, `email/`, `lib/`… Procurar o uso
  // só dentro do escopo de definição acusaria toda uma camada de falso positivo.
  const allSrc = readFiles([
    'web', 'actual', 'daemon', 'lib', 'email', 'integrations',
    'orchestration', 'pluggy', 'config', 'scripts', 'tools',
  ]).map(f => f.src).join('\n')
    + '\n' + fs.readFileSync(path.join(ROOT, 'sync.js'), 'utf8');
  const testSrc = readFiles(['tests']).map(f => f.src).join('\n');
  const offenders = [];

  // Aparecer numa lista de export (`return { fn, ... }`) NÃO é uso: era
  // exatamente assim que incomeProgress se disfarçava de viva. Some com esses
  // blocos antes de procurar referência, senão exportar basta para parecer vivo.
  const stripExportObjects = (src) => src.replace(
    /(?:return|module\.exports\s*=|globalThis\.\w+\s*=)\s*\{[^{}]*\}/g, '',
  );
  const refSrc = stripExportObjects(allSrc);

  // Conta no máximo `limit` ocorrências: para decidir basta saber se passa do
  // mínimo, e varrer o corpus inteiro para cada função custava ~20s.
  const countUpTo = (/** @type {RegExp} */ re, /** @type {string} */ src, /** @type {number} */ limit) => {
    let n = 0;
    while (n < limit && re.exec(src)) n++;
    return n;
  };
  for (const { rel, src } of files) {
    for (const m of src.matchAll(/^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm)) {
      const name = m[1];
      // init/teardown entram em window.Pages; handlers viram callback por nome.
      if (/^(init|teardown|_on)/.test(name)) continue;
      const escaped = name.replace(/\$/g, '\\$');
      // Só a própria definição chama `name(`: nenhum call site.
      if (countUpTo(new RegExp('\\b' + escaped + '\\s*\\(', 'g'), allSrc, 2) !== 1) continue;
      // Referência que sobra depois de tirar definição e export: callback.
      const definitions = (refSrc.match(new RegExp('function\\s+' + escaped + '\\b', 'g')) || []).length;
      if (countUpTo(new RegExp('\\b' + escaped + '\\b', 'g'), refSrc, definitions + 1) !== definitions) continue;
      if (new RegExp('\\b' + escaped + '\\b').test(testSrc)) {
        offenders.push(`${rel}  ${name}`);
      }
    }
  }
  // RATCHET. Ao ampliar o escopo de `web/` para `actual/`+`daemon/` (revisão de
  // design 09/2026), treze funções mortas PRÉ-EXISTENTES vieram junto. Apagá-las
  // é limpeza legítima e independente — mexe em sdk/session/trigger/insights —,
  // e não cabia no lote que ampliou o guarda. Elas ficam nomeadas aqui para que
  // o guarda passe a pegar toda função NOVA sem esconder as antigas.
  //
  // Esta lista só encolhe. Item removido do código sai daqui junto; nada entra.
  const DIVIDA_CONHECIDA = [
    'actual/accounts.js  accountNameByRole',
    'actual/bills.js  reconcileBill',
    'actual/budget-observability.js  resetBudgetObservability',
    'actual/historico.js  fetchProjecaoMes',
    'actual/import-rules/store.js  hasAnalysisJobInWindow',
    'actual/insights.js  fetchAllocSplit',
    'actual/insights.js  _mergeAccountTransactions',
    'actual/sdk.js  restructureCategories',
    'daemon/session.js  validateSession',
    'daemon/trigger.js  clearTrigger',
  ];

  const novos = offenders.filter((o) => !DIVIDA_CONHECIDA.includes(o));
  assert.deepEqual(novos, [],
    'função testada sem nenhum call site em produção — ligue-a ou remova-a:\n'
    + novos.join('\n'));

  // A outra ponta do ratchet: item que já foi consertado tem de sair da lista,
  // senão ela vira cemitério e para de descrever a dívida real.
  const jaResolvidos = DIVIDA_CONHECIDA.filter((d) => !offenders.includes(d));
  assert.deepEqual(jaResolvidos, [],
    'estes já têm call site (ou sumiram) — remova-os de DIVIDA_CONHECIDA:\n'
    + jaResolvidos.join('\n'));
});

test('"projetada" nomeia a estimativa da Projeção, nunca o conhecido do Dashboard', () => {
  // O Dashboard usa conhecido (realizado + agendado), enquanto a Projeção usa
  // estimativa com mediana das categorias sem agendamento. O mesmo rótulo para
  // leituras diferentes quebraria a regra "um assunto, um número".
  const rel = path.join('web', 'dashboard.js');
  const dash = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const { createLocaleContext } = require('../lib/i18n');
  for (const locale of ['pt-BR', 'en']) {
    const tooltip = createLocaleContext(locale).t('dashboard:safety.aheadTip');
    assert.match(tooltip, locale === 'pt-BR' ? /já feitas e agendadas/ : /made and scheduled/,
      'o tooltip do "Mês à frente" precisa nomear o conhecido, não uma estimativa');
    assert.doesNotMatch(tooltip, /despesas? projetad|projected expense/i);
  }
  const offenders = dash.split('\n')
    .map((line, i) => ({ line: line.trim(), n: i + 1 }))
    // Comentário explica a regra e cita o termo de propósito; o que vale é o
    // texto emitido.
    .filter(({ line }) => !/^(?:\/\/|\*|\/\*)/.test(line) && /despesas? projetad/i.test(line))
    .map(({ line, n }) => `${rel}:${n}  ${line}`);
  assert.deepEqual(offenders, [],
    'o Dashboard soma só o conhecido — "despesa projetada" é da Projeção:\n' + offenders.join('\n'));

  // A outra ponta: a Projeção continua nomeando a estimativa dela de projetada.
  const forecast = fs.readFileSync(path.join(ROOT, 'web', 'forecast.js'), 'utf8');
  const forecastPt = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'pt-BR', 'forecast.json'), 'utf8'));
  const forecastEn = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'en', 'forecast.json'), 'utf8'));
  assert.equal(forecastPt.titles.rdProj, 'Receita × Despesa projetadas',
    'a Projeção deixou de declarar que estima — o rótulo é o que separa os dois números');
  assert.equal(forecastEn.titles.rdProj, 'Projected Income × Expenses');
  assert.match(forecast, /t\('titles\.rdProj'\)/);
});

test('a entidade "Gasto livre" tem UMA grafia em todo o app', () => {
  // Antes da revisão de design de 09/2026 conviviam "Gasto Livre" (×10),
  // "Gasto livre" (×7) e "G.Livre" (×3) — e três arquivos carregavam duas ou
  // três variantes INTERNAMENTE. É o vocabulário mais repetido do produto
  // (legenda de gráfico, tabela de pilar, card de alocação) e era o único sem
  // guarda: o teste de rótulo canônico cobria só "Poupança" e "Patrimônio".
  //
  // Forma plena: "Gasto livre". Abreviação, só onde a legenda é apertada:
  // "Gasto livre" — com espaço e minúscula, para casar com a forma plena.
  const proibidas = [
    ['Gasto Livre', 'use "Gasto livre"'],
    ['G.Livre', 'use "Gasto livre"'],
    ['G.livre', 'use "Gasto livre"'],
    ['Gasto Livre', 'use "Gasto livre"'],
  ];
  const offenders = [];
  // `email/` entra junto: o mesmo pilar aparece no relatório e na tela, e
  // unificar só a web trocaria três grafias por duas — uma na página, outra no
  // e-mail que descreve a mesma coisa.
  for (const { rel, src } of readFiles(['web', 'email'], /\.(js|css|html)$/)) {
    src.split('\n').forEach((line, i) => {
      for (const [bad, hint] of proibidas) {
        if (line.includes(bad)) offenders.push(`${rel}:${i + 1}  "${bad}" — ${hint}`);
      }
    });
  }
  assert.deepEqual(offenders, [],
    'grafia divergente da entidade canônica:\n' + offenders.join('\n'));
});
