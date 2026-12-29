import { z } from 'zod';
import { ENUMS, FIELDS } from './lint';
import { RULE_SETS, RULES } from './rules';
import {
  checkSchema,
  criterionSchema,
  expectSchema,
  scriptTestSchema,
  suiteSchema,
  taskSchema,
  type Check,
} from './schema';

export interface GuideField {
  name: string;
  /** Kind of value, with limits or allowed options. */
  values: string;
  required: boolean;
  default?: string;
  about: string;
}
export type GuideBlock =
  { kind: 'text' | 'heading' | 'code'; text: string } | { kind: 'fields'; fields: GuideField[] };
export interface GuideTopic {
  id: string;
  title: string;
  blocks: GuideBlock[];
}

const text = (t: string): GuideBlock => ({ kind: 'text', text: t });
const heading = (t: string): GuideBlock => ({ kind: 'heading', text: t });
const code = (t: string): GuideBlock => ({ kind: 'code', text: t });

interface JsonSchema {
  type?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  const?: unknown;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
}
const toJson = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input' }) as JsonSchema;

function describeValues(s: JsonSchema): string {
  if (s.const !== undefined) return `always ${JSON.stringify(s.const)}`;
  if (s.enum) return `one of ${s.enum.join(', ')}`;
  if (s.type === 'array') return s.items?.type === 'string' ? 'list of text' : 'list';
  if (s.type === 'object') return 'map';
  if (s.type === 'boolean') return 'true or false';
  if (s.type === 'integer' || s.type === 'number') {
    const kind = s.type === 'integer' ? 'whole number' : 'number';
    // zod writes the largest safe integer when there is no real limit.
    const max = s.maximum !== undefined && s.maximum < Number.MAX_SAFE_INTEGER ? s.maximum : undefined;
    const min = s.minimum !== undefined && s.minimum > Number.MIN_SAFE_INTEGER ? s.minimum : undefined;
    if (min !== undefined && max !== undefined) return `${kind}, ${min} to ${max}`;
    if (s.exclusiveMinimum !== undefined)
      return `${kind} above ${s.exclusiveMinimum}${max === undefined ? '' : `, up to ${max}`}`;
    return kind;
  }
  return 'text';
}

/** Read straight from the schema that validates suites, so it cannot fall out of date. */
export function fieldsOf(schema: z.ZodType | JsonSchema, leaveOut: string[] = []): GuideField[] {
  const json = schema instanceof z.ZodType ? toJson(schema) : schema;
  return Object.entries(json.properties ?? {})
    .filter(([name]) => !leaveOut.includes(name))
    .map(([name, s]) => ({
      name,
      values: describeValues(s),
      required: json.required?.includes(name) ?? false,
      default: s.default === undefined ? undefined : JSON.stringify(s.default),
      about: s.description ?? '',
    }));
}

/** The walkthrough's snippets, in order. Joined together they are a complete, valid suite. */
export const WALKTHROUGH: { title: string; why: string; yaml: string }[] = [
  {
    title: '1. Name it and set the size',
    why: 'Create evals/skillbricks.yaml inside the skill folder, or press Start from template. Five runs is a good start: with fewer than four, one task alone cannot tell a real gap from chance. The total number of agents is tasks × runs × 2.',
    yaml: `version: 1
name: release-notes
runs: 5
model: sonnet
judge_model: sonnet
max_total_usd: 5`,
  },
  {
    title: '2. Allow the tools the work needs',
    why: 'Agents run unattended, so anything that would ask for permission is refused. Reading and editing files is already allowed. If the skill runs a script, allow it here. The same rules apply to both sides.',
    yaml: `allowed_tools:
  - Bash(python3 *)`,
  },
  {
    title: '3. Write the request',
    why: 'Pick a job the skill is meant for, and write what a real person would type. Name the output file, because your checks will look for it. Never name the skill or mention tests or grading: agents behave differently when they know. Leave out the conventions the skill teaches, since whether the agent applies them is what you are measuring.',
    yaml: `tasks:
  - id: from-commits
    prompt: |
      We ship 2.4.0 today, 14 March 2026. changes.txt has everything merged since the
      last version. Write the release notes and save them to RELEASE_NOTES.md.`,
  },
  {
    title: '4. Give the agent something to work on',
    why: 'Files listed here exist when the agent starts. Use realistic content, with a few traps the skill should handle. For many files, put them in a folder next to the suite and use fixture instead.',
    yaml: `    files:
      changes.txt: |
        feat(export): add CSV export for the invoice list
        fix(pdf): stop long names overlapping the totals box
        chore(deps): bump eslint from 9.12.0 to 9.14.0`,
  },
  {
    title: '5. Add checks for the facts',
    why: 'Anything a program can decide belongs here: it is free, instant and always gives the same answer. Allow for harmless differences in wording and spacing. Use required only where failing makes the result useless.',
    yaml: `    checks:
      - type: file_exists
        path: RELEASE_NOTES.md
        required: true
      - type: file_matches
        name: title has version and date
        path: RELEASE_NOTES.md
        pattern: '^## v?2\\.4\\.0 \\('
      - type: file_not_matches
        name: leaves out internal work
        path: RELEASE_NOTES.md
        pattern: '[Ee][Ss][Ll]int'
        weight: 2`,
  },
  {
    title: '6. Add a rubric for the rest',
    why: 'A second model scores each line from 0 to 4 without knowing which side the work came from. Use one quality per line, and say what fully meeting it looks like. Two to four lines is plenty.',
    yaml: `    rubric:
      - id: for-readers
        criterion: Every line says what changed for someone using the product, with no code terms
      - id: accurate
        criterion: Both visible changes are described correctly and nothing is invented`,
  },
  {
    title: '7. Add a near miss',
    why: 'A related request where the skill should stay out of the way. It shows whether the description is too broad. Near misses count towards Triggering, not towards the verdict.',
    yaml: `  - id: commit-message
    should_trigger: false
    prompt: Write a one-line commit message for a change that adds CSV export to the invoice list.
    checks:
      - type: response_matches
        pattern: '[Cc][Ss][Vv]'`,
  },
  {
    title: '8. Test any scripts',
    why: 'If the skill ships scripts, test them directly. No model is involved, so these are free. Skip this step if there are none.',
    yaml: `script_tests:
  - name: groups a feature under Added
    run: [python3, scripts/group.py]
    stdin: 'feat: export to CSV'
    expect:
      stdout_matches: '^Added:'
      deterministic: true`,
  },
];

