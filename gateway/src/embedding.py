"""Offline EmbeddingGemma 2 worker. One bounded request at a time, no file or URL inputs."""
import base64
import io
import json
import os
import sys
from pathlib import Path

root = Path(sys.argv[1])
if len(sys.argv) > 2:
    sys.path.insert(0, sys.argv[2])

import torch
from PIL import Image
from transformers import AutoModel, AutoProcessor

torch.set_num_threads(min(8, torch.get_num_threads()))
device = "cuda" if os.environ.get("SINGULA_EMBED_DEVICE") != "cpu" and torch.cuda.is_available() else "cpu"
processor = AutoProcessor.from_pretrained(root, local_files_only=True)
model = AutoModel.from_pretrained(
    root, local_files_only=True, use_safetensors=True,
    dtype=torch.float16 if device == "cuda" else torch.float32,
).eval().to(device)


@torch.inference_mode()
def encode(req):
    if req["kind"] == "image":
        with Image.open(io.BytesIO(base64.b64decode(req["items"][0], validate=True)), formats=["JPEG"]) as im:
            if max(im.size) > 2048:
                raise ValueError("oversize")
            inputs = processor(text="<|image|>", images=im.convert("RGB"), return_tensors="pt")
    else:
        prefix = "task: search result | query: " if req["kind"] == "query" else "title: none | text: "
        inputs = processor.tokenizer(
            [prefix + t for t in req["items"]], padding=True, truncation=True,
            max_length=1024, return_tensors="pt",
        )
    inputs = inputs.to(device)
    for k, v in inputs.items():
        if torch.is_floating_point(v):
            inputs[k] = v.to(model.dtype)
    hidden = model(**inputs).last_hidden_state.float()
    mask = inputs["attention_mask"].unsqueeze(-1).float()
    pooled = (hidden * mask).sum(1) / mask.sum(1).clamp_min(1)
    vectors = torch.nn.functional.normalize(pooled, dim=-1)
    if vectors.shape != (len(req["items"]), 768) or not torch.isfinite(vectors).all():
        raise ValueError("invalid output")
    return vectors.tolist()


def serve(line):
    req = json.loads(line)
    return [] if req["kind"] == "ready" else encode(req)


for line in sys.stdin:
    try:
        print(json.dumps(serve(line), allow_nan=False), flush=True)
    except Exception:
        print("null", flush=True)
    finally:
        del line
