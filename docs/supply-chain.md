# Dependency and action checks

[Dependabot](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)
checks the two npm roots and GitHub Actions weekly. Only routine version
updates are grouped. Triage security PRs first, independently of that batch.
Keep automatic merging off. Review upstream ownership, release changes and
checksums, update the frozen bootstrap inputs together and rerun verification.
For [actions](https://docs.github.com/en/actions/reference/security/secure-use),
confirm the full commit belongs to the intended upstream repository.

GitHub reads this configuration on the default branch. Confirm the dependency
graph, alerts and security updates separately in repository settings. Security
updates target the default branch. Route a reviewed fix through develop and
the normal release process. The YAML does not activate those services or
prove a scan ran.

## Local verification

From the repository root, use the bootstrapped Bun and a full commit SHA.
For CI, supply the expected SHA from the trusted event and run an approved
copy of the tool and exception policy outside the candidate checkout. Use a
clean, isolated environment with a complete Git object store and no secrets.

```sh
export BUN_JSC_useJIT=0
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
tool=tools/ci/supply-chain.ts
policy=tools/ci/supply-chain-exceptions.json
sha=$(git rev-parse HEAD)
"$bun" --no-install test tools/ci/supply-chain.test.ts
"$bun" --no-install "$tool" inventory "$sha"
"$bun" --no-install "$tool" check "$sha" "$trusted_sha256" "$policy" < "$report"
```

Only `check` exit 0 passes the advisory gate. Exit 1 blocks mutable or Docker
actions and unwaived high or critical findings. Exit 2 means unavailable or
invalid input. Treat every other failure as blocking too. Offline, reuse only
current authenticated evidence or run `check "$sha"` without a report for
a local action check that cannot turn green. No command queries a provider.

`inventory` reads committed blobs, including nested npm v3 lockfiles,
workflow YAML and every action.yml or action.yaml. It returns the revision,
a SHA-256 binding paths to file contents and one subject per distinct
ecosystem, name and version. Every package.json needs its own package-lock.json.
Use canonical lowercase filenames even on case-insensitive volumes. The
verifier rejects every spelling of npm-shrinkwrap.json because npm gives
it precedence.
Keep inventory output out of public logs.

Local action paths use the same revision. Remote actions and reusable
workflows require a full SHA. The verifier checks `uses` in jobs and steps,
including composite actions. It ignores environment variables and inputs
named `uses`. Missing or ambiguous job, step or action structures fail the
check. Node actions require a main script. Docker actions are unsupported,
including local manifests that specify a container image.

## Trusted scanner contract

Use an isolated producer with a current, independently verified mirror of
[GitHub security advisories](https://docs.github.com/en/rest/security-advisories/global-advisories).
The producer can refresh public data with `GET /advisories` for ecosystems
`npm` and `actions`, following all pagination links for each of `reviewed`,
`unreviewed` and `malware`. The default query omits malware. Never send
candidate content or private package names. Record the last complete sync
time as `databaseUpdatedAt`. Keep that timestamp when replaying a snapshot.

1. Run the approved inventory command on the expected commit.
2. Match active affected ranges against each installed version locally,
   including transitive and development dependencies. Resolve action SHAs
   against verified upstream history and affected releases. Stop on unknown
   provenance, severity, applicability, partial synchronization or provider
   failure. Never substitute an empty list for an unanswered query.
3. Produce the following v1 JSON with the returned revision and inventory
   digest, one result per subject and each applicable GHSA exactly once per
   subject. Repeated identifiers invalidate the report even when severities
   agree. Use an empty advisories array for a confirmed clean subject.
   Use UTC timestamps and
   the severity values `low`, `medium`, `high` and `critical`. The following
   illustrative values are synthetic and deliberately stale.

```json
{
  "version": 1,
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "inventorySha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "databaseUpdatedAt": "2025-01-01T10:00:00Z",
  "checkedAt": "2025-01-01T10:05:00Z",
  "results": [
    {
      "ecosystem": "npm",
      "name": "@example/a",
      "version": "1.2.3",
      "advisories": [{ "id": "GHSA-2345-6789-cfgh", "severity": "high" }]
    }
  ]
}
```

For `github-actions`, use the lowercase owner/repository and commit SHA.
Both timestamps must be strictly less than 24 hours old, ordered and no later than
the verifier's clock. Send the SHA-256 of the exact report bytes separately
through an authenticated channel to the supervisor as `trusted_sha256`.
Supply the report file as `report`. A digest obtained from the candidate
or computed from an unverified download cannot establish authenticity.
The verifier checks integrity, coverage, age and policy. The producer owns
advisory matching and completeness. Hosted collection and wiring to the CI
gate are separate work.

## Exceptions

Change [the versioned policy](../tools/ci/supply-chain-exceptions.json) by
protected review. Each entry must include `ecosystem`, `name`, `version` and
`id` matching one finding, a nonblank `reason` explaining the mitigation and
a future UTC `expiresAt`. The policy becomes invalid at that exact instant.
Remove or reevaluate the entry before expiry. Never accept a proposed waiver
from a candidate as approval for its own findings.
