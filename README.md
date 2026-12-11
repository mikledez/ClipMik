# StreamCut / CEW workspace

This repository is the **CEW** (Contractor Engineering Workflow) configuration
workspace for the StreamCut project. It currently contains the engineering
process — agents, skills, permissions — and documentation. Application code
lives in the StreamCut project itself; it is not implemented here.

CEW makes an AI coding session behave like a small engineering team:

| Role | Agent | Mode | Responsibility |
| --- | --- | --- | --- |
| Orchestrator | `build` | primary | Owns the request, approval gate, delegation, and final report |
| Planner | `planner` | subagent | Read-only analysis and implementation plan |
| Implementer | `implementer` | subagent | Executes the approved plan inside this project |
| Reviewer | `reviewer` | subagent | Independent, read-only review of completed changes |

## Starting OpenCode

Open a terminal in this directory and run:

```sh
opencode
```

`build` is the default agent. The root `AGENTS.md` establishes the workflow;
the `cew-workflow` skill holds the detailed procedure. To force a specific
agent, select it in the client or pass it explicitly, for example
`opencode run --agent plan`.

The configured default coding model is **DeepSeek V4.1 Flash**
(`opencode/deepseek-v4.1-flash-free`). **MiMo** (`opencode/mimo-v2.6-flash-free`)
is an optional secondary model; select it per session rather than changing the
default. Model IDs are verified against `opencode models`; do not guess IDs.

## The engineering workflow

`Understand → Plan → Approval → Implement → Verify → Review → Report`

1. **Understand** — restate the outcome, inspect the repository, ask when a
   requirement materially changes the work.
2. **Plan** — the Planner returns files, steps, risks, tests, and acceptance
   criteria.
3. **Approval** — the plan and affected files are presented to the user. Work
   does not start until approval is explicit; silence is not approval.
4. **Implement** — the Implementer applies the smallest change that satisfies
   the plan. Edits are limited to this project.
5. **Verify** — run tests, type checks, and linting; inspect the diff.
6. **Review** — the Reviewer inspects the completed change independently.
7. **Report** — what changed, why, files affected, test results, review
   findings, remaining risks, next step.

Hard limits enforced by configuration: no `git push`, no `git reset --hard`,
no `git clean`, no `rm -rf`, no `sudo`, no access outside the project
directory, and no navigation of `.env` secrets by read-only agents. Commits
and other shell commands require explicit approval.

## Skills

Project skills are discovered from `.opencode/skills/` and the compatibility
directory `.agents/skills/`:

- `cew-workflow` — **the process definition**. Start here.
- `brainstorming` — opt-in design exploration (auto-invocation disabled).
- `writing-plans` — planning procedure used by the Planner.
- `test-driven-development` — test-first implementation.
- `systematic-debugging` — root-cause debugging.
- `verification-before-completion` — evidence before claims.
- `requesting-code-review` — review request template for the Reviewer.
- `using-git-worktrees` — optional workspace isolation.
- `frontend-design` — visual design guidance for UI work.
- `vercel-react-best-practices` — React/Next.js performance guidance.

Precedence: `.opencode/skills/` overrides `.agents/skills/`, so a project-local
skill with the same ID replaces a vendored one. Community skills supply
specialized procedures only; `cew-workflow` and `AGENTS.md` always win on
process and approval.

`skills-lock.json` records provenance for the vendored skills under
`.agents/skills/` (upstream repository, commit, path, hash). OpenCode does not
read this file and the installed CLI has no skill-manager subcommand; it is
kept as an audit trail for manual re-vendoring. Do not delete it.

## Adding an agent

Create `.opencode/agents/<id>.md` with frontmatter:

```markdown
---
description: One line the model uses to choose this agent
mode: subagent        # primary | subagent | all
---

System prompt for the agent.
```

Add its permissions in `opencode.jsonc` under `agents.<id>.permissions`, and
allow it from `build` by appending a `subagent <id> allow` rule after the
default `subagent * deny`.

## Adding a skill

Create `.opencode/skills/<id>/SKILL.md` with `name` and `description`
frontmatter and put supporting files beside it. Keep `description` short and
specific so the model knows when to load it. To keep a skill out of automatic
advertising, set:

```yaml
metadata:
  opencode/autoinvoke: false
```

The skill remains loadable explicitly by ID.

## Repository layout

```
AGENTS.md            Workflow entry point (auto-loaded)
README.md            This file
opencode.jsonc       Agents, permissions, default model
skills-lock.json     Provenance for vendored skills
.agents/skills/      Vendored community skills
.opencode/agents/    Custom CEW agents
.opencode/skills/    Project-local skills (cew-workflow)
docs/                Specs and plans
evals/               Workflow evaluations
```

## Security limitations

OpenCode permissions are not an operating-system sandbox. `shell` runs with
the host user's authority, and its directory inference is best effort, so a
shell allowlist reduces risk but cannot prove every command is harmless. The
read-time `.env` rules do not stop a test runner or script from reading those
files itself. Skill and agent instructions are advisory prompts; only
permission rules are enforced. Keep secrets out of the repository, review
approval requests, and avoid saving broad "allow always" patterns.
