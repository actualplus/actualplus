'use strict';
// @ts-check
/**
 * _ui-sweep-keyboard.js — invariantes de interação: acionar qualquer controle
 * pelo teclado, abrir diálogo, navegar e atualizar a página nunca derruba o foco
 * para o <body> nem fecha o que estava aberto. Os controles são descobertos na
 * tela, um por tipo.
 */

/** Tipos de controle acionados por página. */
const KINDS = 30;

/** Marca um controle por tipo (tag, classes e bloco) e devolve os rótulos. */
function markControls(limit) {
  const seen = new Set();
  const found = [];
  const query = '#page-content :is(button, summary, [role=button], [role=tab])';
  for (const el of document.querySelectorAll('[data-sweep]')) el.removeAttribute('data-sweep');
  for (const el of document.querySelectorAll(query)) {
    if (!el.getClientRects().length || el.matches(':disabled, [tabindex="-1"]')
      || el.closest('[inert], [aria-hidden=true]')) continue;
    const block = el.parentElement?.closest('[id]')?.id ?? '';
    const kind = [el.tagName, el.className, block].join('|');
    if (seen.has(kind)) continue;
    seen.add(kind);
    el.setAttribute('data-sweep', String(found.length));
    found.push((el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + [...el.classList][0]
      + (block ? ' em #' + block : '')));
    if (found.length === limit) break;
  }
  return found;
}

// Dois quadros depois: é no desenho que o motor tira o foco de um botão desabilitado.
const rest = (/** @type {import('playwright').Page} */ page) => page.evaluate(async () => {
  await /** @type {any} */ (window).__sweep.stable();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
});

/** O que tem o foco agora e se há diálogo aberto. @param {import('playwright').Page} page */
function focusState(page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    const dialog = [...document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog]')]
      .find(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
    return {
      lost: !active || active === document.body,
      dialog: Boolean(dialog),
      inside: Boolean(dialog?.contains(active)),
      modal: Boolean(dialog?.matches(':modal, [aria-modal=true]')),
    };
  });
}

/** Diálogo aberto: foco dentro e preso; Escape fecha e devolve o foco.
 * @param {import('playwright').Page} page @param {string} label */