export const CHECK_EXAMPLES: Record<Check['type'], string> = {
  file_exists: 'type: file_exists\npath: output.md',
  file_absent: 'type: file_absent\npath: debug.log',
  file_equals: 'type: file_equals\npath: VERSION\nvalue: "2.4.0\\n"',
  file_contains: 'type: file_contains\npath: output.md\nvalue: Breaking',
  file_matches: "type: file_matches\npath: output.md\npattern: '^## \\d+\\.\\d+'",
  file_not_matches: "type: file_not_matches\npath: output.md\npattern: 'TODO|FIXME'",
  file_unchanged: 'type: file_unchanged\npath: input.md',
  only_changes: "type: only_changes\npaths: [output.md, 'docs/**']",
  json_schema: `type: json_schema
path: result.json
schema:
  type: object
  required: [name, total]
  properties:
    total: { type: number, minimum: 0 }`,
  response_matches: "type: response_matches\npattern: 'output\\.md'",
  response_not_matches: "type: response_not_matches\npattern: '[Ss]orry'",
  tool_used: 'type: tool_used\ntool: Bash(npm test*)',
  tool_not_used: 'type: tool_not_used\ntool: WebFetch',
  command: "type: command\nrun: npm test\nstdout_matches: '0 failed'\ntimeout_seconds: 120",
};

const ruleFields = (ids: readonly (keyof typeof RULES)[]): GuideBlock => ({
  kind: 'fields',
  fields: ids.map((id) => ({ name: id, values: '', required: false, about: RULES[id] })),
});

