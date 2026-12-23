'use strict';
// @ts-check

/**
 * Recuperação supervisionada do único caso conhecido: identidade Pluggy
 * absorvida por um filho de split. Todas as dependências são injetadas para
 * que a fronteira não conheça HTTP nem o singleton do SDK.
 */
function checkIncident(incident) {
  const checks = incident?.checks || {};
  const required = ['uniqueExternalId', 'childOfLiveParent', 'externalReadable', 'amountMatches', 'dateDiffers', 'completeSplit', 'sumMatches', 'noExistingStandalone', 'backupAvailable'];
  return required.map(name => ({ name, ok: checks[name] === true }));
}
function failure(message, code) { const error = /** @type {Error & {code?:string,checks?:any}} */ (new Error(message)); error.code = code; return error; }

function assertRepairable(incident) {
  const failed = checkIncident(incident).filter(check => !check.ok);
  if (failed.length) {
    const error = failure(`pré-condições de reparo falharam: ${failed.map(c => c.name).join(', ')}`, 'REPAIR_PRECONDITION_FAILED');
    error.checks = failed;
    throw error;
  }
}

/** @param {{incidentId:string, expectedFingerprint:string, confirm?:boolean, loadIncident:Function}} options */
async function previewRepair({ incidentId, expectedFingerprint, confirm = false, loadIncident }) {
  if (typeof incidentId !== 'string' || !incidentId || typeof expectedFingerprint !== 'string' || !expectedFingerprint) {
    throw failure('incidentId e expectedFingerprint são obrigatórios', 'INVALID_INPUT');
  }
  const incident = await loadIncident(incidentId);
  if (!incident) throw failure('incidente não encontrado', 'NOT_FOUND');
  if (incident.fingerprint !== expectedFingerprint) throw failure('incidente foi alterado', 'STALE_INCIDENT');
  const checks = checkIncident(incident);
  return { incidentId, fingerprint: incident.fingerprint, checks, preview: incident.preview || null, confirmRequired: !confirm };
}

/**
 * Aplica primeiro a transação avulsa e só depois limpa a identidade do filho.
 * Em falha pré-sync, restaura o backup. Depois do sync, preserva o backup e
 * devolve estado failed, sem rollback remoto automático.
 * @param {{incidentId:string,expectedFingerprint:string,confirm:boolean,loadIncident:Function,createBackup:Function,verifyBackup:Function,addStandalone:Function,clearChildIdentity:Function,verifyLocal:Function,sync:Function,verifyFinal:Function,restoreBackup?:Function,getExistingResult?:Function}} options
 */
async function applyRepair(options) {
  if (options.confirm !== true) throw failure('confirm:true é obrigatório', 'INVALID_INPUT');
  const existing = await options.getExistingResult?.(options.incidentId);
  if (existing) return existing;
  const incident = await options.loadIncident(options.incidentId);
  if (!incident || incident.fingerprint !== options.expectedFingerprint) throw failure('incidente obsoleto', 'STALE_INCIDENT');
  assertRepairable(incident);
  const backup = await options.createBackup(incident);
  await options.verifyBackup(backup);
  const result = { incidentId: options.incidentId, fingerprint: incident.fingerprint, status: 'running', backup };
  let synced = false;
  try {
    await options.addStandalone(incident.standalone);
    await options.clearChildIdentity(incident.child, incident.parent);
    await options.verifyLocal(incident);
    await options.sync(); synced = true;
    await options.verifyFinal(incident);
    return { ...result, status: 'completed' };
  } catch (error) {
    if (!synced && options.restoreBackup) {
      await options.restoreBackup(backup);
      await options.verifyLocal(incident);
    }
    return { ...result, status: 'failed', synced, error: error.message };
  }
}

module.exports = { checkIncident, assertRepairable, previewRepair, applyRepair };