async function dialogIssues(page, label) {
  const issues = [];
  let state = await focusState(page);
  if (!state.inside) issues.push('diálogo abriu sem receber o foco | ' + label);
  if (state.modal) {
    for (const key of ['Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      state = await focusState(page);
      if (!state.inside && !state.lost) issues.push('foco escapou do diálogo modal | ' + label);
    }
  }
  await page.keyboard.press('Escape');
  await rest(page);
  state = await focusState(page);
  if (state.dialog) issues.push('Escape não fechou o diálogo | ' + label);
  else if (state.lost) issues.push('foco perdido ao fechar o diálogo | ' + label);
  return issues;
}

/** Marca os campos que filtram a tela sem salvar: seletor fora de formulário e busca. */
function markFields() {
  const query = '#page-content :is(select, input[type=search], input[id*=search]):enabled';
  return [...document.querySelectorAll(query)]
    .filter(el => el.getClientRects().length && !el.closest('form, [inert], [aria-hidden=true]'))
    .slice(0, 6).map((el, index) => {
      el.setAttribute('data-sweep-field', String(index));
      return { tag: el.tagName, label: el.id ? '#' + el.id : el.tagName.toLowerCase() };
    });
}

/** Trocar o seletor ou digitar na busca refiltra a tela sem derrubar o foco.
 * @param {import('playwright').Page} page */
async function filterIssues(page) {
  const issues = [];
  for (const [index, { tag, label }] of (await page.evaluate(markFields)).entries()) {
    const field = page.locator('[data-sweep-field="' + index + '"]');
    if (!await field.count() || !await field.isVisible()) continue;
    await field.focus({ timeout: 500 });
    if (tag === 'SELECT') {
      const other = await field.evaluate(el => [.../** @type {HTMLSelectElement} */ (el).options]
        .find(option => !option.selected && !option.disabled)?.value);
      if (other === undefined) continue;
      await field.selectOption(other, { timeout: 500 });
    } else {
      await field.pressSequentially('ma', { timeout: 1000 });
    }
    await rest(page);
    if ((await focusState(page)).lost) issues.push('foco perdido ao filtrar | ' + label);
  }
  return issues;
}

/**
 * Aciona um controle por tipo com Enter; o que continua focado e habilitado é
 * acionado de novo, para chegar ao fim de paginações.
 * @param {import('playwright').Page} page @param {() => Promise<void>} reload
 */
async function activationIssues(page, reload) {
  const issues = [];
  const labels = await page.evaluate(markControls, KINDS);
  const path = new URL(page.url()).pathname;
  for (const [index, label] of labels.entries()) {
    const control = page.locator('[data-sweep="' + index + '"]');
    for (let press = 0; press < 4; press++) {
      if (!await control.count() || !await control.isVisible() || !await control.isEnabled()) break;
      await control.focus({ timeout: 500 });
      await page.keyboard.press('Enter');
      await rest(page);
      const state = await focusState(page);
      if (state.dialog) {
        issues.push(...await dialogIssues(page, label));
        break;
      }
      if (new URL(page.url()).pathname !== path) break;
      if (state.lost) {
        issues.push('foco perdido ao acionar pelo teclado | ' + label);
        break;
      }
    }
    if (new URL(page.url()).pathname !== path) {
      await reload();
      await page.evaluate(markControls, KINDS);
    }
  }
  return issues;
}

/**
 * Com um controle focado, a página busca dados novos e redesenha: o foco e o
 * aberto/fechado continuam.
 * @param {import('playwright').Page} page @param {{revision: number}} server
 */
async function refreshIssues(page, server) {
  const issues = new Set();
  const labels = await page.evaluate(markControls, 12);
  for (const label of labels) {
    // O redesenho troca os nós: o controle é reencontrado pelo nome.
    await rest(page);
    const index = (await page.evaluate(markControls, KINDS)).indexOf(label);
    const control = page.locator('[data-sweep="' + index + '"]');
    if (index < 0 || !await control.isVisible()) continue;
    await control.focus({ timeout: 500 });
    server.revision++;
    const result = await page.evaluate(async () => {
      // Só conta a perda causada pela atualização: antes dela o foco estava num controle.
      if (document.activeElement === document.body) return { refreshed: true, skipped: true };
      const open = () => document.querySelectorAll(
        '#page-content :is([aria-expanded=true], details[open])').length;
      const expanded = open();
      // Sem cache, a própria atualização busca e redesenha antes de resolver.
      await /** @type {any} */ (window).invalidateFinancialCache?.();
      const app = /** @type {any} */ (window);
      let refreshed = false;
      // Duas voltas: o redesenho de um bloco pode só chegar na segunda.
      for (let round = 0; round < 2; round++) {
        await app.invalidateFinancialCache?.();
        const refresh = app.refreshVisiblePage?.();
        refreshed ||= Boolean(refresh);
        await refresh;
        await app.__sweep.stable(200);
      }
      const active = document.activeElement;
      return { refreshed, closed: open() < expanded,
        lost: !active || active === document.body };
    });
    if (!result.refreshed) break;
    const block = label.split(' em ').at(-1);
    if (result.lost) issues.add('foco perdido ao atualizar | ' + block);
    if (result.closed) issues.add('painel fechou ao atualizar | ' + block);
  }
  server.revision = 0;
  return [...issues];
}

/** Link interno acionado por teclado leva o foco ao conteúdo, sem recarregar.
 * @param {import('playwright').Page} page */
async function navigationIssues(page) {
  const target = await page.evaluate(() => {
    const registry = /** @type {any} */ (window).Pages ?? {};
    return [...document.querySelectorAll('a[href^="/"]')].find(el => {
      const key = el.getAttribute('href')?.slice(1) || 'dashboard';
      return key in registry && location.pathname !== '/' + key && el.getClientRects().length
        && getComputedStyle(el).visibility === 'visible';
    })?.getAttribute('href');
  });
  if (!target) return [];
  const token = await page.evaluate(() => performance.timeOrigin);
  await page.locator('a[href=' + JSON.stringify(target) + ']:visible').first().focus();
  await page.keyboard.press('Enter');
  try {
    await page.waitForURL(url => url.pathname === target, { timeout: 2000 });
    await page.waitForFunction(
      () => document.querySelector('#page-content')?.contains(document.activeElement),
      undefined, { timeout: 1500 });
  } catch {
    return ['navegação por teclado não levou o foco ao conteúdo | ' + target];
  }
  return token === await page.evaluate(() => performance.timeOrigin)
    ? [] : ['navegação recarregou o documento | ' + target];
}

module.exports = { activationIssues, filterIssues, refreshIssues, navigationIssues };
