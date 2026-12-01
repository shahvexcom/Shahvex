'use strict';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(process.cwd(), '.data', 'lauren-emotion-review');
const cached = new Map();
const normalize = text => text.toLowerCase().replace(/[’]/g, "'").replace(/[.!,?…]+$/, '').trim();
let manifest;

function approvedLaurenFiller(text) {
  try {
    manifest ??= new Map(Object.entries(JSON.parse(readFileSync(join(root, 'approved-fillers.json'), 'utf8')))
      .map(([words, id]) => [normalize(words), id]));
    const id = manifest.get(normalize(text));
    if (!/^filler-\d{2}$/.test(id || '')) return;
    if (!cached.has(id)) {
      const wav = readFileSync(join(root, 'audio', id + '.wav'));
      if (wav.length < 44 || wav.length > 240_044 || wav.toString('ascii', 0, 4) !== 'RIFF' ||
          wav.toString('ascii', 8, 12) !== 'WAVE' || wav.toString('ascii', 36, 40) !== 'data' ||
          wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 24000 ||
          wav.readUInt16LE(34) !== 16 || wav.readUInt32LE(40) !== wav.length - 44) return;
      cached.set(id, wav.subarray(44));
    }
    return new Response(new Uint8Array(cached.get(id)), {headers:{
      'x-audio-format':'pcm_s16le','x-sample-rate':'24000','x-channels':'1',
    }});
  } catch {
    // Approval recordings are optional on a worker. CosyVoice handles a cache miss.
  }
}

module.exports = { approvedLaurenFiller };
