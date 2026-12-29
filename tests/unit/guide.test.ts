import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildGuide, CHECK_EXAMPLES, WALKTHROUGH } from '../../src/core/guide';
import { ruleResults } from '../../src/core/rules';
import { checkSchema } from '../../src/core/schema';
import { loadSkill } from '../../src/core/skill';
import { validateSuite } from '../../src/core/suite';
import { sandbox, SHOUT } from '../fixtures';

let box: ReturnType<typeof sandbox>;
beforeEach(() => void (box = sandbox()));
afterEach(() => box.cleanup());

describe('help', () => {
  it('walks through to a suite that is valid and gives nothing away', () => {
    const skill = loadSkill(box.skill({ 'SKILL.md': SHOUT }, 'release-notes'));
    const { suite, findings } = validateSuite(WALKTHROUGH.map((s) => s.yaml).join('\n'), skill);
    expect(findings).toEqual([]);
    expect(suite?.tasks).toHaveLength(2);
    expect(suite?.script_tests).toHaveLength(1);
  });

  it.each(Object.entries(CHECK_EXAMPLES))('has a working example for %s', (type, yaml) => {
    expect(checkSchema.parse(parse(yaml)).type).toBe(type);
  });

  it('explains every field and every check type', () => {
    const guide = buildGuide([]);
    const fields = guide.flatMap((t) => t.blocks.flatMap((b) => (b.kind === 'fields' ? b.fields : [])));
    expect(fields.filter((f) => !f.about).map((f) => f.name)).toEqual([]);
    const checks = guide.find((t) => t.id === 'checks')!.blocks;
    for (const type of Object.keys(CHECK_EXAMPLES))
      expect(checks).toContainEqual({ kind: 'heading', text: type });
    expect(fields).toContainEqual({
      name: 'runs',
      values: 'whole number, 1 to 50',
      required: false,
      default: '5',
      about: 'Agents per task on each side',
    });
  });
});

it('does not claim a pass for rules it could not check', () => {
  const results = ruleResults('skill', [
    { rule: 'frontmatter/yaml', severity: 'error', message: '', file: 'SKILL.md' },
  ]);
  const status = (rule: string) => results.find((r) => r.rule === rule)?.status;
  expect(status('frontmatter/yaml')).toBe('error');
  expect(status('frontmatter/name-format')).toBe('skipped');
  expect(status('static/orphan')).toBe('passed');
});
