"""Single GPU owner with bounded dynamic batches for Qaiser utterance recognition."""
import asyncio
from contextlib import asynccontextmanager, suppress
from copy import deepcopy
from dataclasses import dataclass
import io
import logging
import math
import os
import time
import traceback
import wave

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
import numpy as np
from omegaconf import OmegaConf
import torch
from nemo.collections.asr.models import ASRModel

MODEL = "nvidia/parakeet-tdt-0.6b-v3"
BATCH = int(os.environ.get("SHAHVEX_STT_BATCH", "20"))
WINDOW = 0.004
LIMIT = 64


@dataclass
class Job:
    audio: np.ndarray
    reply: asyncio.Future
    queued: float
    confirmation: bool = False


def decode(data):
    with wave.open(io.BytesIO(data), "rb") as clip:
        if (clip.getframerate(), clip.getnchannels(), clip.getsampwidth()) != (16000, 1, 2):
            raise ValueError("Expected 16 kHz mono PCM16")
        frames = clip.getnframes()
        if not 0 < frames <= 21 * 16000:
            raise ValueError("Invalid duration")
        audio = clip.readframes(frames)
        if len(audio) != frames * 2:
            raise ValueError("Truncated WAV")
    return np.frombuffer(audio, dtype="<i2").astype(np.float32) / 32768


def decode_batch(decoder, encoded, lengths, count):
    decode = decoder.rnnt_decoder_predictions_tensor
    try:
        return decode(encoded, lengths, return_hypotheses=True), False
    except RuntimeError as exc:
        # NeMo may be unable to map subword tokens onto word boundaries.
        # Keep mixed batches on the isolation path so other scores are unchanged.
        if count != 1 or "word-level confidence aggregation" not in str(exc):
            raise
    # The queue has a single inference consumer. Restore both options even if
    # the second decode fails. Never log the exception (it includes speech).
    word, token = decoder.preserve_word_confidence, decoder.preserve_token_confidence
    try:
        decoder.preserve_word_confidence = False
        decoder.preserve_token_confidence = True
        items = decode(encoded, lengths, return_hypotheses=True)
        logging.getLogger("uvicorn.error").info("Parakeet recovered word alignment with token scores")
        return items, True
    finally:
        decoder.preserve_word_confidence = word
        decoder.preserve_token_confidence = token


def infer(model, jobs):
    start = time.monotonic()
    with torch.inference_mode():
        lengths = np.asarray([len(job.audio) for job in jobs], dtype=np.int64)
        samples = np.zeros((len(jobs), int(lengths.max())), dtype=np.float32)
        for index, job in enumerate(jobs):
            samples[index, :lengths[index]] = job.audio
        encoded, encoded_lengths = model(
            input_signal=torch.from_numpy(samples).to(model.device),
            input_signal_length=torch.from_numpy(lengths).to(model.device),
        )
        items, token_only = decode_batch(model.decoding, encoded, encoded_lengths, len(jobs))
    torch.cuda.synchronize()
    elapsed = time.monotonic() - start
    if len(items) != len(jobs):
        raise RuntimeError("Parakeet returned an incomplete batch")
    results = []
    for job, item in zip(jobs, items):
        field = "token_confidence" if token_only else "word_confidence"
        scores = [float(s) for s in (getattr(item, field, None) or [])]
        if token_only and item.text:
            if not scores or not all(map(math.isfinite, scores)):
                raise RuntimeError("Missing token confidence")
            # A low-confidence token must not become trusted by averaging.
            scores = [min(scores)]
        results.append(dict(text=item.text, confidence=sum(scores) / len(scores)
                            if scores and all(map(math.isfinite, scores)) else None,
                            stt_seconds=round(elapsed, 4),
                            queue_ms=round(1000 * (start - job.queued)), batch_size=len(jobs)))
    return results


