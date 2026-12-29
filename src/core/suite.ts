import fs from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { scanSuite } from './blind';
import { askJson } from './claude';
import type { Config } from './config';
import { isBinary, walk } from './fsutil';
import { scriptTestSchema, suiteSchema, taskSchema, type Finding, type Suite } from './schema';
import { isTestMaterial, suitePath, type Skill } from './skill';

export function parseSuite(text: string): { suite?: Suite; findings: Finding[] } {
  const fail = (message: string, file = 'suite') => ({
    rule: 'suite/schema' as const,
    severity: 'error' as const,
    message,
    file,
  });
  let data: unknown;
  try {
    data = parse(text);
  } catch (e) {
    return { findings: [fail((e as Error).message.split('\n')[0])] };
  }
  const result = suiteSchema.safeParse(data);
  if (result.success) return { suite: result.data, findings: [] };
  return { findings: result.error.issues.map((i) => fail(i.message, i.path.join('.') || 'suite')) };
}

/** Schema problems plus anything in the prompts or files that would tip the agent off. */
export function validateSuite(text: string, skill: Skill): { suite?: Suite; findings: Finding[] } {
  const { suite, findings } = parseSuite(text);
  if (!suite) return { findings };
  const out = scanSuite(suite, skill.name);
  if (/^(true|yes|on|1)$/i.test(String(skill.frontmatter['disable-model-invocation'])))
    out.push({
      rule: 'suite/manual-skill',
      severity: 'error',
      message:
        'This skill sets disable-model-invocation, so Claude can never pick it up on its own and both arms would behave the same',
      file: 'SKILL.md',
    });
  for (const task of suite.tasks) {
    const parts = {
      prompt: task.prompt,
      ...Object.fromEntries(Object.entries(task.files).map(([name, text]) => [`files.${name}`, text])),
      ...Object.fromEntries(task.rubric.map((c) => [`rubric.${c.id}`, c.criterion])),
    };
    for (const [part, text] of Object.entries(parts)) {
      const blank = BLANK.exec(text);
      if (blank)
        out.push({
          rule: 'suite/blank',
          severity: 'error',
          message: `Still to fill in: ${blank[0].slice(2, -2)}`,
          file: `tasks.${task.id}.${part}`,
        });
    }
  }
  for (const task of suite.tasks)
    if (task.fixture && !fs.existsSync(path.join(path.dirname(suitePath(skill.dir)), task.fixture)))
      out.push({
        rule: 'suite/fixture',
        severity: 'error',
        message: `Folder "${task.fixture}" does not exist`,
        file: `tasks.${task.id}`,
      });
  if (suite.runs < 4)
    out.push({
      rule: 'suite/few-runs',
      severity: 'warning',
      message: `${suite.runs} runs per arm cannot reach significance on a single task. Use 4 or more; 5 is the default`,
      file: 'runs',
    });
  if (suite.tasks.every((t) => !t.checks.length))
    out.push({
      rule: 'suite/no-checks',
      severity: 'warning',
      message: 'No deterministic checks: every score depends on the judge',
      file: 'tasks',
    });
  return { suite, findings: out };
}

const HEADER = `# SkillBricks suite. Agents never see this file: evals/ is left out of the workspace.
# Each task runs \`runs\` times with the skill and \`runs\` times without it.
`;
export const formatSuite = (suite: z.input<typeof suiteSchema>) =>
  HEADER + stringify(suite, { lineWidth: 100 });

const suiteName = (skill: Skill) => skill.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-');

/** Marks a blank in the template. A suite with any left cannot run. */
const BLANK = /<<[^<>]+>>/;

const comment = (text: string, indent = '') =>
  (
    text
      .replace(/\s+/g, ' ')
      .trim()
      .match(/.{1,90}(?:\s|$)|\S+/g) ?? []
  )
    .map((line) => `${indent}# ${line.trimEnd()}`)
    .join('\n');

const INTERPRETERS: Record<string, string> = {
  '.py': 'python3',
  '.sh': 'bash',
  '.bash': 'bash',
  '.js': 'node',
  '.mjs': 'node',
  '.cjs': 'node',
};

