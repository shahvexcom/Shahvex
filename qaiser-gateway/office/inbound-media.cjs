'use strict';
const { Transform } = require('node:stream');

// Admission belongs to the bridge. Forward the complete identifier immediately
// so it can look up the admitted session even on a receive-silent trunk.
function inboundMedia({timeoutMs=3500,report=()=>{}}={}) {
  let pending=Buffer.alloc(0), identified=false, pcm=0, ready=false;
  const start=Date.now();
  const timer=setTimeout(()=>{
    if(!identified) return gate.destroy(Error('missing_identifier'));
    report('no_inbound_pcm',Date.now()-start,pcm);
  },timeoutMs);
  const gate=new Transform({
    transform(chunk,enc,done){
      if(ready) return done(null,chunk);
      pending=Buffer.concat([pending,chunk]);
      while(pending.length>=3){
        const type=pending[0], size=pending.readUInt16BE(1);
        if(!identified ? type!==1||size!==16 : type!==0x10||size%2||size>3200)
          return done(Error('invalid_or_closed_media'));
        if(pending.length<3+size) break;
        const frame=pending.subarray(0,3+size);
        pending=pending.subarray(frame.length);
        if(!identified) identified=true;
        else pcm+=size;
        this.push(frame);
        if(pcm>=960){
          clearTimeout(timer);
          ready=true;
          report('pcm_ready',Date.now()-start,pcm);
          this.push(pending);
          pending=Buffer.alloc(0);
          break;
        }
      }
      done();
    },
    destroy(error,done){clearTimeout(timer);done(error);}
  });
  return gate;
}
module.exports={inboundMedia};
