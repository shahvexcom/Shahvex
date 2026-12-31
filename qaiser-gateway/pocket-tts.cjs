'use strict';

const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const loopback = '127.0.0.1';
const pcmHeaders = {
  'content-type': 'application/octet-stream', 'x-audio-format': 'pcm_s16le',
  'x-sample-rate': '24000', 'x-channels': '1', 'cache-control': 'no-store',
};
const unavailable = () => Object.assign(Error('Pocket TTS unavailable'), { status: 503 });

function wavHeader(header) {
  return header.toString('ascii', 0, 4) === 'RIFF' &&
    header.toString('ascii', 8, 16) === 'WAVEfmt ' && header.readUInt32LE(16) === 16 &&
    header.readUInt16LE(20) === 1 && header.readUInt16LE(22) === 1 &&
    header.readUInt32LE(24) === 24000 && header.readUInt16LE(34) === 16 &&
    header.toString('ascii', 36, 40) === 'data';
}

async function* pcm(body) {
  let prefix = Buffer.alloc(0), validated = false, bytes = 0;
  for await (const chunk of body) {
    let data = Buffer.from(chunk);
    if (!validated) {
      data = Buffer.concat([prefix, data]);
      if (data.length < 44) { prefix = data; continue; }
      if (!wavHeader(data)) throw Error('Unexpected Pocket TTS audio format');
      validated = true;
      data = data.subarray(44);
    }
    if (data.length) { bytes += data.length; yield data; }
  }
  if (!bytes || bytes % 2) throw Error('Incomplete Pocket TTS audio');
}

function createPool({ directory, profile, cores = [0, 2, 4, 6], queueLimit = 48 }) {
  const workers = cores.map(core => ({ core, child: null, port: 0, busy: false, timer: null }));
  if (!cores.length || cores.length > 20 || new Set(cores).size !== cores.length ||
      cores.some(core => !Number.isInteger(core) || core < 0))
    throw Error('Invalid Pocket TTS CPU affinity');
  const queue = [];
  const activeCalls = new Set();
  let priorityStreak = 0;
  let stopping = false;
  function dispatch() {
    for (const worker of workers) {
      if (!worker.port || worker.busy || !queue.length) continue;
      const available = job => !job.call || !activeCalls.has(job.call);
      const oldest = queue.findIndex(available);
      if (oldest === -1) break;
      const first = priorityStreak < 4 ? queue.findIndex(job => job.first && available(job)) : -1;
      const [job] = queue.splice(first === -1 ? oldest : first, 1);
      priorityStreak = first === -1 ? 0 : priorityStreak + 1;
      job.signal.removeEventListener('abort', job.abort);
      if (job.signal.aborted) { job.reject(job.signal.reason); continue; }
      worker.busy = true;
      if (job.call) activeCalls.add(job.call);
      const queuedMs = Math.round(performance.now()-job.queued);
      job.resolve({ port: worker.port, queuedMs, release() {
        worker.busy = false;
        if (job.call) activeCalls.delete(job.call);
        dispatch();
      } });
    }
  }
  function startWorker(worker) {
    const child = spawn('nice', ['-n', '5', 'taskset', '-c', String(worker.core),
      path.join(directory, 'pocket-tts'), 'serve', '--host', loopback, '--port', '0',
      '--config', path.join(profile?.root || directory, 'config.yaml'),
      '--default-voice', profile ? path.join(profile.root, 'unified.safetensors') : path.join(directory, 'lauren.safetensors')], {
      env: { PATH: process.env.PATH, LANG: process.env.LANG || 'C.UTF-8',
        CUDA_VISIBLE_DEVICES: '', HF_HUB_OFFLINE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    worker.child = child;
    child.stdout.resume();
    let pending = '';
    let warming = false;
    const startup = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.stderr.setEncoding('utf8').on('data', chunk => {
      if (warming || worker.port) return;
      pending = (pending + chunk).slice(-4096);
      const port = Number(/Server running on http:\/\/127\.0\.0\.1:(\d+)/.exec(pending)?.[1]);
      if (!port) return;
      warming = true;
      void (async () => {
        try {
          const result = await fetch(`http://${loopback}:${port}/tts`, {
            method: 'POST', body: new URLSearchParams({ text: 'Hello.' }), signal: AbortSignal.timeout(6000),
          });
          if (!result.ok || !result.body) throw unavailable();
          for await (const chunk of pcm(result.body)) { /* Prime the model and voice. */ }
          if (stopping || child.exitCode !== null || child.signalCode !== null) return;
          clearTimeout(startup);
          worker.port = port;
          dispatch();
        } catch { child.kill(); }
      })();
    });
    child.on('error', () => {}); // close handles failed spawns and normal or abnormal exits.
    child.once('close', () => {
      clearTimeout(startup);
      worker.port = 0;
      worker.child = null;
      if (!stopping) worker.timer = setTimeout(() => startWorker(worker), 1500);
    });
  }
  for (const worker of workers) startWorker(worker);
  return {
    status() {
      return { status: workers.every(w => w.port) ? 'ready' : 'loading',
        cached_voice_ids: workers.some(w => w.port) ? ['lauren'] : [],
        readyWorkers: workers.filter(w => w.port).length,
        busyWorkers: workers.filter(w => w.busy).length, queued: queue.length,
        device: 'cpu', pids: workers.flatMap(w => w.child?.pid ? [w.child.pid] : []) };
    },
    acquire(signal, call, first) {
      if (stopping || !workers.some(w => w.port) || queue.length >= queueLimit) return Promise.reject(unavailable());
      signal.throwIfAborted();
      return new Promise((resolve,reject) => {
        const job = { resolve, reject, signal, call, first, queued: performance.now(), abort() {
          const index = queue.indexOf(job);
          if (index !== -1) queue.splice(index,1);
          reject(signal.reason);
        } };
        queue.push(job);
        signal.addEventListener('abort',job.abort,{once:true});
        dispatch();
      });
    },
    close() {
      stopping = true;
      for (const job of queue.splice(0)) {
        job.signal.removeEventListener('abort', job.abort);
        job.reject(unavailable());
      }
      for (const worker of workers) { clearTimeout(worker.timer); worker.child?.kill(); }
    },
  };
}

async function readRequest(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) throw Object.assign(Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks)); } catch { /* validation below */ }
  if (input?.voice_id !== 'lauren' || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500)
    throw Object.assign(Error('Invalid Lauren request'), { status: 400 });
  return input;
}

