// These reminders never confer authority or change CI requirements.
const pilot = {
  decision: "defer",
  reviewedOn: "2026-12-23",
  nextReview: "2026-12-30",
} as const;

export const deferred = [
  {
    capability: "extraction",
    signal: "--second-consumer",
    trigger: "A second project requests a concrete shared workflow",
    reason: "Melian is the only known consumer",
    ...pilot,
  },
  {
    capability: "concurrency",
    signal: "--repeated-waits",
    trigger: "Independent ready tickets repeatedly wait for the serial runner",
    reason: "No repeated queue delays measured in the supervised pilot",
    ...pilot,
  },
  {
    capability: "provider-interface",
    signal: "--second-provider",
    trigger: "A second agent, tracker or CI provider is required",
    reason: "The pilot uses one of each",
    ...pilot,
  },
  {
    capability: "scheduled-recovery",
    signal: "--unattended-recovery",
    trigger: "Manual recovery is proven and unattended runs are needed",
    reason: "Recovery has only been exercised in supervised fixtures",
    ...pilot,
  },
  {
    capability: "distribution-or-dashboard",
    signal: "--local-limit",
    trigger:
      "A measured capacity limit, distribution constraint or usability need emerges",
    reason: "No such limitation has been established",
    ...pilot,
  },
] as const;
