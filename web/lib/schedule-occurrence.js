'use strict';
// @ts-check
/* global confirmDialog, showToast, fmtDayMonth, fmtBRL, fmtUSD, fmtSigned, invalidateFinancialCache */

/**
 * schedule-occurrence.js — ações da ocorrência inferida (divergência), comuns à
 * página Agendamentos e ao card Agendamentos do Dashboard: "Já paga" (registra
 * a ocorrência sem lançamento) e "Vincular pagamento" (escolhe um lançamento
 * próximo e grava a FK no Actual). Cada tela diz o que recarregar depois.
 */

const _occT = (/** @type {string} */ key, params = {}) => /** @type {any} */ (globalThis).Locale.t('agendamentos:' + key, params);
const _occDay = (/** @type {string} */ iso) => (typeof fmtDayMonth === 'function' ? fmtDayMonth(iso) : iso);
/** Sinal e moeda da conta do agendamento, como na tabela de pagamentos.
 * @param {number} cents @param {'BRL'|'USD'} [currency] @returns {string} */
const _occMoney = (cents, currency = 'BRL') => {
  if (typeof fmtBRL !== 'function') return String(cents);
  const fmt = currency === 'USD' && typeof fmtUSD === 'function' ? fmtUSD : fmtBRL;
  return typeof fmtSigned === 'function' ? fmtSigned(cents, { plus: true, fmt }) : fmt(cents);
};

/** @param {Response|null} response */
async function _occurrenceJson(response) {
  if (!response) throw new Error('unauthorized');
  if (response.status === 401) { await sessionExpired(); throw new Error('unauthorized'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.error || _occT('http.unknown'));
  return data;
}

/**
 * "Já paga": confirma, grava a ocorrência como paga sem lançamento e recarrega.
 * Resolvida, a divergência não volta na leitura seguinte.
 * @param {{id: string, name: string, date: string, button?: HTMLButtonElement|null,
 *   reload: () => Promise<any>}} opts
 * @returns {Promise<boolean>}
 */
async function markScheduleOccurrencePaid({ id, name, date, button = null, reload }) {
  const accepted = await confirmDialog({
    title: _occT('divergence.paid'),
    body: _occT('divergence.paidBody', { name: name || '', date: _occDay(date) }),
    confirmLabel: _occT('divergence.paid'),
    cancelLabel: _occT('divergence.cancel'),
  });
  if (!accepted) return false;
  const label = button ? button.textContent : '';
  if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
  try {
    const data = await _occurrenceJson(await fetch('/api/schedule-occurrence', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, date, action: 'paid' }),
    }));
    await invalidateFinancialCache();
    showToast(_occT('divergence.paidDone'), 'ok');
    await reload();
    return Boolean(data.ok);
  } catch (error) {
    if (button) { button.disabled = false; button.removeAttribute('aria-busy'); button.textContent = label; }
    showToast(_occT('divergence.error', { detail: /** @type {Error} */ (error).message }), 'error');
    return false;
  }
}

/**
 * "Vincular pagamento": lista os lançamentos candidatos e, escolhido um, grava
 * a ocorrência `paga` com o `transactionId` e a FK no Actual.
 * @param {{id: string, name: string, date: string, button?: HTMLButtonElement|null,
 *   reload: () => Promise<any>}} opts
 * @returns {Promise<boolean>}
 */
async function linkScheduleOccurrence({ id, name, date, button = null, reload }) {
  const label = button ? button.textContent : '';
  if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
  try {
    const data = await _occurrenceJson(await apiFetch(
      `/api/schedule-payment-candidates?id=${encodeURIComponent(id)}&date=${encodeURIComponent(date)}`));
    if (button) { button.disabled = false; button.removeAttribute('aria-busy'); }
    const candidates = Array.isArray(data.candidates) ? data.candidates : [];
    const body = document.createElement('div');
    if (candidates.length === 0) {
      body.textContent = _occT('divergence.linkEmpty');
    } else {
      const intro = document.createElement('p');
      intro.textContent = _occT('divergence.linkBody', { date: _occDay(date) }) + (name ? ` (${name})` : '');
      body.appendChild(intro);
      candidates.forEach((candidate, index) => {
        const row = document.createElement('label');
        row.className = 'ag-link-option';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'schedule-payment';
        radio.value = candidate.id;
        radio.checked = index === 0;
        const text = document.createElement('span');
        text.textContent = `${_occDay(candidate.date)} · ${_occMoney(candidate.amount, candidate.currency)}${candidate.payee ? ' · ' + candidate.payee : ''}`;
        row.append(radio, text);
        body.appendChild(row);
      });
    }
    if (candidates.length === 0) {
      await confirmDialog({ title: _occT('divergence.linkTitle'), body,
        confirmLabel: _occT('divergence.cancel'), cancelLabel: _occT('divergence.cancel') });
      return false;
    }
    const accepted = await confirmDialog({ title: _occT('divergence.linkTitle'), body,
      confirmLabel: _occT('divergence.linkConfirm'), cancelLabel: _occT('divergence.cancel') });
    if (!accepted) return false;
    const selected = /** @type {HTMLInputElement|null} */ (body.querySelector('input[name="schedule-payment"]:checked'));
    if (!selected) return false;
    await _occurrenceJson(await fetch('/api/schedule-occurrence', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, date, action: 'link', transactionId: selected.value }),
    }));
    await invalidateFinancialCache();
    showToast(_occT('divergence.linkDone'), 'ok');
    await reload();
    return true;
  } catch (error) {
    if (button) { button.disabled = false; button.removeAttribute('aria-busy'); button.textContent = label; }
    showToast(_occT('divergence.error', { detail: /** @type {Error} */ (error).message }), 'error');
    return false;
  }
}

if (typeof window !== 'undefined') {
  /** @type {any} */ (window).markScheduleOccurrencePaid = markScheduleOccurrencePaid;
  /** @type {any} */ (window).linkScheduleOccurrence = linkScheduleOccurrence;
}
if (typeof module === 'object' && module.exports) module.exports = { markScheduleOccurrencePaid, linkScheduleOccurrence };
