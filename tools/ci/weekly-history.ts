import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

// A reviewed fix may name exactly the preceding schedule number to resume selection.
const resolvedThrough: number = 0;
const held = z.enum([
  "none",
  "documentation",
  "functional",
  "loop",
  "documentation-functional",
  "documentation-loop",
  "functional-loop",
  "all",
]);
const previousRun = z.strictObject({
  id: z.int().positive(),
  run_number: z.int().positive(),
  run_attempt: z.literal(1),
  event: z.literal("schedule"),
  head_branch: z.literal("main"),
  path: z.literal(".github/workflows/weekly.yml"),
  status: z.literal("completed"),
  conclusion: z.enum(["success", "failure"]),
  created_at: z.iso.datetime(),
});
const inventory = z.strictObject({
  total_count: z.literal(1),
  artifacts: z.tuple([
    z.strictObject({
      name: z.string(),
      expired: z.literal(false),
      workflow_run: z.strictObject({ id: z.int().positive() }),
    }),
  ]),
});
type Holds = z.infer<typeof held>;
export function combine(prior: string, miss?: string): Holds {
  const valid = held.parse(prior);
  if (!miss || valid === "all") return valid;
  const scopes = new Set(valid === "none" ? [] : valid.split("-"));
  scopes.add(miss);
  return scopes.size === 3 ? "all" : held.parse([...scopes].sort().join("-"));
}

// Zero denotes a PR. Only the next scheduled audit can acknowledge a repair.
export function readHolds(
  root: string,
  number: number,
  reviewedThrough: number,
): Holds | "recovery" {
  if (number === 1) return "none";
  if (reviewedThrough > 0 && number === reviewedThrough + 1) return "recovery";
  try {
    const read = (file: string): unknown =>
      JSON.parse(readFileSync(join(root, file), "utf8"));
    const run = previousRun.parse(read("run.json"));
    // A failed recovery cannot attest that the previous fixes worked.
    if (
      reviewedThrough > 0 &&
      run.run_number === reviewedThrough + 1 &&
      run.conclusion !== "success"
    )
      return "all";
    const age = Date.now() - Date.parse(run.created_at);
    if (
      (number && run.run_number !== number - 1) ||
      age < 0 ||
      age > 9 * 86400000
    )
      return "all";
    const [artifact] = inventory.parse(read("artifacts.json")).artifacts;
    const prefix = "weekly-" + run.id + "-" + run.run_attempt + "-";
    if (
      artifact.workflow_run.id !== run.id ||
      !artifact.name.startsWith(prefix)
    )
      return "all";
    const value = held.parse(artifact.name.slice(prefix.length));
    if (run.conclusion === "success" && value !== "none") return "all";
    return value;
  } catch {
    return "all";
  }
}
if (import.meta.main) {
  const [folder, number] = z
    .tuple([z.string().min(1), z.coerce.number().int().nonnegative()])
    .parse(process.argv.slice(2));
  console.log(readHolds(folder, number, resolvedThrough));
}
