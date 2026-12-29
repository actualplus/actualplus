'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions, loadWebScripts, installSharedFormatters } = require('./_web-harness.js');

const SOBRE_HTML = fs.readFileSync(
  path.join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');

/**
 * Monta a página Sobre com o ambiente de push controlado e roda o init real de
 * web/sobre.js — nada de stub do componente, senão o teste mede a si mesmo.
 *
 * @param {import('playwright').Browser} browser
 * @param {{push?: boolean, permission?: string, config?: object, subscription?: object|null,
 *   failSubscribe?: boolean}} env
 */
// O card só existe em celular, e o Chromium do harness se anuncia como desktop:
// sem este UA a seção nasce (e continua) hidden e toda asserção abaixo mediria
// um card que nunca foi montado.
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

async function mountSobre(browser, env = {}) {
  const page = await browser.newPage({ userAgent: env.ua || IPHONE_UA });
  await page.setContent(`<body>${SOBRE_HTML}</body>`);

  await page.evaluate((e) => {
    /** @type {any} */ (window).__calls = [];

    if (e.push !== false) {
      /** @type {any} */ (window).PushManager = function () {};
      /** @type {any} */ (window).Notification = {
        permission: e.permission || 'default',
        requestPermission: async () => 'granted',
      };
      /** @type {any} */ (navigator).serviceWorker = {
        ready: Promise.resolve({
          pushManager: {
            getSubscription: async () => e.subscription ?? null,
            subscribe: async () => e.subscription ?? {
              endpoint: 'https://web.push.apple.com/novo',
              keys: { p256dh: 'p', auth: 'a' },
              toJSON() { return { endpoint: this.endpoint, keys: this.keys }; },
              unsubscribe: async () => true,
            },
          },
        }),
        addEventListener: () => {},
      };
    }

    /** @type {any} */ (window).initPullToRefresh = () => {};
    window.fetch = async (url, opts) => {
      /** @type {any} */ (window).__calls.push({ url: String(url), method: opts?.method || 'GET' });
      if (e.failSubscribe && String(url) === '/api/push/subscribe') {
        return /** @type {any} */ ({
          ok: false, status: 500, json: async () => ({ ok: false, error: 'falha ao gravar' }),
        });
      }
      const body = String(url).startsWith('/api/push/config')
        ? { ok: true, enabled: true, publicKey: 'BPubKey', subscribed: true, ...e.config }
        : { ok: true, sent: 1 };
      return /** @type {any} */ ({ ok: true, status: 200, json: async () => body });
    };
  }, env);

  await installSharedFormatters(page);
  await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
  await page.evaluate(() => /** @type {any} */ (window).Pages.sobre.init(document.body));
  await page.waitForFunction(() => document.getElementById('sb-push').textContent !== '—');
  return page;
}

/** @param {import('playwright').Page} page */
const readCard = page => page.evaluate(() => ({
  label:      document.getElementById('sb-push').textContent,
  hint:       document.getElementById('sb-push-hint').textContent,
  hintHidden: document.getElementById('sb-push-hint').hidden,
  actionsHidden: document.getElementById('sb-push-actions').hidden,
  toggle:     document.getElementById('sb-push-toggle').textContent,
  testHidden: document.getElementById('sb-push-test').hidden,
  calls:      /** @type {any} */ (window).__calls,
}));

test('card de Web Push da página Sobre', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  try {
    await t.test('inscrito: mostra ativado, com desativar e teste', async () => {
      const page = await mountSobre(browser, {
        subscription: { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } },
      });
      const card = await readCard(page);

      assert.equal(card.label, 'ativado');
      assert.equal(card.actionsHidden, false);
      assert.equal(card.toggle, 'Desativar');
      assert.equal(card.testHidden, false);
      await page.close();
    });

    await t.test('não inscrito: oferece ativar e esconde o teste', async () => {
      const page = await mountSobre(browser, { subscription: null });
      const card = await readCard(page);

      assert.equal(card.label, 'desativado');
      assert.equal(card.toggle, 'Ativar');
      assert.equal(card.testHidden, true);
      await page.close();
    });

    await t.test('servidor sem VAPID: diz o que configurar, sem oferecer botão', async () => {
      const page = await mountSobre(browser, { config: { enabled: false } });
      const card = await readCard(page);

      assert.equal(card.label, 'desligado no servidor');
      assert.equal(card.actionsHidden, true);
      assert.match(card.hint, /página Configuração/);
      assert.match(card.hint, /Configuração/);
      await page.close();
    });

    await t.test('permissão negada: instrui, em vez de falhar mudo', async () => {
      const page = await mountSobre(browser, { permission: 'denied' });
      const card = await readCard(page);

      assert.equal(card.label, 'permissão negada');
      assert.equal(card.actionsHidden, true);
      assert.match(card.hint, /Ajustes › Notificações/);
      await page.close();
    });

    await t.test('iPhone fora da tela de início: manda instalar, não "não suportado"', async () => {
      // No Safari comum o iOS não expõe PushManager. A saída é instalar o PWA,
      // e é isso que o card precisa dizer — "não suportado" seria mentira.
      const page = await mountSobre(browser, { push: false });
      const card = await readCard(page);

      assert.equal(card.label, 'requer instalação');
      assert.equal(card.actionsHidden, true);
      assert.match(card.hint, /Tela de Início/i);
      await page.close();
    });

    await t.test('Android sem suporte a push: estado explícito, não silêncio', async () => {
      const page = await mountSobre(browser, { push: false, ua: ANDROID_UA });
      const card = await readCard(page);

      assert.equal(card.label, 'não suportado');
      assert.equal(card.actionsHidden, true);
      assert.equal(card.hintHidden, false);
      await page.close();
    });

    await t.test('no desktop a seção não existe na página — e não bate na API', async () => {
      // Removida, não desabilitada: push é recurso de celular aqui.
      const page = await browser.newPage();   // UA padrão do Chromium = desktop
      await page.setContent(`<body>${SOBRE_HTML}</body>`);
      await page.evaluate(() => {
        /** @type {any} */ (window).__calls = [];
        /** @type {any} */ (window).PushManager = function () {};
        /** @type {any} */ (window).Notification = { permission: 'default' };
        /** @type {any} */ (navigator).serviceWorker = {
          ready: Promise.resolve({ pushManager: { getSubscription: async () => null } }),
          addEventListener: () => {},
        };
        /** @type {any} */ (window).initPullToRefresh = () => {};
        window.fetch = async (url) => {
          /** @type {any} */ (window).__calls.push(String(url));
          return /** @type {any} */ ({ ok: true, status: 200, json: async () => ({ ok: true }) });
        };
      });
      await installSharedFormatters(page);
      await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
      await page.evaluate(() => /** @type {any} */ (window).Pages.sobre.init(document.body));
      await page.waitForTimeout(300);

      const seen = await page.evaluate(() => ({
        hidden: document.getElementById('sb-push-sec').hidden,
        visible: document.getElementById('sb-push-sec').getClientRects().length > 0,
        pushCalls: /** @type {any} */ (window).__calls.filter(u => u.includes('/api/push/')),
      }));

      assert.equal(seen.hidden, true);
      assert.equal(seen.visible, false);
      assert.deepEqual(seen.pushCalls, [], 'desktop não deve consultar /api/push/*');
      await page.close();
    });

    await t.test('a seção nasce hidden no partial — desktop nunca vê o card piscar', () => {
      // Fail-closed: se o JS não rodar, o card não aparece em lugar nenhum.
      assert.match(SOBRE_HTML, /id="sb-push-sec"[^>]*\shidden/);
    });

    await t.test('service worker que nunca ativa vira erro visível, não card travado', async () => {
      // `serviceWorker.ready` fica pendente para sempre nesse caso. Sem o
      // timeout, o card ficaria em "—" indefinidamente, sem dizer nada.
      const page = await browser.newPage({ userAgent: IPHONE_UA });
      await page.setContent(`<body>${SOBRE_HTML}</body>`);
      await page.evaluate(() => {
        /** @type {any} */ (window).PushManager = function () {};
        /** @type {any} */ (window).Notification = { permission: 'default' };
        /** @type {any} */ (navigator).serviceWorker = {
          ready: new Promise(() => {}),   // nunca resolve
          addEventListener: () => {},
        };
        /** @type {any} */ (window).initPullToRefresh = () => {};
        window.fetch = async () => /** @type {any} */ ({
          ok: true, status: 200,
          json: async () => ({ ok: true, enabled: true, publicKey: 'BPubKey' }),
        });
      });
      await installSharedFormatters(page);
      await loadWebScripts(page, ['sobre-model.js', 'sobre.js']);
      await page.evaluate(() => /** @type {any} */ (window).Pages.sobre.init(document.body));
      await page.waitForFunction(
        () => document.getElementById('sb-push').textContent !== '—', null, { timeout: 15000 });

      const card = await readCard(page);
      assert.equal(card.label, 'erro');
      assert.match(card.hint, /service worker não ativou/);
      await page.close();
    });

    await t.test('reconciliação: subscription órfã no browser é reenviada ao servidor', async () => {
      // O iOS rotaciona a subscription sem avisar; sem isto o push para de
      // chegar e nada denuncia. O servidor diz subscribed:false, o browser tem
      // uma — a página tem que re-POSTar sozinha.
      const page = await mountSobre(browser, {
        subscription: { endpoint: 'https://web.push.apple.com/rotacionada', keys: { p256dh: 'p', auth: 'a' } },
        config: { subscribed: false },
      });
      const { calls, label } = await readCard(page);

      assert.ok(
        calls.some(c => c.url === '/api/push/subscribe' && c.method === 'POST'),
        `esperava re-POST em /api/push/subscribe; chamadas: ${JSON.stringify(calls)}`);
      assert.equal(label, 'ativado');
      await page.close();
    });

    await t.test('subscription já conhecida não gera re-POST', async () => {
      const page = await mountSobre(browser, {
        subscription: { endpoint: 'https://web.push.apple.com/ok', keys: { p256dh: 'p', auth: 'a' } },
        config: { subscribed: true },
      });
      const { calls } = await readCard(page);

      assert.ok(!calls.some(c => c.url === '/api/push/subscribe'),
        'toda abertura do app reescreveria o arquivo de subscriptions');
      await page.close();
    });

    await t.test('falha ao reconciliar a inscrição vira erro, não "ativado"', async () => {
      // O POST respondia 500 com { ok: false }; sem validar `res.ok`, o card
      // anunciava notificações ativadas mesmo sem o servidor ter gravado nada.
      const page = await mountSobre(browser, {
        subscription: { endpoint: 'https://web.push.apple.com/orfa', keys: { p256dh: 'p', auth: 'a' } },
        config: { subscribed: false },
        failSubscribe: true,
      });
      const card = await readCard(page);

      assert.equal(card.label, 'erro');
      assert.notEqual(card.label, 'ativado');
      assert.match(card.hint, /Não foi possível ler o estado das notificações/);
      assert.ok(card.calls.some(c => c.url === '/api/push/subscribe' && c.method === 'POST'));
      await page.close();
    });

    await t.test('falha ao ativar mantém o cartão em erro, sem prometer sucesso', async () => {
      const page = await mountSobre(browser, { subscription: null, failSubscribe: true });
      await page.click('#sb-push-toggle');
      await page.waitForFunction(() => document.getElementById('sb-push').textContent === 'falhou');

      const card = await readCard(page);
      assert.equal(card.label, 'falhou');
      assert.match(card.hint, /Não foi possível alterar as notificações/);
      assert.equal(card.toggle, 'Ativar', 'o botão volta a oferecer a ação');
      await page.close();
    });
  } finally {
    await browser.close();
  }
});

