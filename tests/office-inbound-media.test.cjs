const {test}=require('node:test'),assert=require('node:assert/strict');
const {once}=require('node:events');
const {inboundMedia}=require('../qaiser-gateway/office/inbound-media.cjs');
const uuid=Buffer.concat([Buffer.from([1,0,16]),Buffer.alloc(16,2)]);
const frame=Buffer.concat([Buffer.from([16,1,64]),Buffer.alloc(320,3)]);
test('fragmented identifier reaches bridge before audio and late PCM survives timeout',async()=>{
 const reports=[];
 const g=inboundMedia({timeoutMs:15,report:state=>reports.push(state)});
 g.write(uuid.subarray(0,12));
 assert.equal(g.read(),null);
 g.write(uuid.subarray(12));
 assert.deepEqual(g.read(),uuid);
 await new Promise(resolve=>setTimeout(resolve,35));
 assert.deepEqual(reports,['no_inbound_pcm']);
 assert.equal(g.read(),null);
 const b=Buffer.concat([frame,frame,frame,frame]);
 g.write(b.subarray(0,2));g.write(b.subarray(2,401));g.end(b.subarray(401));
 assert.deepEqual(g.read(),b);
 assert.deepEqual(reports,['no_inbound_pcm','pcm_ready']);
});
test('invalid or missing identifiers cannot reach the bridge',async()=>{
 for(const input of [frame,uuid.subarray(0,10)]){
  const g=inboundMedia({timeoutMs:20}),failed=once(g,'error');
  g.write(input);
  assert.match((await failed)[0].message,/invalid|missing/);
  assert.equal(g.readableLength,0);
 }
});
test('duplicate UUID is rejected',async()=>{
 const g=inboundMedia(),failed=once(g,'error');
 g.write(Buffer.concat([uuid,uuid]));
 assert.match((await failed)[0].message,/invalid/);
 assert.deepEqual(g.read(),uuid);
});
