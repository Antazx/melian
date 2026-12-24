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

export const filterCommand = [
  "local-filter",
  "./tools/ci/filter-build.ts",
] as const;
export const fullCommands = [
  ...commands,
  ["hooks-tests", "test", "./tools/ci/hooks.integration.ts"],
  [
    "loop-format",
    "./node_modules/prettier/bin/prettier.cjs",
    "--check",
    "*.ts",
    "tsconfig.json",
  ],
  ["loop-types", "./node_modules/typescript/lib/tsc.js", "--noEmit"],
  ["loop-tests", "test", "--isolate"],
] as const;

type Job = (typeof fullCommands)[number][0];
type Policy = {
  after?: Job[];
  exclusive?: boolean;
  timeoutMs?: number;
  shards?: 2 | 4;
};
export const execution: Readonly<Record<string, Policy>> = {
  tests: { timeoutMs: 240_000 },
  "loop-tests": { exclusive: true, timeoutMs: 1_200_000 },
} satisfies Partial<Record<Job, Policy>>;

export function commandDirectory(
  job: (typeof fullCommands)[number][0] | "local-filter",
): "." | "tools" | "tools/loop" {
  if (job === "architecture") return "tools";
  return job.startsWith("loop-") ? "tools/loop" : ".";
}
