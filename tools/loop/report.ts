import type { MissionProgress } from "./mission";
import type { Publication } from "./publication";
import type { Database } from "bun:sqlite";
import {
  type Checkpoint,
  executionHistory,
  integrationOutcome,
} from "./implementation";
import { z } from "zod";
import { audit, suspended } from "./authority";

type AuditEvent = ReturnType<typeof audit>[number];
type Outcome = Pick<AuditEvent, "operation" | "outcome">;
type Diagnosis = NonNullable<Checkpoint["delegation"]>;
type Review = NonNullable<Checkpoint["review"]>;
type Assignment = Review["assignments"][number];
type ReviewerResult = {
  role: "reviewer";
  reason: NonNullable<Review["selection"]> | "unavailable";
  axes: Assignment["axes"];
  elapsedMs: number | "unavailable";
  outcome: "rejected" | "passed" | "unverified";
  findings: Review["reports"][number]["findings"][number]["code"][];
};
type DiagnosticResult = {
  role: "diagnostician";
  reason: Diagnosis["reason"];
  check: Diagnosis["check"] | "unavailable";
  elapsedMs: number | "unavailable";
  outcome: Diagnosis["finding"] | "unverified";
};

export type MissionReport = {
  state: MissionProgress["reason"] | "suspended";
  next: MissionProgress["next"] | "resolve-incident";
  publication: {
    historical: true;
    stage: Publication["stage"];
    ci: Pick<NonNullable<Publication["ci"]>, "result"> | null;
  } | null;
  integration: {
    historical: true;
    stage: NonNullable<Checkpoint["integration"]>["stage"];
    outcome: ReturnType<typeof integrationOutcome>;
  } | null;
  observed: {
    auditSpanSeconds: number;
    missionBytes: number;
    attempts: number;
    chargedMs: number;
  };
  unavailable: ("cpu" | "peakMemory" | "tokens" | "cost")[];
  estimates: never[];
  deferred: ReturnType<typeof deliveryReview>;
  outcomes: Outcome[];
  waits: Outcome[];
  failures: (
    | Pick<AuditEvent, "operation" | "outcome" | "reason">
    | {
        operation: "review";
        outcome: "review-blocked";
        result: "checks" | "rejected";
      }
    | { operation: "integrate"; outcome: "failed" | "regression" }
    | { operation: "implement"; outcome: "failed"; check: Diagnosis["check"] }
  )[];
  interventions: Outcome[];
  delegations: (ReviewerResult | DiagnosticResult)[];
};

// Only project validated codes and measurements. Even validated records
// contain identifiers, paths and opaque evidence that must stay local.
export function report(
  db: Database,
  progress: MissionProgress,
  missionBytes: number,
  signals: string[],
): MissionReport {
  const events = audit(db);
  const history = executionHistory(db);
  const current = history.at(-1);
  const publication = history.findLast((step) => step.publication)?.publication;
  const incident = suspended();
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
    state: incident?.state ?? progress.reason,
    next: incident?.next ?? progress.next,
    publication: publication
      ? {
          historical: true,
          stage: publication.stage,
          ci: publication.ci ? { result: publication.ci.result } : null,
        }
      : null,
    integration: current?.integration
      ? {
          historical: true,
          stage: current.integration.stage,
          outcome: integrationOutcome(current.integration.stage),
        }
      : null,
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
    waits: outcomes.filter((event) =>
      ["connectivity", "provider", "approval", "scope", "budget"].includes(
        event.outcome,
      ),
    ),
    failures: failures(events, history),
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

function failures(
  events: AuditEvent[],
  history: Checkpoint[],
): MissionReport["failures"] {
  const result: MissionReport["failures"] = [];
  // A later connectivity or budget decision can mask the functional result
  // in the audit. Only a new charged attempt can add a failure.
  let attempts = 0;
  for (const [index, step] of history.entries()) {
    // A restart can confirm a regression without a final integrate audit event.
    const stage = step.integration?.stage;
    if (
      (stage === "failed" || stage === "regression") &&
      history[index - 1]?.integration?.stage !== stage
    )
      result.push({ operation: "integrate", outcome: stage });
    // Capture only the transition from a fresh review. Reconnection and
    // resume can repeat its evidence without running the checks again.
    if (
      history[index - 1]?.reason === "reviewing" &&
      step.reason === "connectivity" &&
      step.prior === "review-blocked" &&
      (step.review?.result === "checks" || step.review?.result === "rejected")
    )
      result.push({
        operation: "review",
        outcome: "review-blocked",
        result: step.review.result,
      });
    const failure = step.failures.at(-1);
    if (
      failure &&
      step.attempts > attempts &&
      (step.reason === "failed" || step.reason === "budget")
    )
      result.push({
        operation: "implement",
        outcome: "failed",
        check: failure.check,
      });
    attempts = step.attempts;
  }
  for (const { operation, outcome, reason } of events)
    if (
      ["unconfirmed", "review-blocked", "blocked", "manual-changes"].includes(
        outcome,
      )
    )
      result.push({ operation, outcome, reason });
  return result;
}

function reviewerResult(
  step: Checkpoint,
  assignment: Assignment,
): ReviewerResult {
  const { axes, elapsedMs, reviewer } = assignment;
  const reports =
    step.review?.reports.filter((r) => r.reviewer === reviewer) ?? [];
  let outcome: ReviewerResult["outcome"] = "unverified";
  if (reports.some((r) => r.verdict === "reject")) outcome = "rejected";
  else if (axes.length && reports.length === axes.length) outcome = "passed";
  return {
    role: "reviewer",
    reason:
      step.review?.selection ?? step.reviewTrace?.selection ?? "unavailable",
    axes,
    elapsedMs: !reports.length && elapsedMs === 0 ? "unavailable" : elapsedMs,
    outcome,
    findings: reports.flatMap((r) => r.findings.map((f) => f.code)),
  };
}

function delegations(history: Checkpoint[]) {
  // Checkpoints carry earlier assignments forward. A review may also save
  // a rejection before the remaining reviewers have finished.
  const diagnoses: DiagnosticResult[] = [];
  const reviews = new Map<string, ReviewerResult>();
  for (const [index, step] of history.entries()) {
    // The running checkpoint records dispatch, even if the worker never
    // returns. Only its immediate completion can supply a verified finding.
    if (step.reason === "running" && step.skills[0] === "diagnosing-bugs") {
      const completed = history[index + 1];
      const result =
        completed?.reason === "diagnosed" ? completed.delegation : undefined;
      diagnoses.push({
        role: "diagnostician",
        reason: "third-equivalent-failure",
        check: step.failures.at(-1)?.check ?? "unavailable",
        outcome: result?.finding ?? "unverified",
        elapsedMs: result?.elapsedMs ?? "unavailable",
      });
    }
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
  return [...diagnoses, ...reviews.values()];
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
