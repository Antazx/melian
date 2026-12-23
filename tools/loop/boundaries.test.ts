import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function inspect(cwd: string) {
  const result = Bun.spawnSync(
    [process.execPath, "--no-install", join(import.meta.dir, "boundaries.ts")],
    { cwd, env: { PATH: "/usr/bin:/bin" } },
  );
  return [result.exitCode, result.stderr.toString().trim()];
}

test("development tools are independent of product sources", () => {
  expect(inspect(join(import.meta.dir, ".."))).toEqual([0, ""]);
});

test("reject a tool importing the filter directly or the demo through a helper", () => {
  const root = mkdtempSync(join(tmpdir(), "tool-boundary-"));
  const tools = join(root, "tools");
  try {
    mkdirSync(join(tools, "ci"), { recursive: true });
    const main = join(tools, "ci/main.ts");
    const shared = join(tools, "helper.ts");
    writeFileSync(join(root, "filter.ts"), "export type Verdict = string;");
    writeFileSync(join(root, "demo.ts"), "export const preview = true;");
    writeFileSync(main, 'import type { Verdict } from "../../filter";');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(main, 'import "../helper";');
    writeFileSync(shared, 'export { preview } from "../demo";');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, 'void import("../demo");');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, "const load = (name: string) => require(name);");
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, 'import.meta.require("../demo");');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, '/// <reference path="../filter.ts" />');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, 'import.meta["require"]("../demo");');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(join(root, "filter.d.ts"), "export type Verdict = string;");
    writeFileSync(shared, '/// <reference types="../filter" />');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, "export const preview = true;");
    expect(inspect(tools)).toEqual([0, ""]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
