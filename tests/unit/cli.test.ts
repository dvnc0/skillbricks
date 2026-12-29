import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildProgram, kebab } from '../../src/cli/program';
import { ops } from '../../src/core/ops';
import { FAKE_CLAUDE, sandbox, SHOUT, shoutSuite } from '../fixtures';

let box: ReturnType<typeof sandbox>;
beforeEach(() => {
  box = sandbox();
  vi.stubEnv('SKILLBRICKS_HOME', box.config.dataDir);
  vi.stubEnv('SKILLBRICKS_WORKSPACES', box.config.workspacesRoot);
  vi.stubEnv('SKILLBRICKS_CLAUDE_BIN', FAKE_CLAUDE);
});
afterEach(() => {
  vi.unstubAllEnvs();
  box.cleanup();
});

async function cli(...args: string[]) {
  let out = '';
  let err = '';
  let code = 0;
  const io = {
    out: (s: string) => void (out += s),
    err: (s: string) => void (err += s),
    exit: (c: number) => void (code = c),
  };
  await buildProgram(io, '1.2.3').parseAsync(args, { from: 'user' });
  return { out, err, code };
}

it('has a command, with every input, for each operation', () => {
  const program = buildProgram({ out: () => {}, err: () => {}, exit: () => {} }, '0');
  for (const op of Object.values(ops)) {
    const command = op.cli.command
      .split(' ')
      .reduce<Command | undefined>((c, word) => c?.commands.find((s) => s.name() === word), program);
    expect(command, op.cli.command).toBeDefined();
    const reachable = [
      ...command!.registeredArguments.map((a) => a.name()),
      ...command!.options.map((o) => o.long!.slice(2)),
    ];
    expect(reachable.sort()).toEqual(
      Object.keys(z.toJSONSchema(op.input, { io: 'input' }).properties ?? {})
        .map(kebab)
        .sort(),
    );
  }
});

it('uses only registered operations in the app', () => {
  const dir = path.join(import.meta.dirname, '../../src/renderer/src');
  const source = fs
    .readdirSync(dir)
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');
  const used = new Set([...source.matchAll(/(?:call|useOp)\(\s*'([\w.]+)'/g)].map((m) => m[1]));
  // And the reverse: nothing is available only from the command line.
  expect([...used].sort()).toEqual(Object.keys(ops).sort());
});

it('runs an experiment and reports it', async () => {
  const skill = box.skill({ 'SKILL.md': SHOUT, 'evals/skillbricks.yaml': shoutSuite() });
  const run = await cli('run', skill, '--id', 'one', '--runs', '4');
  expect(run.code).toBe(0);
  expect(run.out).toContain('The skill helps');
  expect(run.err).toContain('[8/8]');
  expect((await cli('verify', 'one')).code).toBe(0);
  const details = (await cli('report', 'one', '--details')).out;
  for (const part of [
    'ok   The frontmatter is valid YAML',
    'Launch seed:',
    'judge_model: sonnet',
    'Judged by sonnet',
  ])
    expect(details).toContain(part);
  expect((await cli('inspect', 'one', 'greet-with-1')).out).toContain('HELLO, PRIYA!!!');
  const listed = await cli('--json', 'list');
  expect(JSON.parse(listed.out)).toMatchObject([{ id: 'one', status: 'done', total: 8 }]);
  await cli('delete', 'one');
  expect((await cli('list')).out).toBe('No experiments yet.');
});

it('exits 1 for findings and 2 for mistakes', async () => {
  expect(await cli('lint', box.skill({ 'SKILL.md': 'nope' }, 'bad'))).toMatchObject({ code: 1 });
  expect(await cli('report', 'missing')).toMatchObject({
    code: 2,
    err: 'Error: No experiment called missing',
  });
});
