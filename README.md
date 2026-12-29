# SkillBricks

Finds out whether a Claude skill actually helps. SkillBricks gives the same task to several fresh Claude Code agents, some with the skill and some without, and none of them told why. It grades the work, compares cost and quality, and gives you a report card you can open up down to a single agent's transcript.

There is a desktop app and a CLI. Both are generated from one table of operations (`src/core/ops.ts`), so each can do everything the other can. They share results: an experiment started in one shows up in the other.

## Start

Needs Node 22.12 or later, and [Claude Code](https://code.claude.com/docs) signed in.

```bash
npm ci
npm run dev                        # the app

npm run build                      # the CLI
npm link                           # optional: puts `skillbricks` on your PATH
skillbricks doctor
skillbricks lint examples/release-notes
skillbricks suite generate examples/release-notes   # Claude drafts tasks, checks and a rubric
skillbricks run examples/release-notes              # spends money: starts the agents
skillbricks report <id>
skillbricks inspect <id> <run>
skillbricks verify <id>
```

Every command takes `--json` (before the command name). Exit codes: 0 fine, 1 findings or a skill that hurts, 2 the command itself failed.

### Install on Debian or Ubuntu

```bash
npm run package:deb
sudo apt install ./release/skillbricks_*_amd64.deb
```

This adds SkillBricks to the applications menu. In a terminal, `skillbricks` alone opens the app and `skillbricks <command>` is the CLI, with no separate Node needed. Every CI run also attaches the package as `skillbricks-deb`. The icon is drawn in `build/icon.svg`; run `scripts/make-icons.sh` after changing it.

## What gets tested

| Layer           | Like                      | Model needed | What it does                                                                              |
| --------------- | ------------------------- | ------------ | ----------------------------------------------------------------------------------------- |
| Structure       | Linting                   | No           | Frontmatter fields, types, allowed values, name, description length and trigger wording   |
| Static analysis | Compiler, dead code       | No           | Broken references, forgotten files, script syntax, unused arguments, credentials          |
| Script tests    | Unit tests                | No           | Runs bundled scripts with set input and compares output, optionally twice for determinism |
| Checks          | Integration tests         | No           | Inspects what each agent produced: files, JSON Schema, commands, tools used               |
| Rubric          | Code review               | Yes          | A judge scores what a program cannot, one submission at a time                            |
| Comparison      | A/B test                  | No           | Permutation test on scores, pass-rate intervals, cost and time ratios                     |
| Verify          | Proof, reproducible build | No           | Recomputes everything from sealed evidence                                                |

## How the test stays blind

- Each agent is its own `claude -p` process, not a subagent of a session that knows what is going on.
- Both arms get identical arguments, prompt and environment. The only difference is a folder in `.claude/skills`.
- Personal settings, skills, plugins, CLAUDE.md and memory are left out. Environment variables that name this app or a test runner are removed.
- Workspaces have ordinary names under `~/.cache/workspaces`. The suite (`evals/`) is never copied in.
- Prompts are scanned before a run for wording that gives it away.
- Transcripts are scanned afterwards. An agent that mentions being tested, reaches another run, or finds the skill when it should not have it is left out of the comparison, and the report says so.
- The judge is not told that there are two arms, and mentions of the skill are removed from what it reads.

Two limits. Claude Code shares summaries of an agent's reasoning, not all of it, so a clean result means "no sign of awareness", not proof of none. And agents run as you, with your file access: blindness checks notice an agent that wanders, they do not stop it. Only run suites and skills you trust.

## Suites

A suite lives in the skill at `evals/skillbricks.yaml`.

```yaml
version: 1
name: release-notes
runs: 5 # per task, per arm
model: sonnet
tasks:
  - id: from-file
    prompt: Write release notes for 2.4.0 from changes.txt into NOTES.md
    files:
      changes.txt: |
        feat: export to CSV
        chore: bump deps
    checks:
      - { type: file_exists, path: NOTES.md, required: true }
      - { type: file_not_matches, path: NOTES.md, pattern: bump deps }
    rubric:
      - { id: reader, criterion: Each line says what changed for someone using the product }
  - id: near-miss
    should_trigger: false # the skill should stay out of this one
    prompt: Explain what changes.txt says about CSV
    checks:
      - { type: response_matches, pattern: '[Cc][Ss][Vv]' }
script_tests:
  - name: groups features
    run: [python3, scripts/group.py]
    stdin: 'feat: export to CSV'
    expect: { stdout_matches: 'Added:' }
```

Check types: `file_exists`, `file_absent`, `file_equals`, `file_contains`, `file_matches`, `file_not_matches`, `file_unchanged`, `only_changes`, `json_schema`, `response_matches`, `response_not_matches`, `tool_used`, `tool_not_used`, `command`.

With 5 runs per arm, only a fairly consistent gap can be told apart from chance. The report says when that is the case; add runs to settle it.

Agents run unattended, so a tool that would normally ask for permission is refused. If a skill runs scripts, allow them with `allowed_tools` in the suite, for example `Bash(python3 *)`. It applies to both arms. The report says when agents were refused something.

`suite init` writes a template with `<<blanks>>` to fill in; the experiment will not run while any are left. To change your mind, use Cancel or Start over in the app, or `skillbricks suite delete <skill>`.

For a step-by-step walkthrough and every field with its allowed values, press Help in the app or run `skillbricks guide` (`--topic start` for the walkthrough alone).

## Seeing what happened

Nothing is only summarised. `skillbricks lint` lists every rule with its result, and `skillbricks report <id> --details` adds the rules, script tests, setup, frozen plan and activity log to the report card. `skillbricks inspect` shows one agent, including what the judge was sent. The raw files are under `SKILLBRICKS_HOME`. The app shows all of this on the experiment page, under Behind the results and in each agent's tabs.

## Settings

| Variable                 | Default               | Use                                      |
| ------------------------ | --------------------- | ---------------------------------------- |
| `SKILLBRICKS_HOME`       | `~/.skillbricks`      | Results                                  |
| `SKILLBRICKS_WORKSPACES` | `~/.cache/workspaces` | Where agents work. Agents see this path. |
| `SKILLBRICKS_CLAUDE_BIN` | `claude` on the PATH  | Another Claude Code binary               |

## Development

```bash
npm run check    # format, lint, types, unit tests
npm run e2e      # build, then drive the real app with a fake claude
```

The e2e tests cost nothing and need no key. Each one uses its own temporary profile and data folder and no port is opened, so they can run in several git worktrees at once. A new worktree needs its own `npm ci`. On a machine without a display, use `xvfb-run npm run e2e`.

## License

[Unlicense](LICENSE): public domain. Do what you like with it.
