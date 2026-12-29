import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { scanTranscript } from './blind';
import { diffSnapshots, isScaffolding, runChecks, runScriptTests, snapshotWorkspace } from './checks';
import { agentArgs, parseTranscript, runAgent } from './claude';
import { agentEnv, type Config } from './config';
import { copyTree, isBinary, sha256, writeFiles } from './fsutil';
import { judge, judgePrompt } from './judge';
import { lintSkill } from './lint';
import { buildReport, scoreRun, usd } from './report';
import { ruleResults } from './rules';
import type { Arm, Experiment, LogEntry, RunRecord, Suite, Task } from './schema';
import { hashSkill, isTestMaterial, suitePath, type Skill } from './skill';
import { rng, shuffle } from './stats';
import { cancelRequested, experimentDir, runDir, saveExperiment, seal } from './store';

export interface RunOptions {
  id?: string;
  seed?: number;
  /** Go ahead despite lint or blindness errors. */
  force?: boolean;
  signal?: AbortSignal;
  onProgress?: (exp: Experiment, entry: LogEntry) => void;
}

export const newExperimentId = (name: string) =>
  `${name}-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${randomBytes(2).toString('hex')}`;

/**
 * Each agent gets its own folder under a random parent. Both arms are built by the same
 * steps; the last one, installing the skill, is the only difference.
 */
function createWorkspace(config: Config, skill: Skill, task: Task, arm: Arm): string {
  const dir = path.join(config.workspacesRoot, randomBytes(4).toString('hex'), 'project');
  fs.mkdirSync(dir, { recursive: true });
  if (task.fixture) copyTree(path.resolve(path.dirname(suitePath(skill.dir)), task.fixture), dir);
  writeFiles(dir, task.files);
  if (task.git) {
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Sam Reyes',
          '-c',
          'user.email=sam@localhost',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        {
          cwd: dir,
          stdio: 'pipe',
          env: agentEnv(dir),
        },
      );
    git('init', '-q', '-b', 'main');
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), '.claude/\n');
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'Initial commit');
  }
  if (arm === 'with')
    fs.cpSync(skill.dir, path.join(dir, '.claude', 'skills', skill.name), {
      recursive: true,
      dereference: true,
      filter: (src) => !isTestMaterial(path.relative(skill.dir, src).split(path.sep).join('/')),
    });
  return dir;
}

function writePatch(before: Map<string, Buffer>, after: string, changes: RunRecord['changes'], file: string) {
  const text = (data: Buffer | undefined) =>
    !data ? '' : isBinary(data) ? '[binary]\n' : data.toString('utf8');
  const patches = (changes ?? []).map((c) => {
    const now = c.change === 'deleted' ? undefined : fs.readFileSync(path.join(after, c.path));
    return createTwoFilesPatch(`a/${c.path}`, `b/${c.path}`, text(before.get(c.path)), text(now));
  });
  fs.writeFileSync(file, patches.join('\n'));
}

