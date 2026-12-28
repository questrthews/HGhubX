"""Loads the speech model on the graphics card and runs it once on silence, to show whether it works."""
import os, sys, time

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "scripts"))
from graphics_libraries import add_graphics_libraries

started = time.time()
try:
    if not add_graphics_libraries():
        raise RuntimeError("the NVIDIA libraries are not installed")
    import numpy as np
    from faster_whisper import WhisperModel
    model = WhisperModel(os.environ.get("HGHUB_WHISPER_MODEL") or "small", device="cuda", compute_type="float16",
                         download_root=os.path.join(root, "runtime.local", "whisper-models"))
    model.encode(np.zeros((model.model.n_mels, 3000), dtype=np.float32))
except Exception as error:
    print(f"\nThe graphics card can't be used yet: {error}")
    print("Subtitles still work. They use the processor, as before.")
    sys.exit(1)
print(f"\nSpeech recognition works on the graphics card ({time.time() - started:.0f} seconds, including loading).")
