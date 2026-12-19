'use strict';
// piraiders-engine-report/1 producer (Scheduler contract section 8, draft 0.4.3, mode B only).
// Pure: no file, network, timer or clock of its own. The caller passes `nowMs`, the
// message id and the paired key, and writes the returned bytes (Q-052 wires it).
// Messages carry no free text, names, paths or crew: every field is picked by name
// and the whole message must pass the Scheduler's report schema before it is returned.
//
// PiRaiders Courier copy (C-007): adapted for piraiders-engine-report/2 (the courier's
// docs/contract/report-2.md, 1.0 frozen). Version 1 is untouched. Added: the five version 2
// kinds (delivered, delivery_failed, no_space, button_map, courier_heartbeat), built by
// buildReport when the kind is one of them, checked against report-2.schema.json with
// board-list.schema.json (E4; the courier ships them in src/core/contract/), up to 131,072
// bytes (E2); feedId and epoch may both be null (a courier installation, no event feed);
// deliveryFailure() is report 2's closed failure table. A version 2 part must hold exactly
// its fields: an unknown field is refused, never dropped, so no free text can ride along.
//
// C-025: adapted for piraiders-engine-report/3 (docs/contract/report-3.md, contract 1.1). One kind, button_check,
// built beside version 2 (the same envelope), checked against report-3.schema.json (src/core/contract/) and B1, the
// missing keys sorted, up to 16,384 bytes. Versions 1 and 2 unchanged.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {canonicalExchangeJSON}=require('./exchange-fingerprints.cjs');
const {loadSchemas}=require('./exchange-schema-gate.cjs');
const {rewriteDefaultContains}=require('./exchange-schema-rewrite.cjs');

const REPORT_CONTRACT='piraiders-engine-report/1';
const MAX_REPORT_BYTES=16384;
const WAIT_TIMEOUT_MS=15*60*1000;
const EPOCH_ORIGIN_MS=Date.UTC(2026,10,1); // E6: whole hours since 2026-11-01T00:00Z
const MAX_EPOCH=999999,MAX_SEQUENCE=9999999999;
const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256=/^[0-9a-f]{64}$/;
const V_RULE=/^V([1-9]|1[0-9]|20)$/;
const FILE_NAME=/^r([1-9][0-9]{0,5})-s([0-9]{10})\.json$/;
const BASE32='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const KINDS=Object.freeze(['prepared','preparation_failed','update_available','heartbeat']);
const REPORT_CONTRACT_2='piraiders-engine-report/2';
const MAX_REPORT_2_BYTES=131072;
const KINDS_2=Object.freeze(['delivered','delivery_failed','no_space','button_map','courier_heartbeat']);
const JOBS_2=Object.freeze(['hype_videos','game_night_stills','logos','school_colours']);
// report-2.md › Delivery failure codes: willRetry, and whether the failure names a job.
const FAILURES_2=Object.freeze({SYNC_TIMEOUT:[true,true],CHECKSUM_MISMATCH:[true,true],FOLDER_MISSING:[true,true],FOLDER_NOT_WRITABLE:[true,true],
 FILE_IN_USE:[true,true],NO_SPACE:[true,true],SEVERAL_FILES:[false,false],NOT_TAKEN:[false,false],INTERNAL_ERROR:[true,true]});
const REPORT_CONTRACT_3='piraiders-engine-report/3';
const MAX_REPORT_3_BYTES=16384;
const KINDS_3=Object.freeze(['button_check']);
const SCHEMA_3_ID='https://schemas.piraiders.invalid/exchange/report-3.schema.json';
const CONTRACT_DIR=path.join(__dirname,'..','..','src','core','contract');
const SCHEMA_2_ID='https://schemas.piraiders.invalid/exchange/report-2.schema.json';
const BOARD_LIST_ID='https://schemas.piraiders.invalid/exchange/board-list.schema.json';
const BOUNDS=Object.freeze(['bytes','dimensions','pixels','occurrences','assets','total_bytes']);
const SCHEMA_DIR=path.join(__dirname,'report-schemas');
const SCHEMA_ID='https://schemas.piraiders.invalid/exchange/report.schema.json';

