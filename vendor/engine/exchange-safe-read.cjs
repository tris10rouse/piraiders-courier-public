'use strict';
// Adapted copy (C-002, see PIN.json): only the safe read of the Engine's scripts/lib/exchange-metadata-reader.cjs.
// Its helpers (signature, identity, canonical, within, noLinks) and its readDocument steps are kept as they were;
// the feed/catalog/selection logic and the catalog receipt are left out. The capture timer is kept as the Engine had
// it (C-015: timeoutMs, default 5000, 10 to 30000; a deadline fence at every step and a timer racing the read); a
// caller's own `active` (a close) runs inside that fence, never instead of it. Errors are fixed codes only, never paths.
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const {performance}=require('node:perf_hooks');
const path=require('node:path');
const crypto=require('node:crypto');
const {parseExchangeJSON}=require('./exchange-json.cjs');
const CODES=new Set(['METADATA_INVALID','INPUT_UNAVAILABLE','INPUT_CHANGED','UNSAFE_INPUT','LIMIT_EXCEEDED','CAPTURE_TIMEOUT','READER_CLOSED']);
const MAX_LIMIT=67108864; // 64 MiB: this reads lists and small files, never videos
function fail(code){throw Error(code);}
function hash(bytes){return crypto.createHash('sha256').update(bytes).digest('hex');}
function signature(stat){return[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');}
function identity(stat){return[stat.dev,stat.ino].join(':');}
function canonical(value){return process.platform==='win32'?value.toLowerCase():value;}
function within(root,file){const relative=path.relative(canonical(root),canonical(file));return !path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);}
async function noLinks(file){let cursor=path.parse(file).root;for(const segment of path.relative(cursor,file).split(path.sep).filter(Boolean)){cursor=path.join(cursor,segment);const stat=await fs.lstat(cursor,{bigint:true});if(stat.isSymbolicLink()||(cursor!==file&&!stat.isDirectory()))fail('UNSAFE_INPUT');}}
// Reads `relative` ('/'-separated) under the absolute `root`: no link anywhere on the way, inside the root also
// after resolving, a regular file of at most `limit` bytes, and the same file and root before, during and after.
async function readPhysical(root,relative,limit,active){
  if(typeof root!=='string'||root.length>4096||/[\x00-\x1f\x7f]/.test(root)||!path.isAbsolute(root))fail('METADATA_INVALID');
  if(typeof relative!=='string'||!relative||relative.length>4096||/[\x00-\x1f\x7f\\]/.test(relative)||relative.startsWith('/'))fail('UNSAFE_INPUT');
  if(!Number.isSafeInteger(limit)||limit<0||limit>MAX_LIMIT||typeof active!=="function")fail("METADATA_INVALID");
  const inputRoot=path.resolve(root);
  active();await noLinks(inputRoot);const rootStat=await fs.lstat(inputRoot,{bigint:true});if(!rootStat.isDirectory())fail('UNSAFE_INPUT');const rootReal=await fs.realpath(inputRoot),rootIdentity=identity(rootStat);
  active();const file=path.join(inputRoot,...relative.split('/'));
  if(!within(inputRoot,file))fail('UNSAFE_INPUT');await noLinks(file);if(!within(rootReal,await fs.realpath(file)))fail('UNSAFE_INPUT');active();
  const before=await fs.lstat(file,{bigint:true});if(!before.isFile())fail('UNSAFE_INPUT');if(before.size>BigInt(limit))fail('LIMIT_EXCEEDED');
  let handle;
  try{
    handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));active();if(signature(await handle.stat({bigint:true}))!==signature(before))fail('INPUT_CHANGED');
    const bytes=Buffer.alloc(limit+1);let length=0;
    for(;;){active();const part=await handle.read(bytes,length,bytes.length-length,length);length+=part.bytesRead;if(length>limit)fail('LIMIT_EXCEEDED');if(!part.bytesRead)break;}
    active();await noLinks(file);const after=await fs.lstat(file,{bigint:true});if(!after.isFile()||signature(after)!==signature(before)||signature(await handle.stat({bigint:true}))!==signature(before)||BigInt(length)!==before.size||!within(rootReal,await fs.realpath(file))||identity(await fs.lstat(inputRoot,{bigint:true}))!==rootIdentity||canonical(await fs.realpath(inputRoot))!==canonical(rootReal))fail('INPUT_CHANGED');
    return bytes.subarray(0,length);
  }finally{await handle?.close();}
}
function codeOf(error){return CODES.has(error&&error.message)?error.message:['ENOENT','ENOTDIR'].includes(error&&error.code)?'INPUT_UNAVAILABLE':error&&error.code==='ELOOP'?'UNSAFE_INPUT':'INPUT_UNAVAILABLE';}
// {bytes, sha256}; throws Error(<fixed code>), CAPTURE_TIMEOUT when the read outlasts timeoutMs.
async function safeReadFile({root,relative,limit,active=()=>{},timeoutMs=5000}={}){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<10||timeoutMs>30000||typeof active!=='function')throw Error('METADATA_INVALID');
  const run={valid:true,deadline:performance.now()+timeoutMs};let timer;
  const fence=()=>{if(!run.valid||performance.now()>=run.deadline){run.valid=false;fail('CAPTURE_TIMEOUT');}active();};
  const physical=readPhysical(root,relative,limit,fence).then(bytes=>{if(!run.valid||performance.now()>=run.deadline){run.valid=false;fail('CAPTURE_TIMEOUT');}return bytes;});
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{run.valid=false;reject(Error('CAPTURE_TIMEOUT'));},timeoutMs);});
  try{const bytes=await Promise.race([physical,deadline]);return Object.freeze({bytes,sha256:hash(bytes)});}
  catch(error){throw Error(codeOf(error));}
  finally{clearTimeout(timer);}
}
// {value (bounded JSON, frozen), sha256}; throws Error(<fixed code>), METADATA_INVALID for bad JSON.
async function safeReadJSON(options){
  const read=await safeReadFile(options);
  return Object.freeze({value:parseExchangeJSON(read.bytes),sha256:read.sha256});
}
module.exports={safeReadFile,safeReadJSON};
