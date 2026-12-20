'use strict';
// Source lookup for short agent turns. Read the current files each time, never a generated index.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');

function inventory(cwd) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'src', 'gas', 'starter', 'packaging', 'tests', 'tools', 'schema.json'], { cwd, encoding: 'utf8' });
  return files.split('\0').filter(file => !/[\x00-\x1f]/.test(file)).filter(file =>
    /\.(?:[cm]?js|gs|css|html|ps1|py|cmd|schema\.json)$/.test(file) || file === 'schema.json'
  ).filter(file => !/(?:^|\/)(?:vendor|node_modules|fixtures|private|dist)\/|^src\/(?:vendor-|demo-real\.js)/.test(file))
    .filter(file => {
      const abs = path.join(cwd, file);
      // Never follow a link into a private data folder, even through a parent directory.
      return fs.existsSync(abs) && fs.realpathSync(abs) === abs && fs.statSync(abs).isFile();
    }).sort();
}

function snippet(line, at = 0) {
  const from = Math.max(0, at - 64);
  return (from ? '…' : '') + line.slice(from, from + 180).trimEnd() + (line.length > from + 180 ? '…' : '');
}

// One pass for several symbols. Return locations only, with explicit ambiguity.
function definitions(names, files, read) {
  if (!names.length || names.length > 12 || names.some(s => !/^[a-z_$][\w$]*$/i.test(s)))
    throw Error('Use --defs with 1 to 12 identifiers');
  const hits = new Map(names.map(name => [name, []]));
  const declaration = /^\s*(?:export\s+)?(?:async\s+)?(?:(?:function|class|var|let|const|def)\s+([a-z_$][\w$]*)|([a-z_$][\w$]*)\s*(?:\([^();{}]*\)\s*\{|:\s*(?:async\s+)?function\b))/i;
  for (const file of files) {
    if (file.startsWith('tests/') || !/\.(?:[cm]?js|gs|py)$/.test(file)) continue;
    for (const [i, line] of read(file).entries()) {
      const m = declaration.exec(line);
      if (m) hits.get(m[1] || m[2])?.push(file + ':' + (i + 1));
    }
  }
  return [...hits].map(([name, list]) => name + ' ' + (list.slice(0, 3).join(' ') || 'no definition found') +
    (list.length > 3 ? ' +' + (list.length - 3) : '')).join('\n');
}

function lookup(query, cwd = root) {
  const batch = query?.startsWith('--defs ') || query === '--defs';
  if (!query || query.length > (batch ? 512 : 120) || /[\x00-\x1f]/.test(query))
    throw Error('Use node tools/find.cjs "words" | path:line | --files | --defs name ...');
  cwd = fs.realpathSync(cwd);
  const files = inventory(cwd);
  if (query === '--files') return files.join('\n');
  const location = /^([^:]+):(\d+)(?::\d+)?$/.exec(query);
  const read = file => fs.readFileSync(path.join(cwd, file), 'utf8').split(/\r?\n/);
  if (batch) return definitions(query.split(/ +/).slice(1), files, read);
  if (location) {
    const [, file, number] = location;
    if (!files.includes(file)) throw Error('Choose a repository path from --files');
    const lines = read(file), n = Number(number);
    if (n < 1 || n > lines.length) throw Error('Line outside file');
    const start = Math.max(0, n - 7);
    return [file, ...lines.slice(start, n + 10).map((line, i) => (start + i + 1) + ' ' + snippet(line))].join('\n');
  }

  const needle = query.toLowerCase();
  const identifier = /^[a-z_$][\w$]*$/i.test(needle);
  const groups = { definitions: [], usage: [], tests: [] };
  for (const file of files) {
    const lines = read(file);
    for (const [i, line] of lines.entries()) {
      const at = line.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      const prefix = line.slice(0, at), suffix = line.slice(at + query.length);
      const exact = !identifier || (!/[\w$]$/.test(prefix) && !/^[\w$]/.test(suffix));
      const definition = exact && identifier && (
        /\b(?:function|class|var|let|const|def)\s+$/i.test(prefix) ||
        (/^\s*(?:async\s+)?$/.test(prefix) && /^\s*(?:\([^();{}]*\)\s*\{|:\s*(?:async\s+)?function\b)/.test(suffix)));
      const group = file.startsWith('tests/') ? 'tests' : definition ? 'definitions' : 'usage';
      const comment = /^\s*(?:\/\/|\/\*|\*|#)/.test(line);
      const score = (exact ? 0 : 4) + (comment ? 2 : 0) + (line.includes(query) ? 0 : 1);
      groups[group].push({ file, score, text: file + ':' + (i + 1) + ' ' + snippet(line, at).trim() });
    }
  }
  const out = [];
  for (const [name, hits] of Object.entries(groups)) {
    if (!hits.length) continue;
    // Show one match per file before repeating files at the same rank.
    const seen = new Set();
    for (const hit of hits) {
      const key = hit.score + ':' + hit.file;
      if (seen.has(key)) hit.score += 0.5;
      seen.add(key);
    }
    const top = hits.sort((a, b) => a.score - b.score).slice(0, name === 'usage' ? 5 : 3);
    out.push(name + ' (' + top.length + '/' + hits.length + ')', ...top.map(h => h.text));
  }
  return out.join('\n') || 'No source matches. Check --files or use git grep for excluded paths.';
}

if (require.main === module) {
  try { console.log(lookup(process.argv.slice(2).join(' ').trim())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { lookup };