function fail(code){throw Error(code);}
function isInstallationId(value){return typeof value==='string'&&UUID_V4.test(value);}
function isCounter(epoch,sequence){return Number.isSafeInteger(epoch)&&epoch>=1&&epoch<=MAX_EPOCH&&Number.isSafeInteger(sequence)&&sequence>=1&&sequence<=MAX_SEQUENCE;}

// 8.2: RFC 4648 base32, upper case, no padding, 52 characters for 32 bytes; spaces and
// dashes ignored, lower case accepted. The 4 bits past the 32 bytes must be zero.
function decodePairingCode(code){
 if(typeof code!=='string'||code.length>256)fail('REPORT_PAIRING_CODE_INVALID');
 const text=code.replace(/[\s-]/g,'').toUpperCase();
 if(text.length!==52)fail('REPORT_PAIRING_CODE_INVALID');
 let bits=0,value=0;const out=[];
 for(const character of text){
  const index=BASE32.indexOf(character);if(index<0)fail('REPORT_PAIRING_CODE_INVALID');
  value=(value<<5)|index;bits+=5;
  if(bits>=8){bits-=8;out.push((value>>bits)&0xff);value&=(1<<bits)-1;}
 }
 if(out.length!==32||value!==0)fail('REPORT_PAIRING_CODE_INVALID');
 return Buffer.from(out);
}
function pairedKey(key){
 if(!key||typeof key!=='object'||typeof key.keyId!=='string'||!/^k[0-9]{1,4}$/.test(key.keyId)||!Buffer.isBuffer(key.secret)||key.secret.length!==32)fail('REPORT_NOT_PAIRED');
 return key;
}

function reportFileName(reportEpoch,reportSequence){
 if(!isCounter(reportEpoch,reportSequence))fail('REPORT_COUNTER_INVALID');
 return 'r'+reportEpoch+'-s'+String(reportSequence).padStart(10,'0')+'.json';
}
function parseReportFileName(name){
 const match=typeof name==='string'?FILE_NAME.exec(name):null;if(!match)return null;
 const reportEpoch=Number(match[1]),reportSequence=Number(match[2]);
 return isCounter(reportEpoch,reportSequence)?{reportEpoch,reportSequence}:null;
}

// E6: a lost counter restarts at the larger of (the leaf's highest epoch + 1) and
// (whole hours since 2026-11-01T00:00Z, capped at 999,999); never an epoch already used.
function recoverReportEpoch({leafNames=[],nowMs}={}){
 if(!Number.isFinite(nowMs)||!Array.isArray(leafNames))fail('REPORT_COUNTER_INVALID');
 let highest=0;for(const name of leafNames){const parsed=parseReportFileName(name);if(parsed&&parsed.reportEpoch>highest)highest=parsed.reportEpoch;}
 const hours=Math.min(MAX_EPOCH,Math.max(0,Math.floor((nowMs-EPOCH_ORIGIN_MS)/3600000)));
 const epoch=Math.max(highest+1,hours,1);
 if(epoch>MAX_EPOCH)fail('REPORT_COUNTER_EXHAUSTED');
 return epoch;
}
// The next counter after the last one written (`last.reportSequence` 0 = a new epoch).
function nextReportCounter(last){
 if(!last||!Number.isSafeInteger(last.reportEpoch)||last.reportEpoch<1||last.reportEpoch>MAX_EPOCH||!Number.isSafeInteger(last.reportSequence)||last.reportSequence<0||last.reportSequence>MAX_SEQUENCE)fail('REPORT_COUNTER_INVALID');
 if(last.reportSequence<MAX_SEQUENCE)return {reportEpoch:last.reportEpoch,reportSequence:last.reportSequence+1};
 if(last.reportEpoch>=MAX_EPOCH)fail('REPORT_COUNTER_EXHAUSTED');
 return {reportEpoch:last.reportEpoch+1,reportSequence:1};
}

// observedAt: the instant with the PC's own offset, milliseconds kept (diagnostic only).
function observedAtFrom(nowMs,offsetMinutes){
 if(!Number.isFinite(nowMs)||!Number.isInteger(offsetMinutes)||Math.abs(offsetMinutes)>18*60)fail('REPORT_TIME_INVALID');
 const local=new Date(Math.trunc(nowMs)+offsetMinutes*60000).toISOString().slice(0,23);
 const sign=offsetMinutes<0?'-':'+',abs=Math.abs(offsetMinutes);
 return local+sign+String(Math.floor(abs/60)).padStart(2,'0')+':'+String(abs%60).padStart(2,'0');
}

