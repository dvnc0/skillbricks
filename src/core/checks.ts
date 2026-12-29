import { Ajv } from 'ajv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentEnv } from './config';
import { resolveInside, snapshot, writeFiles, type Snapshot } from './fsutil';
import { exec } from './process';
import type { Check, CheckResult, FileChange, ScriptTest, ScriptTestResult, TranscriptEvent } from './schema';
import { isTestMaterial } from './skill';

export function diffSnapshots(before: Snapshot, after: Snapshot): FileChange[] {
  const out: FileChange[] = [];
  for (const p of Object.keys(after))
    if (!(p in before)) out.push({ path: p, change: 'added' });
    else if (before[p] !== after[p]) out.push({ path: p, change: 'modified' });
  for (const p of Object.keys(before)) if (!(p in after)) out.push({ path: p, change: 'deleted' });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export interface CheckContext {
  /** Archived workspace. Never modified: commands run in a throwaway copy. */
  dir: string;
  changes: FileChange[];
  events: TranscriptEvent[];
  response: string;
}

type Outcome = { passed: boolean; detail: string };
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** "Bash" matches the tool; "Bash(npm *)" also matches the command, * being a wildcard. */
export function matchesTool(event: TranscriptEvent, rule: string): boolean {
  if (event.kind !== 'tool_use') return false;
  const m = /^([^(]+)(?:\((.*)\))?$/.exec(rule);
  if (!m || m[1] !== event.tool) return false;
  if (m[2] === undefined) return true;
  const pattern = new RegExp(
    `^${m[2]
      .split('*')
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\s\\S]*')}$`,
  );
  const input = JSON.parse(event.text) as Record<string, unknown>;
  return Object.values(input).some((v) => typeof v === 'string' && pattern.test(v));
}

async function evaluate(check: Check, ctx: CheckContext): Promise<Outcome> {
  const read = (rel: string) => fs.readFileSync(resolveInside(ctx.dir, rel), 'utf8');
  const exists = 'path' in check && fs.existsSync(resolveInside(ctx.dir, check.path));
  const missing: Outcome = { passed: false, detail: 'File does not exist' };
  switch (check.type) {
    case 'file_exists':
      return { passed: exists, detail: exists ? 'File exists' : missing.detail };
    case 'file_absent':
      return { passed: !exists, detail: exists ? 'File exists' : 'File is absent' };
    case 'file_unchanged': {
      const change = ctx.changes.find((c) => c.path === check.path);
      return { passed: !change, detail: change ? `File was ${change.change}` : 'File is unchanged' };
    }
    case 'only_changes': {
      const stray = ctx.changes.filter((c) => !check.paths.some((g) => path.matchesGlob(c.path, g)));
      return {
        passed: !stray.length,
        detail: stray.length
          ? `Also changed ${stray.map((s) => s.path).join(', ')}`
          : 'No other files changed',
      };
    }
    case 'file_equals':
      if (!exists) return missing;
      return read(check.path) === check.value
        ? { passed: true, detail: 'Content is identical' }
        : { passed: false, detail: `Found: ${clip(read(check.path))}` };
    case 'file_contains':
      if (!exists) return missing;
      return read(check.path).includes(check.value)
        ? { passed: true, detail: 'Text found' }
        : { passed: false, detail: `"${clip(check.value, 80)}" not found` };
    case 'file_matches':
    case 'file_not_matches': {
      if (!exists) return missing;
      const hit = new RegExp(check.pattern, 'm').exec(read(check.path));
      return {
        passed: (hit !== null) === (check.type === 'file_matches'),
        detail: hit ? `Matched "${clip(hit[0], 120)}"` : 'No match',
      };
    }
    case 'json_schema': {
      if (!exists) return missing;
      const ajv = new Ajv({ allErrors: true, strict: false });
      const valid = ajv.validate(check.schema, JSON.parse(read(check.path)));
      return { passed: valid, detail: valid ? 'Matches the schema' : clip(ajv.errorsText()) };
    }
    case 'response_matches':
    case 'response_not_matches': {
      const hit = new RegExp(check.pattern, 'm').exec(ctx.response);
      return {
        passed: (hit !== null) === (check.type === 'response_matches'),
        detail: hit ? `Matched "${clip(hit[0], 120)}"` : 'No match',
      };
    }
    case 'tool_used':
    case 'tool_not_used': {
      const count = ctx.events.filter((e) => matchesTool(e, check.tool)).length;
      return { passed: count > 0 === (check.type === 'tool_used'), detail: `Used ${count} times` };
    }
    case 'command': {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-'));
      try {
        fs.cpSync(ctx.dir, tmp, { recursive: true, verbatimSymlinks: true });
        const r = await exec('bash', ['-c', check.run], {
          cwd: tmp,
          env: agentEnv(tmp),
          timeoutMs: check.timeout_seconds * 1000,
        });
        if (r.timedOut) return { passed: false, detail: `Timed out after ${check.timeout_seconds}s` };
        const out = clip((r.stdout + r.stderr).trim().replaceAll(tmp, '.'));
        const matched = !check.stdout_matches || new RegExp(check.stdout_matches, 'm').test(r.stdout);
        return {
          passed: r.code === check.exit_code && matched,
          detail: `Exit ${r.code}${matched ? '' : ', output did not match'}${out ? `: ${out}` : ''}`,
        };
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
}

export function checkName(check: Check): string {
  if (check.name) return check.name;
  const about =
    'path' in check
      ? check.path
      : 'pattern' in check
        ? `/${check.pattern}/`
        : 'tool' in check
          ? check.tool
          : 'run' in check
            ? check.run
            : check.paths.join(', ');
  return `${check.type.replaceAll('_', ' ')}: ${about}`;
}

export async function runChecks(checks: Check[], ctx: CheckContext): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const check of checks) {
    let outcome: Outcome;
    try {
      outcome = await evaluate(check, ctx);
    } catch (e) {
      outcome = { passed: false, detail: clip((e as Error).message) };
    }
    out.push({
      name: checkName(check),
      type: check.type,
      required: check.required,
      weight: check.weight,
      ...outcome,
    });
  }
  return out;
}

/** Unit tests for the scripts a skill ships with. No model involved. */
export async function runScriptTests(skillDir: string, tests: ScriptTest[]): Promise<ScriptTestResult[]> {
  const once = async (test: ScriptTest) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'script-'));
    try {
      fs.cpSync(skillDir, tmp, {
        recursive: true,
        dereference: true,
        filter: (src) => !isTestMaterial(path.relative(skillDir, src).split(path.sep).join('/')),
      });
      writeFiles(tmp, test.files);
      const r = await exec(test.run[0], test.run.slice(1), {
        cwd: tmp,
        env: { ...agentEnv(tmp), CLAUDE_SKILL_DIR: tmp },
        stdin: test.stdin,
        timeoutMs: test.timeout_seconds * 1000,
      });
      const problems: string[] = [];
      const { expect } = test;
      if (r.timedOut) problems.push(`timed out after ${test.timeout_seconds}s`);
      else if (r.code !== expect.exit_code)
        problems.push(`exit ${r.code}, expected ${expect.exit_code}: ${clip(r.stderr.trim())}`);
      if (expect.stdout_equals !== undefined && r.stdout.trimEnd() !== expect.stdout_equals.trimEnd())
        problems.push(`stdout was "${clip(r.stdout.trimEnd())}"`);
      if (expect.stdout_matches && !new RegExp(expect.stdout_matches, 'm').test(r.stdout))
        problems.push(`stdout did not match /${expect.stdout_matches}/: "${clip(r.stdout.trimEnd())}"`);
      if (expect.stderr_matches && !new RegExp(expect.stderr_matches, 'm').test(r.stderr))
        problems.push(`stderr did not match /${expect.stderr_matches}/`);
      for (const [rel, want] of Object.entries(expect.files)) {
        const file = path.join(tmp, rel);
        if (!fs.existsSync(file)) problems.push(`${rel} was not created`);
        else if (fs.readFileSync(file, 'utf8').trimEnd() !== want.trimEnd())
          problems.push(`${rel} has different content`);
      }
      return { problems, stdout: r.stdout, durationMs: r.durationMs };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
  return Promise.all(
    tests.map(async (test) => {
      try {
        const first = await once(test);
        if (test.expect.deterministic && !first.problems.length && (await once(test)).stdout !== first.stdout)
          first.problems.push('two identical runs printed different output');
        return {
          name: test.name,
          passed: !first.problems.length,
          detail: first.problems.join('; ') || 'As expected',
          durationMs: first.durationMs,
        };
      } catch (e) {
        return { name: test.name, passed: false, detail: (e as Error).message, durationMs: 0 };
      }
    }),
  );
}

/** What to leave out when comparing a workspace before and after. */
export const isScaffolding = (skillName: string) => (rel: string) =>
  rel === '.git' || rel === `.claude/skills/${skillName}`;

export const snapshotWorkspace = (dir: string, skillName: string) => snapshot(dir, isScaffolding(skillName));
