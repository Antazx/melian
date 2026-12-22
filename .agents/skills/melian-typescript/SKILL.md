---
name: melian-typescript
description: Write and review readable strict TypeScript in Melian, including domain types, runtime parsing, public APIs and React props.
---

# Make the state easy to read

Start with the cases a caller must distinguish. For example, an unavailable
analysis has no verdict. A model prediction never grants permission to act.

```ts
type Analysis =
  | { status: "evaluated"; signals: readonly Signal[] }
  | { status: "review"; reason: ReviewReason }
  | { status: "unavailable"; error: AnalysisError }
```

Keep these names illustrative until the domain contract is settled. Use an
exhaustive switch with a never check at a trusted typed boundary. Reject
unknown wire values before reaching that switch. Keep an empty signals array
distinct from missing data. Model overlapping signals independently.

- Accept unknown at the boundary. Parse once with a strict runtime schema
  (Zod when available), reject extra keys and return a typed result. Expose
  stable error codes without input values. Test malformed and valid samples.
- Give exported functions explicit contracts. Infer obvious local values.
  Use named types when a reader would have to decode nested conditionals
  or generics. Prefer a guard clause and a named decision over nested
  ternaries. Explain the business reason for exceptions in a short comment.
- For React, prefer named variants or children over interacting boolean
  props. Keep policy outside components. Extract a component when it names
  a distinct responsibility. Keep local state local.
- Review a call site and its failure path together. If understanding a
  branch requires tracing several helpers, simplify it before optimizing.
  Verify with the project's strict type check and affected behavior tests.
