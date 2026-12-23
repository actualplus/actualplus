'use strict';
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-locks-pid-'));
const ORIG_CACHE = process.env.ACTUALPLUS_CACHE_DIR;
process.env.ACTUALPLUS_CACHE_DIR = tmpDir;

const { acquireLock, releaseLock } = require('../lib/locks.js');

const lockPath = path.join(tmpDir, 'sync.lock');

test.after(() => {
  process.env.ACTUALPLUS_CACHE_DIR = ORIG_CACHE;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

function _setPastMtime(file, ageMs) {
  const past = new Date(Date.now() - ageMs);
  fs.utimesSync(file, past, past);
}

// 1. acquireLock: refuses to acquire when held by a live PID
test('acquireLock: refuses to acquire when held by a live PID', () => {
  fs.writeFileSync(lockPath, String(process.pid));
  _setPastMtime(lockPath, 2 * 60 * 60 * 1000);

  const result = acquireLock(60 * 60 * 1000);
  assert.equal(result, false);
  releaseLock();
});

// 2. acquireLock: takes over when held by a dead PID
test('acquireLock: takes over when held by a dead PID', () => {
  fs.writeFileSync(lockPath, '999999');
  _setPastMtime(lockPath, 60_000);

  const result = acquireLock(1);
  assert.equal(result, true);
  releaseLock();
});

// 3. acquireLock: takes over when mtime is older than staleMs (no PID written)
test('acquireLock: takes over when mtime is older than staleMs (no PID)', () => {
  fs.writeFileSync(lockPath, '');
  _setPastMtime(lockPath, 60_000);

  const result = acquireLock(1);
  assert.equal(result, true);
  releaseLock();
});

// 4. acquireLock: respects existing lock when mtime is recent AND PID is alive
test('acquireLock: respects existing lock when mtime is recent AND PID is alive', () => {
  acquireLock();
  const result = acquireLock(60_000);
  assert.equal(result, false);
  releaseLock();
});

// 5. acquireLock: first acquire still works and writes current PID
test('acquireLock: first acquire still works and writes current PID', () => {
  const result = acquireLock();
  assert.equal(result, true);
  const content = fs.readFileSync(lockPath, 'utf8');
  assert.equal(content, String(process.pid));
  releaseLock();
});
