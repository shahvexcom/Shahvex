'use strict';
const fs = require('node:fs');
const path = require('node:path');

const normalize = text => text.toLowerCase().replace(/[’']/g, '').replace(/[.,!?]/g, ' ').trim().replace(/\s+/g, ' ');

// Only replay a recording when the requested words match. Other scripts use
// the same speaker conditioning without inserting campaign-specific phrases.
function loadLaurenV2(directory) {
  const root = path.join(directory, 'v2');
  if (!fs.existsSync(path.join(root, 'unified.safetensors'))) return null;
  function audio(name) {
    const wav = fs.readFileSync(path.join(root, name + '.wav'));
    if (wav.toString('ascii',36,40) !== 'data' || wav.readUInt32LE(24) !== 24000 ||
        wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16 ||
        wav.length !== wav.readUInt32LE(40)+44) throw Error('Invalid Lauren V2 audio');
    return wav.subarray(44);
  }
  const clips = new Map();
  const call = audio('BOTS1');
  const lines = [
    [0,'Hello'],
    [1.12,'Thank you so much for picking up my call, this is Lauren'],
    [3.66,'How are you doing today?'],
    [5.08,'Um, the reason for my call is actually a caring one.'],
    [8.1,"I'm reaching out to share some important information about state approved life insurance programs"],
    [13.04,'they help families covering funeral costs and medical bills.'],
    [16.48,'This takes just a few minutes and I will make it light and helpful.'],
    [19.66,'Does that sound alright?'],
    [21.18,'Wonderful.'],
    [22.04,'Just to make sure you qualify, are you between the ages of 45 and 85?'],
  ];
  for (let i=0;i<lines.length;i++) {
    for (let j=i;j<lines.length;j++) {
      const key = normalize(lines.slice(i,j+1).map(line=>line[1]).join(' '));
      const start = Math.round(lines[i][0]*24000)*2;
      const end = lines[j+1] ? Math.round(lines[j+1][0]*24000)*2 : call.length;
      clips.set(key,{pcm:call.subarray(start,end),delivery:i===8?'happy':'neutral'});
    }
  }
  for (const [delivery,text] of [
    ['happy',"Oh, that's wonderful! I'm so happy for you!"],
    ['fear','Oh no, are you safe? Is someone there with you?'],
    ['surprise',"Wait, really? Oh wow! I wasn't expecting that!"],
  ]) clips.set(normalize(text),{pcm:audio('v3'+delivery),delivery});
  return {root,lookup:text=>clips.get(normalize(text))};
}
module.exports = {loadLaurenV2};
