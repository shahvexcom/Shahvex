#!/usr/bin/env python3
"""Export caller and AI channels from a private SIP diagnostic stereo WAV."""

import argparse
import os
from pathlib import Path
import wave

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("recording", type=Path)
args = parser.parse_args()
os.umask(0o077)

with wave.open(str(args.recording), "rb") as source:
    if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (2, 2, 8000):
        parser.error("expected stereo PCM16 at 8 kHz")
    for channel, label in enumerate(("caller", "ai")):
        output = args.recording.with_name(f"{args.recording.stem}.{label}.wav")
        source.rewind()
        with output.open("xb") as file, wave.open(file, "wb") as target:
            target.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
            while chunk := source.readframes(8000):
                samples = memoryview(chunk).cast("H")
                target.writeframesraw(samples[channel::2].tobytes())
        print(output)
