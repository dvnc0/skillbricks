# SkillBricks

Read `README.md` for what this is. Rules that the code relies on:

- Every feature is an entry in `src/core/ops.ts`. The CLI is generated from it and the app may only call it. `tests/unit/cli.test.ts` fails if either side is missing an operation.
- `src/core` and `src/cli` never import Electron. `src/renderer` imports only types from `src/core`.
- Anything an agent under test can see (arguments, environment, paths, files, prompt) must be the same in both arms apart from the skill folder, and must not hint at a test. Change `src/core/claude.ts`, `config.ts` or `runner.ts` with that in mind.
- Every suite field needs a `.describe()` and every rule an entry in `src/core/rules.ts`: the in-app help and `skillbricks guide` are generated from them.
- `buildReport` and `scoreRun` stay pure: `verify` recomputes them and compares.
- `tests/fixtures/fake-claude.mjs` stands in for the CLI. When the real CLI surprises you, teach the fake the same behaviour.
- Tests never call the real `claude`, open a port, or touch the home folder.

Before finishing: `npm run check` and `npm run e2e`.
