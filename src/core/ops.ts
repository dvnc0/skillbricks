import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { runScriptTests } from './checks';
import { parseTranscript } from './claude';
import { agentEnv, type Config } from './config';
import { lintSkill } from './lint';
import { buildGuide, type GuideTopic } from './guide';
import { ruleResults, type RuleResult } from './rules';
import { walk } from './fsutil';
import { verifyExperiment, type Proof } from './proof';
import { buildReport, detailsMarkdown, reportMarkdown, type Report } from './report';
import { runExperiment } from './runner';
import type { Experiment, Finding, RunRecord, ScriptTestResult, TranscriptEvent } from './schema';
import { discoverSkills, isTestMaterial, loadSkill, suitePath, type SkillSummary } from './skill';
import {
  deleteExperiment,
  experimentDir,
  EXPERIMENT_ID,
  listExperiments,
  loadExperiment,
  requestCancel,
  runDir,
} from './store';
import { deleteSuite, formatSuite, generateSuite, saveSuite, starterSuite, validateSuite } from './suite';

export interface OpContext {
  config: Config;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

/**
 * Everything SkillBricks can do. The CLI builds its commands from this table and the app
 * can only call what is in it, so a feature cannot exist in one and not the other.
 */
interface Op<S extends z.ZodObject, R> {
  summary: string;
  /** Command name, then the input fields that are positional. Other fields become --flags. */
  cli: { command: string; args: (keyof z.infer<S> & string)[] };
  input: S;
  run: (input: z.infer<S>, ctx: OpContext) => Promise<R> | R;
  /** Non-zero exit code for the CLI, so results can gate a pipeline. */
  failed?: (result: R) => boolean;
}
const op = <S extends z.ZodObject, R>(definition: Op<S, R>) => definition;

const skill = z.string().min(1).describe('Skill folder (the one holding SKILL.md)');
const id = z.string().regex(EXPERIMENT_ID, 'not a valid id').describe('Experiment id');
const model = z.string().default('opus').describe('Model that designs the experiment');
const hasErrors = (findings: Finding[]) => findings.some((f) => f.severity === 'error');

export interface SuiteView {
  path: string;
  exists: boolean;
  text: string;
  findings: Finding[];
  rules: RuleResult[];
  /** Still exactly the template, so nothing is lost by removing it. */
  untouched: boolean;
  /** What pressing Run would do. Missing while the suite does not parse. */
  plan?: { tasks: number; agents: number; maxTotalUsd: number; scriptTests: number; commands: string[] };
}
export interface ExperimentSummary {
  id: string;
  skillName: string;
  status: Experiment['status'];
  createdAt: string;
  finished: number;
  total: number;
  headline: string;
  verdict: Report['verdict'];
  costUsd: number;
}
export interface RunView {
  run: RunRecord;
  prompt: string;
  events: TranscriptEvent[];
  patch: string;
  judgePrompt: string;
  stderr: string;
  /** Folder with the raw evidence for this run. */
  dir: string;
}
export interface LintView {
  strict: boolean;
  findings: Finding[];
  rules: RuleResult[];
  size: { files: number; lines: number; tokens: number };
}
export interface ExperimentView {
  experiment: Experiment;
  report: Report;
  rules: RuleResult[];
  /** Folder with all the evidence. */
  dir: string;
  /** Arguments every agent was started with. */
  args: string[];
  /** The frozen suite, with defaults filled in. */
  suiteText: string;
  details: boolean;
}
export interface DoctorItem {
  name: string;
  ok: boolean;
  detail: string;
}

function readSuite(skillPath: string) {
  const loaded = loadSkill(skillPath);
  const file = suitePath(loaded.dir);
  if (!fs.existsSync(file))
    throw new Error(`No suite for ${loaded.name} yet. Create one with "suite generate" or "suite init"`);
  const text = fs.readFileSync(file, 'utf8');
  return { loaded, file, text, ...validateSuite(text, loaded) };
}

function experimentExtras(config: Config, exp: Experiment) {
  const dir = experimentDir(config, exp.id);
  const file = path.join(dir, 'agent-args.json');
  return {
    dir,
    args: fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as string[]) : [],
    suiteText: formatSuite(exp.suite),
  };
}

const finishedStates = new Set<RunRecord['status']>(['done', 'error', 'cancelled']);