// Sair e voltar durante uma alteração: a operação termina, mas a montagem
// antiga não toca no card da nova.
const SUB = { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } };

/**
 * Card inscrito (ou não) cujo próximo pedido a `url` fica preso até soltar.
 * @param {import('playwright').Browser} browser
 * @param {{url: string, inscrito: boolean}} cenario
 */
async function mountComPedidoPreso(browser, { url, inscrito }) {
  const subscription = inscrito ? { ...SUB, unsubscribe: undefined } : null;
  const page = await mountSobre(browser, { subscription });
  const erros = [];
  page.on('pageerror', e => erros.push(e.message));
  await page.clock.install();
  await page.evaluate(async ({ preso, sub }) => {
    const w = /** @type {any} */ (window);
    if (sub) {
      const reg = await /** @type {any} */ (navigator).serviceWorker.ready;
      reg.pushManager.getSubscription = async () => ({ ...sub, unsubscribe: async () => true });
    }
    const real = w.fetch;
    let segurar = true;
    w.fetch = async (u, opts) => {
      if (segurar && String(u).startsWith(preso)) {
        segurar = false;
        await new Promise(resolve => { w.__soltar = resolve; });
      }
      return real(u, opts);
    };
  }, { preso: url, sub: subscription });
  return { page, erros };
}

