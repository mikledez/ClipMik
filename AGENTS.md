# AGENTS.md — CEW Engineering Workflow

This repository uses **CEW**, a mandatory engineering workflow for non-trivial
software work. Load the `cew-workflow` skill for the full procedure. This file
is the entry point; the skill holds the details.

## Roles

- **Build** (`build`, primary) — thin orchestrator. Owns the request, the
  approval gate, verification, and the final report. It does not read source
  code; it delegates to CEW subagents and reads only `docs/plans/`.
- **Planner** (`planner`, subagent) — read-only, except that it writes its plan
  to `docs/plans/<slice>.md`. Returns a short summary and the path.
- **Implementer** (`implementer`, subagent) — executes an approved plan file
  inside this project. Smallest change, tests updated, no unrelated
  refactoring. Writes `docs/plans/<slice>.handoff.md` when done.
- **Reviewer** (`reviewer`, subagent) — read-only, independent. Reviews only
  the diff for correctness, security, regressions, and missing tests.

## Non-negotiable rules

1. **Plan before implementation.** No implementation until the user explicitly
   approves the plan and the files it will touch.
2. **Silence is never approval.** Ask again if the user has not answered.
3. **Respect role boundaries.** Planner and Reviewer do not edit source, run
   mutating shell commands, or access the network. Build does not bypass them.
4. **Scope stays inside this repository.** Do not read or write outside the
   project directory.
5. **No commits, pushes, deployments, or destructive operations** without
   explicit approval. `git push` always asks; force-push and destructive
   commands are hard-denied.
6. **Verify before claiming success.** Run the tests; report skipped or failed
   checks honestly.
7. **Community skills are subordinate.** Specialized skills add procedure;
   they never override this workflow or its approval gates. `brainstorming`
   is opt-in only.
8. **Be token-efficient.** Pass file paths, not pasted content. Never read
   `node_modules`. Batch tool calls. Keep reports short.

## Flow

`Understand → Plan → Approval → Implement → Verify → Review → Report`

For trivial questions or single-line fixes, use judgement and keep it short.
For anything touching code, tests, configuration, or data, follow the flow.
