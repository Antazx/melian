# Promote verified artifacts without rebuilding

Integration into main produces a candidate for each affected product. Publication requires explicit approval of the verified artifact by digest because rebuilding from the same commit can change the bytes users receive. Retain previous verified artifacts for rollback after checking compatibility and known vulnerabilities.

## Consequences

- Version the filter and demo independently using semantic tags such as `filter-v0.1.0` and `demo-v0.1.0`. Target GitHub Releases for the filter and GitHub Pages for the demo if available at no additional cost.
- Bind each artifact to its source revision, runtime, dependencies, build configuration, validation evidence and applicable model revisions. Distribute model weights separately and verify their integrity before use.
- Restore the previous static site by digest. For the filter, provide the compatible earlier executable and downgrade instructions. Never silently replace an installed executable.
