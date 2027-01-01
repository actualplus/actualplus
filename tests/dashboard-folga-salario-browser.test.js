'use strict';
require('./_setup');

// Contexto secundário do hero do Dashboard e detalhes do dia do salário no
// tooltip da folga. Com SHOT_DIR definido, grava capturas de 390 e 1440.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard } = require('./_dashboard-harness.js');
const { semNbsp } = require('./_web-harness.js');

const NOVEMBRO = '2026-11-10T12:00:00';
const CENARIOS = {
  'inicio-mes': { available: -2888171, perDay: null, until: '2026-11-25', horizonEnd: '2026-11-24', daysRemaining: 21,
    components: { aportes: 0, aportesOnPayday: 1242014, aportesPayroll: 593351, paydayIncome: 1850000,
      paydayOutflows: 234000, creditLimit: 1500000 } },
  'meio-mes': { available: 190000, perDay: 12666, until: '2026-11-25', horizonEnd: '2026-11-24', daysRemaining: 15,
    components: { aportes: 0, aportesOnPayday: 300000, paydayIncome: 1850000, paydayOutflows: 90000, creditLimit: 500000 } },
  'dia-salario': { available: 40000, perDay: 40000, until: '2026-11-25', horizonEnd: '2026-11-24', daysRemaining: 1,
    components: { aportes: 0, aportesOnPayday: 0, paydayIncome: 1850000, paydayOutflows: 12000, creditLimit: 500000 } },
};

/** @param {any} payload @param {any} over */
function aplicarCenario(payload, over) {
  Object.assign(payload.dailyBudget, { untilSalary: true, salaryOverdue: false, ...over,
    components: { ...payload.dailyBudget.components, ...over.components } });
}

/** @param {any} page @param {number} width */
async function conferirTooltip(page, width) {
  const tip = page.locator('#js-tooltip');
  await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
  const text = semNbsp(await tip.innerText());
  assert.match(text, /Até 24\/11 · salário em 25\/11/);
  assert.doesNotMatch(text, /Dia do salário|(?<!não )entram|saem|restam|Base:/);
  // Na falta, o texto diz que o salário não entra; na sobra, a conta traz o valor dele.
  if (/Quanto falta/.test(text)) {
    assert.match(text, /O salário e as receitas ainda não recebidas não entram/);
    assert.doesNotMatch(text, /Fora da conta/);
  } else {
    assert.match(text, /Fora da conta: salário de R\$ 18\.500,00/);
  }
  const box = await tip.boundingBox();
  assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1,
    `tooltip sem overflow horizontal: ${JSON.stringify(box)}`);
  return text;
}

for (const [nome, over] of Object.entries(CENARIOS)) {
  for (const width of [360, 390, 1440]) {
    test(`DASHBOARD folga: sem linha extra no hero e detalhes no tooltip (${nome}) a ${width}px`, async t => {
      const page = await _loadDashboard(t, { width, height: 900 }, p => aplicarCenario(p, over), { now: NOVEMBRO });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));

      const head = page.locator('#dash-head');
      assert.equal(await head.locator('.phead-note').count(), 0, 'a linha secundária extra não volta');
      const ctx = semNbsp(await head.locator('.phead-ctx').innerText());
      assert.doesNotMatch(ctx, /estoura o limite|cheque especial/);
      if (nome === 'inicio-mes') assert.match(ctx, /salário em 25\/11/);

      if (process.env.SHOT_DIR && [390, 1440].includes(width)) {
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${nome}-${width}-hero.png` });
      }

      await head.locator('.phead-val').hover();
      const text = await conferirTooltip(page, width);
      if (nome === 'inicio-mes') {
        assert.match(text, /Quanto falta para pagar o que vence até o próximo salário/);
        assert.match(text, /ainda faltariam R\$ 13\.881,71/);
      } else {
        assert.doesNotMatch(text, /cheque especial/);
      }
      if (nome === 'meio-mes') {
        assert.match(text, /Folga R\$ 1\.900,00/);
        assert.match(text, /Teto diário: R\$ 126,66 \(R\$ 1\.900,00 ÷ 15 dias\)/);
      }
      if (nome === 'dia-salario') {
        assert.match(text, /Folga R\$ 400,00/);
        assert.match(text, /Teto diário: R\$ 400,00 \(R\$ 400,00 ÷ 1 dia\)/);
      }

      const box = await head.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth,
        height: Math.round(el.getBoundingClientRect().height) }));
      assert.ok(box.scroll <= box.client + 1, `sem rolagem horizontal no hero: ${JSON.stringify(box)}`);
      assert.deepEqual(errors, [], 'sem erros de JavaScript na interação');
      if (process.env.SHOT_DIR && [390, 1440].includes(width)) {
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${nome}-${width}-tooltip.png` });
      }
      if (process.env.SHOT_DIR) console.log(nome, width, JSON.stringify(box));
    });
  }
}

