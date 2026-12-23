import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

test("only the two root dependency manifests may cross the source boundary", () => {
  const root = mkdtempSync(join(tmpdir(), "tool-manifests-"));
  const tools = join(root, "tools");
  try {
    mkdirSync(tools);
    const main = join(tools, "bootstrap.ts");
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(join(root, "package-lock.json"), "{}");
    writeFileSync(
      main,
      'import "../package.json"; import "../package-lock.json";',
    );
    expect(inspect(tools)).toEqual([0, ""]);
    writeFileSync(join(root, "demo.json"), "{}");
    writeFileSync(main, 'import "../demo.json";');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    rmSync(join(root, "package-lock.json"));
    symlinkSync("demo.json", join(root, "package-lock.json"));
    writeFileSync(main, 'import "../package-lock.json";');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
    for (const load of [
      'import.meta.require("../demo");',
      '(require)("../demo");',
      '(import.meta.require)("../demo");',
      '(require as Function)("../demo");',
      'const load = require; load("../demo");',
      'const load = import.meta["require"]; load("../demo");',
    ]) {
      writeFileSync(shared, load);
      expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    }
    writeFileSync(shared, '/// <reference path="../filter.ts" />');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, 'import.meta["require"]("../demo");');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(join(root, "filter.d.ts"), "export type Verdict = string;");
    writeFileSync(shared, '/// <reference types="../filter" />');
    expect(inspect(tools)).toEqual([1, "tool-import-outside-boundary"]);
    writeFileSync(shared, '(require)("node:path");');
    expect(inspect(tools)).toEqual([0, ""]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
