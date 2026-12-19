'use strict';
// A stand-in for src/app/tray.ps1 in tests: the same JSON lines on stdin and stdout.
// node fake_tray.js <record file> <mode> [folder]
//   record file: every line received is appended to it
//   mode: 'normal' (ready, then on the first view: menu jobs, menu buttons, open), 'crash' (exits 1 at once),
//         'silent' (ready, nothing else), 'pause' (on the first view: menu pause and a pop-up clicked; on the
//         second: menu pause again)
//   folder: what pickFolder answers ('-' for cancelled)
const fs = require('fs');
const [record, mode, folder] = process.argv.slice(2);
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
if (mode === 'crash') process.exit(1);
send({ type: 'ready' });
let views = 0, buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    fs.appendFileSync(record, line + '\n');
    const m = JSON.parse(line);
    if (m.type === 'view' && ++views === 1 && mode === 'normal') {
      send({ type: 'menu', id: 'jobs' });
      send({ type: 'menu', id: 'buttons' });
      send({ type: 'menu', id: 'not-a-menu' });
      send({ type: 'open' });
    }
    if (m.type === 'view' && mode === 'pause') {
      if (views === 1) { send({ type: 'menu', id: 'pause' }); send({ type: 'open', screen: 'recent' }); }
      if (views === 2) send({ type: 'menu', id: 'pause' });
    }
    if (m.type === 'pickFolder') send({ type: 'folder', req: m.req, path: folder === '-' ? null : folder });
    if (m.type === 'quit') process.exit(0);
  }
});
process.stdin.on('end', () => process.exit(0));
