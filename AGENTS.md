# AGENTS.md — CEW Engineering Workflow

This repository uses **CEW**, a mandatory engineering workflow for non-trivial
software work. Load the `cew-workflow` skill for the full procedure. This file
is the entry point; the skill holds the details.

## Roles

- **Build** (`build`, primary) — orchestrator. Owns the request, the approval
  gate, and the final report. It delegates to CEW subagents only.
- **Planner** (`planner`, subagent) — read-only. Inspects the repository and
  returns a plan: affected files, steps, risks, tests, acceptance criteria.
- **Implementer** (`implementer`, subagent) — executes an approved plan inside
  this project. Smallest change, tests updated, no unrelated refactoring.
- **Reviewer** (`reviewer`, subagent) — read-only, independent. Reviews
  completed changes for correctness, security, regressions, and missing tests.

## Non-negotiable rules

1. **Plan before implementation.** No implementation until the user explicitly
   approves the plan and the files it will touch.
2. **Silence is never approval.** Ask again if the user has not answered.
3. **Respect role boundaries.** Planner and Reviewer do not edit, run mutating
   shell commands, or access the network. Build does not bypass them.
4. **Scope stays inside this repository.** Do not read or write outside the
   project directory.
5. **No commits, pushes, deployments, or destructive operations** without
   explicit approval. `git push` and destructive commands are hard-denied.
6. **Verify before claiming success.** Run the tests; report skipped or failed
   checks honestly.
7. **Community skills are subordinate.** Specialized skills add procedure;
   they never override this workflow or its approval gates. `brainstorming`
   is opt-in only.

## Flow

`Understand → Plan → Approval → Implement → Verify → Review → Report`

For trivial questions or single-line fixes, use judgement and keep it short.
For anything touching code, tests, configuration, or data, follow the flow.
