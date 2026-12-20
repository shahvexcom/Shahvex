'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

const [runtime,callId]=process.argv.slice(2);
if(!runtime||!/^9040[a-f0-9]{4}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(callId||''))
  throw Error('Supply the Office runtime and exact completed pilot call ID.');
const record=JSON.parse(fs.readFileSync(path.join(runtime,'history',callId+'.json'),'utf8'));
if(record.callId!==callId||record.campaignId!=='FECPL'||!record.endedAt||record.recordingId!==callId)
  throw Error('The Office pilot recording is not finalized.');
const target=path.join(runtime,'exports',callId);
process.umask(0o077);
fs.mkdirSync(path.dirname(target),{recursive:true});
fs.mkdirSync(target);
const recording=path.join(target,'complete.wav');
fs.copyFileSync(path.join(runtime,'bridge','recordings',callId+'.wav'),recording,fs.constants.COPYFILE_EXCL);
fs.chmodSync(recording,0o600);
execFileSync('python3',[path.resolve(__dirname,'../export-recording.py'),recording],{stdio:'ignore'});
fs.writeFileSync(path.join(target,'transcript.json'),JSON.stringify(record,null,2),{mode:0o600});
console.log(target);
