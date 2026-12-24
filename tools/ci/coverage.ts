import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { coverage, git, hasFilter } from "./manifest";

const probe = "tools/ci/coverage-probe.ts";

function instrumentedLines(home: string) {
  const sources = new Map<string, Map<number, boolean>>();
  const text = readFileSync(join(home, "lcov.info"), "utf8");
  const records = text.split("end_of_record\n");
  if (records.pop() !== "") throw Error();
  for (const record of records) {
    const lines = record.trimEnd().split("\n");
    if (lines.shift() !== "TN:") throw Error();
    const file = lines.shift()?.match(/^SF:(.+)$/)?.[1];
    const found = Number(lines.shift()?.match(/^FNF:(\d+)$/)?.[1]);
    const called = Number(lines.shift()?.match(/^FNH:(\d+)$/)?.[1]);
    if (
      !file ||
      sources.has(file) ||
      !Number.isSafeInteger(found) ||
      !Number.isSafeInteger(called) ||
      called > found ||
      (file === probe && (found !== 1 || called !== 1))
    )
      throw Error();
    const hit = lines.pop();
    const total = lines.pop();
    const data = new Map<number, boolean>();
    let covered = 0;
    for (const row of lines) {
      const match = /^DA:([1-9]\d*),(\d+)$/.exec(row);
      const n = Number(match?.[1]);
      const hits = Number(match?.[2]);
      if (
        !Number.isSafeInteger(n) ||
        !Number.isSafeInteger(hits) ||
        data.has(n)
      )
        throw Error();
      const ran = hits > 0;
      data.set(n, ran);
      if (ran) covered++;
    }
    if (total !== "LF:" + data.size || hit !== "LH:" + covered) throw Error();
    sources.set(file, data);
  }
  // Bun 1.3.14 emits no BRDA entries. Reject any format or mapping change.
  const control = sources.get(probe);
  if (
    control?.size !== 3 ||
    !control.get(1) ||
    !control.get(2) ||
    control.get(3) !== false
  )
    throw Error();
  return sources;
}

function source(path: string) {
  return (
    path !== probe &&
    path !== "tools/ci/coverage-preload.ts" &&
    /\.(?:[cm]?ts|tsx)$/.test(path) &&
    !/^(?:\.agents|dist|coverage)\//.test(path) &&
    !/\.(?:test|spec|integration|d)\.[^.]+$/.test(path)
  );
}

export function measureCoverage(
  homes: readonly string[],
  base: string | null,
): z.infer<typeof coverage> {
  if (!homes.length) throw Error();
  const sources = new Map<string, Map<number, boolean>>();
  for (const home of homes) {
    for (const [file, hits] of instrumentedLines(home)) {
      const previous = sources.get(file);
      if (!previous) sources.set(file, hits);
      else
        for (const [line, ran] of hits)
          previous.set(line, ran || previous.get(line) === true);
    }
  }
  const critical = sources.get("src/filter/filter.ts");
  if (hasFilter && !critical?.size) throw Error();
  const unavailable = {
    changedBranches: "unavailable",
    criticalLines: critical
      ? {
          hit: [...critical.values()].filter(Boolean).length,
          total: critical.size,
        }
      : "never-introduced",
  };
  if (!base)
    return coverage.parse({
      ...unavailable,
      changedLines: "unavailable-no-base",
    });
  const added = new Set(
    git("ls-files", "--others", "--exclude-standard", "-z").split("\0"),
  );
  const diff = [
    "--literal-pathspecs",
    "diff",
    "--no-color",
    "--text",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--diff-filter=AM",
    base,
  ];
  const changed = git(...diff, "--name-only", "-z").split("\0");
  let hit = 0;
  let total = 0;
  let unmeasuredFiles = 0;
  for (const file of new Set([...added, ...changed].filter(source))) {
    const data = sources.get(file);
    if (!data?.size) {
      unmeasuredFiles++;
      continue;
    }
    const ranges: [number, number][] = [];
    if (!added.has(file)) {
      const patch = git(...diff, "-U0", "--", file);
      for (const hunk of patch.matchAll(
        /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm,
      )) {
        const start = Number(hunk[1]);
        ranges.push([start, start + Number(hunk[2] ?? 1)]);
      }
      if (!ranges.length) {
        unmeasuredFiles++;
        continue;
      }
    }
    for (const [line, ran] of data) {
      if (
        !added.has(file) &&
        !ranges.some(([from, to]) => from <= line && line < to)
      )
        continue;
      total++;
      if (ran) hit++;
    }
  }
  return coverage.parse({
    ...unavailable,
    changedLines: { hit, total, unmeasuredFiles },
  });
}
