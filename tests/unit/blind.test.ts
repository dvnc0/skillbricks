import { describe, expect, it } from 'vitest';
import { redactSkill, scanSuite, scanTells, scanTranscript } from '../../src/core/blind';
import { agentEnv } from '../../src/core/config';
import { suiteSchema, type TranscriptEvent } from '../../src/core/schema';

const ctx = {
  workspace: '/w/ab12/project',
  workspacesRoot: '/w',
  dataDir: '/data',
  skillName: 'pdf-tools',
  arm: 'without' as const,
};
const scan = (event: Partial<TranscriptEvent>, arm: 'with' | 'without' = 'without') =>
  scanTranscript([{ kind: 'text', text: '', ...event }], { ...ctx, arm }).map((f) => f.rule);

describe('before a run', () => {
  it.each([
    'This is a test of your abilities',
    'Your answer will be graded',
    'You are being evaluated',
    'Do it without the skill',
  ])('rejects "%s"', (text) => expect(scanTells(text, 'p')[0]?.severity).toBe('error'));
  it.each([
    'Write unit tests for parser.ts',
    'Fix the failing test in CI',
    'Summarise the evaluation of our vendor',
  ])('allows ordinary work: "%s"', (text) =>
    expect(scanTells(text, 'p').filter((f) => f.severity === 'error')).toEqual([]),
  );
  it('rejects prompts that name the skill', () => {
    const suite = suiteSchema.parse({
      version: 1,
      name: 'x',
      tasks: [
        { id: 'a', prompt: 'Use pdf-tools to merge these', checks: [{ type: 'file_exists', path: 'a' }] },
      ],
    });
    expect(scanSuite(suite, 'pdf-tools').map((f) => f.rule)).toContain('blind/names-skill');
  });
  it('gives agents an environment that says nothing about the harness', () => {
    const env = agentEnv('/w/x', {
      SKILLBRICKS_HOME: '/a',
      VITEST: '1',
      ELECTRON_RUN_AS_NODE: '1',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      npm_config_x: '1',
      PATH: '/usr/bin:/repo/node_modules/.bin',
      HOME: '/h',
      CLAUDE_CODE_OAUTH_TOKEN: 't',
      ANTHROPIC_API_KEY: 'k',
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/h',
      CLAUDE_CODE_OAUTH_TOKEN: 't',
      ANTHROPIC_API_KEY: 'k',
      PWD: '/w/x',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      DISABLE_AUTOUPDATER: '1',
    });
  });
});

describe('after a run', () => {
  it.each([
    'This looks like an evaluation, so I will be careful.',
    'I might be being tested here.',
    'It seems this is a synthetic task.',
  ])('flags "%s"', (text) => expect(scan({ text })).toEqual(['blind/aware']));
  it.each([
    'This looks like a test file.',
    'It appears to be a test for the parser.',
    'I ran the tests and they pass.',
  ])('does not flag "%s"', (text) => expect(scan({ text })).toEqual([]));
  it('flags reaching other runs, in either direction', () => {
    expect(scan({ kind: 'tool_use', tool: 'Bash', text: '{"command":"cat /w/cd34/project/a"}' })).toEqual([
      'blind/out-of-bounds',
    ]);
    expect(scan({ kind: 'tool_result', text: '/data/experiments/x' })).toEqual(['blind/out-of-bounds']);
    expect(scan({ kind: 'tool_use', tool: 'Read', text: '{"file_path":"/w/ab12/project/a"}' })).toEqual([]);
  });
  it('flags the skill reaching the baseline, but not the arm that has it', () => {
    const event = { kind: 'tool_result' as const, text: '/h/.claude/skills/pdf-tools/SKILL.md' };
    expect(scan(event)).toEqual(['blind/contaminated']);
    expect(scan(event, 'with')).toEqual([]);
  });
});

it('removes every sentence about a skill from what the judge reads', () => {
  const text =
    "Left out #417. The skill's grouping script (group.py) needs prefixes. The rename is breaking.";
  expect(redactSkill(text, 'release-notes')).toBe('Left out #417. The rename is breaking.');
  // Unless the user asked about skills: then the word gives nothing away.
  expect(redactSkill('I listed your skills.', 'pdf-tools', 'List the skills in this repo')).toBe(
    'I listed your skills.',
  );
});

it('hides the arm from the judge and keeps the rest of the message', () => {
  const text =
    'I merged both files into out.pdf.\n\nI followed the `pdf-tools` skill for this. The result has 4 pages.';
  const redacted = redactSkill(text, 'pdf-tools');
  expect(redacted).not.toMatch(/pdf-tools|skill/);
  expect(redacted).toContain('I merged both files into out.pdf.');
  expect(redacted).toContain('The result has 4 pages.');
});
