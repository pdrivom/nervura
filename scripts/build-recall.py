"""Offline rebuild of the local English note vectors. See src/recall-LICENSE.txt."""

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
from collections import defaultdict
import re
from pathlib import Path

ranked = [line.split()[0] for line in open("freq")]
popular = set(ranked[:10000])
terms = set(ranked[:40000])
terms.update(
    w
    for w in ranked[:150000]
    if any(w[:i] in popular and w[i:] in popular for i in range(3, len(w) - 2))
)
terms.update(
    w for w in Path("list").read_text().split() if w.startswith("re") and w[2:] in terms
)
for file in ["software-terms", "coding-terms", "coding-compound-terms"]:
    terms.update(Path(file).read_text().lower().splitlines())
vocab = sorted(w for w in terms if re.fullmatch("[a-z]{3,}", w))


def network():
    links = defaultdict(set)
    ids = {w: i for i, w in enumerate(vocab)}
    for part in ["noun", "verb", "adj", "adv"]:
        for line in open("wordnet/data." + part):
            if line.startswith(" "):
                continue
            a = line.split()
            words = {
                ids[x.lower()]
                for x in a[4 : 4 + 2 * int(a[3], 16) : 2]
                if x.lower() in ids
            }
            for i in words:
                links[i].update(words - {i})
    return links


model = Path("onnx")
tok = Tokenizer.from_file(str(model / "tokenizer.json"))
tok.enable_padding()
opts = ort.SessionOptions()
opts.intra_op_num_threads = 2
sess = ort.InferenceSession(
    str(model / "model.onnx"), opts, providers=["CPUExecutionProvider"]
)


def norm(a):
    return a / np.linalg.norm(a, axis=1, keepdims=True)


def enc(lines):
    out = []
    for i in range(0, len(lines), 64):
        ts = tok.encode_batch(lines[i : i + 64])
        inp = {
            k: np.array([getattr(t, v) for t in ts])
            for k, v in [
                ("input_ids", "ids"),
                ("attention_mask", "attention_mask"),
                ("token_type_ids", "type_ids"),
            ]
        }
        z = sess.run(None, inp)[0]
        out.append(norm((z * inp["attention_mask"][:, :, None]).sum(1)))
    return np.concatenate(out)


def pack(vectors, output):
    # A little evidence from unambiguous or near-unambiguous WordNet entries.
    smooth = vectors.copy()
    for i, neighbors in network().items():
        if 0 < len(neighbors) <= 2:
            smooth[i] += (
                0.25 * vectors[sorted(neighbors)].sum(0) / np.sqrt(len(neighbors))
            )
    codes = np.clip(np.floor(norm(smooth) * 18) + 2, 0, 3).astype(np.uint8)
    packed = (
        codes[:, ::4] | codes[:, 1::4] << 2 | codes[:, 2::4] << 4 | codes[:, 3::4] << 6
    )
    assert packed.shape == (len(vocab), 96)
    output.write_bytes(("\n".join(vocab) + "\0").encode("ascii") + packed.tobytes())


pack(enc(vocab).astype("f"), Path(__file__).resolve().parents[1] / "src/recall.bin")