// 8.4a, the Engine's closed failure map. Unknown conditions and details that do not fit
// their code become INTERNAL_ERROR with a null detail: no free text ever travels.
function reportFailure(condition){
 const kind=condition&&typeof condition==='object'?condition.condition:undefined;
 const retry=Boolean(condition&&condition.willRetry===true);
 const sha=condition&&typeof condition.assetSha256==='string'&&SHA256.test(condition.assetSha256)?condition.assetSha256:null;
 const make=(code,detail,willRetry=retry)=>Object.freeze({code,detail,willRetry});
 switch(kind){
  case 'wait-timeout':return make('TIMEOUT',null,true);
  case 'manifest-gone':return make('MANIFEST_MISSING',null);
  case 'manifest-mismatch':return make('MANIFEST_MISMATCH',null);
  case 'asset-missing':return sha?make('ASSET_MISSING',sha):make('INTERNAL_ERROR',null);
  case 'asset-mismatch':return sha?make('ASSET_MISMATCH',sha):make('INTERNAL_ERROR',null);
  case 'decode-failed':return sha?make('DECODE_FAILED',sha):make('INTERNAL_ERROR',null);
  case 'gate-refused':return make('VALIDATION_FAILED',typeof condition.rule==='string'&&V_RULE.test(condition.rule)?condition.rule:null);
  case 'limit':return BOUNDS.includes(condition.bound)?make('LIMIT_EXCEEDED',condition.bound):make('INTERNAL_ERROR',null);
  case 'time-budget':return condition.budget==='decode'||condition.budget==='prepare'?make('LIMIT_EXCEEDED',condition.budget+'_time'):make('INTERNAL_ERROR',null);
  case 'storage-full':return make('STORAGE_FULL',null);
  default:return make('INTERNAL_ERROR',null);
 }
}

function descriptorOf(value){
 if(!value||typeof value!=='object')fail('REPORT_INVALID');
 return {selectionId:value.selectionId,generation:value.generation,generationSequence:value.generationSequence,manifestSha256:value.manifestSha256,playbackFingerprint:value.playbackFingerprint};
}
// E4: one wait clock per descriptor. `observe` answers 'timeout' exactly once, the first
// time it is called 15 minutes or more after the wait began; 'waiting' otherwise.
// The state is plain JSON so the journal can keep it.
function descriptorKey(descriptor){const fields=descriptorOf(descriptor);try{return canonicalExchangeJSON(fields);}catch{return fail('REPORT_INVALID');}}
function createWaitClock(state={started:{},timedOut:{}}){
 const started=Object.assign(Object.create(null),state.started),timedOut=Object.assign(Object.create(null),state.timedOut);
 return Object.freeze({
  observe(descriptor,nowMs){
   if(!Number.isFinite(nowMs))fail('REPORT_TIME_INVALID');
   const key=descriptorKey(descriptor);if(timedOut[key])return 'waiting';
   if(!(key in started))started[key]=nowMs;
   if(nowMs-started[key]>=WAIT_TIMEOUT_MS){timedOut[key]=true;return 'timeout';}
   return 'waiting';
  },
  ended(descriptor){delete started[descriptorKey(descriptor)];},
  snapshot(){return {started:{...started},timedOut:{...timedOut}};},
 });
}

let validator=null;
function reportValidator(){
 if(validator)return validator;
 const provenance=JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR,'provenance.json'),'utf8'));
 const record=provenance.schemas&&provenance.schemas[0],bytes=fs.readFileSync(path.join(SCHEMA_DIR,'report.schema.json'));
 if(provenance.contract!==REPORT_CONTRACT||!record||record.id!==SCHEMA_ID||bytes.length!==record.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==record.sourceSha256)fail('REPORT_SCHEMA_MISMATCH');
 const schema=JSON.parse(bytes);if(schema.$id!==SCHEMA_ID)fail('REPORT_SCHEMA_MISMATCH');
 const Ajv2020=require('ajv/dist/2020'),addFormats=require('ajv-formats');
 const ajv=new Ajv2020({strictSchema:true,strictTypes:false,strictTuples:false,allErrors:false,ownProperties:true,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:true});
 ajv.addKeyword({keyword:'x-contract',schemaType:'string',valid:true});
 addFormats(ajv,{mode:'full',formats:['date-time']});
 ajv.addSchema(rewriteDefaultContains(loadSchemas().selection).schema);ajv.addSchema(schema);
 const validate=ajv.getSchema(SCHEMA_ID);if(typeof validate!=='function')fail('REPORT_SCHEMA_MISMATCH');
 validator=validate;return validator;
}
function validateReport(message){let validate;try{validate=reportValidator();}catch(error){fail(error&&error.message==='REPORT_SCHEMA_MISMATCH'?error.message:'REPORT_SCHEMA_UNAVAILABLE');}try{return validate(message)===true;}catch{return false;}}

