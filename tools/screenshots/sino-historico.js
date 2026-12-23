'use strict';
// @ts-check
// Capturas de revisão do sino unificado (alertas ativos + histórico).
// Reproduz o relógio e o calendário da fixture do site; as linhas do histórico
// são sintéticas e ficam em `qa/sino-historico/`. Uso:
//   node tools/screenshots/sino-historico.js
// Requer o Playwright já instalado (npm ci). Não toca em produção nem em dados
// reais: o servidor fake serve apenas fixtures do repositório.

require('../../tests/_setup.js');

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { createFakeServer } = require('./generate.js');
const { alertasFacts } = require('../../web/dashboard-model.js');

const OUT_DIR = path.join(__dirname, '..', '..', 'qa', 'sino-historico');
const NOW = '2026-06-12T14:00:00-03:00';
const WIDTHS = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
  { width: 412, height: 915 },
  { width: 440, height: 956 },
  { width: 1440, height: 900 },
];

/** @param {number} n @param {{unread?: number, resolved?: boolean}} [opts] */
function history(n, opts = {}) {
  const titles = [
    ['Conta atrasada', 'bad', ['bell', 'push'], '/'],
    ['Resumo diário', 'ok', ['email'], '/'],
    ['Saldo negativo · Conta Corrente', 'bad', ['bell'], '/contas'],
    ['Fatura fechada · Cartão', 'warn', ['bell', 'push'], '/contas'],
    ['Resumo semanal', 'ok', ['email'], '/relatorios'],
    ['Plano Consciente', 'ok', ['email'], '/plano'],
    ['3 transações novas', 'info', ['push'], '/transacoes'],
    ['Atualização disponível', 'info', ['push'], '/sobre'],
    ['Erro ao salvar a importação', 'error', ['ui'], null],
    ['Configuração salva', 'ok', ['ui'], null],
    ['Dívida desatualizada', 'warn', ['bell'], '/contas'],
    ['Orçado vs realizado', 'ok', ['email'], '/relatorios'],
    ['Agenda do dia', 'ok', ['email'], '/'],
    ['Projeção de orçamento', 'ok', ['email'], '/forecast'],
    ['Relatório executivo', 'ok', ['email'], '/relatorios'],
  ];
  return {
    ok: true,
    unread: opts.unread ?? 0,
    total: n,
    nextCursor: n >= 10 ? 'cursor-proxima-pagina' : null,
    items: Array.from({ length: n }, (_, i) => {
      const [title, tone, channels, href] = titles[i % titles.length];
      const when = new Date(Date.parse('2026-06-12T13:10:00-03:00') - i * 43 * 60 * 1000).toISOString();
      return {
        id: String(i + 1).padStart(20, '0'),
        key: 'evt:' + i,
        kind: channels.includes('email') ? 'report' : channels.includes('ui') ? 'ui' : 'alert',
        tone,
        title,
        detail: '',
        href,
        channels,
        createdAt: when,
        updatedAt: when,
        lastSeenAt: when,
        resolvedAt: opts.resolved && i === 0 ? when : null,
        readAt: i < (opts.unread ?? 0) ? null : when,
      };
    }),
  };
}

const ALERTAS = {
  vazio: alertasFacts({}),
  meio: alertasFacts({
    overdue: [{ amount: -250000 }],
    uncategorized: { count: 3, total: 4500 },
  }),
  cheio: alertasFacts({
    overdue: [{ amount: -250000 }, { amount: -98000 }, { amount: -45000 }],
    configuration: { blocked: 2 },
    automation: { newProposals: 3, conflicts: 1, integrity: true },
    plan: {
      budgetSemantics: { mode: 'tracking', available: true },
      unplanned: { total: 5000, zeroBudget: [{ name: 'Mercado', spent: 2000 }], uncategorized: { count: 4, total: 7800 } },
      overBudget: { total: 1200, categories: [{ name: 'Lazer', excess: 1200, budgeted: 5000 }] },
      classification: {
        enabled: { fixed: true, guiltFree: true }, configured: { fixed: true, guiltFree: true },
        unmatched: { fixed: [], guiltFree: [] }, overlaps: [], coverage: { pct: 100 },
      },
    },
  }),
};

