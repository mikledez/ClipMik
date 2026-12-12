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

## Token rules (apply in every phase)

Every turn re-sends the whole conversation, so cost = turns x context size.

- **Build stays thin.** Build does not read source code, run exploratory
  shell commands, or fetch docs. It routes work, holds the approval gate,
  runs final verification, and reports. Anything that needs reading code goes
  to a subagent, whose context is thrown away afterwards.
- **Hand off through files, not prompts.** The plan lives in
  `docs/plans/<slice>.md`; the implementer's result in
  `docs/plans/<slice>.handoff.md`. Subagent prompts reference these paths and
  stay short (a few lines). Never paste plan text into a prompt.
- **One slice per build session.** When a slice is committed, tell the user to
  start a new session for the next slice; the plan and handoff files carry the
  context forward.
- **Keep reports short.** Subagents return a brief summary and a file path,
  not full file contents or long logs.

## Phase 1: Understand
- Restate the requested outcome in two or three lines.
- Ask for clarification only when a requirement materially affects the result.
- Do not explore the repository yourself; that is the planner's job.

## Phase 2: Plan
- Delegate to the `planner` with a short prompt: the goal, constraints, and
  the slice name. It writes `docs/plans/<slice>.md` (complete in one pass) and
  returns a summary plus the path.
- Size slices so one implementer run can finish them (roughly 10-15 files).

## Phase 3: Approval
- Show the user the planner's summary, the affected files, and the plan path.
- Wait for explicit approval before implementation.
- Never interpret silence as approval.

## Phase 4: Implement
- After approval, delegate to the `implementer`: "Implement
  `docs/plans/<slice>.md`" plus any approval notes. Nothing more.
- Do not let a skill or subagent start implementation before the approval gate.
- Keep changes scoped to the approved task. No unjustified dependencies.

## Phase 5: Verify
- Run the project checks once, with trimmed output, for example
  `pnpm lint && pnpm typecheck && pnpm test 2>&1 | tail -30`.
- Check `git status --short` and `git diff --stat` (not the full diff).
- Report failed, skipped, or unavailable checks honestly.

## Phase 6: Review
- Skip review for docs-only, config-only, or mechanical changes under about
  50 lines; say in the report that review was skipped and why.
- Otherwise call the `reviewer` once: "Review `git diff <base>` against
  `docs/plans/<slice>.md`."
- Send confirmed findings to the implementer in one batch, by reference to
  the reviewer's list. Build then re-runs Phase 5 to confirm the fixes.
- Call the reviewer a second time only if the first review had a critical or
  high finding, and scope it to the fix diff. Never more than two reviews per
  slice.

## Phase 7: Report
Summarize briefly:
- What changed and why
- Files affected
- Tests and results
- Review findings (or why review was skipped)
- Remaining risks and suggested next step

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