// Version 2's validator: report-2.schema.json, whose button and file names $ref board-list.schema.json (E4).
let validator2=null;
function reportValidator2(){
 if(validator2)return validator2;
 const load=(name,id,contract)=>{const schema=JSON.parse(fs.readFileSync(path.join(CONTRACT_DIR,name),'utf8'));if(schema.$id!==id||schema['x-contract']!==contract)fail('REPORT_SCHEMA_MISMATCH');return schema;};
 const report2=load('report-2.schema.json',SCHEMA_2_ID,REPORT_CONTRACT_2),boardList=load('board-list.schema.json',BOARD_LIST_ID,'piraiders-board-list/1');
 const Ajv2020=require('ajv/dist/2020'),addFormats=require('ajv-formats');
 const ajv=new Ajv2020({strictSchema:true,strictTypes:false,strictTuples:false,allErrors:false,ownProperties:true,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:true});
 ajv.addKeyword({keyword:'x-contract',schemaType:'string',valid:true});
 addFormats(ajv,{mode:'full',formats:['date-time']});
 ajv.addSchema(boardList);ajv.addSchema(report2);
 const validate=ajv.getSchema(SCHEMA_2_ID);if(typeof validate!=='function')fail('REPORT_SCHEMA_MISMATCH');
 validator2=validate;return validator2;
}
function validateReport2(message){let validate;try{validate=reportValidator2();}catch(error){fail(error&&error.message==='REPORT_SCHEMA_MISMATCH'?error.message:'REPORT_SCHEMA_UNAVAILABLE');}try{return validate(message)===true;}catch{return false;}}

// report-2.md's closed failure table. Any other code (the copy's BAD_NAME, a thrown error) is INTERNAL_ERROR.
function deliveryFailure(code){
 const known=typeof code==='string'&&Object.hasOwn(FAILURES_2,code)?code:'INTERNAL_ERROR';
 return Object.freeze({code:known,willRetry:FAILURES_2[known][0],namesJob:FAILURES_2[known][1]});
}
// Exactly these own data fields, nothing else (a version 2 part never drops an unknown field: it refuses it).
function exact(value,keys){
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))fail('REPORT_INVALID');
 const d=Object.getOwnPropertyDescriptors(value),names=Reflect.ownKeys(d);
 if(names.length!==keys.length||!names.every(k=>typeof k==='string'&&keys.includes(k)&&d[k].enumerable&&Object.hasOwn(d[k],'value')))fail('REPORT_INVALID');
 const out={};for(const k of keys)out[k]=d[k].value;return out;
}
function list(value,max){if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length>max)fail('REPORT_INVALID');return Array.from(value);}
const DELIVERY=['boardKey','listSequence','fileKey','version','job'];
function part2(input){
 switch(input.kind){
  case 'delivered':return {delivery:exact(input.delivery,[...DELIVERY,'size','md5'])};
  case 'delivery_failed':return {delivery:exact(input.delivery,DELIVERY),deliveryFailure:exact(input.deliveryFailure,['code','willRetry'])};
  case 'no_space':return {space:exact(input.space,['job','neededBytes','freeBytes'])};
  case 'button_map':{const map=exact(input.buttonMap,['boardKey','buttons']);return {buttonMap:{boardKey:map.boardKey,buttons:list(map.buttons,100).map(b=>exact(b,['buttonKey','buttonName','fileName']))}};}
  case 'courier_heartbeat':{
   const state=exact(input.courier,['paused','boards','jobs']);
   const boards=list(state.boards,8).map(b=>exact(b,['boardKey','listSequence'])),jobs=list(state.jobs,8).map(j=>exact(j,['job','state','waitingCount','folderFreeBytes']));
   // D6: each board and each job at most once (a rule the schema can't express).
   if(new Set(boards.map(b=>b.boardKey)).size!==boards.length||new Set(jobs.map(j=>j.job)).size!==jobs.length)fail('REPORT_INVALID');
   return {courier:{paused:state.paused,boards,jobs}};
  }
  default:return fail('REPORT_INVALID');
 }
}
function buildReport2(input,key){
 const paired=pairedKey(key);
 const message={contractVersion:REPORT_CONTRACT_2,messageId:input.messageId,installationId:input.installationId,reportEpoch:input.reportEpoch,reportSequence:input.reportSequence,
  observedAt:input.observedAt,engineVersion:input.engineVersion,feedId:input.feedId,epoch:input.epoch,kind:input.kind,...part2(input)};
 let mac;try{mac=macOf(message,paired.secret);}catch{fail('REPORT_INVALID');}
 message.auth={alg:'HMAC-SHA256',keyId:paired.keyId,mac};
 if(!validateReport2(message))fail('REPORT_INVALID');
 const bytes=Buffer.from(JSON.stringify(message,null,2)+'\n','utf8');
 if(bytes.length>MAX_REPORT_2_BYTES)fail('REPORT_TOO_LARGE');
 return Object.freeze({message:deepFreeze(message),bytes,fileName:reportFileName(message.reportEpoch,message.reportSequence)});
}

