'use strict';
// One courier per user (row C-010). The running watcher listens on a local channel: a Windows named pipe (its name
// made from the courier's folder, so one per user) or, elsewhere (tests, development), a socket file in that folder.
// A second start finds it there, asks it to show its window and ends. The installer and uninstaller use the same
// channel to stop a running courier. Messages are one JSON line each way, numbers and fixed words only.
const net = require('net'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const COMMANDS = Object.freeze(['status', 'show', 'quit']);
const MAX_LINE = 1024;

function address(dir, platform = process.platform) {
  if (platform === 'win32') {
    const id = crypto.createHash('sha256').update(path.resolve(dir).toLowerCase()).digest('hex').slice(0, 24);
    return '\\\\.\\pipe\\piraiders-courier-' + id;
  }
  return path.join(dir, 'courier.sock');
}

// Reads one line (bounded) from a socket.
function readLine(sock, cb) {
  let buf = '', done = false;
  const finish = v => { if (!done) { done = true; cb(v); } };
  sock.setEncoding('utf8');
  sock.on('data', d => {
    buf += d;
    const i = buf.indexOf('\n');
    if (i >= 0) finish(buf.slice(0, i));
    else if (buf.length > MAX_LINE) { finish(null); sock.destroy(); }
  });
  sock.on('end', () => finish(null));
  sock.on('error', () => finish(null));
}

// Asks the running courier. Resolves its answer object, or null when nobody answers within timeoutMs.
function ask(dir, cmd, timeoutMs = 3000) {
  return new Promise(resolve => {
    let settled = false, sock = null;
    const done = v => { if (!settled) { settled = true; clearTimeout(t); if (sock) sock.destroy(); resolve(v); } };
    const t = setTimeout(() => done(null), timeoutMs);
    sock = net.connect(address(dir));
    sock.on('error', () => done(null));
    sock.on('connect', () => sock.write(JSON.stringify({ cmd }) + '\n'));
    readLine(sock, line => {
      let v = null;
      try { v = line === null ? null : JSON.parse(line); } catch { v = null; }
      done(v && typeof v === 'object' ? v : null);
    });
  });
}

// Becomes the one running courier: resolves { server } once listening, or { running: true } when another courier
// already answers on the channel. handler(cmd) returns the answer object for a known command.
// A socket file left by a courier that was killed (not Windows: a named pipe goes with its process) is removed once.
function serve(dir, handler) {
  const addr = address(dir);
  const listen = () => new Promise((resolve, reject) => {
    const server = net.createServer(sock => readLine(sock, line => {
      let msg = null;
      try { msg = JSON.parse(line); } catch { msg = null; }
      const cmd = msg && COMMANDS.includes(msg.cmd) ? msg.cmd : null;
      let answer;
      try { answer = cmd ? handler(cmd) : { ok: false, code: 'UNKNOWN_COMMAND' }; } catch { answer = { ok: false, code: 'INTERNAL_ERROR' }; }
      sock.end(JSON.stringify(answer) + '\n');
    }));
    server.once('error', reject);
    server.listen(addr, () => { server.removeListener('error', reject); resolve(server); });
  });
  return (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return { server: await listen() }; } catch (e) {
        if (!e || e.code !== 'EADDRINUSE') throw e;
        if (await ask(dir, 'status', 2000)) return { running: true };
        if (process.platform === 'win32' || attempt > 0) throw e;
        try { if (fs.lstatSync(addr).isSocket()) fs.unlinkSync(addr); } catch { /* gone already */ }
      }
    }
    throw new Error('unreachable');
  })();
}

module.exports = { address, ask, serve, COMMANDS };
