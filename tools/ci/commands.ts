export const commands = [
  [
    "format",
    "./node_modules/prettier/bin/prettier.cjs",
    "--check",
    "**/*.{ts,tsx,cts,mts,mjs,json}",
  ],
  [
    "lint",
    "./node_modules/eslint/bin/eslint.js",
    "**/*.{ts,tsx,cts,mts}",
    "--max-warnings=0",
  ],
  ["types", "./node_modules/typescript/lib/tsc.js", "--noEmit"],
  ["knip", "./node_modules/knip/bin/knip-bun.js"],
  ["docs", "./tools/ci/docs.ts"],
  ["architecture", "./loop/boundaries.ts"],
  [
    "tests",
    "test",
    "--path-ignore-patterns=**/tools/loop/**",
    "--path-ignore-patterns=**/.agents/**",
  ],
] as const;

export const fullCommands = [
  ...commands,
  ["hooks-tests", "test", "./tools/ci/hooks.integration.ts"],
  [
    "loop-format",
    "./node_modules/prettier/bin/prettier.cjs",
    "--check",
    "--no-config",
    "--no-editorconfig",
    "--ignore-path",
    "/dev/null",
    "*.ts",
    "tsconfig.json",
  ],
  ["loop-types", "./node_modules/typescript/lib/tsc.js", "--noEmit"],
  ["loop-tests", "test", "--parallel=4"],
] as const;

export function commandDirectory(
  job: (typeof fullCommands)[number][0],
): "." | "tools" | "tools/loop" {
  if (job === "architecture") return "tools";
  return job.startsWith("loop-") ? "tools/loop" : ".";
}
