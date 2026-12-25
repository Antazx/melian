import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { prediction } from "./filter";

const duration = z.number().nonnegative();
const metrics = z.strictObject({
  setupMs: duration,
  inferenceMs: duration,
  cpuMs: duration,
  peakKiB: z.number().int().positive(),
});
const response = z.strictObject({ predictions: prediction, metrics });

export function layaCpu(
  python: string,
  cache: string,
  measure?: (sample: z.infer<typeof metrics>) => void,
): (
  text: string,
  signal: AbortSignal,
  timeoutMs: number,
) => Promise<z.infer<typeof prediction> | undefined> {
  return async (text, signal, timeoutMs) => {
    const snapshot = mkdtempSync(join(homedir(), "melian-model-"));
    try {
      const child = Bun.spawn(
        [
          python,
          "-I",
          "-B",
          join(import.meta.dir, "laya_cpu.py"),
          cache,
          snapshot,
          String(timeoutMs),
        ],
        {
          env: {
            HF_HUB_OFFLINE: "1",
            TRANSFORMERS_OFFLINE: "1",
            HF_HUB_DISABLE_TELEMETRY: "1",
            TOKENIZERS_PARALLELISM: "false",
          },
          stdin: new TextEncoder().encode(text),
          stdout: "pipe",
          stderr: "ignore",
          timeout: timeoutMs + 1_000,
          killSignal: "SIGKILL",
        },
      );
      let output = "";
      let bytes = 0;
      for await (const chunk of child.stdout) {
        bytes += chunk.byteLength;
        if (bytes <= 1024) output += new TextDecoder().decode(chunk);
      }
      if (bytes > 1024) return;
      if ((await child.exited) !== 0 || child.signalCode || signal.aborted)
        return;
      const parsed = response.safeParse(JSON.parse(output));
      if (!parsed.success) return;
      measure?.(parsed.data.metrics);
      return parsed.data.predictions;
    } finally {
      rmSync(snapshot, { recursive: true });
    }
  };
}
