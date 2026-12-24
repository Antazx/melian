import { expect } from "bun:test";
import type { z } from "zod";
import { type coverage, evidenceFor, registry, partition } from "./manifest";

export const rootShards = partition(
  registry(false).obligations.filter(({ job }) => job === "tests"),
  { tests: { shards: 2 } },
);

export function checkedShardCoverage(
  read: (artifact: string) => string,
): z.infer<typeof coverage> | undefined {
  expect(rootShards).toHaveLength(2);
  const reports = evidenceFor(rootShards);
  const rows = rootShards.map(({ artifact }) =>
    reports.parse(JSON.parse(read(artifact))),
  );
  for (const row of rows) {
    expect(row.outcome).toBe("passed");
    const owner = row.counts?.byFile.some(
      ({ file }) => file === "tools/ci/gate.test.ts",
    );
    expect(row.safety).toEqual(
      owner ? ["ci-forced-false-negative"] : undefined,
    );
  }
  expect(rows.filter((row) => row.safety)).toHaveLength(1);
  const merged = rows.filter((row) => row.coverage);
  expect(merged).toHaveLength(1);
  return merged[0]?.coverage;
}
