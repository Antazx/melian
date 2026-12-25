import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { z } from "zod";

const message = z.strictObject({
  channel: z.enum(["sms", "email"]),
  text: z.string().min(1),
  truncated: z.boolean().default(false),
});

const prediction = z.strictObject({
  fraud: z.boolean(),
  commercial: z.boolean(),
  instructions: z.boolean(),
});

const reference = z
  .string()
  .regex(
    /^evt_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
const configuration = z.strictObject({
  paymentHost: z
    .string()
    .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.example$/)
    .optional(),
  consent: z.enum(["opted_in", "unknown"]).default("unknown"),
  timeoutMs: z.number().int().min(1).max(30_000).default(1_000),
  tracking: z
    .strictObject({ database: z.instanceof(Database), referencia: reference })
    .optional(),
});

const signal = z.enum(["pago_urgente", "dominio_pago_distinto"]);
const baseEvent = z.strictObject({
  version: z.literal(1),
  referencia: reference,
  canal: message.shape.channel,
  recibido: z.iso.datetime(),
  motivos: z.array(signal).max(2),
});
const event = z.discriminatedUnion("categoria", [
  baseEvent.extend({
    estado: z.literal("evaluado"),
    categoria: z.literal("posible_fraude"),
    aviso: z.literal("inmediato"),
  }),
  baseEvent.extend({
    estado: z.literal("evaluado"),
    categoria: z.literal("revision"),
    aviso: z.literal("revision"),
  }),
  baseEvent.extend({
    estado: z.literal("sin evaluar"),
    categoria: z.literal("pendiente"),
    aviso: z.literal("revision"),
  }),
]);

const templates = {
  pendiente: "Sin evaluar",
  posible_fraude: "Posible fraude",
  revision: "Revisar mensaje",
};

type Ports = { alert: (text: string) => void };
type Predict =
  | ((text: string, signal: AbortSignal, timeoutMs: number) => Promise<unknown>)
  | undefined;
type Prediction = z.infer<typeof prediction>;
type Config = z.infer<typeof configuration>;

function renderEvent(input: unknown) {
  const validated = event.parse(input);
  return templates[validated.categoria];
}

export function deliverEvent(input: unknown, ports: Ports) {
  ports.alert(renderEvent(input));
}

function observe(
  input: z.infer<typeof message>,
  paymentHost: string | undefined,
) {
  const { channel, text, truncated } = input;
  const body =
    channel === "email"
      ? text
          .split(/\r?\n\r?\n/)
          .slice(1)
          .join("\n\n")
      : text;
  const payments = [...body.matchAll(/^Pago:[ \t]*(.*)$/gim)];
  const target = payments[0]?.[1]?.trim() ?? "";
  const payment = URL.parse(target);
  const ambiguous =
    !body.trim() ||
    payments.length > 1 ||
    (payments.length === 1 &&
      (!paymentHost ||
        /\s/.test(target) ||
        payment?.protocol !== "https:" ||
        payment.username !== "" ||
        payment.password !== ""));
  const signals: z.infer<typeof signal>[] = [];
  if (/paga ahora/i.test(body)) signals.push("pago_urgente");
  if (!ambiguous && payment && payment.hostname !== paymentHost) {
    signals.push("dominio_pago_distinto");
  }

  return { signals, review: truncated || ambiguous };
}

function decide(
  observed: ReturnType<typeof observe>,
  predictions: Prediction,
  consent: Config["consent"],
) {
  if (observed.review) return "review";
  if (predictions.fraud || observed.signals.length > 0) return "alert";
  if (predictions.instructions) return "review";
  if (predictions.commercial)
    return consent === "opted_in" ? "group" : "review";
  return "allow";
}

type Details = {
  referencia: string;
  signals: z.infer<typeof signal>[];
  consent: Config["consent"];
};
type FilterResult =
  | { decision: "duplicate"; referencia: string }
  | (Details & {
      decision: "pending";
      estado: "sin evaluar";
      predictions: null;
    })
  | (Details & {
      decision: ReturnType<typeof decide>;
      estado: "evaluado";
      predictions: Prediction;
    });

async function evaluate(predict: Predict, text: string, timeoutMs: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    const parsed = prediction.safeParse(
      await Promise.race([
        predict?.(text, controller.signal, timeoutMs),
        timeout,
      ]),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function requireAutocommit(database: Database) {
  if (database.inTransaction) throw new Error("tracking requires autocommit");
}

function begin(database: Database, referencia: string) {
  requireAutocommit(database);
  database.run(
    "CREATE TABLE IF NOT EXISTS delivery (referencia TEXT PRIMARY KEY, delivered INTEGER NOT NULL CHECK (delivered IN (0, 1))) STRICT",
  );
  const inserted = database
    .query("INSERT OR IGNORE INTO delivery VALUES (?, 0)")
    .run(referencia);
  const delivered = () =>
    database
      .query("SELECT 1 FROM delivery WHERE referencia = ? AND delivered = 1")
      .get(referencia) !== null;
  return { database, fresh: inserted.changes === 1, delivered };
}

export async function filterMessage(
  input: unknown,
  predict: Predict,
  ports: Ports,
  options: unknown = {},
): Promise<FilterResult> {
  const parsed = message.parse(input);
  const { consent, paymentHost, timeoutMs, tracking } =
    configuration.parse(options);
  const referencia = tracking?.referencia ?? `evt_${crypto.randomUUID()}`;
  const state = tracking && begin(tracking.database, referencia);
  const duplicate: FilterResult = { decision: "duplicate", referencia };
  if (state?.delivered()) return duplicate;
  const recibido = new Date().toISOString();
  const observed = observe(parsed, paymentHost);
  const predictions = await evaluate(predict, parsed.text, timeoutMs);
  if (state) requireAutocommit(state.database);
  const { signals } = observed;
  const details = { referencia, signals, consent };
  const envelope = {
    version: 1,
    referencia,
    canal: parsed.channel,
    recibido,
    motivos: signals,
  };
  if (!predictions) {
    if (state?.delivered()) return duplicate;
    if (!state || state.fresh) {
      deliverEvent(
        {
          ...envelope,
          estado: "sin evaluar",
          categoria: "pendiente",
          aviso: "revision",
        },
        ports,
      );
    }
    return {
      ...details,
      decision: "pending",
      estado: "sin evaluar",
      predictions,
    };
  }
  const decision = decide(observed, predictions, consent);
  const evaluated = { ...envelope, estado: "evaluado" };
  let alert: string | undefined;
  if (decision === "alert")
    alert = renderEvent({
      ...evaluated,
      categoria: "posible_fraude",
      aviso: "inmediato",
    });
  if (decision === "review")
    alert = renderEvent({
      ...evaluated,
      categoria: "revision",
      aviso: "revision",
    });

  if (state) {
    // Commit the claim before a callback that may display and then fail.
    const claim = state.database
      .query(
        "UPDATE delivery SET delivered = 1 WHERE referencia = ? AND delivered = 0",
      )
      .run(referencia);
    if (claim.changes !== 1) return duplicate;
  }
  if (alert !== undefined) ports.alert(alert);
  return { ...details, decision, estado: "evaluado", predictions };
}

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
