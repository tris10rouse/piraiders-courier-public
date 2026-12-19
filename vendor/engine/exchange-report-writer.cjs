'use strict';
// Q-054: the report writer for the Scheduler (contract section 8, mode B). It owns the
// paired key, the report counter, the write into the leaf, the 14-day clean-up and the
// heartbeat timer. The messages themselves come from exchange-report.cjs (Q-051).
//
// - The leaf is the machine file's `source.reports.folder` (`From Engine/<installationId>`);
//   its name is the installationId (E7). Files go into its `reports/` folder (8.1).
// - The state directory is private and local: `pairing.json` (key id and the 32 key
//   bytes) and `counter.json` (the last report epoch and sequence). The key is never
//   returned, shown, logged or put in an answer; answers carry fixed codes only.
// - The counter is saved before its file is written, so a crash never reuses a number;
//   a lost counter is recovered by E6 from the leaf's file names and the clock.
// - Each file is written whole to a local temporary name in the state directory, then
//   copied into the leaf without replacing anything (on Windows Drive for desktop is its
//   own drive, so the move is a copy; R2's grace covers a copy Drive sees early, E8).
// - Clean-up deletes report files (by name) older than 14 days, always keeping the newest.
// - Heartbeat: at start, whenever an engine field changes, otherwise every 15 minutes.
//
// PiRaiders Courier copy (C-007), adapted for version 2 (docs/contract/report-2.md, 1.0):
// - The paired key is never in a file of ours: the caller's `keyStore` (trusted, required)
//   keeps it (the courier's is Windows' DPAPI, current user, src/machine/keystore.js);
//   `pairing.json` is gone. `counter.json` stays as it was.
// - `feedId` and `epoch` may both be null: a courier installation has no event feed.
// - The version 2 kinds: delivered, deliveryFailed (report 2's closed codes; willRetry
//   and a null job follow the code), noSpace, buttonMap, and courierHeartbeat (at start,
//   whenever a field other than folderFreeBytes changes, otherwise every 15 minutes).
// - `memory.json` (E-b): the courier module's saved memory, keyed by module, so a restart
//   keeps D3 (a delivery outcome per board and file is written once until it changes),
//   no_space's "again only when neededBytes changes", and E-f's flag: nothing version 2
//   but courier_heartbeat before boardListReceived() was first called.
//
// C-025, version 3 (docs/contract/report-3.md, contract 1.1): buttonCheck(), one board's pointer checks, written
// when its counts or missing keys differ from the last one written for that board, or when that one is
// RESEND_MS old or more (B3: at least once every 24 hours; the caller asks at every pass, every 10 minutes, so
// 23 hours keeps the gap under 24). What was last written per board, and when, is in memory.json (E-b).
// C-027: B3 also says "at start": the first check for each board after the writer is made is written even when
// unchanged (once per board per process; a failed write doesn't count), then the change and 23-hour rules as above.
// Like version 2's kinds, nothing before a first board list.
// C-033: the Engine's Q-071 taken as it wrote it (settleFailedCopy): a copy into the leaf that fails midway removes
// what it wrote under the report name (only a shorter start of its own bytes), so the counter never moves past a
// cut-off file; all its bytes there means written; a cut-off file it cannot remove adds
// `leftover: REPORT_CUT_OFF_LEFT` to the answer. The Engine's Q-060 (reported.json for its hooks) and its own
// version 2 and 3 writer (Q-070, Q-073: pairing.json, a feed always) are not taken: see PIN.json.
const fsModule=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const report=require('./exchange-report.cjs');

const HEARTBEAT_MS=15*60*1000;
const RESEND_MS=23*60*60*1000;
const BOARD_KEY=/^BD[0-9]{4,8}$/,MAX_CHECKED_BOARDS=64;
const KEEP_MS=14*24*60*60*1000;
const KEY_ID=/^k[0-9]{1,4}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COUNTER='counter.json',MEMORY='memory.json',REPORTS='reports',MODULE='courier';
const MAX_STATE_BYTES=4096,MAX_MEMORY_BYTES=4*1024*1024,MAX_OUTCOMES=20000,MAX_LEAF_NAMES=100000;

