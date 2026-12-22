# Issue tracker

Use GitHub Issues in `Antazx/melian` through `gh`. Before creating the
first issue in a session, verify `gh repo view --json nameWithOwner`
resolves to `Antazx/melian`. Stop if the target differs.

- Publish a ticket with `gh issue create`.
- Read the body with `gh issue view <n>` and comments separately with
  `gh issue view <n> --comments`.
- Use `gh issue list` to search and `gh issue edit` to update labels.
- Post the reason with `gh issue comment <n>` before `gh issue close <n>`.
- Use GitHub sub-issues and blocking dependencies when available. Otherwise
  list children in the parent and add `Part of #<parent>` and
  `Blocked by: #<n>` to the child as needed. Only open blockers count.

**PRs as a request surface: no.**

For `/wayfinder`, use a `wayfinder:map` issue and child issues labelled
`wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling` or
`wayfinder:task`. Claim the first open, unassigned, unblocked child in map
order with `gh issue edit <n> --add-assignee @me`. Comment with the result,
close the child and link the decision under `## Decisions so far` in the map.
