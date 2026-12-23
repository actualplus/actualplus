'use strict';
// @ts-check
/* global confirmDialog, showToast, fmtDayMonth, invalidateFinancialCache */

/**
 * schedule-skip.js — "Pular próxima ocorrência", comum ao card Agendamentos do
 * Dashboard e à página Agendamentos: a mesma confirmação, o mesmo
 * `POST /api/schedule-skip` e os mesmos avisos (textos do namespace `dashboard`).
 * Cada tela só diz o que recarregar depois do pulo.
 */

// `Locale` pode ainda não existir quando o arquivo carrega: lido só na hora do uso.
const _skipT = (/** @type {string} */ key, params = {}) => /** @type {any} */ (globalThis).Locale.t('dashboard:' + key, params);

/**
 * Pergunta, pula a ocorrência no Actual (a transação NÃO é lançada), avisa com a
 * próxima data e chama `reload`. Erro devolve o botão ao estado original.
 * @param {{id: string, name: string, date: string, button?: HTMLButtonElement|null,
 *   inferred?: boolean, reload: () => Promise<any>}} opts `date` é a data esperada da ocorrência exibida
 * @returns {Promise<boolean>} true se pulou
 */
async function skipScheduleOccurrence({ id, name, date, button = null, inferred = false, reload }) {
  const accepted = await confirmDialog({
    title: _skipT('agenda.skipTitle'),
    body: _skipT(inferred ? 'agenda.skipInferredBody' : 'agenda.skipBody',
      { name, date: date ? fmtDayMonth(date) : '—' }),
    confirmLabel: _skipT('agenda.skipConfirm'),
  });
  if (!accepted) return false;
  const label = button ? button.textContent : '';
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = _skipT('agenda.skipping');
  }
  try {
    const r = await fetch('/api/schedule-skip', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, date }),
    });
    if (r.status === 401) { await sessionExpired(); return false; }
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) throw new Error(data.error || _skipT('http.unknown'));
    await invalidateFinancialCache();
    const done = data.nextDate ? _skipT('agenda.skipDone', { date: fmtDayMonth(data.nextDate) }) : _skipT('agenda.skipDoneEnd');
    showToast(data.syncPending ? `${done} ${_skipT('agenda.skipSyncPending')}` : done, 'ok', data.syncPending ? 5000 : undefined);
    await reload();
    return true;
  } catch (e) {
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = label;
    }
    showToast(_skipT('agenda.skipError', { detail: /** @type {Error} */ (e).message }), 'error');
    return false;
  }
}

if (typeof module === 'object' && module.exports) module.exports = { skipScheduleOccurrence };
