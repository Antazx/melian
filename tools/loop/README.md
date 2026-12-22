# Supervised mission start (#24)

Use a trusted runner checkout separate from the target clone. Run commands
from this directory with a trusted PATH, HOME, Git configuration and gh
session. Never load shell settings or dependencies from the target.
The only supported scope is Antazx/melian #3 under #2, targeting develop.
This CLI only reads GitHub and records eligibility. It cannot claim, edit,
publish, merge or close. A later supervised claim must recheck the snapshot.

## Provision and test

On macOS ARM64 with npm, Git and shasum, install from the reviewed lockfile.
npm verifies package integrity. The launcher checks Bun's SHA-256 and version
before running TypeScript, with automatic installation disabled.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node_modules/.bin/tsc --noEmit
node_modules/.bin/prettier --check '*.ts' tsconfig.json
node_modules/@oven/bun-darwin-aarch64/bin/bun test
```

Tests run the launcher against empty disposable Git repositories with a
simulated gh and no global Bun on PATH. No credentials or Docker required.
Verified on Darwin arm64 with Bun 1.3.14 and TypeScript 5.9.3. Linux is untested.

## Supervised use

Use a normal standalone clone with exactly one fetch and push URL,
`https://github.com/Antazx/melian.git`. Use authenticated gh with API
pagination and slurp support. Review the title and full body of #3 including
the acceptance checklist. Compute the revision from the same reviewed data.
The command below prints JSON for review and its digest, without writing policy.

```sh
gh api --hostname github.com --method GET repos/Antazx/melian/issues/3 |
  node -e 'const {title,body}=JSON.parse(require("fs").readFileSync(0,"utf8")); const text=JSON.stringify([title,body]); console.log(text,require("crypto").createHash("sha256").update(text).digest("hex"))'
```

In a private, unsynced directory outside Git at
`~/Library/Application Support/melian-loop/Antazx/melian` (mode 0700),
create `policy.json` with exactly these keys. Substitute the independently
authorized GitHub login and approved digest. Keep permissions at 0600.

```json
{"account":"YOUR_LOGIN","requirements":"APPROVED_SHA256"}
```

Only after authorization, run the following with an absolute clone path.

```sh
./loop start 3 /absolute/path/to/clean-clone
./loop status
```

Success prints the same JSON on restart, including the verified develop SHA,
mission ID, read-only permissions, waiting reason and next action.
Adjacent mission.sqlite stores SHA-256 fingerprints of requirements, comment
bodies, parent context, target path and policy (including runner source).
These identify revisions without retaining tracker text. They cannot reconstruct
deleted content. Status reads locally even when GitHub is offline. A nonzero
exit means stop and inspect the policy, eligibility, connectivity and existing
state. Preserve existing or damaged state. Recovery and claims are deferred.

The pilot expects no native prerequisites. Any listed dependency, even
a closed issue, blocks startup until integration evidence can be verified
under [ADR 0005](../../docs/adr/0005-verify-ticket-completion.md).
