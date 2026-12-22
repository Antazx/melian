---
name: melian-testing
description: Design and run Melian behavior tests with Bun Test, React Testing Library and Playwright, including accessibility, offline demo flows and retry regressions.
---

# Choose the smallest test that observes the behavior

Use the repository's existing runners and pinned dependencies. Separate
proposed checks from results when a runner is missing. Use synthetic data,
fixed model responses and an isolated clock. Never depend on an inbox.

- Bun Test: feed a public entry point a fixture and compare with a
  hand-written expected event and permitted effects. Cover a changed payment
  domain, consented promotion, urgent SMS, truncation and invalid inference.
  Change one signal at a time. Exercise the real validator and policy.
- Integration: simulate failure after queuing, restart and retry. Observe
  one delivered notification for the event. Force a false negative with a
  sentinel and follow the isolation checks in the security skill.
- React Testing Library: query by role and accessible name, interact with
  user events and await visible changes. Check focus restoration, keyboard
  access and status text. Avoid assertions on component state or CSS classes.
- Playwright: use a fresh context and a local static build. Block external
  requests from the start and record attempted requests, including failures.
  Block service workers when intercepting network requests. After loading,
  go offline, analyze one item, filter all, return to the list and reset.
  Check results against release fixtures and verify zero external attempts.
  Exercise the widths in AGENTS.md. Run axe-core where configured and also
  check keyboard navigation manually. Never send a real notification.

Reproduce a regression before changing code. Report the failing fixture,
expected and observed behavior, runner and coverage gaps. Keep screenshots,
traces and exceptions free of private payloads.
