import os from "node:os";
import { z } from "zod";
import { execution } from "./commands";

export function processLimit(): number {
  const hosted = process.env["GITHUB_ACTIONS"] === "true";
  const requested = z
    .string()
    .regex(/^[1-4]$/)
    .parse(process.env["MELIAN_FULL_JOBS"] ?? (hosted ? "3" : "2"));
  // macOS may report little free memory even on a fresh dedicated runner.
  if (hosted) {
    const slots = Math.floor(os.totalmem() / (2 * 1024 ** 3));
    return Math.max(
      1,
      Math.min(Number(requested), os.availableParallelism(), slots),
    );
  }
  const memorySlots = Math.floor(os.freemem() / (512 * 1024 ** 2)) - 1;
  return Math.max(
    1,
    Math.min(Number(requested), os.availableParallelism() - 1, memorySlots),
  );
}

export async function schedule<T extends { job: string }>(
  tasks: readonly T[],
  limit: number,
  run: (task: T, blocked: boolean) => Promise<boolean>,
): Promise<void> {
  const pending = new Set(tasks);
  const active = new Map<T, Promise<void>>();
  const completed = new Map<T, boolean>();
  let invalid = false;
  while (pending.size || active.size) {
    for (const task of pending) {
      if (active.size >= limit) break;
      const { after = [], exclusive } = execution[task.job] ?? {};
      const dependencies = tasks.filter((item) =>
        after.some((id) => id === item.job),
      );
      if (
        !after.every((job) => dependencies.some((item) => item.job === job)) ||
        !dependencies.every((item) => completed.has(item))
      )
        continue;
      if (exclusive && active.size) break;
      pending.delete(task);
      const blocked = dependencies.some((item) => !completed.get(item));
      const work = run(task, blocked)
        .then((passed) => {
          completed.set(task, passed);
        })
        .catch(() => {
          // A controller error can leave worker shutdown unconfirmed.
          invalid = true;
          pending.clear();
        })
        .finally(() => active.delete(task));
      active.set(task, work);
      if (exclusive) break;
    }
    if (!active.size) throw Error("unresolved dependencies");
    await Promise.race(active.values());
  }
  if (invalid) throw Error("invalid evidence");
}
