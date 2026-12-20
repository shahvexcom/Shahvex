"""Isolated, cache-aware Nemotron RNNT service for 8 kHz PCM telephone turns."""
import asyncio
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import dataclass
import math
import os
import time

from fastapi import FastAPI, HTTPException, Request
from nemo.collections.asr.models import ASRModel
from omegaconf import ListConfig, OmegaConf
from starlette.requests import ClientDisconnect
import numpy as np
import torch
from torch.nn import functional as F


@dataclass
class Chunk:
    turn: "Turn"
    first: bool
    features: torch.Tensor
    result: asyncio.Future


class Turn:
    def __init__(self, engine):
        self.engine = engine
        self.samples = np.zeros(engine.fft // 2, dtype=np.float32)
        self.previous_sample = 0.0
        self.features = torch.empty(engine.banks.shape[0], 0)
        self.history = self.features
        self.cache = None
        self.hypothesis = None
        self.steps = 0
        self.max_queue_ms = 0

    def append(self, pcm):
        # Match the bridge's legacy linear 8 -> 16 kHz conversion.
        raw = np.frombuffer(pcm, dtype='<i2').astype(np.float32)
        doubled = np.empty(raw.size * 2, dtype=np.float32)
        doubled[::2] = raw
        doubled[1:-1:2] = np.floor((raw[:-1] + raw[1:]) / 2 + 0.5)
        doubled[-1] = raw[-1]
        self.append_samples(doubled / 32768)

    def append_samples(self, samples):
        output = samples - self.engine.preemph * np.concatenate(
            (np.array([self.previous_sample], dtype=np.float32), samples[:-1])
        )
        self.previous_sample = samples[-1]
        self.samples = np.concatenate((self.samples, output))

    async def consume(self, final=False):
        engine = self.engine
        # Retain only the FFT boundary and the subsampler’s finite input history.
        while True:
            first = not self.steps
            size = engine.chunk[first]
            advance = engine.shift[first]
            overlap = engine.overlap[first]
            missing = size - self.features.shape[-1]
            needed = engine.fft + (missing - 1) * engine.hop
            if len(self.samples) < needed:
                if not final or len(self.samples) <= engine.fft // 2:
                    break
                self.samples = np.pad(self.samples, (0, needed - len(self.samples)))
                final = False
            frames = torch.from_numpy(self.samples).unfold(0, engine.fft, engine.hop)[:missing]
            spectrum = torch.fft.rfft(frames * engine.window).abs().pow(engine.power)
            bands = engine.banks @ spectrum.T
            bands = ((bands + engine.guard) if engine.add_guard else bands.clamp_min(engine.guard)).log()
            self.samples = self.samples[missing * engine.hop:]
            features = torch.cat((self.features, bands), dim=-1)
            history = self.history
            left = history[:, -overlap:] if overlap else history[:, :0]
            left = F.pad(left, (overlap - left.shape[-1], 0))
            self.history = torch.cat((history, features[:, :advance]), dim=-1)[:, -engine.overlap[False]:] if engine.overlap[False] else features[:, :0]
            self.features = features[:, advance:]
            future = asyncio.get_running_loop().create_future()
            await engine.queue.put((time.monotonic(), Chunk(self, first, torch.cat((left, features), -1), future)))
            await future
            self.steps += 1

    def result(self):
        if self.hypothesis is None:
            return dict(text='', confidence=None, chunks=self.steps)
        scores = [float(score) for score in (self.hypothesis.word_confidence or [])]
        return dict(text=self.hypothesis.text,
                    confidence=sum(scores) / len(scores) if scores and all(map(math.isfinite, scores)) else None,
                    chunks=self.steps, queue_ms=round(self.max_queue_ms, 1))


class Engine:
    def __init__(self):
        self.ms = int(os.environ.get('SHAHVEX_NEMOTRON_CHUNK_MS', '160'))
        if self.ms not in (80, 160):
            raise ValueError('Expected an 80 or 160 ms chunk')
        torch.set_num_threads(2)
        self.model = ASRModel.restore_from(os.environ['SHAHVEX_NEMOTRON_CHECKPOINT'], map_location='cpu').eval()
        filt = self.model.preprocessor.featurizer
        if filt.exact_pad or filt.normalize not in (None, 'NA') or filt.frame_splicing != 1 or not filt.log:
            raise ValueError('Unsupported streaming frontend configuration')
        self.fft, self.hop = filt.n_fft, filt.hop_length
        self.window = F.pad(filt.window.detach().cpu(), ((self.fft - filt.win_length) // 2,) * 2)
        self.banks = filt.fb.detach().cpu().squeeze(0)
        self.preemph, self.power = filt.preemph, filt.mag_power
        self.guard = filt.log_zero_guard_value_fn(self.banks)
        self.add_guard = filt.log_zero_guard_type == 'add'
        self.model.to('cuda')
        self.model.encoder.set_default_att_context_size([70, self.ms // 80 - 1])
        cfg = self.model.encoder.streaming_cfg

        def first_and_next(value):
            return {True: value[0], False: value[1]} if isinstance(value, (tuple, list, ListConfig)) else {True: value, False: value}

        self.chunk = first_and_next(cfg.chunk_size)
        self.shift = first_and_next(cfg.shift_size)
        self.overlap = first_and_next(cfg.pre_encode_cache_size)
        self.drop = cfg.drop_extra_pre_encoded
        decoding = deepcopy(self.model.cfg.decoding)
        OmegaConf.update(decoding, 'confidence_cfg.preserve_word_confidence', True, force_add=True)
        OmegaConf.update(decoding, 'greedy.use_cuda_graph_decoder', False, force_add=True)
        self.model.change_decoding_strategy(decoding)
        self.queue = asyncio.Queue(64)
        self.active = 0

    @torch.inference_mode()
    def infer(self, jobs):
        model = self.model
        features = torch.stack([job.features for job in jobs]).to(model.device)
        lengths = torch.full((len(jobs),), features.shape[-1], device=model.device, dtype=torch.long)
        caches = [job.turn.cache if job.turn.cache is not None else
                  model.encoder.get_initial_cache_state(batch_size=1) for job in jobs]
        cache = [torch.cat(items, dim=axis) for items, axis in zip(zip(*caches), (1, 1, 0))]
        _, hypotheses, channel, conv, valid, _ = model.conformer_stream_step(
            features, lengths, *cache, keep_all_outputs=False,
            previous_hypotheses=[job.turn.hypothesis for job in jobs],
            drop_extra_pre_encoded=0 if jobs[0].first else self.drop,
        )
        for i, (job, hyp) in enumerate(zip(jobs, hypotheses)):
            job.turn.cache = (channel[:, i:i+1].contiguous(), conv[:, i:i+1].contiguous(), valid[i:i+1].clone())
            job.turn.hypothesis = hyp
        torch.cuda.synchronize()

    async def schedule(self):
        pending = []
        while True:
            if not pending:
                pending.append(await self.queue.get())
                await asyncio.sleep(0.002)
            while not self.queue.empty():
                pending.append(self.queue.get_nowait())
            pending = [(at, job) for at, job in pending if not job.result.cancelled()]
            if not pending:
                continue
            first = pending[0][1].first
            group = [(at, job) for at, job in pending if job.first == first][:16]
            selected = {id(job) for _, job in group}
            pending = [(at, job) for at, job in pending if id(job) not in selected]
            jobs = [job for _, job in group]
            now = time.monotonic()
            for at, job in group:
                job.turn.max_queue_ms = max(job.turn.max_queue_ms, (now - at) * 1000)
            try:
                await asyncio.to_thread(self.infer, jobs)
            except Exception as exc:
                for job in jobs:
                    if not job.result.done():
                        job.result.set_exception(exc)
            else:
                for job in jobs:
                    if not job.result.done():
                        job.result.set_result(None)


@asynccontextmanager
async def lifespan(app):
    engine = await asyncio.to_thread(Engine)
    worker = asyncio.create_task(engine.schedule())
    try:
        warm = Turn(engine)
        warm.append(bytes(16000))
        await warm.consume(final=True)
        app.state.engine = engine
        yield
    finally:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)


app = FastAPI(lifespan=lifespan)


@app.get('/health')
async def health():
    engine = app.state.engine
    return dict(status='ready', chunk_ms=engine.ms, active=engine.active, queued=engine.queue.qsize(),
                gpu=torch.cuda.get_device_name())


@app.post('/stream-pcm')
async def stream_pcm(request: Request):
    engine = app.state.engine
    if engine.active >= 64:
        raise HTTPException(503, 'Streaming capacity reached')
    engine.active += 1
    turn = Turn(engine)
    pending = b''
    size = 0
    try:
        async with asyncio.timeout(25):
            async for pcm in request.stream():
                size += len(pcm)
                if size > 320000:
                    raise HTTPException(413, 'PCM turn exceeds 20 seconds')
                pending += pcm
                # Preserve the same 20 ms PCM boundaries regardless of HTTP coalescing.
                complete = len(pending) // 320 * 320
                for offset in range(0, complete, 320):
                    turn.append(pending[offset:offset+320])
                pending = pending[complete:]
                await turn.consume()
            if len(pending) % 2:
                raise HTTPException(400, 'Incomplete PCM sample')
            if pending:
                turn.append(pending)
            await turn.consume(final=True)
            return turn.result()
    except ClientDisconnect:
        raise HTTPException(499, 'Streaming client disconnected') from None
    except TimeoutError:
        raise HTTPException(504, 'Streaming deadline exceeded') from None
    finally:
        engine.active -= 1