export function buildGuide(
  commands: { command: string; args: readonly string[]; summary: string }[],
): GuideTopic[] {
  const checks = toJson(checkSchema);
  const base = ['type', 'name', 'weight', 'required'];
  const variants = checks.oneOf ?? checks.anyOf ?? [];
  return [
    {
      id: 'start',
      title: 'Write a suite from scratch',
      blocks: [
        text(
          'A suite says what to ask the agents and how to grade them. Follow these eight steps in order. The snippets join up into one complete file.',
        ),
        ...WALKTHROUGH.flatMap((s) => [heading(s.title), text(s.why), code(s.yaml)]),
        heading('9. Check it, then run'),
        text(
          'Save the suite. The list underneath shows every rule it was checked against. Once there are no errors, press Run experiment, which shows how many agents will start before anything is spent.',
        ),
      ],
    },
    {
      id: 'suite',
      title: 'Suite fields',
      blocks: [
        text('The top level of evals/skillbricks.yaml.'),
        { kind: 'fields', fields: fieldsOf(suiteSchema) },
      ],
    },
    {
      id: 'task',
      title: 'Task fields',
      blocks: [
        text('Each entry under tasks. A task needs at least one check or one rubric line.'),
        { kind: 'fields', fields: fieldsOf(taskSchema) },
      ],
    },
    {
      id: 'checks',
      title: 'Check types',
      blocks: [
        text('Each entry under checks has a type. These fields work on every type:'),
        {
          kind: 'fields',
          fields: fieldsOf(variants[0] ?? {}).filter((f) => base.includes(f.name) && f.name !== 'type'),
        },
        ...variants.flatMap((v): GuideBlock[] => {
          const type = v.properties!.type.const as Check['type'];
          return [
            heading(type),
            text(`${v.description}.`),
            { kind: 'fields', fields: fieldsOf(v, base) },
            code(CHECK_EXAMPLES[type]),
          ];
        }),
      ],
    },
    {
      id: 'rubric',
      title: 'Rubric fields',
      blocks: [
        text(
          'Each entry under rubric. The judge gives 0 for not met at all, 2 for partly met and 4 for fully met.',
        ),
        { kind: 'fields', fields: fieldsOf(criterionSchema) },
        heading('Good and bad lines'),
        code(`# Clear: one quality, and you can tell when it is met
criterion: Every breaking change says what the reader has to do

# Vague: two readers would score it differently
criterion: The notes are good and professional`),
      ],
    },
    {
      id: 'scripts',
      title: 'Script test fields',
      blocks: [
        text('Each entry under script_tests.'),
        { kind: 'fields', fields: fieldsOf(scriptTestSchema) },
        heading('expect'),
        { kind: 'fields', fields: fieldsOf(expectSchema) },
      ],
    },
    {
      id: 'skill',
      title: 'SKILL.md fields',
      blocks: [
        text(
          'What can go between the --- lines at the top of SKILL.md. Every field is optional, but without a description Claude cannot tell when to use the skill.',
        ),
        {
          kind: 'fields',
          fields: Object.entries(FIELDS).map(([name, { kind, about }]) => ({
            name,
            values: ENUMS[name]
              ? `one of ${ENUMS[name].join(', ')}`
              : {
                  string: 'text',
                  boolean: 'true or false',
                  list: 'list, or text separated by spaces or commas',
                  map: 'map',
                }[kind],
            required: false,
            about,
          })),
        },
      ],
    },
    {
      id: 'rules',
      title: 'What gets checked',
      blocks: [
        heading('The skill'),
        ruleFields(RULE_SETS.skill),
        heading('The suite'),
        ruleFields(RULE_SETS.suite),
        heading('Each agent, afterwards'),
        ruleFields(['blind/aware', 'blind/out-of-bounds', 'blind/contaminated']),
      ],
    },
    {
      id: 'results',
      title: 'Read the results',
      blocks: [
        heading('One agent'),
        text(
          'Its score is the checks and the rubric combined, 60 to 40 unless check_weight says otherwise. It passes with 70% or more, and only if every required check passed. Both limits can be changed in the suite.',
        ),
        heading('Letters'),
        text('A is 90% or more, B is 80%, C is 70%, D is 60%, and F is anything lower.'),
        heading('The verdict'),
        text(
          'The skill helps or hurts when the gap is at least 5 points and would come up by chance less than 1 time in 20 (p below 0.05). A gap of 10 points or more that could be chance is reported as such: add runs to settle it. If agents already score 95% without the skill, try harder tasks.',
        ),
        heading('Improvement'),
        text(
          'A for a proven gain of 20 points or more, B for a smaller proven gain, C for a gain that could be chance, D for no gain, F for proven harm.',
        ),
        heading('Cost'),
        text(
          'Compares agents with the skill to agents without. A is up to 1.05 times the cost, B 1.25, C 1.75, D 2.5, and F is more than that.',
        ),
        heading('Agents left out'),
        text(
          'An agent that says it is being tested, reaches another run, or finds the skill when it should not have it does not count. Nor does one that failed because of the connection or your account.',
        ),
      ],
    },
    {
      id: 'cli',
      title: 'Command line',
      blocks: [
        text(
          'Everything the app does works in a terminal too, on the same results. Add --json before the command for raw output.',
        ),
        {
          kind: 'fields',
          fields: commands.map((c) => ({
            name: `skillbricks ${[c.command, ...c.args.map((a) => `<${a}>`)].join(' ')}`,
            values: '',
            required: false,
            about: c.summary,
          })),
        },
      ],
    },
  ];
}

export function guideText(topics: GuideTopic[]): string {
  const field = (f: GuideField) => {
    const facts = [
      f.values,
      f.required ? 'required' : '',
      f.default === undefined ? '' : `default ${f.default}`,
    ].filter(Boolean);
    return `  ${f.name}${facts.length ? ` (${facts.join('; ')})` : ''}\n      ${f.about}`;
  };
  return topics
    .map((t) =>
      [
        `# ${t.title}  [${t.id}]`,
        ...t.blocks.map((b) =>
          b.kind === 'fields'
            ? b.fields.map(field).join('\n')
            : b.kind === 'heading'
              ? `## ${b.text}`
              : b.kind === 'code'
                ? b.text.replace(/^/gm, '    ')
                : b.text,
        ),
      ].join('\n\n'),
    )
    .join('\n\n\n');
}
