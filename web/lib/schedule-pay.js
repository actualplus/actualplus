'use strict';
// @ts-check
/* global confirmDialog, showToast, fmtDayMonth, invalidateFinancialCache */

/**
 * schedule-pay.js — "Pagar"/"Receber" da Agenda do Dashboard: busca o que será
 * lançado (`GET /api/schedule-pay`), confirma, lança (`POST`) e avisa o que foi
 * lançado e a próxima data. Textos do namespace `dashboard`.
 */

const _payT = (/** @type {string} */ key, params = {}) => /** @type {any} */ (globalThis).Locale.t('dashboard:' + key, params);
const _payValue = (/** @type {number} */ amount) => /** @type {any} */ (globalThis).Locale.fmt.signedValue('flow', amount).text;

/** @param {Response|null} response @returns {Promise<any>} o JSON, ou `null` com a sessão vencida */
async function _payResponse(response) {
  if (!response) return null;
  if (response.status === 401) { await sessionExpired(); return null; }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.error || _payT('http.unknown'));
  return data;
}

/** Um parágrafo por informação. @param {any} preview */
function _payBody(preview) {
  const what = { name: preview.name, value: _payValue(preview.amount), account: preview.accountName };
  const lines = [preview.postedDate
    ? _payT('agenda.payResumeBody', { ...what, date: fmtDayMonth(preview.postedDate) })
    : _payT('agenda.payBody', { ...what, today: fmtDayMonth(preview.today) })];
  if (preview.dueDate !== preview.today) lines.push(_payT('agenda.payDue', { date: fmtDayMonth(preview.dueDate) }));
  if (preview.estimated) lines.push(_payT('agenda.payEstimated'));
  const body = document.createElement('div');
  for (const line of lines) body.appendChild(document.createElement('p')).textContent = line;
  return body;
}

/** @param {HTMLButtonElement} button @param {string|null} busy texto durante o lançamento */
function _payBusy(button, busy) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  if (busy) button.textContent = busy;
}

/** O valor avisado é o lançado, que as regras podem ter mudado.
 * @param {any} preview @param {any} result */
function _payDone(preview, result) {
  const params = { name: preview.name, value: _payValue(result.amount) };
  const key = result.alreadyPosted ? 'agenda.payResumed' : 'agenda.payDone';
  const done = result.nextDate
    ? _payT(key, { ...params, date: fmtDayMonth(result.nextDate) })
    : _payT(`${key}End`, params);
  showToast(result.syncPending ? `${done} ${_payT('agenda.paySyncPending')}` : done, 'ok', 5000);
}

/** Confirmação: a de lançar ou, com o lançamento já feito, a de concluir.
 * @param {any} preview @param {boolean} receive @returns {Promise<boolean>} */
function _payConfirm(preview, receive) {
  const verb = receive ? 'receive' : 'pay';
  const resume = Boolean(preview.postedDate);
  return confirmDialog({
    title: _payT(resume ? 'agenda.payResumeTitle' : `agenda.${verb}Title`),
    body: _payBody(preview),
    confirmLabel: _payT(resume ? 'agenda.payResume' : `agenda.${verb}`),
  });
}

/**
 * @param {{id: string, date: string, receive: boolean, button: HTMLButtonElement,
 *   reload: () => Promise<any>}} opts `date` é a data da ocorrência exibida
 * @returns {Promise<boolean>} true se lançou
 */
async function payScheduleOccurrence({ id, date, receive, button, reload }) {
  if (button.disabled) return false;
  const label = button.textContent;
  const restore = () => {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = label;
  };
  _payBusy(button, null);
  try {
    const query = new URLSearchParams({ id, date });
    const preview = await _payResponse(await apiFetch(`/api/schedule-pay?${query}`));
    if (!preview) return false;
    const accepted = await _payConfirm(preview, receive);
    if (!accepted) { restore(); button.focus(); return false; }
    _payBusy(button, _payT(preview.postedDate ? 'agenda.payResuming' : 'agenda.paying'));
    const result = await _payResponse(await fetch('/api/schedule-pay', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, date }),
    }));
    if (!result) return false;
    await invalidateFinancialCache();
    _payDone(preview, result);
    await reload();
    return true;
  } catch (e) {
    restore();
    button.focus();
    showToast(_payT('agenda.payError', { detail: /** @type {Error} */ (e).message }), 'error');
    return false;
  }
}

if (typeof module === 'object' && module.exports) module.exports = { payScheduleOccurrence };