function sendWave(res, header, data) {
  const wav = Buffer.from('524946460000000057415645666d74201000000001000100c05d000080bb0000020010006461746100000000','hex');
  wav.writeUInt32LE(data.length + 36,4);
  wav.writeUInt32LE(data.length,40);
  res.writeHead(200, { ...header, 'content-type': 'audio/wav', 'cache-control': 'no-store' });
  res.end(Buffer.concat([wav,data]));
}

function createPocketServer(options) {
  const profile = require('./lauren-v2.cjs').loadLaurenV2(options.directory);
  const pool = createPool({...options, profile});
  const server = http.createServer(async (req, res) => {
    const respond = (code, value) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (req.method === 'GET' && req.url === '/voices') {
      const ready = pool.status().status === 'ready';
      return respond(ready ? 200 : 503, ready ? { default_voice: 'lauren',
        voices: [{ id: 'lauren', name: profile ? 'Lauren Voice V2' : 'Lauren', gender: 'female', language: 'English', selectable: true }] } : {});
    }
    if (req.method === 'GET' && req.url === '/health') {
      const status = pool.status();
      return respond(status.status === 'ready' ? 200 : 503, status);
    }
    if (req.method !== 'POST' || !['/stream', '/synthesize'].includes(req.url)) return respond(404, {});
    const cancelled = new AbortController();
    res.once('close', () => { if (!res.writableFinished) cancelled.abort(); });
    const signal = AbortSignal.any([cancelled.signal, AbortSignal.timeout(45000)]);
    let lease;
    try {
      const input = await readRequest(req);
      const clip = profile?.lookup(input.text);
      if (clip) {
        const header = {'x-tts-queue-ms':'0','x-voice-delivery':clip.delivery};
        if (req.url === '/stream') {
          res.writeHead(200, {...pcmHeaders,...header});
          return res.end(clip.pcm);
        }
        return sendWave(res, header, clip.pcm);
      }
      const admission = AbortSignal.any([signal, AbortSignal.timeout(22000)]);
      const call = req.headers['x-shahvex-tts-call'];
      lease = await pool.acquire(admission,
        typeof call === 'string' && /^[a-f0-9-]{36}$/.test(call) ? call : undefined,
        req.headers['x-shahvex-tts-first'] === '1');
      // Native 18M uses one fixed Lauren conditioning. Delivery hints stay
      // accepted at the API boundary and have no named-emotion acoustic effect.
      const upstream = await fetch(`http://${loopback}:${lease.port}/tts`, {
        method: 'POST', signal, redirect: 'error', body: new URLSearchParams({ text: input.text }),
      });
      if (!upstream.ok || !upstream.body) { await upstream.body?.cancel(); throw unavailable(); }
      const header = { 'x-tts-queue-ms': String(lease.queuedMs), 'x-voice-delivery': 'neutral' };
      if (req.url === '/stream') {
        const chunks = pcm(upstream.body);
        const first = await chunks.next(); // validate the WAV before committing HTTP headers
        res.writeHead(200, { ...pcmHeaders, ...header });
        await pipeline(Readable.from((async function* () { try {
          yield first.value;
          yield* chunks;
        } finally { await chunks.return(); } })()), res, { signal });
      } else {
        const chunks = [];
        for await (const chunk of pcm(upstream.body)) chunks.push(chunk);
        const data = Buffer.concat(chunks);
        sendWave(res, header, data);
      }
    } catch (error) {
      if (!res.headersSent && !res.destroyed) respond(error.status || 503, { error: 'Lauren synthesis unavailable' });
      else if (!res.writableFinished) res.destroy();
    } finally { lease?.release(); }
  });
  server.on('close', () => pool.close());
  return server;
}

if (require.main === module) {
  const directory = path.resolve(process.argv[2] || '.data/pocket-tts-lauren');
  const port = Number(process.argv[3] ?? 8782);
  const cores = process.env.SHAHVEX_POCKET_CORES?.split(',').map(Number);
  const server = createPocketServer({ directory, ...(cores && { cores }) });
  server.listen(port, loopback, () => console.info('Qaiser Pocket TTS listening', server.address().port));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
    server.close();
    server.closeAllConnections();
  });
}

module.exports = { createPocketServer };