export const ops = {
  'skill.list': op({
    summary: 'List the skills on this machine',
    cli: { command: 'skills', args: [] },
    input: z.object({
      dir: z.array(z.string()).default([]).describe('Extra folder to look in (repeatable)'),
    }),
    run: ({ dir }): SkillSummary[] => discoverSkills(dir),
  }),
  'skill.lint': op({
    summary: 'Check frontmatter, references and bundled scripts without running a model',
    cli: { command: 'lint', args: ['skill'] },
    input: z.object({ skill, strict: z.boolean().default(false).describe('Treat warnings as errors') }),
    run: async (input): Promise<LintView> => {
      const loaded = loadSkill(input.skill);
      const findings = await lintSkill(loaded);
      return {
        strict: input.strict,
        findings,
        rules: ruleResults('skill', findings),
        size: {
          files: walk(loaded.dir, isTestMaterial).length,
          lines: loaded.body.split('\n').length,
          tokens: Math.round(loaded.body.length / 4),
        },
      };
    },
    failed: (r) => r.findings.some((f) => f.severity === 'error' || (r.strict && f.severity === 'warning')),
  }),
  'skill.test': op({
    summary: "Run the suite's unit tests for bundled scripts",
    cli: { command: 'test', args: ['skill'] },
    input: z.object({ skill }),
    run: async (input): Promise<ScriptTestResult[]> => {
      const { suite, loaded, findings } = readSuite(input.skill);
      if (!suite) throw new Error(`The suite is not valid. ${findings[0].file}: ${findings[0].message}`);
      return runScriptTests(loaded.dir, suite.script_tests);
    },
    failed: (r) => r.some((t) => !t.passed),
  }),
  'suite.get': op({
    summary: "Show a skill's suite and any problems with it",
    cli: { command: 'suite show', args: ['skill'] },
    input: z.object({ skill }),
    run: (input): SuiteView => {
      const loaded = loadSkill(input.skill);
      const file = suitePath(loaded.dir);
      if (!fs.existsSync(file))
        return { path: file, exists: false, text: '', findings: [], rules: [], untouched: false };
      const text = fs.readFileSync(file, 'utf8');
      const { suite, findings } = validateSuite(text, loaded);
      return {
        path: file,
        exists: true,
        text,
        findings,
        rules: ruleResults('suite', findings),
        untouched: text === starterSuite(loaded),
        plan: suite && {
          tasks: suite.tasks.length,
          agents: suite.tasks.length * suite.runs * 2,
          maxTotalUsd: suite.max_total_usd,
          scriptTests: suite.script_tests.length,
          commands: [
            ...suite.script_tests.map((t) => t.run.join(' ')),
            ...suite.tasks.flatMap((t) => t.checks.flatMap((c) => (c.type === 'command' ? [c.run] : []))),
          ],
        },
      };
    },
    failed: (r) => hasErrors(r.findings),
  }),
  'suite.init': op({
    summary: 'Create a starter suite to fill in by hand',
    cli: { command: 'suite init', args: ['skill'] },
    input: z.object({ skill, overwrite: z.boolean().default(false).describe('Replace an existing suite') }),
    run: (input) => {
      const loaded = loadSkill(input.skill);
      return { path: saveSuite(loaded, starterSuite(loaded), input.overwrite) };
    },
  }),
  'suite.delete': op({
    summary: "Delete a skill's suite, to start over",
    cli: { command: 'suite delete', args: ['skill'] },
    input: z.object({ skill }),
    run: (input) => ({ path: deleteSuite(loadSkill(input.skill)) }),
  }),
  'suite.generate': op({
    summary: 'Have Claude read the skill and write tasks, checks and a rubric',
    cli: { command: 'suite generate', args: ['skill'] },
    input: z.object({
      skill,
      model,
      overwrite: z.boolean().default(false).describe('Replace an existing suite'),
    }),
    run: async (input, ctx) => {
      const loaded = loadSkill(input.skill);
      if (!input.overwrite && fs.existsSync(suitePath(loaded.dir)))
        throw new Error('This skill already has a suite. Overwrite it explicitly to replace it');
      const { text, costUsd, findings } = await generateSuite(ctx.config, loaded, {
        ...ctx,
        model: input.model,
      });
      return { path: saveSuite(loaded, text, input.overwrite), costUsd, findings };
    },
  }),
  'suite.save': op({
    summary: "Replace a skill's suite with the given YAML",
    cli: { command: 'suite save', args: ['skill'] },
    input: z.object({
      skill,
      text: z.string().max(5_000_000).describe('Suite YAML ("-" reads standard input)'),
    }),
    run: (input) => {
      const loaded = loadSkill(input.skill);
      return {
        path: saveSuite(loaded, input.text, true),
        findings: validateSuite(input.text, loaded).findings,
      };
    },
    failed: (r) => hasErrors(r.findings),
  }),
  'experiment.run': op({
    summary: 'Run agents with and without the skill, then grade them',
    cli: { command: 'run', args: ['skill'] },
    input: z.object({
      skill,
      id: id.optional().describe('Name this experiment (default: generated)'),
      runs: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe('Runs per task and arm, overriding the suite'),
      model: z.string().optional().describe('Model for the agents, overriding the suite'),
      concurrency: z
        .number()
        .int()
        .min(1)
        .max(16)
        .optional()
        .describe('Agents at once, overriding the suite'),
      seed: z.number().int().min(0).optional().describe('Repeat the launch order of an earlier experiment'),
      force: z.boolean().default(false).describe('Run despite lint or blindness errors'),
    }),
    run: async (input, ctx): Promise<{ experiment: Experiment; report: Report }> => {
      const { suite, loaded, findings } = readSuite(input.skill);
      const errors = findings.filter((f) => f.severity === 'error');
      if (!suite || (errors.length && !input.force))
        throw new Error(`The suite has ${errors.length} problems. ${errors[0].file}: ${errors[0].message}`);
      const overrides = Object.fromEntries(
        (['runs', 'model', 'concurrency'] as const).flatMap((k) =>
          input[k] === undefined ? [] : [[k, input[k]]],
        ),
      );
      const experiment = await runExperiment(
        ctx.config,
        loaded,
        { ...suite, ...overrides },
        {
          id: input.id,
          seed: input.seed,
          force: input.force,
          signal: ctx.signal,
          onProgress: (exp, entry) => {
            const finished = exp.runs.filter((r) => finishedStates.has(r.status)).length;
            ctx.onProgress?.(
              `[${finished}/${exp.runs.length}] ${entry.run ? `${entry.run}: ` : ''}${entry.message}`,
            );
          },
        },
      );
      return { experiment, report: buildReport(experiment) };
    },
    failed: (r) => r.experiment.status !== 'done' || r.report.verdict === 'hurts',
  }),
  'experiment.list': op({
    summary: 'List experiments, newest first',
    cli: { command: 'list', args: [] },
    input: z.object({}),
    run: (_input, { config }): ExperimentSummary[] =>
      listExperiments(config).map((e) => {
        const report = buildReport(e);
        return {
          id: e.id,
          skillName: e.skillName,
          status: e.status,
          createdAt: e.createdAt,
          finished: e.runs.filter((r) => finishedStates.has(r.status)).length,
          total: e.runs.length,
          headline: report.headline,
          verdict: report.verdict,
          costUsd: report.totalCostUsd,
        };
      }),
  }),
  'experiment.get': op({
    summary: 'Show the report card for an experiment',
    cli: { command: 'report', args: ['id'] },
    input: z.object({
      id,
      details: z.boolean().default(false).describe('Also show every rule, the setup, the plan and the log'),
    }),
    run: (input, { config }): ExperimentView => {
      const experiment = loadExperiment(config, input.id);
      return {
        experiment,
        report: buildReport(experiment),
        rules: ruleResults('skill', experiment.lint),
        ...experimentExtras(config, experiment),
        details: input.details,
      };
    },
  }),
  'experiment.export': op({
    summary: 'Write the report card and everything behind it to a Markdown file',
    cli: { command: 'export', args: ['id', 'file'] },
    input: z.object({
      id,
      file: z.string().regex(/\.md$/, 'must end in .md').describe('Where to write it'),
    }),
    run: (input, { config }) => {
      const file = path.resolve(input.file);
      const exp = loadExperiment(config, input.id);
      fs.writeFileSync(
        file,
        `${reportMarkdown(exp)}\n${detailsMarkdown(exp, experimentExtras(config, exp))}`,
      );
      return { path: file };
    },
  }),
  'experiment.cancel': op({
    summary: 'Stop a running experiment, wherever it was started',
    cli: { command: 'cancel', args: ['id'] },
    input: z.object({ id }),
    run: (input, { config }) => {
      requestCancel(config, input.id);
      return { id: input.id };
    },
  }),
  'experiment.delete': op({
    summary: 'Delete an experiment and all its evidence',
    cli: { command: 'delete', args: ['id'] },
    input: z.object({ id }),
    run: (input, { config }) => {
      deleteExperiment(config, input.id);
      return { id: input.id };
    },
  }),
  'experiment.verify': op({
    summary: 'Re-check a finished experiment against its evidence, without a model',
    cli: { command: 'verify', args: ['id'] },
    input: z.object({ id }),
    run: (input, { config }): Promise<Proof[]> => verifyExperiment(config, input.id),
    failed: (r) => r.some((p) => !p.holds),
  }),
  'run.get': op({
    summary: 'Show one agent: transcript, changes, checks and scores',
    cli: { command: 'inspect', args: ['id', 'run'] },
    input: z.object({ id, run: z.string().regex(EXPERIMENT_ID).describe('Run id, as shown in the report') }),
    run: (input, { config }): RunView => {
      const exp = loadExperiment(config, input.id);
      const run = exp.runs.find((r) => r.id === input.run);
      if (!run) throw new Error(`No run called ${input.run} in ${input.id}`);
      const read = (name: string) => {
        const file = path.join(runDir(config, input.id, run.id), name);
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      };
      return {
        run,
        prompt: exp.suite.tasks.find((t) => t.id === run.taskId)?.prompt ?? '',
        events: parseTranscript(read('transcript.jsonl')).events,
        patch: read('changes.patch'),
        judgePrompt: read('judge-prompt.txt'),
        stderr: read('stderr.txt'),
        dir: runDir(config, input.id, run.id),
      };
    },
  }),
  guide: op({
    summary: 'Explain how to write a suite, with every field and allowed value',
    cli: { command: 'guide', args: [] },
    input: z.object({ topic: z.string().optional().describe('Show only one topic, by id') }),
    run: (input): GuideTopic[] => {
      const topics = buildGuide(
        Object.values(ops).map((o) => ({ command: o.cli.command, args: o.cli.args, summary: o.summary })),
      );
      if (!input.topic) return topics;
      const found = topics.filter((t) => t.id === input.topic);
      if (!found.length)
        throw new Error(`No topic called ${input.topic}. Try ${topics.map((t) => t.id).join(', ')}`);
      return found;
    },
  }),
  doctor: op({
    summary: 'Check that this machine is ready to run experiments',
    cli: { command: 'doctor', args: [] },
    input: z.object({}),
    run: async (_input, { config }): Promise<DoctorItem[]> => {
      const items: DoctorItem[] = [];
      const version = async (name: string, bin: string, why: string) => {
        try {
          const { stdout } = await promisify(execFile)(bin, ['--version'], {
            timeout: 20_000,
            env: agentEnv(process.cwd()),
          });
          items.push({ name, ok: true, detail: stdout.trim().split('\n')[0] });
        } catch {
          items.push({ name, ok: false, detail: why });
        }
      };
      await version(
        'Claude Code',
        config.claudeBin,
        'Not found. Install it, or point SKILLBRICKS_CLAUDE_BIN at it',
      );
      await version('git', 'git', 'Not found. Needed for tasks with git: true');
      const loud = /skill-?bricks|\b(evals?|tests?|benchmarks?)\b/i.exec(config.workspacesRoot);
      items.push({
        name: 'Workspace path',
        ok: !loud,
        detail: loud
          ? `Agents can see "${loud[0]}" in ${config.workspacesRoot}. Set SKILLBRICKS_WORKSPACES to a neutral folder`
          : config.workspacesRoot,
      });
      // Claude Code reads CLAUDE.md from every parent folder.
      let dir = config.workspacesRoot;
      const inherited: string[] = [];
      for (;;) {
        for (const name of ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'])
          if (
            fs.existsSync(path.join(dir, name)) &&
            path.join(dir, name) !== path.join(process.env.HOME ?? '', '.claude/CLAUDE.md')
          )
            inherited.push(path.join(dir, name));
        if (path.dirname(dir) === dir) break;
        dir = path.dirname(dir);
      }
      items.push({
        name: 'Inherited instructions',
        ok: !inherited.length,
        detail: inherited.length
          ? `Agents in both arms will also read ${inherited.join(', ')}`
          : 'None above the workspace folder',
      });
      items.push({ name: 'Results folder', ok: true, detail: config.dataDir });
      return items;
    },
    failed: (r) => r.some((i) => !i.ok),
  }),
};

export type Ops = typeof ops;
export type OpName = keyof Ops;
export type OpInput<N extends OpName> = z.input<Ops[N]['input']>;
export type OpResult<N extends OpName> = Awaited<ReturnType<Ops[N]['run']>>;

/** The one way in, for both front ends. Input is always validated here. */
export async function invoke<N extends OpName>(
  name: N,
  input: unknown,
  ctx: OpContext,
): Promise<OpResult<N>> {
  if (!Object.hasOwn(ops, name)) throw new Error(`Unknown operation: ${String(name)}`);
  const definition = ops[name] as unknown as Op<z.ZodObject, OpResult<N>>;
  const parsed = definition.input.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`${issue.path.join('.') || 'input'}: ${issue.message}`);
  }
  return definition.run(parsed.data, ctx);
}
