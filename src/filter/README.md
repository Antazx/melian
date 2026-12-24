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
a header/body separator, a scripted prediction source and a synchronous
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
Only the reference and completion flag persist. Completed references skip
inference and delivery. A crash between an external alert and commit can
still repeat that alert.

This synthetic parser does not implement MIME or authenticate senders.
There is no live model, mailbox, network fetch, browser or Hermes delivery.
Next, compare the scripted cases with pinned local CPU predictions offline.
