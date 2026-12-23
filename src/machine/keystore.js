'use strict';
// C-007: where the pairing key lives. The Scheduler shows a 52-character code once; its 32 bytes are kept only as
// Windows' DPAPI protects them for the signed-in user (CurrentUser scope): `pairing.dpapi.json` in the courier's
// Reports folder holds the key number (k<n>, not secret) and the protected blob, which only this Windows user on this
// machine can turn back into the key. The key itself is never written to a file, a log, a report or an answer.
// Read once per worker run, then kept in memory. PowerShell 5.1 by full path does the DPAPI calls (as the tray does);
// the key and the blob travel on its stdin and stdout, never on its command line.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');

const FILE = 'pairing.dpapi.json';
const KEY_ID = /^k[0-9]{1,4}$/, BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_FILE = 8192, TIMEOUT_MS = 30000;
// A DPAPI read that failed is not tried again for this long, so a broken key store doesn't start PowerShell on every
// report attempt. Pairing again (write) clears it at once.
const RETRY_MS = 5 * 60 * 1000;

function fault(code) { return Object.assign(new Error(code), { code }); }

// The PowerShell for one call: reads base64 on stdin, writes base64 on stdout. Optional entropy ties the blob to this use.
function script(mode) {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    "$entropy = [Text.Encoding]::UTF8.GetBytes('PiRaiders Courier pairing key')",
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    mode === 'protect'
      ? '$out = [Security.Cryptography.ProtectedData]::Protect($in, $entropy, $scope)'
      : '$out = [Security.Cryptography.ProtectedData]::Unprotect($in, $entropy, $scope)',
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('\n');
}

// The default runner: Windows PowerShell 5.1, hidden, no profile. Answers the base64 it printed, or throws a code.
function powershell(env) {
  return (mode, inputBase64) => new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(fault('KEY_STORE_UNAVAILABLE'));
    const root = env.SystemRoot || env.windir || 'C:\\Windows';
    const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const encoded = Buffer.from(script(mode), 'utf16le').toString('base64');
    const child = cp.spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const out = [];
    const timer = setTimeout(() => { child.kill(); }, TIMEOUT_MS);
    child.stdout.on('data', b => out.push(b));
    child.on('error', () => { clearTimeout(timer); reject(fault('KEY_STORE_UNAVAILABLE')); });
    child.on('close', status => {
      clearTimeout(timer);
      const text = Buffer.concat(out).toString('ascii').trim();
      if (status !== 0 || !BASE64.test(text)) return reject(fault('KEY_STORE_FAILED'));
      resolve(text);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(inputBase64);
  });
}

// dir: the courier's Reports folder (made by the writer). run(mode, base64) is the DPAPI call (tests pass a stand-in).
function dpapiKeyStore({ dir, run, env = process.env, randomUUID = crypto.randomUUID, nowMs = () => Date.now() }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw fault('KEY_STORE_OPTIONS_INVALID');
  const call = run || powershell(env), file = path.join(dir, FILE);
  let cached = null, failedAt = null;
  return Object.freeze({
    async read() {
      if (cached) return { keyId: cached.keyId, secret: Buffer.from(cached.secret) };
      let bytes;
      try { bytes = await fs.promises.readFile(file); } catch (e) { if (e && e.code === 'ENOENT') return null; throw fault('KEY_STORE_FAILED'); }
      if (bytes.length > MAX_FILE) return null;
      let saved; try { saved = JSON.parse(bytes.toString('utf8')); } catch { return null; }
      if (!saved || typeof saved.keyId !== 'string' || !KEY_ID.test(saved.keyId) || typeof saved.protected !== 'string' || !BASE64.test(saved.protected)) return null;
      if (failedAt !== null && nowMs() - failedAt < RETRY_MS) throw fault('KEY_STORE_FAILED');
      let text;
      try { text = await call('unprotect', saved.protected); failedAt = null; } catch { failedAt = nowMs(); throw fault('KEY_STORE_FAILED'); }
      const secret = Buffer.from(text, 'base64');
      if (secret.length !== 32) { secret.fill(0); return null; }
      cached = { keyId: saved.keyId, secret };
      return { keyId: cached.keyId, secret: Buffer.from(secret) };
    },
    // Re-pairing replaces the key at once (version 1's 8.2: the old key is retired).
    async write({ keyId, secret }) {
      if (typeof keyId !== 'string' || !KEY_ID.test(keyId) || !Buffer.isBuffer(secret) || secret.length !== 32) throw fault('KEY_STORE_FAILED');
      const plain = secret.toString('base64');
      const blob = await call('protect', plain);
      if (!BASE64.test(blob) || blob === plain) throw fault('KEY_STORE_FAILED');
      const temporary = path.join(dir, '.tmp-' + randomUUID());
      try {
        await fs.promises.writeFile(temporary, JSON.stringify({ keyId, protected: blob }) + '\n', { flag: 'wx', mode: 0o600 });
        await fs.promises.rename(temporary, file);
      } catch { await fs.promises.rm(temporary, { force: true }).catch(() => {}); throw fault('KEY_STORE_FAILED'); }
      if (cached) cached.secret.fill(0);
      cached = { keyId, secret: Buffer.from(secret) }; failedAt = null;
    },
  });
}

module.exports = { dpapiKeyStore, powershell, FILE, script, RETRY_MS };