function fault(code){return Object.assign(Error(code),{code});}
function codeOf(error,fallback){const code=error&&(error.code||error.message);return typeof code==='string'&&/^REPORT_[A-Z0-9_]+$/.test(code)?code:error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':fallback;}
function plain(value,keys){
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return false;
 const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);
 return names.every(k=>typeof k==='string'&&keys.includes(k)&&d[k].enumerable&&Object.hasOwn(d[k],'value'));
}
function sameEngine(a,b){return !!a&&!!b&&a.catalogSequence===b.catalogSequence&&a.rebindRequired===b.rebindRequired&&a.waitingCount===b.waitingCount;}
// The courier heartbeat's fields that count as a change: everything but folderFreeBytes.
function courierShape(state){return JSON.stringify([state.paused,state.boards.map(b=>[b.boardKey,b.listSequence]),state.jobs.map(j=>[j.job,j.state,j.waitingCount])]);}
function emptyMemory(){return {listReceived:false,outcomes:{},noSpace:{},buttonChecks:{}};}
// The values of a button check that count as a change (B3): everything but the board, which is the memory's key.
function checkShape(part){return JSON.stringify([part.buttonCount,part.missingCount,part.uncheckedCount,part.missing]);}
function goodSent(v){return plain(v,['shape','atMs'])&&typeof v.shape==='string'&&v.shape.length<=4096&&Number.isSafeInteger(v.atMs);}

