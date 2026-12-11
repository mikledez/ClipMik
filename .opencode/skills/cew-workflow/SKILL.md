---
name: cew-workflow
description: Standard engineering workflow for planning, implementing, testing, and reviewing software changes.
---

# CEW Engineering Workflow

Use this workflow for non-trivial software tasks. The repository root
`AGENTS.md` makes it mandatory and is the entry point; this skill holds the
detailed procedure.

Community skills provide specialized procedures inside a phase. They never
override this workflow, its approval gates, or `AGENTS.md`.

## Phase 1: Understand
- Restate the requested outcome.
- Inspect the repository before proposing changes.
- Identify relevant files, dependencies, and existing conventions.
- Ask for clarification when a requirement materially affects the implementation.

## Phase 2: Plan
- Delegate repository exploration and planning to the `planner` subagent.
- Identify the smallest viable implementation.
- Define acceptance criteria and tests.
- Identify security, compatibility, and regression risks.

## Phase 3: Approval
- Present the plan and affected files.
- Wait for approval before substantial implementation.
- Never interpret silence as approval.

## Phase 4: Implement
- Delegate implementation to the `implementer` subagent after approval.
- Do not let a skill or subagent start implementation before the approval gate.
- Keep changes scoped to the approved task.
- Do not rewrite unrelated components.
- Do not introduce dependencies without justification.

## Phase 5: Verify
- Run relevant tests, type checks, and linting.
- Inspect the Git diff.
- Report failed, skipped, or unavailable checks honestly.

## Phase 6: Review
- Use the independent `reviewer` subagent for meaningful changes.
- Fix confirmed issues.
- Re-run relevant tests after fixes.

## Phase 7: Report
Summarize:
- What changed
- Why it changed
- Files affected
- Tests and results
- Review findings
- Remaining risks
- Suggested next step

## Skill precedence
- `cew-workflow` defines the process and the approval gates.
- Specialized skills (TDD, debugging, planning, review, frontend, React) add
  procedures inside a phase; they do not change the phase order or the gates.
- `brainstorming` is opt-in. Use it only when the user explicitly asks to
  explore a design; it must not auto-activate for ordinary engineering tasks.
- If a skill conflicts with this workflow or `AGENTS.md`, this workflow wins.

## Safety
- Never expose secrets or print environment-file contents.
- Never commit, push, deploy, or delete important data without explicit approval.
- Do not run unfamiliar scripts or install dependencies without inspecting and explaining them first.
- Keep reads and changes inside this project directory. Access outside it is
  blocked by configuration; ask the user if external context is genuinely needed.
- Do not use shell, scripts, or nested tool calls to bypass a permission rule
  or one of these gates.