test('DASHBOARD folga: tooltip abre por foco e Escape fecha', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, p => aplicarCenario(p, CENARIOS['inicio-mes']), { now: NOVEMBRO });
  const target = page.locator('#dash-head .phead-val');
  // Um Tab antes fixa a modalidade de teclado (o app abre no :focus-visible).
  await page.keyboard.press('Tab');
  await target.focus();
  const text = await conferirTooltip(page, 390);
  assert.match(text, /ainda faltariam R\$ 13\.881,71/);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#js-tooltip').isHidden());
});

test('DASHBOARD folga: tooltip abre por toque a 390px', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, p => aplicarCenario(p, CENARIOS['meio-mes']),
    { touch: true, now: NOVEMBRO });
  await page.locator('#dash-head .phead-val').tap();
  const text = await conferirTooltip(page, 390);
  assert.match(text, /Folga R\$ 1\.900,00/);
});

const RECEITAS = [
  { date: '2026-11-13', name: '13º salário', amount: 900000 },
  { date: '2026-11-18', name: 'Reembolso do plano', amount: 220000 }];

for (const width of [360, 390, 1440]) {
  for (const comReceita of [true, false]) {
    test(`DASHBOARD folga: linha de receitas agendadas no hero (${comReceita ? 'cheio' : 'vazio'}) a ${width}px`, async t => {
      const over = { ...CENARIOS['inicio-mes'], components: { ...CENARIOS['inicio-mes'].components,
        forecastIncomeTotal: comReceita ? 1120000 : 0, forecastIncomeItems: comReceita ? RECEITAS : [] } };
      const page = await _loadDashboard(t, { width, height: 900 }, p => aplicarCenario(p, over), { now: NOVEMBRO });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const head = page.locator('#dash-head');
      const ctx = semNbsp(await head.locator('.phead-ctx').innerText());
      assert.match(ctx, /salário em 25\/11/);
      const value = head.locator('.phead-ctx .prv');
      if (!comReceita) {
        assert.equal(await value.count(), 0, 'sem receita a linha não aparece');
        assert.doesNotMatch(ctx, /a receber até o salário/);
      } else {
        assert.match(ctx, /a receber até o salário: R\$ 11\.200,00/);
        assert.equal(semNbsp(await head.locator('.phead-val').innerText()).includes('11.200'), false,
          'a manchete não muda');
        await value.hover();
        await page.waitForFunction(() => document.getElementById('js-tooltip')?.classList.contains('visible'));
        const text = semNbsp(await page.locator('#js-tooltip').innerText());
        assert.match(text, /13\/11 · 13º salário: R\$ 9\.000,00/);
        assert.match(text, /18\/11 · Reembolso do plano: R\$ 2\.200,00/);
        assert.match(text, /ainda não caíram na conta/);
        const box = await page.locator('#js-tooltip').boundingBox();
        assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, `tooltip sem overflow: ${JSON.stringify(box)}`);
        const size = await value.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        const secondary = await head.locator('.phead-ctx').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        assert.equal(size, secondary, 'o valor segue a escala do contexto, não a da manchete');
      }
      const box = await head.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      assert.ok(box.scroll <= box.client + 1, `sem rolagem horizontal: ${JSON.stringify(box)}`);
      assert.deepEqual(errors, []);
      if (process.env.SHOT_DIR) {
        await page.screenshot({ path: `${process.env.SHOT_DIR}/receitas-${comReceita ? 'cheio' : 'vazio'}-${width}.png` });
      }
    });
  }
}
