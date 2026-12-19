'use strict';
// The Startup folder shortcut (docs/PLAN.md decision F; as the Engine does, Engine row Q-059): "PiRaiders
// Courier.lnk" in the signed-in user's Startup folder, made by Windows' own WScript.Shell through a fixed PowerShell
// script. Every path travels in an environment variable, never on the command line, so spaces, Unicode and `!` in
// a folder name are safe. No administrator: the Startup folder is the user's own. He can turn it off in Task Manager
// › Startup apps. Off Windows (tests, development) a small JSON file of the same name stands in for it.
const fs = require('fs'), path = require('path'), cp = require('child_process');

const NAME = 'PiRaiders Courier.lnk';

function startupDir(env) {
  const base = env && env.APPDATA;
  if (typeof base !== 'string' || !path.isAbsolute(base)) return null;
  return path.join(base, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

const PS_WRITE = [
  '$ErrorActionPreference = "Stop"',
  '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:COURIER_LNK)',
  '$s.TargetPath = $env:COURIER_TARGET',
  '$s.Arguments = $env:COURIER_ARGS',
  '$s.WorkingDirectory = $env:COURIER_WORKDIR',
  '$s.WindowStyle = 7',
  '$s.Description = "PiRaiders Courier"',
  '$s.Save()',
].join('; ');
const PS_READ = [
  '$ErrorActionPreference = "Stop"',
  '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:COURIER_LNK)',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '[Console]::Out.Write((@{ target = $s.TargetPath; args = $s.Arguments; workdir = $s.WorkingDirectory } | ConvertTo-Json -Compress))',
].join('; ');

function powershell(script, vars) {
  const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { env: Object.assign({}, process.env, vars), windowsHide: true, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error('SHORTCUT_FAILED');
  return r.stdout;
}

// target: the program (node.exe); args: its argument string; workdir: where it starts.
function write(lnk, { target, args, workdir }, platform = process.platform) {
  fs.mkdirSync(path.dirname(lnk), { recursive: true });
  if (platform !== 'win32') { fs.writeFileSync(lnk, JSON.stringify({ target, args, workdir })); return; }
  powershell(PS_WRITE, { COURIER_LNK: lnk, COURIER_TARGET: target, COURIER_ARGS: args, COURIER_WORKDIR: workdir });
}

function read(lnk, platform = process.platform) {
  if (!fs.existsSync(lnk)) return null;
  if (platform !== 'win32') return JSON.parse(fs.readFileSync(lnk, 'utf8'));
  return JSON.parse(powershell(PS_READ, { COURIER_LNK: lnk }));
}

module.exports = { NAME, startupDir, write, read };
