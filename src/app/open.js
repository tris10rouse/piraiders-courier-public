'use strict';
// Opens the courier's window (row C-009): Microsoft Edge, which comes with Windows 10 and 11, in app mode (a plain
// window with no address bar or tabs) on the courier's local page; without Edge, the default browser through
// Explorer. Every path is a full path from Windows' own folders, never PATH. Off Windows (tests, development) there
// is no opener and the caller logs that.
const cp = require('child_process'), fs = require('fs'), path = require('path');

function edgeCandidates(env) {
  const out = [];
  for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA]) {
    if (typeof base === 'string' && path.win32.isAbsolute(base)) out.push(path.win32.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  }
  return out;
}

// { file, args } to run, or null. exists(path) is injected so tests need no Windows.
function openCommand(url, { platform = process.platform, env = process.env, exists = p => fs.existsSync(p) } = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[0-9a-f]{32}\/#[a-z]+$/.test(url)) return null;
  if (platform !== 'win32') return null;
  const edge = edgeCandidates(env).find(p => exists(p));
  if (edge) return { file: edge, args: ['--app=' + url, '--window-size=920,640'] };
  const root = env.SystemRoot || env.windir;
  if (typeof root !== 'string' || !path.win32.isAbsolute(root)) return null;
  return { file: path.win32.join(root, 'explorer.exe'), args: [url] };
}

// Starts it and lets it go; true when something was started.
function openWindow(url, opts = {}) {
  const c = openCommand(url, opts);
  if (!c) return false;
  try {
    const p = (opts.spawn || cp.spawn)(c.file, c.args, { detached: true, stdio: 'ignore', cwd: opts.cwd });
    p.on('error', () => { /* nothing to open with */ });
    p.unref();
    return true;
  } catch { return false; }
}

module.exports = { openCommand, openWindow, edgeCandidates };
