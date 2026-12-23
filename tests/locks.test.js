'use strict';
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-locks-'));
const ORIG_CACHE = process.env.ACTUALPLUS_CACHE_DIR;
process.env.ACTUALPLUS_CACHE_DIR = tmpDir;

const {
  acquireLock,
  releaseLock,
  acquireDaemonLock,
  releaseDaemonLock,
  daemonLockExists,
} = require('../lib/locks.js');

test.after(() => {
  process.env.ACTUALPLUS_CACHE_DIR = ORIG_CACHE;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

// --- acquireLock / releaseLock ---

test('acquireLock: true on first acquire', () => {
  const result = acquireLock();
  assert.ok(result);
  releaseLock();
});

test('acquireLock: false while lock held', () => {
  acquireLock();
  const result = acquireLock(60000);
  assert.equal(result, false);
  releaseLock();
});

test('releaseLock: removes lock file', () => {
  acquireLock();
  releaseLock();
  assert.equal(fs.existsSync(path.join(tmpDir, 'sync.lock')), false);
});

const LOCK_PATH = path.join(tmpDir, 'daemon.lock');
/** @param {number} pid */
const writeDaemonLock = pid => fs.writeFileSync(LOCK_PATH, String(pid));

// --- daemonLockExists / acquireDaemonLock / releaseDaemonLock ---

test('daemonLockExists: false when no lock', () => {
  assert.equal(daemonLockExists(), false);
});

test('acquireDaemonLock: true on first acquire', () => {
  assert.ok(acquireDaemonLock());
});

test('daemonLockExists: true while another live process holds the lock', () => {
  writeDaemonLock(process.ppid);
  assert.equal(daemonLockExists(), true);
});

test('acquireDaemonLock: false while another live process holds the lock', () => {
  writeDaemonLock(process.ppid);
  assert.equal(acquireDaemonLock(), false);
  releaseDaemonLock();
});

test('lock com o próprio PID é órfão de reinício (container repete o PID)', () => {
  writeDaemonLock(process.pid);
  assert.equal(daemonLockExists(), false, 'lock com o PID deste processo não pode ser de outro processo vivo');
  writeDaemonLock(process.pid);
  assert.ok(acquireDaemonLock());
  assert.equal(fs.readFileSync(LOCK_PATH, 'utf8'), String(process.pid));
});

test('releaseDaemonLock: removes lock file', () => {
  releaseDaemonLock();
  assert.equal(fs.existsSync(LOCK_PATH), false);
});

test('daemonLockExists: false after release', () => {
  assert.equal(daemonLockExists(), false);
});

test('releaseDaemonLock: idempotent', () => {
  releaseDaemonLock();
  // should not throw
});
