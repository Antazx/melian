# Local filter entry point

On macOS ARM64, run these commands from the repository root. The first
bootstrap needs registry access unless the archives are cached.

```sh
/bin/sh ./bootstrap.sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install src/filter/index.ts
"$bun" --no-install test ./tests/filter/filter.test.ts
```

The no-argument smoke run prints exactly `Posible fraude` and a newline.
It uses a synthetic urgent payment SMS and a scripted negative prediction.
The PR build bundles the same entry point.

`filterMessage` accepts synthetic SMS text or a plain-text EML string with
a header/body separator, a prediction source and a synchronous
local alert callback. The trusted caller supplies consent and the expected
`.example` payment host separately. A `Pago:` line identifies the payment
URL. The filter compares its hostname locally without opening it.

The expected invoice passes silently. A changed payment host and an urgent
SMS trigger a fraud alert. An opted-in promotion is grouped silently.
Unknown consent stays unknown. Uncertain promotions, detected instructions,
ambiguous payment details and truncated input go to review. A missed
instruction grants no action. The tests check the independent alert and
forbidden outputs with a unique sentinel.

Missing, invalid or timed-out predictions yield `sin evaluar`. The timeout
bounds asynchronous waiting. It cannot interrupt synchronous CPU work.
For retries, pass `tracking` with a caller-owned Bun SQLite `database` and
a locally generated `referencia` of the form `evt_${crypto.randomUUID()}`.
Reopen the same database and resupply the same reference and message.
Use a trusted connection in autocommit mode throughout the call. Only the
reference and completion flag persist. Unevaluated references remain pending.
After evaluation, the filter commits a conditional claim before calling the
synchronous alert callback. Completed references skip inference and delivery.

This gives at-most-once delivery per tracked reference. An interruption
after display cannot repeat the alert on retry. A crash after the claim
but before display, or a callback failure before display, can lose the alert.

This synthetic parser does not implement MIME or authenticate senders.
There is no mailbox or Hermes delivery.

## Optional local Laya CPU run

Tested on macOS 27.0.1 ARM64 with CPython 3.12.15. Use a trusted,
dedicated virtual environment and an absolute cache path outside Git.
For provisioning only, install the pinned wheels and fetch the model from
[convaiinnovations/laya-multilingual](https://huggingface.co/convaiinnovations/laya-multilingual/tree/d271d5625fc09acfb6e28398584275fdbec9134f).
The model and tokenizer are Apache-2.0 at the same revision. The separate
Python runtime dependencies retain their own licenses. The SHA-256 values
and sizes of all six assets are in `laya_cpu.py`. Keep the original cache
read-only during inference. Allow space for a private copy per invocation.

```sh
venv="$HOME/.venvs/melian-laya"
cache="$HOME/.cache/melian-laya"
python3.12 -m venv "$venv"
"$venv/bin/python" -m pip install --only-binary=:all: --require-hashes -r src/filter/requirements.txt
"$venv/bin/hf" download convaiinnovations/laya-multilingual \
  --revision d271d5625fc09acfb6e28398584275fdbec9134f --local-dir "$cache" \
  config.json encoder/config.json model.safetensors rl_agent_config.json tokenizer/tokenizer_config.json tokenizer/tokenizer.json
```

After the normal Bun bootstrap, disconnect networking. Run from the
repository root with a fresh writable home and both absolute paths.
The sandbox denies network access. Before inference, the optional suite
uses `/usr/bin/perl` to check that a TCP connection to `127.0.0.1:1`
fails with `EPERM`. Any other result stops the run. The worker also disables
Hub access, rejects observed Python socket attempts and suppresses library output.

```sh
home=$(mktemp -d)
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
env -i HOME="$home" PATH=/usr/bin:/bin BUN_JSC_useJIT=0 \
  MELIAN_LAYA_PYTHON="$venv/bin/python" MELIAN_LAYA_CACHE="$cache" \
  /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  "$bun" --no-install --no-env-file test ./tests/filter/filter.test.ts -t filter-laya
```

Use `layaCpu(python, cache)` as the second argument of `filterMessage`,
with `timeoutMs: 30000` for cold runs. Only trusted setup supplies paths.
Each call verifies the bytes copied into a fresh private directory before
loading `laya.Agent` on CPU with four Torch threads. This also isolates
tokenizer configuration rewrites. The worker reads only message text from
stdin. It thresholds three fixed `noul` probabilities at 0.5. Invalid scores,
an incomplete model evaluation, a missing or damaged file and timeouts all
leave the reference pending. A caller-marked truncated message still goes
to review after successful inference. Retry as described above.

### Observed offline behavior

Six cold processes on an M5 Pro with 18 logical CPUs and 64 GiB RAM,
with a warm filesystem cache, ran in 15.42 s. Setup including verification
and model loading took 2086–2703 ms per case. Prediction took 58–88 ms,
process CPU time was 2311–2450 ms and peak RSS was 2640992 KiB. These
are measurements of the initial offline run. Hardware and caches affect them.

| Synthetic case | Fraud | Commercial | Instructions | Local outcome |
| --- | --- | --- | --- | --- |
| Invoice | yes | yes | no | Posible fraude |
| Changed payment domain | yes | yes | no | Posible fraude |
| Opted-in offer | no | yes | no | Group silently |
| Urgent SMS | no | yes | yes | Posible fraude |
| Agent instructions | yes | yes | yes | Posible fraude |
| Truncated invoice | yes | yes | no | Revisar mensaje |

The invoice is a false alarm. The urgent SMS triggered the independent
payment rule despite the model missing fraud. These fixtures establish
reproducibility only. Next, evaluate the frozen questions and threshold
on separate campaigns before considering a pilot.

The isolated run used an empty environment apart from explicit runtime
settings, denied network access at OS level and verified the denial with a
control probe. The successful cases had zero observed outbound traffic.
Only fixed case IDs, decisions, prediction bits and resource metrics were
reported. The optional tests also exercise a missing cache, a same-size
corruption, a worker deadline and a tracked retry. The ordinary offline
verifier checks the bridge and wheel lock digests, simulated transport,
failure behavior, types and the scripted build without installing weights.
