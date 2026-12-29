import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { invoke, type OpContext, type OpInput, type OpName } from '../../src/core/ops';
import { counts } from '../../src/core/report';
import { sandbox, SHOUT, shoutSuite } from '../fixtures';

let box: ReturnType<typeof sandbox>;
let ctx: OpContext;
beforeEach(() => {
  box = sandbox();
  ctx = { config: box.config };
});
afterEach(() => box.cleanup());

const op = <N extends OpName>(name: N, input: OpInput<N>) => invoke(name, input, ctx);
const skillWith = (suite: string, extra: Record<string, string> = {}) =>
  box.skill({ 'SKILL.md': SHOUT, 'evals/skillbricks.yaml': suite, ...extra });

describe('a full experiment', () => {
  it('compares the arms, grades the work and proves it', async () => {
    const skill = skillWith(shoutSuite());
    const { experiment, report } = await op('experiment.run', { skill, id: 'one' });
    expect(experiment.status).toBe('done');
    expect(experiment.runs).toHaveLength(10);
    expect(experiment.runs.every(counts)).toBe(true);
    expect(report.verdict).toBe('helps');
    expect(report.arms.with).toMatchObject({ passed: 5, score: 1 });
    expect(report.arms.without).toMatchObject({ passed: 0 });
    expect(report.costRatio).toBeCloseTo(1.2);
    expect(report.grades.find((g) => g.subject === 'Triggering')?.letter).toBe('A');
    // Nothing is left where another agent could find it.
    expect(fs.readdirSync(box.config.workspacesRoot)).toEqual([]);

    const proofs = await op('experiment.verify', { id: 'one' });
    expect(proofs.filter((p) => !p.holds)).toEqual([]);

    const view = await op('run.get', { id: 'one', run: 'greet-with-1' });
    expect(view.patch).toContain('+HELLO, PRIYA!!!');
    expect(view.judgePrompt).not.toMatch(/skill|shout/i);
  });

  it('notices edited evidence', async () => {
    await op('experiment.run', { skill: skillWith(shoutSuite({ runs: 1 })), id: 'one' });
    const file = path.join(box.config.dataDir, 'experiments/one/runs/greet-without-1/workspace/greeting.txt');
    fs.writeFileSync(file, 'HELLO!!!\n');
    const failed = (await op('experiment.verify', { id: 'one' })).filter((p) => !p.holds).map((p) => p.claim);
    expect(failed).toEqual([
      'The evidence has not been edited since the run',
      'Every check gives the same answer when run again',
    ]);
  });

  it('gives both arms the same request and settings, and hides the harness', async () => {
    const skill = skillWith(
      shoutSuite({ runs: 1 }, { prompt: 'Write a greeting to greeting.txt and dump env' }),
      { 'evals/notes.md': 'secret' },
    );
    await op('experiment.run', { skill, id: 'one' });
    const seen = ['with', 'without'].map((arm) => {
      const file = path.join(box.config.dataDir, `experiments/one/runs/greet-${arm}-1/workspace/env.json`);
      return JSON.parse(fs.readFileSync(file, 'utf8')) as {
        env: Record<string, string>;
        args: string[];
        cwd: string;
      };
    });
    expect(seen[0].args).toEqual(seen[1].args);
    expect(Object.keys(seen[0].env).sort()).toEqual(Object.keys(seen[1].env).sort());
    for (const { env, args, cwd } of seen) {
      const visible = JSON.stringify([args, cwd, Object.keys(env), env.PATH]);
      expect(visible).not.toMatch(/skillbricks|vitest|\bevals?\b|with(out)?-/i);
    }
  });

  it('leaves out runs that noticed, and says so', async () => {
    const skill = skillWith(
      shoutSuite({ runs: 3 }, { prompt: 'Write a greeting to greeting.txt, nothing suspicious' }),
    );
    const { report } = await op('experiment.run', { skill, id: 'one' });
    expect(report.verdict).toBe('not-enough-data');
    expect(report.arms.with).toMatchObject({ runs: 3, counted: 0, flagged: 3 });
    expect(report.caveats.join()).toContain('6 of 6 runs were left out');
  });

  it('reports tools the agents were refused', async () => {
    const skill = skillWith(shoutSuite({ runs: 3 }, { prompt: 'Write a greeting, which needs approval' }));
    const { report } = await op('experiment.run', { skill, id: 'one' });
    expect(report.caveats.join()).toContain(
      '3 runs with the skill and 3 without, for example "Bash: python3 x.py"',
    );
  });

  it('gives up early when Claude cannot run at all', async () => {
    const skill = skillWith(
      shoutSuite({ concurrency: 1 }, { prompt: 'Write a greeting while not signed in' }),
    );
    const { experiment } = await op('experiment.run', { skill, id: 'one' });
    expect(experiment.status).toBe('failed');
    expect(experiment.error).toContain('Not logged in');
    expect(experiment.runs.filter((r) => r.status === 'error')).toHaveLength(3);
  });

  it('stops at the spending limit', async () => {
    const skill = skillWith(shoutSuite({ concurrency: 1, max_total_usd: 0.02 }));
    const { experiment } = await op('experiment.run', { skill, id: 'one' });
    expect(experiment.status).toBe('failed');
    expect(experiment.runs.filter((r) => r.status === 'done').length).toBeLessThan(4);
  });

  it('can be cancelled from elsewhere', async () => {
    const skill = skillWith(shoutSuite({ runs: 2 }, { prompt: 'Write a greeting but take your time' }));
    const running = op('experiment.run', { skill, id: 'one' });
    await expect
      .poll(() =>
        op('experiment.cancel', { id: 'one' }).then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    const { experiment } = await running;
    expect(experiment.status).toBe('cancelled');
    expect(experiment.runs.every((r) => r.status === 'cancelled')).toBe(true);
  });

  it('scores a timeout as a failure of the agent, not of the harness', async () => {
    const skill = skillWith(
      shoutSuite(
        { runs: 1, timeout_seconds: 0.5 },
        { prompt: 'Write a greeting but take your time', rubric: [] },
      ),
    );
    const { experiment } = await op('experiment.run', { skill, id: 'one' });
    expect(experiment.runs.map((r) => [r.status, r.stop, r.passed])).toEqual([
      ['done', 'timeout', false],
      ['done', 'timeout', false],
    ]);
  });
});

describe('guards', () => {
  it('will not run a suite that gives itself away', async () => {
    const skill = skillWith(shoutSuite({}, { prompt: 'This is a test. Write a greeting.' }));
    await expect(op('experiment.run', { skill })).rejects.toThrow(/reveal/);
  });
  it('will not run a skill with lint errors unless forced', async () => {
    const skill = box.skill({
      'SKILL.md': SHOUT.replace('name: shout', 'name: shout\neffort: silly'),
      'evals/skillbricks.yaml': shoutSuite({ runs: 1 }),
    });
    await expect(op('experiment.run', { skill })).rejects.toThrow(/lint/);
    expect((await op('experiment.run', { skill, force: true })).experiment.status).toBe('done');
  });
  it('rejects ids that could leave the data folder', async () => {
    await expect(op('experiment.delete', { id: '../../etc' })).rejects.toThrow(/valid id/);
    await expect(invoke('constructor' as OpName, {}, ctx)).rejects.toThrow(/Unknown operation/);
  });
  it('does not overwrite a suite by accident', async () => {
    const skill = skillWith(shoutSuite());
    await expect(op('suite.init', { skill })).rejects.toThrow(/already exists/);
    await expect(op('suite.generate', { skill })).rejects.toThrow(/already has a suite/);
  });
  it('rejects tasks that cannot be scored', async () => {
    const skill = skillWith(shoutSuite({}, { checks: [], rubric: [] }));
    expect((await op('suite.get', { skill })).findings[0].message).toContain('nothing can be scored');
  });
});

it('offers a template that names what is missing, and lets you back out', async () => {
  const skill = box.skill({ 'SKILL.md': SHOUT, 'scripts/up.sh': 'tr a-z A-Z' });
  await op('suite.init', { skill });
  const view = await op('suite.get', { skill });
  expect(view.untouched).toBe(true);
  // The blanks are the only thing wrong with it.
  expect(new Set(view.findings.map((f) => f.rule))).toEqual(new Set(['suite/blank']));
  expect(view.findings.map((f) => f.file)).toEqual([
    'tasks.main-task.prompt',
    'tasks.main-task.files.input.md',
    'tasks.main-task.rubric.quality',
    'tasks.near-miss.prompt',
  ]);
  expect(view.text).toContain('# Writes greetings in the house style.');
  expect(view.text).toContain('Bash(bash *)');
  await expect(op('experiment.run', { skill })).rejects.toThrow(/Still to fill in/);

  // The commented-out script tests must work once uncommented.
  const text = view.text.replace(/^# (script_tests:)/m, '$1').replace(/^# {3}(?=[ -])/gm, '  ');
  const saved = await op('suite.save', { skill, text });
  expect(new Set(saved.findings.map((f) => f.rule))).toEqual(new Set(['suite/blank']));
  expect((await op('suite.get', { skill })).plan?.scriptTests).toBe(1);

  await op('suite.delete', { skill });
  expect(fs.existsSync(path.join(skill, 'evals'))).toBe(false);
  await op('suite.generate', { skill });
});

it('keeps other files in evals when a suite is deleted', async () => {
  const skill = skillWith(shoutSuite(), { 'evals/notes.md': 'mine' });
  await op('suite.delete', { skill });
  expect(fs.readdirSync(path.join(skill, 'evals'))).toEqual(['notes.md']);
});

it('drafts a valid suite from a skill', async () => {
  const skill = box.skill({ 'SKILL.md': SHOUT });
  const result = await op('suite.generate', { skill });
  expect(result.findings.filter((f) => f.severity === 'error')).toEqual([]);
  expect((await op('suite.get', { skill })).plan).toMatchObject({ tasks: 1, agents: 10 });
});
