import { z } from 'zod';
import type { RuleId } from './rules';

const id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'use lowercase letters, digits and hyphens (max 64)');

/** A path that must stay inside the workspace it is resolved against. */
const relPath = z
  .string()
  .min(1)
  .refine(
    (p) => !/^([/\\]|[a-zA-Z]:)/.test(p) && !p.split(/[/\\]/).includes('..'),
    'must be a relative path without ".."',
  );

const regex = z.string().refine((s) => {
  try {
    new RegExp(s, 'm');
    return true;
  } catch {
    return false;
  }
}, 'not a valid regular expression');

const checkBase = {
  name: z.string().optional().describe('Label in the report. Default: made from the other fields'),
  weight: z.number().positive().default(1).describe('How much this check counts compared with the others'),
  required: z
    .boolean()
    .default(false)
    .describe('If true, failing this check fails the run whatever its score'),
};
const checkPath = relPath.describe('File, relative to the workspace');
const checkPattern = regex.describe('JavaScript regular expression. ^ and $ match at every line');
const checkTool = z
  .string()
  .describe('Tool name, or Tool(pattern) with * as a wildcard, such as Bash(npm *)');

export const checkSchema = z.discriminatedUnion('type', [
  z
    .strictObject({ type: z.literal('file_exists'), path: checkPath, ...checkBase })
    .describe('The file is there'),
  z
    .strictObject({ type: z.literal('file_absent'), path: checkPath, ...checkBase })
    .describe('The file is not there'),
  z
    .strictObject({
      type: z.literal('file_equals'),
      path: checkPath,
      value: z.string().describe('The exact content'),
      ...checkBase,
    })
    .describe('The file has exactly this content'),
  z
    .strictObject({
      type: z.literal('file_contains'),
      path: checkPath,
      value: z.string().describe('Text to look for'),
      ...checkBase,
    })
    .describe('The file contains this text'),
  z
    .strictObject({ type: z.literal('file_matches'), path: checkPath, pattern: checkPattern, ...checkBase })
    .describe('The file matches a pattern'),
  z
    .strictObject({
      type: z.literal('file_not_matches'),
      path: checkPath,
      pattern: checkPattern,
      ...checkBase,
    })
    .describe('The file exists and does not match a pattern'),
  z
    .strictObject({ type: z.literal('file_unchanged'), path: checkPath, ...checkBase })
    .describe('The agent left this file alone'),
  z
    .strictObject({
      type: z.literal('only_changes'),
      paths: z.array(z.string()).min(1).describe('Files the agent may touch, with * and ** wildcards'),
      ...checkBase,
    })
    .describe('The agent touched nothing else'),
  z
    .strictObject({
      type: z.literal('json_schema'),
      path: checkPath,
      schema: z.record(z.string(), z.unknown()).describe('A JSON Schema, written as YAML'),
      ...checkBase,
    })
    .describe('The file is JSON of the right shape'),
  z
    .strictObject({ type: z.literal('response_matches'), pattern: checkPattern, ...checkBase })
    .describe("The agent's final message matches a pattern"),
  z
    .strictObject({ type: z.literal('response_not_matches'), pattern: checkPattern, ...checkBase })
    .describe("The agent's final message does not match a pattern"),
  z
    .strictObject({ type: z.literal('tool_used'), tool: checkTool, ...checkBase })
    .describe('The agent used a tool'),
  z
    .strictObject({ type: z.literal('tool_not_used'), tool: checkTool, ...checkBase })
    .describe('The agent did not use a tool'),
  z
    .strictObject({
      type: z.literal('command'),
      run: z.string().min(1).describe('Bash command, run in a copy of the finished workspace'),
      exit_code: z.number().int().default(0).describe('Exit code that counts as a pass'),
      stdout_matches: regex.optional().describe('Pattern the output must also match'),
      timeout_seconds: z.number().positive().max(600).default(60).describe('Fail after this long'),
      ...checkBase,
    })
    .describe('A command succeeds. Runs on your machine, as you'),
]);
export type Check = z.infer<typeof checkSchema>;

export const criterionSchema = z.strictObject({
  id: id.describe('Short name, unique within the task'),
  criterion: z.string().min(1).describe('One quality, and what fully meeting it looks like'),
  weight: z.number().positive().default(1).describe('How much this counts compared with the others'),
});
export type Criterion = z.infer<typeof criterionSchema>;

export const taskSchema = z.strictObject({
  id: id.describe('Short name, unique within the suite. Shown in reports'),
  prompt: z.string().min(1).describe('What the agent is asked, exactly as a person would type it'),
  files: z.record(relPath, z.string()).default({}).describe('Starting files: path, then content'),
  fixture: relPath.optional().describe('Folder of starting files to copy in, relative to evals/'),
  git: z.boolean().default(false).describe('Start as a git repository with one commit'),
  should_trigger: z
    .boolean()
    .default(true)
    .describe('Whether Claude ought to use the skill here. Use false for a near miss'),
  checks: z.array(checkSchema).default([]).describe('Facts a program can decide'),
  rubric: z.array(criterionSchema).default([]).describe('Qualities a judge scores from 0 to 4'),
});
export type Task = z.infer<typeof taskSchema>;