function createExchangeReportWriter(options,trusted={}){
 if(!plain(options,['folder','stateDirectory','feedId','epoch','engineVersion'])||!plain(trusted,['fs','nowMs','offsetMinutes','randomUUID','setTimeout','clearTimeout','keyStore']))throw fault('REPORT_WRITER_OPTIONS_INVALID');
 const {folder,stateDirectory,feedId,epoch,engineVersion}=options;
 const noFeed=feedId===null&&epoch===null;
 if([folder,stateDirectory].some(v=>typeof v!=='string'||!path.isAbsolute(v)||path.resolve(v)!==v)||!noFeed&&(typeof feedId!=='string'||!UUID.test(feedId)||
  !Number.isSafeInteger(epoch)||epoch<1||epoch>999999)||typeof engineVersion!=='string')throw fault('REPORT_WRITER_OPTIONS_INVALID');
 const keyStore=trusted.keyStore;
 if(!keyStore||typeof keyStore.read!=='function'||typeof keyStore.write!=='function')throw fault('REPORT_WRITER_OPTIONS_INVALID');
 const fs=trusted.fs??fsModule.promises,nowMs=trusted.nowMs??(()=>Date.now());
 const offsetMinutes=trusted.offsetMinutes??(ms=>-new Date(ms).getTimezoneOffset());
 const randomUUID=trusted.randomUUID??(()=>crypto.randomUUID());
 const setTimer=trusted.setTimeout??setTimeout,clearTimer=trusted.clearTimeout??clearTimeout;
 // E7: the installationId is the leaf's own name; anything else writes nothing.
 const installationId=path.basename(folder),installationValid=report.isInstallationId(installationId);
 const reportsDir=path.join(folder,REPORTS);
 let closed=false,chain=Promise.resolve(),timer=null,engine=null,lastHeartbeatEngine=null,written=0,lastCode=null,pairedId=null;
 let courierTimer=null,courier=null,lastCourierShape=null,inFlight=null,memory=null;
 // C-027: the boards whose button check this writer has written since it was made (B3 "at start").
 const checkedThisStart=new Set();

 async function readState(name,limit=MAX_STATE_BYTES){
  let bytes;try{bytes=await fs.readFile(path.join(stateDirectory,name));}catch(error){if(error&&error.code==='ENOENT')return null;throw fault('REPORT_STATE_IO_FAILED');}
  if(bytes.length>limit)return undefined;
  try{return JSON.parse(bytes.toString('utf8'));}catch{return undefined;}
 }
 // Whole-file replace: a temporary name in the same folder, flushed, then renamed.
 async function writeState(name,value){
  const temporary=path.join(stateDirectory,'.tmp-'+randomUUID());
  try{
   const handle=await fs.open(temporary,'wx',0o600);
   try{await handle.writeFile(JSON.stringify(value)+'\n','utf8');await handle.sync();}finally{await handle.close();}
   await fs.rename(temporary,path.join(stateDirectory,name));
  }catch(error){await fs.rm(temporary,{force:true}).catch(()=>{});throw fault(error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':'REPORT_STATE_IO_FAILED');}
 }
 async function stateDirectoryReady(){
  try{await fs.mkdir(stateDirectory,{recursive:true,mode:0o700});const stat=await fs.lstat(stateDirectory);if(!stat.isDirectory()||stat.isSymbolicLink())throw fault('REPORT_STATE_IO_FAILED');}
  catch{throw fault('REPORT_STATE_IO_FAILED');}
 }
 // The key store answers {keyId, secret: 32 bytes} or null; anything else is "not paired".
 async function readKey(){
  let value;try{value=await keyStore.read();}catch{throw fault('REPORT_KEY_STORE_FAILED');}
  if(!value||typeof value!=='object'||typeof value.keyId!=='string'||!KEY_ID.test(value.keyId)||!Buffer.isBuffer(value.secret)||value.secret.length!==32)return null;
  return {keyId:value.keyId,secret:Buffer.from(value.secret)};
 }
 // E-b: this module's memory, read once, kept in step with memory.json. A damaged or
 // another installation's file starts again empty (the worst case is one report sent twice).
 async function loadMemory(){
  if(memory)return memory;
  const saved=await readState(MEMORY,MAX_MEMORY_BYTES);memory=emptyMemory();
  const mine=saved&&typeof saved==='object'&&saved.installationId===installationId&&saved.modules&&typeof saved.modules==='object'?saved.modules[MODULE]:null;
  if(mine&&typeof mine==='object'){
   memory.listReceived=mine.listReceived===true;
   for(const [k,v] of Object.entries(mine.outcomes&&typeof mine.outcomes==='object'?mine.outcomes:{}))if(typeof v==='string')memory.outcomes[k]=v;
   for(const [k,v] of Object.entries(mine.noSpace&&typeof mine.noSpace==='object'?mine.noSpace:{}))if(report.JOBS_2.includes(k)&&Number.isSafeInteger(v))memory.noSpace[k]=v;
   for(const [k,v] of Object.entries(mine.buttonChecks&&typeof mine.buttonChecks==='object'?mine.buttonChecks:{}))if(BOARD_KEY.test(k)&&goodSent(v))memory.buttonChecks[k]={shape:v.shape,atMs:v.atMs};
  }
  return memory;
 }
 async function saveMemory(){
  // Bounded: past MAX_OUTCOMES delivery outcomes it starts again (each file is then reported once more).
  if(Object.keys(memory.outcomes).length>MAX_OUTCOMES)memory.outcomes={};
  if(Object.keys(memory.buttonChecks).length>MAX_CHECKED_BOARDS)memory.buttonChecks={};
  try{await writeState(MEMORY,{installationId,modules:{[MODULE]:memory}});}catch{}
 }
 async function leafNames(){
  let names;try{names=await fs.readdir(reportsDir);}catch(error){if(error&&error.code==='ENOENT')return [];throw fault('REPORT_FOLDER_UNAVAILABLE');}
  if(names.length>MAX_LEAF_NAMES)throw fault('REPORT_FOLDER_UNAVAILABLE');
  return names.filter(name=>report.parseReportFileName(name)!==null);
 }
 async function leafReady(){
  let stat;try{stat=await fs.stat(folder);}catch{throw fault('REPORT_FOLDER_UNAVAILABLE');}
  if(!stat.isDirectory())throw fault('REPORT_FOLDER_UNAVAILABLE');
  try{await fs.mkdir(reportsDir);}catch(error){if(!error||error.code!=='EEXIST')throw fault('REPORT_FOLDER_UNAVAILABLE');}
 }
 // The next counter, saved before the file is written. A missing or unreadable
 // counter (reinstall, new disk, another leaf) restarts by E6.
 async function claimCounter(now){
  const saved=await readState(COUNTER);let next;
  if(saved&&plain(saved,['installationId','reportEpoch','reportSequence'])&&saved.installationId===installationId){
   try{next=report.nextReportCounter({reportEpoch:saved.reportEpoch,reportSequence:saved.reportSequence});}catch(error){if(codeOf(error)==='REPORT_COUNTER_EXHAUSTED')throw error;next=null;}
  }
  if(!next)next={reportEpoch:report.recoverReportEpoch({leafNames:await leafNames(),nowMs:now}),reportSequence:1};
  await writeState(COUNTER,{installationId,reportEpoch:next.reportEpoch,reportSequence:next.reportSequence});
  return next;
 }
 async function cleanUp(now){
  let names;try{names=await leafNames();}catch{return;}
  const ordered=names.map(name=>({name,...report.parseReportFileName(name)})).sort((a,b)=>a.reportEpoch-b.reportEpoch||a.reportSequence-b.reportSequence);
  ordered.pop(); // always keep the newest (E6: the leaf remembers the last epoch)
  for(const item of ordered){
   if(closed)return;
   const file=path.join(reportsDir,item.name);
   try{const stat=await fs.lstat(file);if(stat.isFile()&&now-stat.mtimeMs>KEEP_MS)await fs.unlink(file);}catch{}
  }
 }
 // Q-071: after a failed copy (not EEXIST), what is under the report name. `whole`: this report's every byte is
 // there (the copy failed after writing it all), so the write is done. `removed`: a shorter start of its bytes (an
 // empty file included: COPYFILE_EXCL means this copy created it) was there and is gone. `none`: nothing there, or
 // something this copy did not write (another content, a link, a folder), never touched. `left`: a cut-off file
 // that could not be read or removed (a busy drive), answered as REPORT_CUT_OFF_LEFT beside the failure's code.
 async function settleFailedCopy(target,bytes){
  let stat;
  try{stat=await fs.lstat(target);}catch(error){return error&&error.code==='ENOENT'?'none':'left';}
  if(!stat.isFile()||stat.size>bytes.length)return 'none';
  let there;
  try{there=await fs.readFile(target);}catch(error){return error&&error.code==='ENOENT'?'none':'left';}
  if(there.length>bytes.length||!bytes.subarray(0,there.length).equals(there))return 'none';
  if(there.length===bytes.length)return 'whole';
  try{await fs.unlink(target);return 'removed';}catch(error){return error&&error.code==='ENOENT'?'removed':'left';}
 }
 async function writeOne(input){
  if(!installationValid)throw fault('REPORT_INSTALLATION_INVALID');
  if((report.KINDS_2.includes(input.kind)&&input.kind!=='courier_heartbeat'||report.KINDS_3.includes(input.kind))&&!(await loadMemory()).listReceived)throw fault('REPORT_NO_BOARD_LIST');
  const key=await readKey();if(!key)throw fault('REPORT_NOT_PAIRED');
  await leafReady();
  const now=nowMs(),counter=await claimCounter(now);
  const built=report.buildReport({...input,installationId,reportEpoch:counter.reportEpoch,reportSequence:counter.reportSequence,messageId:randomUUID(),
   observedAt:report.observedAtFrom(now,offsetMinutes(now)),engineVersion,feedId,epoch},key);
  const temporary=path.join(stateDirectory,'.out-'+randomUUID()+'.json');
  try{
   const handle=await fs.open(temporary,'wx',0o600);
   try{await handle.writeFile(built.bytes);await handle.sync();}finally{await handle.close();}
   // Never replaces a file: an existing name means a counter was reused, which is refused.
   const target=path.join(reportsDir,built.fileName);
   try{await fs.copyFile(temporary,target,fsModule.constants.COPYFILE_EXCL);}
   catch(error){
    // Q-071: a copy that failed midway (the drive full or gone) must not leave a cut-off report the counter has
    // moved past, and the answer must agree with the leaf (settleFailedCopy).
    if(error&&error.code==='EEXIST')throw error;
    const settled=await settleFailedCopy(target,built.bytes);
    if(settled!=='whole')throw Object.assign(fault(error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':'REPORT_WRITE_FAILED'),settled==='left'?{leftover:'REPORT_CUT_OFF_LEFT'}:{});
   }
  }catch(error){
   if(error&&/^REPORT_/.test(error.code||''))throw error;
   throw fault(error&&error.code==='EEXIST'?'REPORT_NAME_TAKEN':error&&error.code==='ENOSPC'?'REPORT_STORAGE_FULL':'REPORT_WRITE_FAILED');
  }
  finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
  written++;
  await cleanUp(now);
  return {fileName:built.fileName,reportEpoch:counter.reportEpoch,reportSequence:counter.reportSequence,kind:input.kind};
 }
 // One write at a time, in order. Answers are fixed codes and counters, never paths.
 // `remember` (version 2): {slot, key, value}: written only when memory's value differs, then kept.
 // With `fresh(saved)` (version 3) it is written only when fresh answers false for what memory holds.
 function enqueue(input,remember){
  if(closed)return Promise.resolve(Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'}));
  const run=chain.then(async()=>{
   if(closed)return Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'});
   try{
    await stateDirectoryReady();
    if(remember){const saved=(await loadMemory())[remember.slot][remember.key];if(remember.fresh?remember.fresh(saved):saved===remember.value)return Object.freeze({ok:true,unchanged:true});}
    const value=await writeOne(input);lastCode=null;
    if(remember){memory[remember.slot][remember.key]=remember.value;if(remember.written)remember.written();await saveMemory();}
    return Object.freeze({ok:true,...value});
   }
   catch(error){lastCode=codeOf(error,'REPORT_WRITE_FAILED');return Object.freeze({ok:false,code:lastCode,...(error&&error.leftover==='REPORT_CUT_OFF_LEFT'?{leftover:error.leftover}:{})});}
  });
  chain=run.then(()=>{},()=>{});
  return run;
 }
 function engineState(value){
  if(!plain(value,['catalogSequence','rebindRequired','waitingCount'])||!(value.catalogSequence===null||Number.isSafeInteger(value.catalogSequence)&&value.catalogSequence>=1)||
   typeof value.rebindRequired!=='boolean'||!Number.isSafeInteger(value.waitingCount)||value.waitingCount<0||value.waitingCount>4096)throw fault('REPORT_INVALID');
  return Object.freeze({catalogSequence:value.catalogSequence,rebindRequired:value.rebindRequired,waitingCount:value.waitingCount});
 }
 function scheduleCourier(){if(courierTimer!==null)clearTimer(courierTimer);courierTimer=closed?null:setTimer(()=>{courierTimer=null;void courierHeartbeatNow();},HEARTBEAT_MS);if(courierTimer&&typeof courierTimer.unref==='function')courierTimer.unref();}
 function courierHeartbeatNow(){
  if(closed||!courier)return Promise.resolve(Object.freeze({ok:false,code:closed?'REPORT_WRITER_CLOSED':'REPORT_NOT_STARTED'}));
  // The shape counts as sent only once its file is written: a failed write (leaf missing, not paired)
  // is tried again at the next state check, not only by the 15-minute timer.
  // The same state already on its way shares that write's answer.
  const sent=courier,shape=courierShape(sent);scheduleCourier();
  const run=enqueue({kind:'courier_heartbeat',courier:sent}).then(answer=>{if(answer.ok)lastCourierShape=shape;if(inFlight&&inFlight.run===run)inFlight=null;return answer;});
  inFlight={shape,run};return run;
 }
 // A courier state as report 2 holds it: plain data only, copied, so a later change by the caller can't alter it.
 function courierState(value){
  try{
   const copy=JSON.parse(JSON.stringify(value));
   if(!plain(copy,['paused','boards','jobs'])||typeof copy.paused!=='boolean'||!Array.isArray(copy.boards)||!Array.isArray(copy.jobs)||copy.boards.length>8||copy.jobs.length>8)throw 0;
   if(!copy.boards.every(b=>plain(b,['boardKey','listSequence']))||!copy.jobs.every(j=>plain(j,['job','state','waitingCount','folderFreeBytes'])))throw 0;
   return copy;
  }catch{throw fault('REPORT_INVALID');}
 }
 function delivery(value){return {boardKey:value.boardKey,listSequence:value.listSequence,fileKey:value.fileKey,version:value.version,job:value.job};}
 function deliveryKey(value){return JSON.stringify([value.boardKey,value.fileKey]);}
 function invalid(){return Promise.resolve(Object.freeze({ok:false,code:'REPORT_INVALID'}));}
 function schedule(){if(timer!==null)clearTimer(timer);timer=closed?null:setTimer(()=>{timer=null;void heartbeatNow();},HEARTBEAT_MS);if(timer&&typeof timer.unref==='function')timer.unref();}
 function heartbeatNow(){
  if(closed||!engine)return Promise.resolve(Object.freeze({ok:false,code:closed?'REPORT_WRITER_CLOSED':'REPORT_NOT_STARTED'}));
  const sent=engine;lastHeartbeatEngine=sent;schedule();
  return enqueue({kind:'heartbeat',engine:{...sent}});
 }
 return Object.freeze({
  // Pairing (8.2): the key number the Scheduler shows (k<n>) and its 52-character
  // code. Re-pairing replaces the key. The answer never carries the key.
  async pair(request){
   if(closed)return Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'});
   if(!plain(request,['keyId','code'])||Reflect.ownKeys(request).length!==2||typeof request.keyId!=='string'||!KEY_ID.test(request.keyId))return Object.freeze({ok:false,code:'REPORT_PAIRING_CODE_INVALID'});
   let secret;try{secret=report.decodePairingCode(request.code);}catch{return Object.freeze({ok:false,code:'REPORT_PAIRING_CODE_INVALID'});}
   const run=chain.then(async()=>{
    try{await stateDirectoryReady();await keyStore.write({keyId:request.keyId,secret:Buffer.from(secret)});pairedId=request.keyId;return Object.freeze({ok:true,keyId:request.keyId});}
    catch(error){return Object.freeze({ok:false,code:codeOf(error,'REPORT_KEY_STORE_FAILED')});}
    finally{secret.fill(0);}
   });
   chain=run.then(()=>{},()=>{});
   const answer=await run;
   // A newly paired key: tell the Scheduler at once that this PC is alive.
   if(answer.ok&&engine)void heartbeatNow();
   if(answer.ok&&courier)void courierHeartbeatNow();
   return answer;
  },
  // Start (or update) the engine fields: a heartbeat at start and on every change.
  heartbeat(value){
   const next=engineState(value);engine=next;
   if(sameEngine(next,lastHeartbeatEngine))return Promise.resolve(Object.freeze({ok:true,unchanged:true}));
   return heartbeatNow();
  },
  // Version 2 (report-2.md). Each answers {ok, fileName...}, {ok:true, unchanged:true} when
  // memory says the Scheduler already has this outcome, or {ok:false, code}.
  // E-f: the first board list was received (kept across restarts).
  boardListReceived(){
   if(closed)return Promise.resolve(Object.freeze({ok:false,code:'REPORT_WRITER_CLOSED'}));
   const run=chain.then(async()=>{try{await stateDirectoryReady();const m=await loadMemory();if(!m.listReceived){m.listReceived=true;await saveMemory();}return Object.freeze({ok:true});}catch(error){return Object.freeze({ok:false,code:codeOf(error,'REPORT_STATE_IO_FAILED')});}});
   chain=run.then(()=>{},()=>{});return run;
  },
  // After the swap: once per (board, file, version, job) (D3).
  delivered(value){
   if(!value||typeof value!=='object')return invalid();
   const d={...delivery(value),size:value.size,md5:value.md5};
   return enqueue({kind:'delivered',delivery:d},{slot:'outcomes',key:deliveryKey(d),value:JSON.stringify([d.version,d.job,'DELIVERED'])});
  },
  // A failure, by code (an unknown one is INTERNAL_ERROR): once per (board, file, version, code) until the outcome changes (D3).
  deliveryFailed(value,code){
   if(!value||typeof value!=='object')return invalid();
   const failure=report.deliveryFailure(code),d={...delivery(value),job:failure.namesJob?value.job:null};
   return enqueue({kind:'delivery_failed',delivery:d,deliveryFailure:{code:failure.code,willRetry:failure.willRetry}},
    {slot:'outcomes',key:deliveryKey(d),value:JSON.stringify([d.version,d.job,failure.code])});
  },
  // A job's folder too small for what waits (D4); again only when neededBytes changes.
  noSpace(value){
   if(!value||typeof value!=='object'||!report.JOBS_2.includes(value.job))return invalid();
   return enqueue({kind:'no_space',space:{job:value.job,neededBytes:value.neededBytes,freeBytes:value.freeBytes}},{slot:'noSpace',key:value.job,value:value.neededBytes});
  },
  // The room came back: the next no_space for this job is written even with the same neededBytes. Writes nothing.
  noSpaceCleared(job){
   if(closed||!report.JOBS_2.includes(job))return Promise.resolve(Object.freeze({ok:false,code:closed?'REPORT_WRITER_CLOSED':'REPORT_INVALID'}));
   const run=chain.then(async()=>{try{const m=await loadMemory();if(Object.hasOwn(m.noSpace,job)){delete m.noSpace[job];await saveMemory();}return Object.freeze({ok:true});}catch(error){return Object.freeze({ok:false,code:codeOf(error,'REPORT_STATE_IO_FAILED')});}});
   chain=run.then(()=>{},()=>{});return run;
  },
  // A board's whole button list as this machine has it (decision M).
  buttonMap:value=>enqueue({kind:'button_map',buttonMap:value}),
  // Version 3 (report-3.md, B1-B3): one board's button check; {ok:true, unchanged:true} when the same check for that
  // board was written less than RESEND_MS ago, in this process (C-027: the first for each board after a start is written).
  buttonCheck(value){
   let part;try{part=report.buttonCheckPart(value);}catch{return invalid();}
   if(!BOARD_KEY.test(part.boardKey))return invalid();
   const shape=checkShape(part),at=nowMs();
   if(!Number.isSafeInteger(at))return invalid();
   return enqueue({kind:'button_check',buttonCheck:part},{slot:'buttonChecks',key:part.boardKey,value:{shape,atMs:at},
    fresh:saved=>checkedThisStart.has(part.boardKey)&&!!saved&&saved.shape===shape&&at>=saved.atMs&&at-saved.atMs<RESEND_MS,
    written:()=>checkedThisStart.add(part.boardKey)});
  },
  // Start (or update) the courier's state: a heartbeat at start and on every change but folderFreeBytes.
  courierHeartbeat(value){
   let next;try{next=courierState(value);}catch{return invalid();}
   courier=next;
   const shape=courierShape(next);
   if(inFlight&&inFlight.shape===shape)return inFlight.run;
   if(lastCourierShape!==null&&shape===lastCourierShape)return Promise.resolve(Object.freeze({ok:true,unchanged:true}));
   return courierHeartbeatNow();
  },
  prepared:subject=>enqueue({kind:'prepared',subject}),
  preparationFailed:(subject,condition)=>enqueue({kind:'preparation_failed',subject,failure:report.reportFailure(condition)}),
  updateAvailable:(subject,available)=>enqueue({kind:'update_available',subject,available}),
  async status(){
   let paired=false,keyId=pairedId;
   try{const key=await readKey();paired=!!key;keyId=key?key.keyId:null;if(key)key.secret.fill(0);}catch{}
   return Object.freeze({installationValid,paired,keyId,written,code:lastCode});
  },
  idle:()=>chain,
  close(){closed=true;if(timer!==null){clearTimer(timer);timer=null;}if(courierTimer!==null){clearTimer(courierTimer);courierTimer=null;}return chain;},
 });
}
module.exports={createExchangeReportWriter,HEARTBEAT_MS,KEEP_MS,RESEND_MS};
