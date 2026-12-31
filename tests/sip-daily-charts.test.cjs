const test=require('node:test'),assert=require('node:assert/strict');
const ts=require('typescript'),fs=require('node:fs'),path=require('node:path');
const dir=path.resolve(__dirname,'../app/controler/groq-agents');
function load(name){
 const source=fs.readFileSync(path.join(dir,name+'.ts'),'utf8');
 const exports={};
 const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
 new Function('exports','require',outputText)(exports,load);
 return exports;
}
const {readyStats}=load('ready-stats');
test('PKT midnight, empty days, and mutually exclusive daily outcomes',()=>{
 const now=Date.parse('2026-12-30T19:30:00Z');
 const t='2026-12-30T19:00:00Z';
 const {daily}=readyStats([
 {endedAt:'2026-12-30T18:59:59Z',reason:'transferred'},
 {endedAt:t,reason:'transfer_unconfirmed'},
 {endedAt:t,reason:'hangup_unconfirmed',cause:'voicemail_detected'},
 {endedAt:t,reason:'native_hangup',cause:'no_opening_reply'},
 {endedAt:t,reason:'hangup_unconfirmed',cause:'tv'},
 {endedAt:t,reason:'native_hangup',cause:'repeated_unclear_audio'},
 {endedAt:'2026-12-20T19:00:00Z',reason:'transferred'}
 ],now);
 assert.equal(daily.length,7);
 assert.deepEqual(daily[6],{date:'2026-12-31',transfers:0,silent:1,voicemail:1});
 assert.equal(daily[5].transfers,1);
 assert.equal(daily.reduce((n,d)=>n+d.transfers,0),1);
 assert.equal(readyStats([],now).daily.length,7);
});