export const expectSchema = z.strictObject({
  exit_code: z.number().int().default(0).describe('Exit code'),
  stdout_equals: z.string().optional().describe('Exact output, ignoring blank space at the end'),
  stdout_matches: regex.optional().describe('Pattern the output must match'),
  stderr_matches: regex.optional().describe('Pattern the error output must match'),
  files: z.record(relPath, z.string()).default({}).describe('Files it should write: path, then content'),
  deterministic: z.boolean().default(false).describe('Run twice and require identical output'),
});
export const scriptTestSchema = z.strictObject({
  name: z.string().min(1).describe('What this test shows'),
  run: z.array(z.string()).min(1).describe('Program and arguments, run from a copy of the skill folder'),
  stdin: z.string().default('').describe('Text sent to standard input'),
  files: z.record(relPath, z.string()).default({}).describe('Extra files to create first'),
  timeout_seconds: z.number().positive().max(600).default(30).describe('Fail after this long'),
  expect: expectSchema
    .default({ exit_code: 0, files: {}, deterministic: false })
    .describe('What should happen'),
});
export type ScriptTest = z.infer<typeof scriptTestSchema>;

export const suiteSchema = z
  .strictObject({
    version: z.literal(1).describe('Format version'),
    name: id.describe('Used in experiment ids'),
    runs: z.number().int().min(1).max(50).default(5).describe('Agents per task on each side'),
    concurrency: z.number().int().min(1).max(16).default(4).describe('Agents working at once'),
    model: z.string().default('sonnet').describe('Model for the agents: an alias or a full model name'),
    judge_model: z.string().default('sonnet').describe('Model that scores the rubric'),
    permission_mode: z
      .enum(['acceptEdits', 'dontAsk', 'auto', 'bypassPermissions'])
      .default('acceptEdits')
      .describe('What agents may do without asking. bypassPermissions allows everything'),
    allowed_tools: z
      .array(z.string())
      .default([])
      .describe('Tools to allow on both sides, such as Bash(python3 *). Others that need asking are refused'),
    timeout_seconds: z.number().positive().max(7200).default(600).describe('Time limit for each agent'),
    max_run_usd: z.number().positive().default(1).describe('Spending limit for each agent'),
    max_total_usd: z
      .number()
      .positive()
      .default(20)
      .describe('No new agents start once this much has been spent'),
    check_weight: z
      .number()
      .min(0)
      .max(1)
      .default(0.6)
      .describe('Share of the score that comes from checks. The rubric gets the rest'),
    pass_score: z.number().min(0).max(1).default(0.7).describe('Score a run needs to pass'),
    script_tests: z.array(scriptTestSchema).default([]).describe("Unit tests for the skill's own scripts"),
    tasks: z.array(taskSchema).min(1).describe('What the agents are asked to do'),
  })
  .superRefine((suite, ctx) => {
    const seen = new Set<string>();
    suite.tasks.forEach((task, i) => {
      if (seen.has(task.id))
        ctx.addIssue({ code: 'custom', path: ['tasks', i, 'id'], message: `duplicate id "${task.id}"` });
      seen.add(task.id);
      if (!task.checks.length && !task.rubric.length)
        ctx.addIssue({
          code: 'custom',
          path: ['tasks', i],
          message: 'needs at least one check or rubric criterion, otherwise nothing can be scored',
        });
    });
  });
export type Suite = z.infer<typeof suiteSchema>;

export type Severity = 'error' | 'warning' | 'info';
export interface Finding {
  rule: RuleId;
  severity: Severity;
  message: string;
  file: string;
  line?: number;
}

export type Arm = 'with' | 'without';
export type RunStatus =
  | 'queued'
  | 'running'
  | 'grading'
  | 'done'
  /** Infrastructure failure: says nothing about the skill, so it is not scored. */
  | 'error'
  | 'cancelled';

export interface CheckResult {
  name: string;
  type: Check['type'];
  passed: boolean;
  required: boolean;
  weight: number;
  detail: string;
}

export interface JudgeScore {
  id: string;
  criterion: string;
  weight: number;
  /** 0 to 4. */
  score: number;
  reason: string;
}

export interface TranscriptEvent {
  kind: 'thinking' | 'text' | 'tool_use' | 'tool_result';
  text: string;
  tool?: string;
  isError?: boolean;
  /** Emitted by a nested subagent. */
  nested?: boolean;
}

export interface FileChange {
  path: string;
  change: 'added' | 'modified' | 'deleted';
}

export interface Usage {
  costUsd: number;
  durationMs: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface RunRecord {
  id: string;
  taskId: string;
  arm: Arm;
  index: number;
  status: RunStatus;
  error?: string;
  /** Why the agent stopped: success, timeout, error_max_budget_usd, ... */
  stop?: string;
  workspace?: string;
  model?: string;
  skillVisible?: boolean;
  skillTriggered?: boolean;
  usage?: Usage;
  /** Tool calls refused because nobody was there to approve them. */
  denied?: string[];
  judgeCostUsd?: number;
  response?: string;
  changes?: FileChange[];
  checks?: CheckResult[];
  judge?: JudgeScore[];
  /** Signs that the agent noticed the setup or touched something outside its folder. */
  blindness?: Finding[];
  checkScore?: number;
  judgeScore?: number;
  score?: number;
  passed?: boolean;
}

export type ExperimentStatus = 'running' | 'done' | 'cancelled' | 'failed' | 'interrupted';

/** One line of the activity log. */
export interface LogEntry {
  at: string;
  message: string;
  run?: string;
}

export interface Experiment {
  id: string;
  name: string;
  skillName: string;
  skillPath: string;
  status: ExperimentStatus;
  error?: string;
  createdAt: string;
  finishedAt?: string;
  pid: number;
  seed: number;
  claudeVersion?: string;
  /** Frozen before the first agent starts. */
  suite: Suite;
  suiteHash: string;
  skillHash: string;
  lint: Finding[];
  scriptTests: ScriptTestResult[];
  /** Missing from experiments made before logging was added. */
  log?: LogEntry[];
  runs: RunRecord[];
}

export interface ScriptTestResult {
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}
