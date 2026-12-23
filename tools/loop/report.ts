import type { Database } from "bun:sqlite";
import { type Checkpoint, executionHistory } from "./implementation";
import { z } from "zod";
import { audit, suspended } from "./authority";

// Only project validated codes and measurements. Even validated records
// contain identifiers, paths and opaque evidence that must stay local.
export function report(
  db: Database,
  state: string,
  missionBytes: number,
  signals: string[],
) {
  const events = audit(db);
  const history = executionHistory(db);
  const current = history.at(-1);
  const { span } = z
    .strictObject({ span: z.int().nonnegative() })
    .parse(
      db
        .query("SELECT max(recorded_at)-min(recorded_at) AS span FROM audit")
        .get(),
    );
  const outcomes = events.map(({ operation, outcome }) => ({
    operation,
    outcome,
  }));
  return {
    state: suspended()?.state ?? state,
    observed: {
      auditSpanSeconds: span,
      missionBytes,
      attempts: current?.attempts ?? 0,
      chargedMs: current?.elapsedMs ?? 0,
    },
    unavailable: ["cpu", "peakMemory", "tokens", "cost"],
    estimates: [],
    deferred: deliveryReview(signals),
    outcomes,
    failures: events
      .filter(
        (event) =>
          event.decision === "deny" ||
          [
            "unconfirmed",
            "failed",
            "review-blocked",
            "budget",
            "blocked",
            "manual-changes",
            "scope",
          ].includes(event.outcome),
      )
      .map(({ operation, outcome, reason }) => ({
        operation,
        outcome,
        reason,
      })),
    interventions: outcomes.filter((event) =>
      [
        "pause",
        "stop",
        "resume",
        "recover",
        "emergency-stop",
        "reactivate",
      ].includes(event.operation),
    ),
    delegations: delegations(history),
  };
}

type Assignment = NonNullable<Checkpoint["review"]>["assignments"][number];

function reviewerResult(step: Checkpoint, assignment: Assignment) {
  const { axes, elapsedMs, reviewer } = assignment;
  const reports =
    step.review?.reports.filter((r) => r.reviewer === reviewer) ?? [];
  let outcome = "unverified";
  if (reports.some((r) => r.verdict === "reject")) outcome = "rejected";
  else if (axes.length && reports.length === axes.length) outcome = "passed";
  return {
    role: "reviewer",
    reason:
      step.review?.selection ?? step.reviewTrace?.selection ?? "unavailable",
    axes,
    elapsedMs,
    outcome,
    findings: reports.flatMap((r) => r.findings.map((f) => f.code)),
  };
}

function delegations(history: Checkpoint[]) {
  // Checkpoints carry earlier assignments forward. A review may also save
  // a rejection before the remaining reviewers have finished.
  const diagnoses = new Map<number, NonNullable<Checkpoint["delegation"]>>();
  const reviews = new Map<string, ReturnType<typeof reviewerResult>>();
  for (const step of history) {
    if (step.delegation && step.reason === "diagnosed")
      diagnoses.set(step.attempts, step.delegation);
    const review = step.review ?? step.reviewTrace;
    for (const assignment of review?.assignments ?? []) {
      // A budget stop can retain only timings after a recorded rejection.
      if (
        !step.review &&
        reviews.get(assignment.reviewer)?.outcome === "rejected"
      )
        continue;
      reviews.set(assignment.reviewer, reviewerResult(step, assignment));
    }
  }
  return [
    ...Array.from(
      diagnoses.values(),
      ({ reason, check, finding, elapsedMs }) => ({
        role: "diagnostician",
        reason,
        check,
        outcome: finding,
        elapsedMs,
      }),
    ),
    ...reviews.values(),
  ];
}

// Version delivery decisions here until #18 owns the review. No signal
// changes a grant, starts a worker or waives a safety or CI requirement.
const deferred = [
  {
    capability: "extraction",
    signal: "--second-consumer",
    trigger: "A second project requests a concrete shared workflow",
    reason: "Melian is the only known consumer",
    nextReview: "2026-12-30",
  },
  {
    capability: "concurrency",
    signal: "--repeated-waits",
    trigger: "Independent ready tickets repeatedly wait for the serial runner",
    reason: "No repeated queue delays measured in the supervised pilot",
    nextReview: "2026-12-30",
  },
  {
    capability: "provider-interface",
    signal: "--second-provider",
    trigger: "A second agent, tracker or CI provider is required",
    reason: "The pilot uses one of each",
    nextReview: "2026-12-30",
  },
  {
    capability: "scheduled-recovery",
    signal: "--unattended-recovery",
    trigger: "Manual recovery is proven and unattended runs are needed",
    reason: "Recovery has only been exercised in supervised fixtures",
    nextReview: "2026-12-30",
  },
  {
    capability: "distribution-or-dashboard",
    signal: "--local-limit",
    trigger:
      "A measured capacity limit, distribution constraint or usability need emerges",
    reason: "No such limitation has been established",
    nextReview: "2026-12-30",
  },
];

function deliveryReview(signals: string[]) {
  if (
    new Set(signals).size !== signals.length ||
    signals.some((signal) => !deferred.some((item) => item.signal === signal))
  )
    throw Error();
  const today = new Date(Date.now()).toISOString().slice(0, 10);
  return deferred.map((item) => {
    const triggered = signals.includes(item.signal);
    return {
      ...item,
      decision: "defer",
      reviewedOn: "2026-12-23",
      triggered,
      due: triggered || today >= item.nextReview,
    };
  });
}
