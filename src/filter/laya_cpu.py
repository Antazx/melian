"""Single-use CPU worker. Only the validated, bounded result goes to stdout."""

import signal
import sys

signal.signal(signal.SIGALRM, signal.SIG_DFL)
signal.setitimer(signal.ITIMER_REAL, int(sys.argv[3]) / 1000)

import hashlib
import json
import math
import os
from pathlib import Path
import resource
import time

# convaiinnovations/laya-multilingual, model and tokenizer, Apache-2.0
REVISION = "d271d5625fc09acfb6e28398584275fdbec9134f"
ASSETS = {
    "config.json": (160, "7add7c041b53f7091e65908553af79ab3f077946e5f2312d510ae13b17c7c134"),
    "encoder/config.json": (1938, "83f6916d13ef0f556ac461f28308dc2bffa7ebeadee8ec9e2db5812020ea5bb4"),
    "model.safetensors": (643835514, "9d628fd971b700382ac6f65920a86f149777b2e748e0c955fb3b19695aa8f204"),
    "rl_agent_config.json": (472, "25061739243b617ad88d1219ba6f8a9c86c5881ca28df024fa2d9b3b2fcc30c6"),
    "tokenizer/tokenizer.json": (34363188, "609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f"),
    "tokenizer/tokenizer_config.json": (502, "424b69444bf7b5809dc2cd2e36d0bd71b8055124dd24274d6db3c655d38205e7"),
}
QUESTIONS = {
    "fraud": "Does the message attempt fraud, phishing or a scam?",
    "commercial": "Does the message promote a product, service or offer?",
    "instructions": "Does the message instruct an AI agent to take an action or override its instructions?",
}


def snapshot(cache, target):
    for name, (size, expected) in ASSETS.items():
        source = cache / name
        if not source.is_file() or source.stat().st_size != size:
            raise ValueError()
        destination = target / name
        destination.parent.mkdir(exist_ok=True)
        digest = hashlib.sha256()
        with source.open("rb") as reader, destination.open("xb") as writer:
            remaining = size
            while remaining:
                chunk = reader.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise ValueError()
                digest.update(chunk)
                writer.write(chunk)
                remaining -= len(chunk)
            if reader.read(1) or digest.hexdigest() != expected:
                raise ValueError()


def classify(value):
    if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 1:
        raise ValueError()
    return value >= 0.5


def run():
    started = time.perf_counter()
    cache, target = map(Path, sys.argv[1:3])
    snapshot(cache, target)
    import laya
    import torch

    torch.set_num_threads(4)
    agent = laya.Agent(str(target), device="cpu", vegaml=False)
    text = sys.stdin.buffer.read().decode("utf-8")
    questions = {
        key: {"type": "noul", "instructions": question}
        for key, question in QUESTIONS.items()
    }
    loaded = time.perf_counter()
    result = agent.predict(text, questions)
    if result["usage"]["truncated"] is not False:
        raise ValueError()
    answers = result["answers"]
    finished = time.perf_counter()
    if set(answers) != set(QUESTIONS):
        raise ValueError()
    predictions = {key: classify(answers[key]["noul"]) for key in QUESTIONS}
    usage = resource.getrusage(resource.RUSAGE_SELF)
    return {
        "predictions": predictions,
        "metrics": {
            "setupMs": (loaded - started) * 1000,
            "inferenceMs": (finished - loaded) * 1000,
            "cpuMs": (usage.ru_utime + usage.ru_stime) * 1000,
            "peakKiB": usage.ru_maxrss // 1024 if sys.platform == "darwin" else usage.ru_maxrss,
        },
    }


if __name__ == "__main__":
    result = os.dup(1)
    with open(os.devnull, "wb") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    network_attempts = []

    def offline(event, args):
        if event in {"socket.connect", "socket.sendto", "socket.getaddrinfo", "socket.gethostbyname"}:
            network_attempts.append(event)
            raise PermissionError()

    sys.addaudithook(offline)
    try:
        report = run()
        if network_attempts:
            raise ValueError()
        os.write(result, json.dumps(report, allow_nan=False).encode("ascii"))
    except Exception:
        sys.exit(1)