async function executeRun(
  config: Config,
  exp: Experiment,
  skill: Skill,
  run: RunRecord,
  signal: AbortSignal,
  log: (message: string) => void,
) {
  const { suite } = exp;
  const task = suite.tasks.find((t) => t.id === run.taskId)!;
  const out = runDir(config, exp.id, run.id);
  const after = path.join(out, 'workspace');
  fs.mkdirSync(out, { recursive: true });
  const workspace = createWorkspace(config, skill, task, run.arm);
  try {
    run.workspace = workspace;
    run.status = 'running';
    log(`Agent started in ${workspace}, ${run.arm === 'with' ? 'skill installed' : 'no skill'}`);
    const before = snapshotWorkspace(workspace, skill.name);
    const originals = new Map(
      Object.keys(before).map((rel) => [rel, fs.readFileSync(path.join(workspace, rel))]),
    );

    const result = await runAgent(config, suite, task.prompt, workspace, signal);
    fs.writeFileSync(path.join(out, 'transcript.jsonl'), result.stdout);
    if (result.stderr) fs.writeFileSync(path.join(out, 'stderr.txt'), result.stderr);
    if (result.aborted) {
      run.status = 'cancelled';
      log('Agent stopped before it finished');
      return;
    }

    const transcript = parseTranscript(result.stdout);
    const finished = transcript.result;
    run.model = transcript.model;
    run.stop = result.timedOut ? 'timeout' : finished?.subtype;
    run.skillVisible = transcript.skills.includes(skill.name);
    run.skillTriggered = transcript.triggered(skill.name);
    run.response = finished?.text || transcript.events.filter((e) => e.kind === 'text').at(-1)?.text || '';
    run.denied = finished?.denied ?? [];
    run.usage = finished?.usage ?? {
      costUsd: 0,
      durationMs: result.durationMs,
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };

    // Running out of time, turns or money is the agent's failure and gets scored.
    // Anything else that ends early is ours, and does not.
    const agentLimit = result.timedOut || /^error_max/.test(finished?.subtype ?? '');
    if (!agentLimit && (!finished || finished.isError || finished.subtype !== 'success'))
      throw new Error(
        `Claude stopped early: ${(finished?.text || result.stderr.trim() || `exit ${result.code}`).slice(0, 300)}`,
      );
    if (run.arm === 'with' && !run.skillVisible)
      throw new Error('The skill was installed but Claude Code did not list it');
    if (run.arm === 'without' && run.skillVisible)
      throw new Error(
        `"${skill.name}" is also a built-in or managed skill here, so there is no clean baseline. Rename the folder to test it`,
      );

    run.status = 'grading';
    const used =
      run.arm === 'without' ? '' : run.skillTriggered ? ', used the skill' : ', did not use the skill';
    log(
      `Agent finished (${run.stop}) in ${(run.usage.durationMs / 1000).toFixed(1)}s, ${run.usage.turns} turns, ${usd(run.usage.costUsd)}${used}`,
    );
    if (run.denied.length) log(`Refused permission: ${run.denied.join('; ')}`);
    run.changes = diffSnapshots(before, snapshotWorkspace(workspace, skill.name));
    const scaffold = isScaffolding(skill.name);
    fs.cpSync(workspace, after, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => {
        const rel = path.relative(workspace, src).split(path.sep).join('/');
        return rel === '.git' || !scaffold(rel);
      },
    });
    writePatch(originals, after, run.changes, path.join(out, 'changes.patch'));
    log(
      `Compared the workspace: ${run.changes.map((c) => `${c.change} ${c.path}`).join(', ') || 'no changes'}`,
    );
    run.blindness = scanTranscript(transcript.events, {
      workspace,
      workspacesRoot: config.workspacesRoot,
      dataDir: config.dataDir,
      skillName: skill.name,
      arm: run.arm,
    });
    log(
      `Scanned ${transcript.events.length} transcript events for blindness: ${run.blindness.map((f) => f.message).join('; ') || 'nothing found'}`,
    );
    run.checks = await runChecks(task.checks, {
      dir: after,
      changes: run.changes,
      events: transcript.events,
      response: run.response,
    });
    if (run.checks.length) {
      const failed = run.checks.filter((c) => !c.passed).map((c) => c.name);
      log(
        `Ran ${run.checks.length} checks: ${failed.length ? `${failed.length} failed (${failed.join('; ')})` : 'all passed'}`,
      );
    }
    if (task.rubric.length) {
      const prompt = judgePrompt(task, after, run.changes, run.response, skill.name);
      fs.writeFileSync(path.join(out, 'judge-prompt.txt'), prompt);
      const verdict = await judge(config, { model: suite.judge_model, rubric: task.rubric, prompt, signal });
      run.judge = verdict.scores;
      run.judgeCostUsd = verdict.costUsd;
      log(
        `Judged by ${suite.judge_model}: ${run.judge.map((j) => `${j.id} ${j.score}/4`).join(', ')}, ${usd(verdict.costUsd)}`,
      );
    }
    Object.assign(run, scoreRun(run, suite));
    run.status = 'done';
    log(`Scored ${Math.round((run.score ?? 0) * 100)}%: ${run.passed ? 'passed' : 'failed'}`);
  } catch (e) {
    run.status = signal.aborted ? 'cancelled' : 'error';
    run.error = (e as Error).message;
    log(`Left out: ${run.error}`);
  } finally {
    fs.rmSync(path.dirname(workspace), { recursive: true, force: true });
  }
}

