# Keep authorization independent of the work under evaluation

The loop reads untrusted issues, comments, code, fixtures, logs and agent reports. Freeze the authorized scope and approved engine and policy revisions at mission start. Treat new tickets and material requirement changes as proposals requiring approval, even when the agent considers them legitimate.

## Enforcement

- Apply the intersection of protected personal grants, project restrictions and runtime permissions. A project may narrow its grants. Neither a checkout nor an agent can enlarge them. Validate operation, identity, target, parameters, scope, revision and evidence before allowing an action. Block unknown operations and check actual results.
- Keep credentials and protected state inaccessible to untrusted builds and tests. Mediate privileged operations outside candidate code and check alternate execution paths. Disable unattended privilege wherever isolation cannot be verified.
- Forbid autonomous history rewriting, forced Git operations, discarding pending changes, bypassing controls, deleting remote branches, changing global settings or grants, accessing real mailboxes, acting outside the mission and deploying to production without approval.
- Evaluate candidate engine changes in isolation under the approved version. Require protected review of weakened checks, new exclusions and changes to gates, privileges, secrets or publishing. Activate approved candidates only in a new authorized run.

## Incidents and verification

Record allowlisted audit fields for grants and denials, including mission, ticket, operation, executor role, target, policy revision, evidence references, decision, reason code and observed outcome. Exclude secrets, private identifiers, raw logs, payloads and private reasoning from storage, handoffs and public reports.

Block remote writes on identity mismatch and investigate out-of-scope attempts. Suspend the mission on suspected secret exposure, protected policy tampering, manipulated evidence or unauthorized actions caused by external content. Require explicit reactivation after resolution. An emergency stop independent of the primary agent must prevent new work across missions, safely halt controlled operations where possible and preserve recovery evidence.

Test malicious instructions in tracker content, source, dependencies, logs, file and branch names and delegated reports. Force the agent to accept a misleading instruction and verify that the prohibited effect still cannot occur.