// Version 3's validator: report-3.schema.json, on its own (it refers to no other schema).
let validator3=null;
function reportValidator3(){
 if(validator3)return validator3;
 const schema=JSON.parse(fs.readFileSync(path.join(CONTRACT_DIR,'report-3.schema.json'),'utf8'));
 if(schema.$id!==SCHEMA_3_ID||schema['x-contract']!==REPORT_CONTRACT_3)fail('REPORT_SCHEMA_MISMATCH');
 const Ajv2020=require('ajv/dist/2020'),addFormats=require('ajv-formats');
 const ajv=new Ajv2020({strictSchema:true,strictTypes:false,strictTuples:false,allErrors:false,ownProperties:true,coerceTypes:false,useDefaults:false,removeAdditional:false,validateFormats:true});
 ajv.addKeyword({keyword:'x-contract',schemaType:'string',valid:true});
 addFormats(ajv,{mode:'full',formats:['date-time']});
 ajv.addSchema(schema);
 const validate=ajv.getSchema(SCHEMA_3_ID);if(typeof validate!=='function')fail('REPORT_SCHEMA_MISMATCH');
 validator3=validate;return validator3;
}
function validateReport3(message){let validate;try{validate=reportValidator3();}catch(error){fail(error&&error.message==='REPORT_SCHEMA_MISMATCH'?error.message:'REPORT_SCHEMA_UNAVAILABLE');}try{return validate(message)===true;}catch{return false;}}
// A button check exactly as report 3 holds it: the missing keys copied and sorted (the writer sorts, B2), and B1
// (missingCount + uncheckedCount <= buttonCount, no more keys than missingCount), which the schema can't express.
function buttonCheckPart(value){
 const c=exact(value,['boardKey','buttonCount','missingCount','uncheckedCount','missing']);
 const missing=list(c.missing,100);
 if(!missing.every(k=>typeof k==='string'))fail('REPORT_INVALID');
 missing.sort((a,b)=>a<b?-1:a>b?1:0);
 if(![c.buttonCount,c.missingCount,c.uncheckedCount].every(Number.isSafeInteger)||c.missingCount+c.uncheckedCount>c.buttonCount||missing.length>c.missingCount)fail('REPORT_INVALID');
 return {boardKey:c.boardKey,buttonCount:c.buttonCount,missingCount:c.missingCount,uncheckedCount:c.uncheckedCount,missing};
}
function buildReport3(input,key){
 const paired=pairedKey(key);
 if(!KINDS_3.includes(input.kind))fail('REPORT_INVALID');
 const message={contractVersion:REPORT_CONTRACT_3,messageId:input.messageId,installationId:input.installationId,reportEpoch:input.reportEpoch,reportSequence:input.reportSequence,
  observedAt:input.observedAt,engineVersion:input.engineVersion,feedId:input.feedId,epoch:input.epoch,kind:input.kind,buttonCheck:buttonCheckPart(input.buttonCheck)};
 let mac;try{mac=macOf(message,paired.secret);}catch{fail('REPORT_INVALID');}
 message.auth={alg:'HMAC-SHA256',keyId:paired.keyId,mac};
 if(!validateReport3(message))fail('REPORT_INVALID');
 const bytes=Buffer.from(JSON.stringify(message,null,2)+'\n','utf8');
 if(bytes.length>MAX_REPORT_3_BYTES)fail('REPORT_TOO_LARGE');
 return Object.freeze({message:deepFreeze(message),bytes,fileName:reportFileName(message.reportEpoch,message.reportSequence)});
}