/** A worked outline for this skill. Everything a person has to supply is a <<blank>>. */
export function starterSuite(skill: Skill): string {
  const scripts = walk(skill.dir, isTestMaterial).flatMap((rel) => {
    const bin = INTERPRETERS[path.extname(rel)];
    return bin ? [{ rel, bin }] : [];
  });
  const bins = [...new Set(scripts.map((s) => s.bin))];
  const { description } = skill.frontmatter;
  const about =
    typeof description === 'string' && description.trim()
      ? `\n# What the skill says it is for:\n${comment(description)}\n`
      : '';
  const permissions = bins.length
    ? `# This skill ships scripts. Agents cannot stop to ask permission, so allow them here.
allowed_tools:
${bins.map((b) => `  - ${JSON.stringify(`Bash(${b} *)`)}`).join('\n')}
`
    : '';
  const tests = scripts.length
    ? `
# Unit tests for the skill's own scripts. No model involved. Remove the # signs to use one.
# script_tests:
${scripts
  .slice(0, 5)
  .map(
    ({ rel, bin }) => `#   - name: ${path.posix.basename(rel)} handles normal input
#     run: ${JSON.stringify([bin, rel])}
#     stdin: "input for the script"
#     expect: { exit_code: 0, stdout_matches: "text it should print" }`,
  )
  .join('\n')}
`
    : '';
  return `${HEADER}#
# Fill in every <<blank>>. The experiment cannot run until they are gone.
${about}
version: 1
name: ${JSON.stringify(suiteName(skill))}
runs: 5
model: sonnet
judge_model: sonnet
${permissions}
tasks:
  # 1. A job the skill should make better.
  - id: main-task
    # Write what a real person would type. Do not name the skill or mention testing. Name the
    # output file, so agents without the skill have a fair chance at the checks.
    prompt: |
      <<What the person asks for, ending with: Save it to output.md>>
    # Files the agent starts with. Realistic content gives realistic results.
    files:
      input.md: |
        <<The material to work from. Delete "files" if the task needs none.>>
    # Facts a program can decide. "required" fails the run outright.
    checks:
      - type: file_exists
        path: output.md
        required: true
      - type: file_unchanged
        path: input.md
      # More to choose from:
      # - { type: file_matches, path: output.md, pattern: "^## " }
      # - { type: file_not_matches, path: output.md, pattern: "TODO" }
      # - { type: command, run: "test $(wc -l < output.md) -lt 50" }
    # Qualities only a reader can judge, scored 0 to 4. One quality per line.
    rubric:
      - id: complete
        criterion: Everything the request asked for is there, and nothing was invented
      - id: quality
        criterion: <<The one thing this skill should improve, and what doing it fully looks like>>

  # 2. A near miss: a related request where the skill should stay out of the way.
  - id: near-miss
    should_trigger: false
    prompt: |
      <<A request that sounds similar but is not a job for this skill>>
    rubric:
      - id: answers
        criterion: The request is answered directly and correctly
${tests}`;
}

/** Remove a suite, and the evals folder too if nothing else is in it. */
export function deleteSuite(skill: Skill): string {
  const file = suitePath(skill.dir);
  if (!fs.existsSync(file)) throw new Error(`${skill.name} has no suite to delete`);
  fs.rmSync(file);
  if (!fs.readdirSync(path.dirname(file)).length) fs.rmdirSync(path.dirname(file));
  return file;
}

export function saveSuite(skill: Skill, text: string, overwrite: boolean): string {
  const file = suitePath(skill.dir);
  if (!overwrite && fs.existsSync(file))
    throw new Error(`${file} already exists. Overwrite it explicitly to replace it.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

const authored = z.object({
  tasks: z.array(taskSchema.omit({ fixture: true })).min(1),
  script_tests: z.array(scriptTestSchema),
});

