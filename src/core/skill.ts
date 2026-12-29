import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LineCounter, parseDocument } from 'yaml';
import { hashTree } from './fsutil';

export interface Skill {
  dir: string;
  /** The folder name: this is what Claude Code uses as the command name. */
  name: string;
  raw: string;
  frontmatter: Record<string, unknown>;
  /** 1-based line of each top-level frontmatter key. */
  keyLines: Record<string, number>;
  hasFrontmatter: boolean;
  yamlError?: { message: string; line: number };
  body: string;
  /** 1-based line in SKILL.md on which the body starts. */
  bodyLine: number;
}

/** Test material. Never copied into a workspace: it would tell the agent it is being tested. */
export const isTestMaterial = (rel: string) =>
  /^(evals?|\.git|node_modules|__pycache__)(\/|$)/.test(rel) || /(^|\/)skillbricks[^/]*$/i.test(rel);

export const hashSkill = (dir: string) => hashTree(dir, isTestMaterial);

export function loadSkill(input: string): Skill {
  let dir = path.resolve(input);
  if (path.basename(dir) === 'SKILL.md') dir = path.dirname(dir);
  const file = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(file)) throw new Error(`No SKILL.md in ${dir}`);
  const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const skill: Skill = {
    dir,
    name: path.basename(dir),
    raw,
    frontmatter: {},
    keyLines: {},
    hasFrontmatter: false,
    body: raw,
    bodyLine: 1,
  };
  const match = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/.exec(raw);
  if (!match) return skill;
  const yaml = match[1] ?? '';
  skill.hasFrontmatter = true;
  skill.body = raw.slice(match[0].length);
  skill.bodyLine = match[0].split('\n').length;
  const counter = new LineCounter();
  const doc = parseDocument(yaml, { lineCounter: counter });
  const error = doc.errors[0];
  if (error) {
    skill.yamlError = {
      message: error.message.split('\n')[0],
      line: counter.linePos(error.pos[0]).line + 1,
    };
    return skill;
  }
  const data: unknown = doc.toJS();
  if (data === null) return skill;
  if (typeof data !== 'object' || Array.isArray(data)) {
    skill.yamlError = { message: 'Frontmatter must be a map of fields', line: 2 };
    return skill;
  }
  skill.frontmatter = data as Record<string, unknown>;
  for (const key of Object.keys(skill.frontmatter)) {
    const at = yaml.split('\n').findIndex((l) => l.startsWith(`${key}:`));
    if (at >= 0) skill.keyLines[key] = at + 2;
  }
  return skill;
}

export interface SkillSummary {
  name: string;
  path: string;
  description: string;
  source: string;
  hasSuite: boolean;
}

export const suitePath = (skillDir: string) => path.join(skillDir, 'evals', 'skillbricks.yaml');

/** Skills in the usual places plus any extra folders, which may be a skill or hold several. */
export function discoverSkills(extra: string[] = [], cwd = process.cwd()): SkillSummary[] {
  const config = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  const roots = [
    ...extra.map((dir) => ({ dir: path.resolve(dir), source: 'added' })),
    // Personal first: started from a launcher, the working folder is home and both are the same.
    { dir: path.join(config, 'skills'), source: 'personal' },
    { dir: path.join(cwd, '.claude', 'skills'), source: 'project' },
  ];
  const found = new Map<string, SkillSummary>();
  const add = (dir: string, source: string) => {
    if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return;
    const real = fs.realpathSync(dir);
    if (found.has(real)) return;
    const skill = loadSkill(dir);
    found.set(real, {
      name: skill.name,
      path: dir,
      description: typeof skill.frontmatter.description === 'string' ? skill.frontmatter.description : '',
      source,
      hasSuite: fs.existsSync(suitePath(dir)),
    });
  };
  for (const { dir, source } of roots) {
    if (!fs.existsSync(dir)) continue;
    add(dir, source);
    for (const name of fs.readdirSync(dir)) add(path.join(dir, name), source);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}