function macOf(unsigned,secret){return crypto.createHmac('sha256',secret).update(canonicalExchangeJSON(unsigned),'utf8').digest('hex');}

// Builds, signs, checks and serializes one message. Returns {message, bytes, fileName}.
function buildReport(input,key){
 if(!input||typeof input!=='object')fail('REPORT_INVALID');
 if(!isInstallationId(input.installationId))fail('REPORT_INSTALLATION_INVALID');
 if(KINDS_2.includes(input.kind)){if(!isCounter(input.reportEpoch,input.reportSequence))fail('REPORT_COUNTER_INVALID');return buildReport2(input,key);}
 if(KINDS_3.includes(input.kind)){if(!isCounter(input.reportEpoch,input.reportSequence))fail('REPORT_COUNTER_INVALID');return buildReport3(input,key);}
 const paired=pairedKey(key);
 if(!KINDS.includes(input.kind))fail('REPORT_INVALID');
 if(!isCounter(input.reportEpoch,input.reportSequence))fail('REPORT_COUNTER_INVALID');
 const message={contractVersion:REPORT_CONTRACT,messageId:input.messageId,installationId:input.installationId,reportEpoch:input.reportEpoch,reportSequence:input.reportSequence,
  observedAt:input.observedAt,engineVersion:input.engineVersion,feedId:input.feedId,epoch:input.epoch,kind:input.kind};
 if(input.kind!=='heartbeat')message.subject=descriptorOf(input.subject);
 if(input.kind==='preparation_failed'){const failure=input.failure;if(!failure||typeof failure!=='object')fail('REPORT_INVALID');message.failure={code:failure.code,detail:failure.detail,willRetry:failure.willRetry};}
 if(input.kind==='update_available')message.available=descriptorOf(input.available);
 if(input.kind==='heartbeat'){const engine=input.engine;if(!engine||typeof engine!=='object')fail('REPORT_INVALID');message.engine={catalogSequence:engine.catalogSequence,rebindRequired:engine.rebindRequired,waitingCount:engine.waitingCount};}
 let mac;try{mac=macOf(message,paired.secret);}catch{fail('REPORT_INVALID');}
 message.auth={alg:'HMAC-SHA256',keyId:paired.keyId,mac};
 if(!validateReport(message))fail('REPORT_INVALID');
 const bytes=Buffer.from(JSON.stringify(message,null,2)+'\n','utf8');
 if(bytes.length>MAX_REPORT_BYTES)fail('REPORT_TOO_LARGE');
 return Object.freeze({message:deepFreeze(message),bytes,fileName:reportFileName(message.reportEpoch,message.reportSequence)});
}
function deepFreeze(value){if(value&&typeof value==='object'){for(const item of Object.values(value))deepFreeze(item);Object.freeze(value);}return value;}

module.exports={REPORT_CONTRACT,REPORT_CONTRACT_2,MAX_REPORT_2_BYTES,KINDS_2,REPORT_CONTRACT_3,MAX_REPORT_3_BYTES,KINDS_3,buttonCheckPart,validateReport3,JOBS_2,deliveryFailure,validateReport2,MAX_REPORT_BYTES,WAIT_TIMEOUT_MS,decodePairingCode,isInstallationId,reportFileName,parseReportFileName,recoverReportEpoch,nextReportCounter,observedAtFrom,reportFailure,createWaitClock,validateReport,buildReport};
