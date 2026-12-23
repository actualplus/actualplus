(function () {
'use strict';
// @ts-check

/** @typedef {{id: string, name: string, transactionCount: number, ruleCount: number}} Payee */
/** @typedef {{keepId: string, payees: Payee[], reasons: string[]}} Group */
/** @typedef {{targetId: string, mergeIds: string[]}} MergeRequest */

const listUrl = '/api/payees/duplicates';
const mergeUrl = '/api/payees/merge';
/** @param {string} key @param {Record<string, string>} [params] */
const t = (key, params) => Locale.t('automacao:duplicates.' + key, params);
/** @param {number} value */
const count = value => Locale.fmt.fmtDecimal(value, 0);

/** @param {Group} group @param {string} targetId @returns {MergeRequest} */
function mergeRequest(group, targetId) {
  return { targetId, mergeIds: group.payees.filter(payee => payee.id !== targetId).map(payee => payee.id) };
}

/** @param {Payee[]} payees @param {MergeRequest} request */
function previewView(payees, request) {
  const target = payees.find(payee => payee.id === request.targetId);
  const sources = payees.filter(payee => request.mergeIds.includes(payee.id));
  if (!target || sources.length !== request.mergeIds.length) throw new Error('invalid_preview');
  return {
    name: target.name,
    impact: t('impact', { name: target.name }),
    items: sources.map(source => ({
      name: source.name,
      counts: t('counts', { transactions: count(source.transactionCount), rules: count(source.ruleCount) }),
    })),
  };
}

/** @param {Group} group */
function groupView(group) {
  const keep = group.payees.find(payee => payee.id === group.keepId);
  const suggested = t('suggested', { name: keep.name });
  return {
    name: keep.name,
    suggested,
    reason: t(group.reasons.includes('prefixo') ? 'prefix' : 'same'),
    rows: group.payees.map(payee => ({
      id: payee.id, name: payee.name,
      selected: payee.id === group.keepId,
      label: payee.id === group.keepId ? suggested : payee.name,
      transactions: count(payee.transactionCount), rules: count(payee.ruleCount),
    })),
  };
}

/** @param {ReturnType<typeof groupView>} view @param {number} index */
function groupHtml(view, index) {
  const title = 'dup-group-' + index;
  const options = view.rows.map(row => '<option value="' + esc(row.id) + '"' + (row.selected ? ' selected' : '') + '>'
    + esc(row.label) + '</option>').join('');
  const rows = view.rows.map(row => '<div class="dtable-row" role="row">'
    + '<span role="rowheader" class="trunc" data-tooltip="' + esc(row.name) + '">' + esc(row.name) + '</span>'
    + '<span role="cell">' + esc(row.transactions) + '</span>'
    + '<span role="cell">' + esc(row.rules) + '</span></div>').join('');
  return '<article class="card dup-group" aria-labelledby="' + title + '">'
    + '<h4 id="' + title + '" class="trunc" data-tooltip="' + esc(view.name) + '">' + esc(view.name) + '</h4>'
    + '<p class="text-note">' + esc(view.reason) + '</p>'
    + '<div class="dtable dup-table" role="table" aria-labelledby="' + title + '">'
    + '<div class="dtable-hd" role="row"><span role="columnheader">' + esc(t('name')) + '</span>'
    + '<span role="columnheader">' + esc(t('transactions')) + '</span>'
    + '<span role="columnheader" tabindex="0" data-tooltip="' + esc(t('rulesHint')) + '">' + esc(t('rules')) + '</span></div>' + rows + '</div>'
    + '<div class="dup-actions"><label><span>' + esc(t('keep')) + '</span>'
    + compactSelect('<select class="sel">' + options + '</select>', view.suggested) + '</label>'
    + '<button type="button" class="btn btn--primary" data-dup-group="' + index + '" aria-describedby="' + title + '">'
    + esc(t('merge')) + '</button></div></article>';
}

/** @param {HTMLDialogElement} dialog @param {HTMLButtonElement} opener @param {ReturnType<typeof previewView>} view */
function confirmMerge(dialog, opener, view) {
  dialog.querySelector('#dup-impact').textContent = view.impact;
  dialog.querySelector('#dup-sources').innerHTML = view.items.map(item =>
    '<li><strong>' + esc(item.name) + '</strong><br>' + esc(item.counts) + '</li>').join('');
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      if (opener.isConnected && opener.getClientRects().length) opener.focus();
      resolve(dialog.returnValue === 'merge');
    }, { once: true });
    dialog.showModal();
  });
}