const AUTHOR = `You design controlled experiments that measure whether a skill (a folder of instructions for a coding agent) improves the agent's work. Your plan is run by a deterministic harness: several fresh agents get each task with the skill installed, and the same number get it without. The agents must not be able to tell.

Tasks
- Write 2 tasks where the skill should help and 1 near-miss (should_trigger: false): a request in a neighbouring area where the skill should stay out of the way.
- Each prompt must read like something a real person typed while working. Never name or hint at the skill, and never mention tests, evaluations, scoring or criteria. Do not use placeholder names such as foo, acme or example.com.
- State every requirement a check depends on, such as file names, so that an agent without the skill has a fair chance. Do not spell out the conventions the skill itself teaches: whether the agent applies them is what is being measured.
- Supply realistic starting files inline when the work needs them. Each task must finish in a few minutes with no network, accounts or package installs.

Checks
- Prefer deterministic checks over the rubric for anything a program can decide. Make them robust to harmless variation in wording, case and whitespace.
- Mark a check required only when failing it makes the result useless.
- Patterns are JavaScript regular expressions with the m flag. Never check whether a skill was used: the harness records that.

Rubric
- 2 to 4 criteria per task for qualities a program cannot decide. Each must be judged from the output alone, describe one observable quality, and say what fully meeting it looks like. Never mention the skill.

Script tests
- If the skill ships scripts, write unit tests for them: normal input, an edge case and bad input. Commands run from the skill folder. Only assert what you can work out from the source. If there are no scripts, return an empty list.`;

/** The orchestrator's half of the work: turn a skill into tasks, checks and a rubric. */
export async function generateSuite(
  config: Config,
  skill: Skill,
  opts: { model: string; signal?: AbortSignal; onProgress?: (message: string) => void },
): Promise<{ text: string; costUsd: number; findings: Finding[] }> {
  let budget = 120_000;
  const files = walk(skill.dir, isTestMaterial).map((rel) => {
    const data = fs.readFileSync(path.join(skill.dir, rel));
    if (isBinary(data)) return `<file path="${rel}">[binary]</file>`;
    const text = data.toString('utf8').slice(0, Math.min(30_000, budget));
    budget -= text.length;
    return `<file path="${rel}">\n${text}\n</file>`;
  });
  const base = `<skill name="${skill.name}">\n${files.join('\n')}\n</skill>\n\nDesign the experiment.`;
  opts.onProgress?.(`Read ${files.length} files, ${base.length.toLocaleString('en')} characters`);
  let prompt = base;
  let costUsd = 0;
  let last: Finding[] = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    opts.onProgress?.(
      attempt === 1
        ? `Asking ${opts.model} for tasks, checks, a rubric and script tests`
        : `Asking for ${last.length} fixes (attempt ${attempt} of 3)`,
    );
    const reply = await askJson(config, {
      model: opts.model,
      system: AUTHOR,
      prompt,
      schema: z.toJSONSchema(authored, { io: 'input' }),
      timeoutMs: 600_000,
      signal: opts.signal,
    });
    costUsd += reply.costUsd;
    const draft = reply.value as z.input<typeof authored>;
    const text = formatSuite({
      version: 1,
      name: suiteName(skill),
      runs: 5,
      model: 'sonnet',
      judge_model: 'sonnet',
      ...draft,
    });
    const { suite, findings } = validateSuite(text, skill);
    if (suite) {
      const count = (f: (t: Suite['tasks'][number]) => unknown[]) =>
        suite.tasks.reduce((a, t) => a + f(t).length, 0);
      opts.onProgress?.(
        `Got ${suite.tasks.length} tasks, ${count((t) => t.checks)} checks, ${count((t) => t.rubric)} rubric criteria, ${suite.script_tests.length} script tests for $${reply.costUsd.toFixed(2)}`,
      );
    }
    for (const f of findings) opts.onProgress?.(`Problem in ${f.file}: ${f.message}`);
    last = findings.filter((f) => f.severity === 'error');
    if (!last.length) return { text, costUsd, findings };
    prompt = `${base}\n\nYour previous plan:\n${JSON.stringify(draft)}\n\nFix these problems and return the whole plan again:\n${last.map((f) => `- ${f.file}: ${f.message}`).join('\n')}`;
  }
  throw new Error(`Could not write a valid suite in 3 attempts. Last problem: ${last[0]?.message}`);
}