/** Desmonta, troca o DOM, monta de novo e observa o card novo. */
async function sairEVoltar(page) {
  await page.evaluate(html => {
    const w = /** @type {any} */ (window);
    w.Pages.sobre.teardown();
    document.body.innerHTML = html;
    w.Pages.sobre.init(document.body);
  }, SOBRE_HTML);
  await page.waitForFunction(() => document.getElementById('sb-push').textContent !== '—');
}

const observarCard = page => page.evaluate(() => {
  const w = /** @type {any} */ (window);
  w.__mutacoes = 0;
  new MutationObserver(list => { w.__mutacoes += list.length; }).observe(
    document.getElementById('sb-push-sec'),
    { subtree: true, childList: true, attributes: true, characterData: true });
});

/** Solta o pedido preso, passa dos 2 s do aviso e conta o que mudou no card novo. */
async function soltarEContar(page) {
  await page.evaluate(() => /** @type {any} */ (window).__soltar());
  await page.clock.runFor(3000);
  return page.evaluate(() => /** @type {any} */ (window).__mutacoes);
}

test('sair e voltar durante uma alteração de push não toca no card novo', async (t) => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  /** @type {Array<[string, {url: string, inscrito: boolean}, string]>} */
  const casos = [
    ['ligar', { url: '/api/push/subscribe', inscrito: false }, '#sb-push-toggle'],
    ['desligar', { url: '/api/push/unsubscribe', inscrito: true }, '#sb-push-toggle'],
    ['testar', { url: '/api/push/test', inscrito: true }, '#sb-push-test'],
  ];
  for (const [nome, cenario, botao] of casos) {
    await t.test(nome, async () => {
      const { page, erros } = await mountComPedidoPreso(browser, cenario);
      await page.click(botao);
      await page.waitForFunction(() => '__soltar' in window);
      await sairEVoltar(page);
      await observarCard(page);
      assert.equal(await soltarEContar(page), 0);
      assert.deepEqual(erros, []);
      assert.equal(await page.locator(botao).isEnabled(), true);
      await page.close();
    });
  }

  await t.test('o timer do teste antigo não reabilita o botão do teste novo', async () => {
    const { page, erros } = await mountComPedidoPreso(
      browser, { url: '/api/nunca', inscrito: true });
    await page.click('#sb-push-test');
    await page.waitForFunction(
      () => document.getElementById('sb-push-test').textContent !== 'Enviar teste');
    await sairEVoltar(page);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const real = w.fetch;
      w.fetch = (u, opts) => String(u) === '/api/push/test' ? new Promise(() => {}) : real(u, opts);
    });
    await page.click('#sb-push-test');
    await page.clock.runFor(3000);
    assert.equal(await page.locator('#sb-push-test').isDisabled(), true);
    assert.deepEqual(erros, []);
    await page.close();
  });

  await t.test('estado lido pela montagem antiga não sobrescreve o da nova', async () => {
    const { page, erros } = await mountComPedidoPreso(
      browser, { url: '/api/push/config', inscrito: true });
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const real = w.fetch;
      let primeiro = true;
      w.fetch = async (u, opts) => {
        const atrasada = primeiro && String(u) === '/api/push/config';
        if (atrasada) primeiro = false;
        const res = await real(u, opts);
        return atrasada
          ? { ok: true, status: 200, json: async () => ({ ok: true, enabled: false }) }
          : res;
      };
      w.Pages.sobre.teardown();
      w.Pages.sobre.init(document.body);
    });
    await page.waitForFunction(() => '__soltar' in window);
    await sairEVoltar(page);
    await observarCard(page);
    assert.equal(await soltarEContar(page), 0);
    assert.deepEqual(erros, []);
    await page.close();
  });
});
