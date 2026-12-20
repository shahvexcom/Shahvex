'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const sharp = require('sharp');

test('portrait route requires super-admin and consent and re-encodes only valid raster images', async () => {
  const source = fs.readFileSync('app/api/admin/ready-agents/profile/route.ts', 'utf8');
  const code = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const module = {exports:{}};
  let admin, saved;
  const id = 'qaiser-sip-2026';
  const imports = {
    '@/lib/groq-console': {groqConsoleAdmin: async()=>admin},
    '@/lib/request-origin': {isSameRequestOrigin:request=>request.headers.get('origin')==='https://test.invalid'},
    '@/lib/sip-display-profiles': {sipDisplayIds:[id],saveSipDisplayProfile:async(...args)=>{saved=args;return {id,name:args[1]};}},
  };
  new Function('require','module','exports',code)(name=>imports[name]??require(name),module,module.exports);
  const send = async (file, licensed, origin='https://test.invalid') => {
    const data = new FormData();
    data.append('id',id); data.append('name','Lauren Mitchell'); data.append('portrait',file,'portrait.png');
    if (licensed) data.append('licensed','on');
    return module.exports.POST(new Request('https://test.invalid/api/admin/ready-agents/profile',{method:'POST',headers:{origin},body:data}));
  };
  const valid = new Blob([await sharp({create:{width:120,height:120,channels:3,background:'orange'}}).png().toBuffer()],{type:'image/png'});
  assert.equal((await send(valid,true)).status,403);
  admin = {superAdmin:true,id:'fixture-admin'};
  assert.equal((await send(valid,true,'https://unrelated.invalid')).status,403);
  assert.equal((await send(valid,false)).status,400);
  assert.equal((await send(new Blob(['<svg/>'],{type:'image/png'}),true)).status,400);
  assert.equal((await send(valid,true)).status,200);
  assert.deepEqual(saved.slice(0,2),[id,'Lauren Mitchell']);
  const info = await sharp(saved[2]).metadata();
  assert.deepEqual([info.format,info.width,info.height],['webp',400,400]);
  assert.equal(saved[3],'fixture-admin');
});
