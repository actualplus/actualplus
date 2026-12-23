'use strict';
// @ts-check
// File locks para prevenir execuções concorrentes.
// Extraído de lib/utils.js (refactor: code-quality-test-coverage).

const fs     = require('fs');
const path   = require('path');
const config = require('../config/config.js');

const CACHE_DIR = config.CACHE_DIR;
fs.mkdirSync(CACHE_DIR, { recursive: true });

const LOCK_FILE        = path.join(CACHE_DIR, 'sync.lock');
const DAEMON_LOCK_FILE = path.join(CACHE_DIR, 'daemon.lock');

function _isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
}

function _readDaemonPid() {
  try { return parseInt(fs.readFileSync(DAEMON_LOCK_FILE, 'utf-8').trim(), 10); }
  catch { return null; }
}

// ─── LOCK ONE-SHOT ───────────────────────────────────────────────────────────

function acquireLock(staleMs = 30 * 60 * 1000) {
  try {
    const fd = fs.openSync(LOCK_FILE, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  let existingPid = null;
  try { existingPid = parseInt(fs.readFileSync(LOCK_FILE, 'utf8'), 10); } catch {}
  if (existingPid && _isPidAlive(existingPid)) return false;
  const age = Date.now() - fs.statSync(LOCK_FILE).mtimeMs;
  if (age < staleMs) return false;
  try { fs.unlinkSync(LOCK_FILE); }
  catch { return false; }
  return acquireLock(staleMs);
}

function releaseLock() {
  try { fs.unlinkSync(LOCK_FILE); } catch { /* já removido */ }
}

// ─── LOCK DO DAEMON ──────────────────────────────────────────────────────────

// Um lock com o NOSSO PID não pode pertencer a outro processo vivo: dois
// processos não compartilham PID. Ele só aparece quando o processo anterior
// tinha o mesmo número — o caso do container, onde o daemon é sempre PID 1 e
// reinicia sem que o lock tenha sido liberado. Tratar como órfão evita o
// "Outro daemon já em execução" em laço. Em instalação comum vale igual: um
// lock com o PID atual é resto de uma encarnação anterior com o PID reciclado.
function _isOrphanPid(pid) {
  return !pid || pid === process.pid || !_isPidAlive(pid);
}

function daemonLockExists() {
  const pid = _readDaemonPid();
  if (pid && !_isOrphanPid(pid)) return true;
  if (pid) { try { fs.unlinkSync(DAEMON_LOCK_FILE); } catch {} }
  return false;
}

function acquireDaemonLock() {
  try {
    const fd = fs.openSync(DAEMON_LOCK_FILE, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    if (!_isOrphanPid(_readDaemonPid())) return false;
    try { fs.unlinkSync(DAEMON_LOCK_FILE); }
    catch { return false; }
    return acquireDaemonLock();
  }
}

function releaseDaemonLock() {
  try { fs.unlinkSync(DAEMON_LOCK_FILE); } catch { /* já removido */ }
}

module.exports = {
  LOCK_FILE, DAEMON_LOCK_FILE,
  acquireLock, releaseLock,
  acquireDaemonLock, releaseDaemonLock, daemonLockExists,
};
