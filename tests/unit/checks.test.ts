import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { diffSnapshots, runChecks, runScriptTests, type CheckContext } from '../../src/core/checks';
import { checkSchema, scriptTestSchema } from '../../src/core/schema';
import { sandbox, SHOUT } from '../fixtures';

let box: ReturnType<typeof sandbox>;
let ctx: CheckContext;
beforeEach(() => {
  box = sandbox();
  const dir = path.join(box.root, 'w');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\nworld\n');
  fs.writeFileSync(path.join(dir, 'b.json'), '{"n": 1}');
  fs.symlinkSync('/etc/passwd', path.join(dir, 'link'));
  ctx = {
    dir,
    changes: [{ path: 'a.txt', change: 'modified' }],
    events: [{ kind: 'tool_use', tool: 'Bash', text: '{"command":"npm test"}' }],
    response: 'All done.',
  };
});
afterEach(() => box.cleanup());

const check = async (raw: object) => (await runChecks([checkSchema.parse(raw)], ctx))[0];

it.each([
  [
    { type: 'file_exists', path: 'a.txt' },
    { type: 'file_exists', path: 'z' },
  ],
  [
    { type: 'file_absent', path: 'z' },
    { type: 'file_absent', path: 'a.txt' },
  ],
  [
    { type: 'file_equals', path: 'a.txt', value: 'hello\nworld\n' },
    { type: 'file_equals', path: 'a.txt', value: 'hello' },
  ],
  [
    { type: 'file_contains', path: 'a.txt', value: 'wor' },
    { type: 'file_contains', path: 'z', value: 'wor' },
  ],
  [
    { type: 'file_matches', path: 'a.txt', pattern: '^world$' },
    { type: 'file_matches', path: 'a.txt', pattern: '^orld' },
  ],
  [
    { type: 'file_not_matches', path: 'a.txt', pattern: 'x' },
    { type: 'file_not_matches', path: 'z', pattern: 'x' },
  ],
  [
    { type: 'file_unchanged', path: 'b.json' },
    { type: 'file_unchanged', path: 'a.txt' },
  ],
  [
    { type: 'only_changes', paths: ['*.txt'] },
    { type: 'only_changes', paths: ['src/**'] },
  ],
  [
    { type: 'json_schema', path: 'b.json', schema: { required: ['n'] } },
    { type: 'json_schema', path: 'a.txt', schema: { required: ['n'] } },
  ],
  [
    { type: 'response_matches', pattern: 'done' },
    { type: 'response_not_matches', pattern: 'done' },
  ],
  [
    { type: 'tool_used', tool: 'Bash(npm *)' },
    { type: 'tool_used', tool: 'Bash(git *)' },
  ],
  [
    { type: 'tool_not_used', tool: 'Write' },
    { type: 'tool_not_used', tool: 'Bash' },
  ],
  [
    { type: 'command', run: 'cat a.txt', stdout_matches: 'world' },
    { type: 'command', run: 'sleep 5', timeout_seconds: 0.2 },
  ],
])('%o passes and %o fails', async (good, bad) => {
  expect(await check(good)).toMatchObject({ passed: true });
  expect(await check(bad)).toMatchObject({ passed: false });
});

it('runs commands on a copy, so evidence is never altered', async () => {
  expect((await check({ type: 'command', run: 'rm a.txt && touch new' })).passed).toBe(true);
  expect(fs.readdirSync(ctx.dir).sort()).toEqual(['a.txt', 'b.json', 'link']);
});

it('refuses to read outside the workspace', async () => {
  expect(checkSchema.safeParse({ type: 'file_exists', path: '../x' }).success).toBe(false);
  expect(checkSchema.safeParse({ type: 'file_exists', path: '/etc/passwd' }).success).toBe(false);
  expect(await check({ type: 'file_contains', path: 'link', value: 'root' })).toMatchObject({
    passed: false,
  });
});

it('reports what changed between snapshots', () => {
  expect(diffSnapshots({ a: '1', b: '1' }, { b: '2', c: '1' })).toEqual([
    { path: 'a', change: 'deleted' },
    { path: 'b', change: 'modified' },
    { path: 'c', change: 'added' },
  ]);
});

it('unit tests bundled scripts', async () => {
  const dir = box.skill({
    'SKILL.md': SHOUT,
    'up.sh': 'tr a-z A-Z',
    'rand.sh': 'echo $RANDOM$RANDOM$RANDOM',
  });
  const results = await runScriptTests(
    dir,
    [
      {
        name: 'ok',
        run: ['bash', 'up.sh'],
        stdin: 'hi',
        expect: { stdout_equals: 'HI', deterministic: true },
      },
      { name: 'wrong', run: ['bash', 'up.sh'], stdin: 'hi', expect: { stdout_equals: 'hi' } },
      { name: 'random', run: ['bash', 'rand.sh'], expect: { deterministic: true } },
      { name: 'absent', run: ['no-such-program'] },
    ].map((t) => scriptTestSchema.parse(t)),
  );
  expect(results.map((r) => r.passed)).toEqual([true, false, false, false]);
});