const HISTORICO = {
  vazio: history(0),
  meio: history(5, { unread: 2, resolved: true }),
  cheio: history(15, { unread: 7, resolved: true }),
};

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const server = createFakeServer();
  await new Promise(resolve => /** @type {any} */ (server).listen(0, '127.0.0.1', resolve));
  const port = /** @type {any} */ (server.address()).port;
  const browser = await chromium.launch({ headless: true });
  try {
    for (const mode of /** @type {const} */ (['vazio', 'meio', 'cheio'])) {
      for (const viewport of WIDTHS) {
        const page = await browser.newPage({ viewport, timezoneId: 'America/Sao_Paulo' });
        await page.clock.setFixedTime(NOW);
        await page.route('**/api/alertas', route => route.fulfill({ json: { ok: true, ...ALERTAS[mode], generatedAt: '2026-06-12T17:00:00.000Z' } }));
        await page.route(/\/api\/notificacoes(\?.*)?$/, route => route.fulfill({ json: HISTORICO[mode] }));
        await page.route('**/api/notificacoes/ler', route => route.fulfill({ json: { ok: true, unread: 0 } }));
        await page.goto(`http://127.0.0.1:${port}/dashboard`, { waitUntil: 'load' });
        await page.locator('#dash-horizonte .card').first().waitFor({ state: 'attached' });
        await page.locator('#btn-alerts').click();
        await page.locator('#alerts-panel').waitFor({ state: 'visible' });
        await page.locator('#alerts-panel .al-hd').waitFor({ state: 'attached' });
        await page.waitForTimeout(350); // transição do popover/painel
        if (mode === 'vazio') {
          await page.waitForFunction(() => document.querySelector('#alerts-panel .al-hist-empty')?.textContent?.includes('Nenhuma'));
          const aberto = await page.locator('#alerts-panel [data-notif-hist]').getAttribute('aria-expanded');
          if (aberto !== 'false') throw new Error(`histórico vazio deveria começar recolhido em ${viewport.width}`);
        } else {
          await page.locator('#alerts-panel .al-hist-row').first().waitFor();
          const aberto = await page.locator('#alerts-panel [data-notif-hist]').getAttribute('aria-expanded');
          if (aberto !== 'true') throw new Error(`histórico com não lidas deveria começar expandido em ${viewport.width}`);
        }
        const metrics = await page.evaluate(() => {
          const panel = /** @type {HTMLElement} */ (document.getElementById('alerts-panel'));
          const body = /** @type {HTMLElement} */ (panel.querySelector('.al-body'));
          return {
            overflowX: panel.scrollWidth > panel.clientWidth + 1 || body.scrollWidth > body.clientWidth + 1,
            height: Math.round(panel.getBoundingClientRect().height),
            viewport: innerHeight,
            rows: panel.querySelectorAll('.al-hist-row').length,
            active: panel.querySelectorAll('.al-row').length,
          };
        });
        if (metrics.overflowX) throw new Error(`overflow horizontal em ${mode}-${viewport.width}`);
        if (metrics.height > metrics.viewport) throw new Error(`painel maior que a janela em ${mode}-${viewport.width}`);
        const file = path.join(OUT_DIR, `sino-${mode}-${viewport.width}.jpg`);
        await page.screenshot({ path: file, type: 'jpeg', quality: 88 });
        console.log(`${path.relative(process.cwd(), file)} — ativos ${metrics.active}, histórico ${metrics.rows}, altura ${metrics.height}/${metrics.viewport}`);
        if (mode === 'cheio' && (viewport.width === 390 || viewport.width === 1440)) {
          // Histórico cheio e aberto, leitura em lote: recolhe a seção sem fechar
          // a central e sem estourar a largura ou a altura da janela.
          await page.locator('#alerts-panel [data-notif-read-all]').click();
          await page.waitForFunction(() => {
            const toggle = document.querySelector('#alerts-panel [data-notif-hist]');
            return !document.querySelector('#alerts-panel .al-hist-unread')
              && toggle?.getAttribute('aria-expanded') === 'false';
          });
          const lidas = await page.evaluate(() => {
            const panel = /** @type {HTMLElement} */ (document.getElementById('alerts-panel'));
            const body = /** @type {HTMLElement} */ (panel.querySelector('.al-body'));
            const anchor = document.getElementById('alerts-anchor');
            return {
              open: anchor?.classList.contains('is-open') === true,
              expanded: panel.querySelector('[data-notif-hist]')?.getAttribute('aria-expanded'),
              overflowX: panel.scrollWidth > panel.clientWidth + 1 || body.scrollWidth > body.clientWidth + 1,
              height: Math.round(panel.getBoundingClientRect().height),
              viewport: innerHeight,
            };
          });
          if (!lidas.open) throw new Error(`central deveria continuar aberta após ler tudo em ${viewport.width}`);
          if (lidas.expanded !== 'false') throw new Error(`histórico deveria recolher após ler tudo em ${viewport.width}`);
          if (lidas.overflowX) throw new Error(`overflow horizontal após ler tudo em ${viewport.width}`);
          if (lidas.height > lidas.viewport) throw new Error(`painel maior que a janela após ler tudo em ${viewport.width}`);
          const lidasFile = path.join(OUT_DIR, `sino-cheio-${viewport.width}-lidas.jpg`);
          await page.screenshot({ path: lidasFile, type: 'jpeg', quality: 88 });
          console.log(`${path.relative(process.cwd(), lidasFile)} — central aberta, histórico recolhido`);
        }
        if (mode === 'vazio' && (viewport.width === 390 || viewport.width === 1440)) {
          // Segunda captura do mesmo cenário: a expansão manual do histórico vazio.
          await page.locator('#alerts-panel [data-notif-hist]').click();
          await page.locator('#alerts-panel .al-hist-empty').waitFor({ state: 'visible' });
          await page.waitForTimeout(150);
          const abertoFile = path.join(OUT_DIR, `sino-vazio-${viewport.width}-aberto.jpg`);
          await page.screenshot({ path: abertoFile, type: 'jpeg', quality: 88 });
          console.log(`${path.relative(process.cwd(), abertoFile)} — histórico expandido`);
        }
        await page.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch(error => {
  console.error('Erro:', error.message);
  process.exit(1);
});
