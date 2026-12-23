import { realpathSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { z } from "zod";

const [trial, shard, shards, policy, change] = z
  .tuple([
    z.uuid(),
    z.coerce.number().int().min(0).max(3),
    z.coerce.number().pipe(z.literal([1, 2, 4])),
    z.enum(["none", "static", "hypothetical"]),
    z.coerce.number().pipe(z.literal([0, 1])),
  ])
  .parse(process.argv.slice(2));

const cwd = realpathSync(".");
if (realpathSync(homedir()) !== cwd || realpathSync(tmpdir()) !== cwd)
  throw Error();

const results = [];
for (let job = shard; job < 8; job += shards) {
  const size = 12_000_000 + job + change;
  const test = job % 2 === 1;
  const reusable = policy === "hypothetical" || (policy === "static" && !test);
  // Only this trial group can populate the private cache.
  const key = Bun.SHA256.hash(JSON.stringify([job, size]), "hex");
  const hit = reusable && existsSync(key);
  let output: string;
  if (hit) {
    output = readFileSync(key, "utf8");
  } else {
    let sum = 0;
    for (let n = 1; n <= size; n++) sum += n;
    if (test && sum !== (size * (size + 1)) / 2) throw Error();
    output = JSON.stringify({
      job,
      size,
      sum,
      outcome: test ? "passed" : "built",
    });
    if (reusable) writeFileSync(key, output, { flag: "wx" });
  }
  results.push({ hit, output });
}
writeFileSync(trial, JSON.stringify({ trial, shard, results }), { flag: "wx" });