/** @param {HTMLElement} root */
function mount(root) {
  const controller = new AbortController();
  const { signal } = controller;
  const dialog = root.querySelector('dialog');
  const list = root.querySelector('#dup-groups');
  const result = root.querySelector('#dup-result');
  const title = /** @type {HTMLElement} */ (root.querySelector('#dup-groups-title'));
  const request = { signal, requireOk: true, cache: /** @type {const} */ ('no-store') };
  /** @type {Group[]} */
  let groups = [];
  let busy = false;
  let loading = false;

  /** @param {boolean} [retry] */
  async function refresh(retry) {
    if (loading || busy || signal.aborted) return;
    loading = true;
    if (retry || list.contains(document.activeElement)) title.focus();
    list.innerHTML = emptyState(t('loading'));
    try {
      const data = await apiJson(listUrl, request);
      if (signal.aborted) return;
      if (!Array.isArray(data.groups)) throw new Error('invalid_groups');
      groups = data.groups;
      list.innerHTML = groups.length ? groups.map(groupView).map(groupHtml).join('') : emptyState(t('empty'));
      initTooltip();
    } catch {
      if (signal.aborted) return;
      list.innerHTML = '<div class="card empty">' + esc(t('loadError'))
        + '<br><button type="button" class="btn btn--ghost" data-dup-retry>' + esc(t('retry')) + '</button></div>';
      if (retry && document.activeElement === title) /** @type {HTMLElement} */ (list.querySelector('button')).focus();
    } finally { loading = false; }
  }

  /** @param {HTMLButtonElement} button */
  async function review(button) {
    if (busy || loading) return;
    const select = button.closest('.dup-group').querySelector('select');
    const body = mergeRequest(groups[Number(button.dataset.dupGroup)], select.value);
    let submitted = false;
    let reload = false;
    busy = true;
    list.querySelectorAll('button').forEach(node => node.setAttribute('aria-disabled', 'true'));
    result.textContent = t('previewing');
    try {
      const preview = await apiJson(mergeUrl, { ...request, method: 'POST', body: { ...body, dryRun: true } });
      if (signal.aborted) return;
      if (preview.dryRun !== true || typeof preview.preview !== 'string') throw new Error('invalid_preview');
      const view = previewView(preview.payees, body);
      result.textContent = '';
      if (!await confirmMerge(dialog, button, view) || signal.aborted) return;
      submitted = true;
      reload = true;
      result.textContent = t('merging');
      const saved = await apiJson(mergeUrl, {
        method: 'POST', requireOk: true, body: { ...body, dryRun: false, preview: preview.preview },
      });
      if (saved.dryRun === false) await invalidateFinancialCache();
      if (signal.aborted) return;
      const message = saved.dryRun !== false ? 'dryRun' : saved.syncPending ? 'syncPending' : 'success';
      result.textContent = t(message, { name: view.name });
    } catch (error) {
      if (signal.aborted) return;
      const stale = ['duplicate_group_changed', 'preview_changed'].includes(error?.apiError);
      reload = submitted || stale;
      result.textContent = t(stale ? 'changed' : submitted ? 'mergeError' : 'previewError');
    } finally {
      busy = false;
      if (!signal.aborted) list.querySelectorAll('button').forEach(node => node.removeAttribute('aria-disabled'));
      if (reload) await refresh();
    }
  }

  root.addEventListener('click', event => {
    const target = /** @type {HTMLElement} */ (event.target);
    const button = /** @type {HTMLButtonElement|null} */ (target.closest('[data-dup-group]'));
    if (button) void review(button);
    if (target.closest('[data-dup-retry]')) void refresh(true);
  }, { signal });

  return {
    refresh,
    teardown() {
      controller.abort();
      if (dialog.open) dialog.close('cancel');
      list.replaceChildren();
      result.textContent = '';
    },
  };
}

window.PayeeDuplicates = { mount };
})();
