import fs from 'node:fs';
import path from 'node:path';
import { scanTells } from './blind';
import { isBinary, walk } from './fsutil';
import { exec } from './process';
import type { Finding, Severity } from './schema';
import type { RuleId } from './rules';
import { isTestMaterial, type Skill } from './skill';

type RuleIn<P extends string> = RuleId extends infer R ? (R extends `${P}/${infer S}` ? S : never) : never;

// https://code.claude.com/docs/en/skills#frontmatter-reference
type Kind = 'string' | 'boolean' | 'list' | 'map';
export const FIELDS: Record<string, { kind: Kind; about: string }> = {
  name: { kind: 'string', about: 'Name of the skill. Defaults to the folder name, and should match it' },
  description: {
    kind: 'string',
    about: 'What the skill does and when to use it. Claude reads this to decide. Put the main use first',
  },
  when_to_use: {
    kind: 'string',
    about: 'More on when to use it, such as trigger phrases. Added to the description',
  },
  'argument-hint': { kind: 'string', about: 'Hint shown when typing the command, such as [issue-number]' },
  arguments: { kind: 'list', about: 'Names for positional arguments, used in the text as $name' },
  'disable-model-invocation': {
    kind: 'boolean',
    about: 'true means only you can start it, by typing its name. Such a skill cannot be tested here',
  },
  'user-invocable': { kind: 'boolean', about: 'false hides it from the / menu, so only Claude can use it' },
  'allowed-tools': { kind: 'list', about: 'Tools Claude may use without asking while the skill is active' },
  'disallowed-tools': { kind: 'list', about: 'Tools Claude may not use while the skill is active' },
  model: { kind: 'string', about: 'Model to use when you start the skill by name' },
  effort: { kind: 'string', about: 'How hard Claude should think while the skill is active' },
  context: { kind: 'string', about: 'fork runs the skill in its own subagent' },
  agent: { kind: 'string', about: 'Type of subagent, with context: fork' },
  background: { kind: 'boolean', about: 'false waits for the forked subagent to finish' },
  hooks: { kind: 'map', about: 'Hooks that apply while the skill is active' },
  paths: { kind: 'list', about: 'File patterns that activate the skill' },
  shell: { kind: 'string', about: 'Shell for commands embedded in the skill' },
  metadata: { kind: 'map', about: 'Your own data. Claude Code ignores it' },
  license: { kind: 'string', about: 'Licence. Claude Code ignores it' },
  compatibility: {
    kind: 'string',
    about: 'What the skill needs to run, 500 characters at most. Claude Code ignores it',
  },
};
export const ENUMS: Record<string, string[]> = {
  effort: ['low', 'medium', 'high', 'xhigh', 'max'],
  context: ['fork'],
  shell: ['bash', 'powershell'],
};
const BOOLEANS = /^(true|false|yes|no|on|off|1|0)$/i;
const LISTING_CAP = 1536;

const isTrue = (v: unknown) => /^(true|yes|on|1)$/i.test(String(v));

function nearest(key: string): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[-_\s]/g, '');
  return Object.keys(FIELDS).find(
    (f) => norm(f) === norm(key) || norm(f) === `${norm(key)}s` || `${norm(f)}s` === norm(key),
  );
}