export async function runExperiment(
  config: Config,
  skill: Skill,
  suite: Suite,
  opts: RunOptions = {},
): Promise<Experiment> {
  const id = opts.id ?? newExperimentId(suite.name);
  const dir = experimentDir(config, id);
  if (fs.existsSync(dir)) throw new Error(`An experiment called ${id} already exists`);
  const lint = await lintSkill(skill);
  const blockers = lint.filter((f) => f.severity === 'error');
  if (blockers.length && !opts.force)
    throw new Error(
      `Fix ${blockers.length} lint errors first, or force the run. First: ${blockers[0].message}`,
    );

  const seed = opts.seed ?? randomBytes(4).readUInt32LE();
  const random = rng(seed);
  // Shuffled within rounds: every round holds each task and arm once, so slow drift in the
  // service or the cache hits both arms alike.
  const runs: RunRecord[] = [];
  for (let index = 1; index <= suite.runs; index++)
    runs.push(
      ...shuffle(
        suite.tasks.flatMap((task) =>
          (['with', 'without'] as const).map((arm): RunRecord => ({
            id: `${task.id}-${arm}-${index}`,
            taskId: task.id,
            arm,
            index,
            status: 'queued',
          })),
        ),
        random,
      ),
    );

  const exp: Experiment = {
    id,
    name: suite.name,
    skillName: skill.name,
    skillPath: skill.dir,
    status: 'running',
    createdAt: new Date().toISOString(),
    pid: process.pid,
    seed,
    suite,
    suiteHash: sha256(JSON.stringify(suite)),
    skillHash: hashSkill(skill.dir),
    lint,
    scriptTests: [],
    log: [],
    runs,
  };
  const log = (message: string, run?: string) => {
    const entry = { at: new Date().toISOString(), message, run };
    exp.log!.push(entry);
    saveExperiment(config, exp);
    opts.onProgress?.(exp, entry);
  };
  const rules = ruleResults('skill', lint);
  log(
    `Checked the skill against ${rules.length} rules: ${rules.filter((r) => r.status === 'passed').length} passed, ${lint.length} findings`,
  );

  const stop = new AbortController();
  const forward = () => stop.abort();
  opts.signal?.addEventListener('abort', forward, { once: true });
  const watcher = setInterval(() => cancelRequested(config, id) && stop.abort(), 300);
  try {
    // Work from a copy, so editing the skill halfway through cannot change what is measured.
    const frozen: Skill = { ...skill, dir: path.join(dir, 'skill', skill.name) };
    fs.cpSync(skill.dir, frozen.dir, { recursive: true, dereference: true });
    fs.writeFileSync(path.join(dir, 'agent-args.json'), JSON.stringify(agentArgs(suite), null, 2));
    log(`Froze the skill (${exp.skillHash.slice(0, 12)}) and the suite (${exp.suiteHash.slice(0, 12)})`);
    exp.claudeVersion = execFileSync(config.claudeBin, ['--version'], {
      encoding: 'utf8',
      timeout: 20_000,
    }).trim();
    exp.scriptTests = await runScriptTests(frozen.dir, suite.script_tests);
    log(`Using ${exp.claudeVersion}, model ${suite.model}, judge ${suite.judge_model}`);
    for (const t of exp.scriptTests)
      log(`Script test "${t.name}": ${t.passed ? 'passed' : `failed, ${t.detail}`}`);
    log(`Shuffled ${runs.length} runs with seed ${seed}, ${suite.concurrency} at a time`);

    const queue = [...runs];
    let failures = 0;
    const worker = async () => {
      for (let run = queue.shift(); run; run = queue.shift()) {
        const spent = runs.reduce((a, r) => a + (r.usage?.costUsd ?? 0) + (r.judgeCostUsd ?? 0), 0);
        if (!exp.error && spent >= suite.max_total_usd)
          exp.error = `Stopped at the $${suite.max_total_usd} spending limit`;
        if (stop.signal.aborted || exp.error) {
          run.status = 'cancelled';
          continue;
        }
        const current = run;
        await executeRun(config, exp, frozen, current, stop.signal, (m) => log(m, current.id));
        failures = current.status === 'error' ? failures + 1 : 0;
        // Not signed in, offline, bad model name: more attempts would fail the same way.
        if (failures >= 3) exp.error ??= `Three runs in a row failed. Last: ${current.error}`;
      }
    };
    await Promise.all(Array.from({ length: Math.min(suite.concurrency, runs.length) }, worker));
    exp.status = stop.signal.aborted ? 'cancelled' : exp.error ? 'failed' : 'done';
  } catch (e) {
    exp.status = 'failed';
    exp.error = (e as Error).message;
  } finally {
    clearInterval(watcher);
    opts.signal?.removeEventListener('abort', forward);
    exp.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(buildReport(exp), null, 2));
    log(
      `Finished: ${exp.status}${exp.error ? `, ${exp.error}` : ''}. Report written, evidence fingerprinted`,
    );
    seal(config, id);
  }
  return exp;
}