async def schedule(model, queue):
    pending = []
    while True:
        if not pending:
            pending.append(await queue.get())
        jobs = []
        # Collect briefly only when arriving on an idle queue. Under load,
        # dispatch existing work immediately rather than adding another timer.
        deadline = asyncio.get_running_loop().time() + (WINDOW if queue.empty() else 0)
        while len(pending) < LIMIT:
            try:
                pending.append(queue.get_nowait())
            except asyncio.QueueEmpty:
                try:
                    async with asyncio.timeout_at(deadline):
                        pending.append(await queue.get())
                    if len(pending) >= BATCH:
                        break
                except TimeoutError:
                    break
        pending = [job for job in pending if not job.reply.done()]
        # Prioritize confirmation turns with the shorter bridge deadline. Keep
        # at least half the batch available to older normal requests.
        confirmations = [job for job in pending if job.confirmation][:max(1, BATCH // 2)]
        selected = {id(job) for job in confirmations}
        jobs = confirmations + [job for job in pending if id(job) not in selected][:BATCH-len(confirmations)]
        selected = {id(job) for job in jobs}
        pending = [job for job in pending if id(job) not in selected]
        if not jobs:
            continue
        await run_batch(model, jobs)


async def run_batch(model, jobs):
    try:
        results = await asyncio.to_thread(infer, model, jobs)
    except Exception as exc:
        # Avoid logging customer audio, transcript or exception text.
        frame = traceback.extract_tb(exc.__traceback__)[-1]
        logging.warning("Parakeet batch failed: %s size=%d site=%s:%d",
                        type(exc).__name__, len(jobs), frame.name, frame.lineno)
    else:
        for job, result in zip(jobs, results):
            if not job.reply.done():
                job.reply.set_result(result)
        return

    # Isolate a bad input without retrying an entire mixed batch. One short
    # recovery window for the batch keeps later callers from being starved.
    deadline = time.monotonic() + 0.65
    for job in jobs:
        if job.reply.done():
            continue
        if time.monotonic() < deadline and time.monotonic() - job.queued < 2.4:
            try:
                pad = min(3200, max(0, (21 * 16000 - len(job.audio)) // 2))
                retry = Job(np.pad(job.audio, pad), job.reply, job.queued, job.confirmation)
                result, = await asyncio.to_thread(infer, model, [retry])
            except Exception as exc:
                frame = traceback.extract_tb(exc.__traceback__)[-1]
                logging.warning("Parakeet isolated retry failed: %s site=%s:%d",
                                type(exc).__name__, frame.name, frame.lineno)
            else:
                if not job.reply.done():
                    job.reply.set_result(result)
                    logging.getLogger("uvicorn.error").info("Parakeet isolated retry recovered")
                continue
        if not job.reply.done():
            job.reply.set_exception(RuntimeError("Parakeet batch failed"))


@asynccontextmanager
async def lifespan(app):
    if not 1 <= BATCH <= 40:
        raise ValueError("Invalid STT batch size")
    torch.set_num_threads(2)
    model = ASRModel.restore_from(os.environ["SHAHVEX_PARAKEET_CHECKPOINT"], map_location="cpu").to("cuda").eval()
    decoding = deepcopy(model.cfg.decoding)
    if os.environ.get("SHAHVEX_OFFICE_STT_EAGER") == "1":
        OmegaConf.update(decoding, "greedy.use_cuda_graph_decoder", False, force_add=True)
    OmegaConf.update(decoding, "confidence_cfg.preserve_word_confidence", True, force_add=True)
    model.change_decoding_strategy(decoding)
    # Warm the inference path before readiness, without a customer recording.
    loop = asyncio.get_running_loop()
    warm = Job(np.zeros(16000, dtype=np.float32), loop.create_future(), time.monotonic())
    await asyncio.to_thread(infer, model, [warm])
    app.state.queue = asyncio.Queue(LIMIT)
    task = asyncio.create_task(schedule(model, app.state.queue))
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(lifespan=lifespan)


@app.get("/health")
async def health():
    return dict(status="ready", model=MODEL, gpu=torch.cuda.get_device_name(0),
                queued=app.state.queue.qsize(), max_batch=BATCH)


@app.post("/transcribe")
async def transcribe(request: Request, audio: UploadFile = File(...)):
    try:
        samples = decode(await audio.read(21 * 32000 + 4096))
    except (EOFError, ValueError, wave.Error):
        raise HTTPException(400, "Invalid speech WAV") from None
    finally:
        await audio.close()
    reply = asyncio.get_running_loop().create_future()
    try:
        app.state.queue.put_nowait(Job(samples, reply, time.monotonic(), request.headers.get("x-shahvex-stt-confirmation") == "1"))
    except asyncio.QueueFull:
        raise HTTPException(503, "Speech queue full") from None
    try:
        while not reply.done():
            if await request.is_disconnected():
                raise HTTPException(499, "Client disconnected")
            await asyncio.wait((reply,), timeout=0.025)
        return reply.result()
    except RuntimeError:
        raise HTTPException(503, "Speech recognition unavailable") from None
    finally:
        if not reply.done():
            reply.cancel()