function hasKind(value: unknown, kind: Kind): boolean {
  switch (kind) {
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return BOOLEANS.test(String(value));
    case 'list':
      return typeof value === 'string' || (Array.isArray(value) && value.every((v) => typeof v === 'string'));
    case 'map':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

/** Split "Read Bash(git *), Edit" without breaking inside parentheses. */
export function splitTools(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  return String(value).match(/(?:[^\s,(]+(?:\([^)]*\)?)?)/g) ?? [];
}

export function lintFrontmatter(skill: Skill): Finding[] {
  const out: Finding[] = [];
  const add = (rule: RuleIn<'frontmatter'>, severity: Severity, message: string, key?: string) =>
    out.push({
      rule: `frontmatter/${rule}`,
      severity,
      message,
      file: 'SKILL.md',
      line: (key && skill.keyLines[key]) || 1,
    });
  const fm = skill.frontmatter;

  if (!skill.hasFrontmatter) {
    add(
      'missing',
      'error',
      /^\s+---|^\uFEFF/.test(skill.raw)
        ? 'The opening --- must be the very first line, or the whole file is read as plain content'
        : 'No frontmatter found. Start the file with --- and a description',
    );
    return out;
  }
  if (skill.yamlError) {
    out.push({
      rule: 'frontmatter/yaml',
      severity: 'error',
      message: `YAML does not parse, so the skill loads with no fields set: ${skill.yamlError.message}`,
      file: 'SKILL.md',
      line: skill.yamlError.line,
    });
    return out;
  }

  for (const [key, value] of Object.entries(fm)) {
    const kind = FIELDS[key]?.kind;
    if (!kind) {
      const hint = nearest(key);
      add(
        'unknown-field',
        hint ? 'error' : 'warning',
        `"${key}" is not a recognised field and is silently ignored${hint ? `. Did you mean "${hint}"?` : ''}`,
        key,
      );
    } else if (!hasKind(value, kind)) {
      add('type', 'error', `"${key}" should be a ${kind}, found ${JSON.stringify(value)}`, key);
    } else if (ENUMS[key] && !ENUMS[key].includes(String(value))) {
      add(
        'value',
        'error',
        `"${key}" must be one of ${ENUMS[key].join(', ')}; found ${JSON.stringify(value)}`,
        key,
      );
    }
  }

  const name = fm.name;
  if (typeof name === 'string') {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64)
      add(
        'name-format',
        'error',
        'name must be lowercase words joined by single hyphens, 64 characters at most',
        'name',
      );
    if (name !== skill.name)
      add('name-mismatch', 'warning', `name is "${name}" but the folder is "${skill.name}"`, 'name');
  } else if (name === undefined) {
    add('name-missing', 'info', 'name is optional in Claude Code but required by the Agent Skills spec');
  }

  const description = fm.description;
  if (description === undefined || description === '') {
    add('description-missing', 'error', 'Without a description Claude cannot tell when to use this skill');
  } else if (typeof description === 'string') {
    const when = typeof fm.when_to_use === 'string' ? fm.when_to_use : '';
    const total = description.length + when.length;
    if (total > LISTING_CAP)
      add(
        'description-length',
        'error',
        `description is ${total} characters; everything past ${LISTING_CAP} is cut from the skill listing`,
        'description',
      );
    else if (description.length > 1024)
      add(
        'description-portable',
        'info',
        `description is ${description.length} characters; the Agent Skills spec allows 1024`,
        'description',
      );
    if (description.length < 40)
      add(
        'description-thin',
        'warning',
        'description is very short. Say what the skill does and when to use it',
        'description',
      );
    if (
      !isTrue(fm['disable-model-invocation']) &&
      !/\b(when|whenever|trigger|if the user|before|after)\b/i.test(`${description} ${when}`)
    )
      add(
        'description-trigger',
        'warning',
        'description never says when to use the skill. Add a "Use when ..." clause',
        'description',
      );
    if (/^(i|you|we)\b/i.test(description.trim()))
      add(
        'description-voice',
        'info',
        'Write the description in the third person ("Formats ...")',
        'description',
      );
    if (/<[a-z/][^>]*>/i.test(description))
      add('description-tags', 'warning', 'Angle brackets are escaped in the skill listing', 'description');
  }

  for (const key of ['allowed-tools', 'disallowed-tools']) {
    if (fm[key] === undefined || !hasKind(fm[key], 'list')) continue;
    for (const tool of splitTools(fm[key])) {
      if (!/^([A-Z][A-Za-z]+|mcp__[\w-]+(__[\w*-]+)?)(\(.+\))?$/.test(tool))
        add('tool-syntax', 'error', `"${tool}" is not a tool name or Tool(pattern) rule`, key);
      else if (key === 'allowed-tools' && /^Bash(\(\*?\))?$/.test(tool))
        add(
          'tool-broad',
          'warning',
          'This pre-approves every shell command. Narrow it, for example Bash(git *)',
          key,
        );
    }
  }
  for (const key of ['agent', 'background'])
    if (fm[key] !== undefined && fm.context !== 'fork')
      add('needs-fork', 'warning', `"${key}" does nothing without context: fork`, key);
  if (
    isTrue(fm['disable-model-invocation']) &&
    fm['user-invocable'] !== undefined &&
    !isTrue(fm['user-invocable'])
  )
    add('unreachable', 'error', 'Neither Claude nor the user can invoke this skill', 'user-invocable');
  if (typeof fm.compatibility === 'string' && fm.compatibility.length > 500)
    add('compatibility-length', 'error', 'compatibility is limited to 500 characters', 'compatibility');
  return out;
}

const SECRETS =
  /\b(sk-ant-[\w-]{20,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{36}|github_pat_\w{40,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{20,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const DANGER: [RegExp, string][] = [
  [/\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$HOME)(\s|$|\/?\*)/, 'deletes from the root or home folder'],
  [/\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, 'pipes a download straight into a shell'],
  [/--dangerously-skip-permissions\b/, 'turns off permission checks'],
  [/\bchmod\s+(-R\s+)?777\b/, 'makes files writable by everyone'],
];

/** Interpreters used only to parse, never to run. */
const SYNTAX: Record<string, (file: string) => [string, string[]]> = {
  '.sh': (f) => ['bash', ['-n', f]],
  '.bash': (f) => ['bash', ['-n', f]],
  '.py': (f) => [
    'python3',
    ['-I', '-c', 'import ast,sys;ast.parse(open(sys.argv[1],encoding="utf-8").read())', f],
  ],
  '.js': (f) => ['node', ['--check', f]],
  '.mjs': (f) => ['node', ['--check', f]],
  '.cjs': (f) => ['node', ['--check', f]],
};

/** Code fences are examples: links in them are not references. */
const blankFences = (text: string) =>
  text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, (block) => block.replace(/[^\n]/g, ' '));

export async function analyse(skill: Skill): Promise<Finding[]> {
  const out: Finding[] = [];
  const add = (rule: RuleIn<'static'>, severity: Severity, message: string, file: string, line?: number) =>
    out.push({ rule: `static/${rule}`, severity, message, file, line });
  const files = walk(skill.dir, isTestMaterial);
  const fileSet = new Set(files);
  const texts = new Map<string, string>();
  for (const rel of files) {
    const full = path.join(skill.dir, rel);
    if (fs.statSync(full).size > 1_000_000) {
      add('large-file', 'warning', 'Larger than 1 MB', rel);
      continue;
    }
    const data = fs.readFileSync(full);
    if (!isBinary(data)) texts.set(rel, data.toString('utf8'));
  }

  const lines = skill.body.split('\n').length;
  const tokens = Math.round(skill.body.length / 4);
  if (!skill.body.trim()) add('empty-body', 'error', 'SKILL.md has no instructions', 'SKILL.md');
  if (lines > 500)
    add(
      'body-length',
      'warning',
      `Body is ${lines} lines (about ${tokens} tokens), all loaded on every use. Move detail to reference files`,
      'SKILL.md',
    );

  // References: which bundled files does the text reach, and which of its targets are missing?
  const reached = new Set(['SKILL.md']);
  const queue = ['SKILL.md'];
  while (queue.length) {
    const rel = queue.pop()!;
    const text = texts.get(rel);
    if (text === undefined) continue;
    for (const other of files) {
      if (reached.has(other)) continue;
      const folders = other.split('/').slice(0, -1);
      const mentioned =
        text.includes(other) ||
        text.includes(path.posix.basename(other)) ||
        folders.some((f) => text.includes(`${f}/`) || text.includes(`/${f}`) || text.includes(`\`${f}\``));
      if (mentioned) {
        reached.add(other);
        queue.push(other);
      }
    }
    if (!rel.endsWith('.md')) continue;
    const prose = blankFences(text).split('\n');
    prose.forEach((line, i) => {
      const targets = [
        ...[...line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]),
        ...[...line.matchAll(/\$\{CLAUDE_SKILL_DIR\}\/([\w./-]+)/g)].map((m) => `skill:${m[1]}`),
        ...[...line.matchAll(/`((?:scripts|references|assets)\/[\w./-]+\.\w+)`/g)].map(
          (m) => `skill:${m[1]}`,
        ),
      ];
      for (const target of targets) {
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const clean = target.replace(/^skill:/, '').replace(/#.*$/, '');
        // Placeholders and prose such as [label](URL) are not paths.
        if (/[<>{}$*]/.test(clean) || !/[./]/.test(clean)) continue;
        const from = target.startsWith('skill:') ? '.' : path.posix.dirname(rel);
        const resolved = path.posix.normalize(path.posix.join(from, clean)).replace(/\/$/, '');
        const exists =
          fileSet.has(resolved) ||
          files.some((f) => f.startsWith(`${resolved}/`)) ||
          fs.existsSync(path.join(skill.dir, resolved));
        const at = i + 1;
        if (resolved.startsWith('..') || path.posix.isAbsolute(clean))
          add(
            'escapes-skill',
            'warning',
            `"${clean}" is outside the skill folder and will not travel with it`,
            rel,
            at,
          );
        else if (!exists) add('broken-reference', 'error', `"${clean}" does not exist`, rel, at);
      }
    });
  }
  // Not for Claude to read: licences and the like, and .skill files, which are the skill zipped for sharing.
  const orphans = Map.groupBy(
    files.filter(
      (rel) =>
        !reached.has(rel) && !/(^|\/)(LICENSE|README|CHANGELOG|NOTICE|\.|__init__)|\.skill$/i.test(rel),
    ),
    (rel) => path.posix.dirname(rel),
  );
  for (const [folder, group] of orphans)
    add(
      'orphan',
      'warning',
      group.length === 1
        ? 'Nothing in the skill mentions this file, so Claude will not find it'
        : `Nothing in the skill mentions these ${group.length} files, so Claude will not find them`,
      group.length === 1 ? group[0] : `${folder}/`,
    );

  // Arguments
  const body = blankFences(skill.body);
  const declared = skill.frontmatter.arguments;
  if (declared !== undefined && hasKind(declared, 'list')) {
    const names = Array.isArray(declared) ? declared.map(String) : (declared as string).split(/\s+/);
    for (const name of names)
      if (!skill.body.includes(`$${name}`))
        add(
          'unused-argument',
          'warning',
          `Argument "${name}" is declared but $${name} is never used`,
          'SKILL.md',
        );
  }
  if (
    /(^|[^\\])\$(ARGUMENTS|[0-9])\b/.test(body) &&
    skill.frontmatter['argument-hint'] === undefined &&
    declared === undefined
  )
    add('argument-hint', 'info', 'Uses arguments but has no argument-hint', 'SKILL.md');

  for (const [rel, text] of texts) {
    text.split('\n').forEach((line, i) => {
      const at = i + 1;
      if (SECRETS.test(line) && !/placeholder|example|not-a|your-/i.test(line))
        add('secret', 'error', 'Looks like a credential', rel, at);
      for (const [pattern, why] of DANGER)
        if (pattern.test(line)) add('dangerous-command', 'warning', `This command ${why}`, rel, at);
      const home = /(\/home\/|\/Users\/)(?!you\b|user\b|username\b)[\w.-]+/.exec(line);
      if (home) add('machine-path', 'warning', `"${home[0]}" only exists on one machine`, rel, at);
    });
    if (rel.endsWith('.json')) {
      try {
        JSON.parse(text);
      } catch (e) {
        add('syntax', 'error', `Invalid JSON: ${(e as Error).message}`, rel);
      }
    }
  }

  await Promise.all(
    files.map(async (rel) => {
      const parser = SYNTAX[path.extname(rel)];
      const text = texts.get(rel);
      if (!parser || text === undefined) return;
      const [bin, args] = parser(path.join(skill.dir, rel));
      try {
        const result = await exec(bin, args, { cwd: skill.dir, timeoutMs: 15_000 });
        if (result.code !== 0)
          add('syntax', 'error', result.stderr.trim().split('\n').at(-1) || 'Does not parse', rel);
      } catch {
        add('syntax-skipped', 'info', `${bin} is not installed, so syntax was not checked`, rel);
      }
      if (/\.(sh|bash)$/.test(rel) && !text.startsWith('#!'))
        add('shebang', 'info', 'Script has no #! line', rel);
    }),
  );

  // Agents read this file mid-task, so it should not talk about experiments either.
  for (const tell of scanTells(skill.raw, 'SKILL.md'))
    if (tell.severity === 'error') out.push({ ...tell, severity: 'info' });
  return out;
}

const ORDER = { error: 0, warning: 1, info: 2 };
export async function lintSkill(skill: Skill): Promise<Finding[]> {
  return [...lintFrontmatter(skill), ...(await analyse(skill))].sort(
    (a, b) =>
      ORDER[a.severity] - ORDER[b.severity] ||
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.rule.localeCompare(b.rule),
  );
}
