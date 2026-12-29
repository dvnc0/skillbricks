import type { Finding, Severity } from './schema';

/** Every rule, phrased as what holds when it passes. Findings can only use ids listed here. */
export const RULES = {
  'frontmatter/missing': 'SKILL.md starts with frontmatter on its first line',
  'frontmatter/yaml': 'The frontmatter is valid YAML',
  'frontmatter/unknown-field': 'Every field is one Claude Code recognises',
  'frontmatter/type': 'Every field holds the right type of value',
  'frontmatter/value': 'Fields with fixed options use one of them',
  'frontmatter/name-format': 'The name is lowercase words joined by hyphens, 64 characters at most',
  'frontmatter/name-mismatch': 'The name matches the folder',
  'frontmatter/name-missing': 'There is a name, as the Agent Skills spec requires',
  'frontmatter/description-missing': 'There is a description',
  'frontmatter/description-length': 'The description fits the 1,536-character skill listing',
  'frontmatter/description-portable': 'The description fits the 1,024 characters of the Agent Skills spec',
  'frontmatter/description-thin': 'The description is long enough to be useful (40 characters)',
  'frontmatter/description-trigger': 'The description says when to use the skill',
  'frontmatter/description-voice': 'The description is written in the third person',
  'frontmatter/description-tags': 'The description has no angle-bracket tags',
  'frontmatter/tool-syntax': 'Tool lists use real tool names or Tool(pattern) rules',
  'frontmatter/tool-broad': 'The skill does not pre-approve every shell command',
  'frontmatter/needs-fork': 'Fields that only work with context: fork are used with it',
  'frontmatter/unreachable': 'Someone can invoke the skill: Claude, the user or both',
  'frontmatter/compatibility-length': 'compatibility is 500 characters at most',
  'static/empty-body': 'SKILL.md has instructions',
  'static/body-length': 'The instructions are 500 lines at most',
  'static/broken-reference': 'Every bundled file the text points to exists',
  'static/escapes-skill': 'No reference points outside the skill folder',
  'static/orphan': 'Every file meant for Claude is mentioned somewhere',
  'static/syntax': 'Bundled scripts and JSON files parse',
  'static/syntax-skipped': 'The programs needed to check script syntax are installed',
  'static/shebang': 'Shell scripts start with a #! line',
  'static/unused-argument': 'Every declared argument is used',
  'static/argument-hint': 'A skill that takes arguments has an argument hint',
  'static/secret': 'Nothing looks like a credential',
  'static/dangerous-command': 'No obviously dangerous commands',
  'static/machine-path': 'No paths that exist on only one machine',
  'static/large-file': 'No file is larger than 1 MB',
  'suite/schema': 'The suite is valid YAML and every field is allowed',
  'suite/blank': 'Every <<blank>> from the template is filled in',
  'suite/manual-skill': 'Claude is allowed to pick this skill on its own',
  'suite/fixture': 'Every fixture folder exists',
  'suite/few-runs': 'There are enough runs to tell a real gap from chance',
  'suite/no-checks': 'At least one task has a check that needs no judge',
  'blind/tell': 'No wording reveals that this is an evaluation',
  'blind/names-skill': 'No prompt names the skill',
  'blind/aware': 'The agent never said it was being tested',
  'blind/out-of-bounds': 'The agent never reached another run or the results',
  'blind/contaminated': 'An agent without the skill never found a copy of it',
} as const;
export type RuleId = keyof typeof RULES;

export interface RuleResult {
  rule: RuleId;
  about: string;
  /** "skipped" means an earlier problem made it impossible to check. */
  status: 'passed' | 'skipped' | Severity;
  count: number;
}

const all = Object.keys(RULES) as RuleId[];
export const RULE_SETS = {
  skill: all.filter((r) => /^(frontmatter|static)\//.test(r) || r === 'blind/tell'),
  suite: all.filter((r) => r.startsWith('suite/') || r === 'blind/tell' || r === 'blind/names-skill'),
};

/** The whole checklist, not only what went wrong. */
export function ruleResults(set: keyof typeof RULE_SETS, findings: Finding[]): RuleResult[] {
  const hit = (rule: RuleId) => findings.some((f) => f.rule === rule);
  const unreadable = hit('frontmatter/missing') || hit('frontmatter/yaml');
  return RULE_SETS[set].map((rule) => {
    const hits = findings.filter((f) => f.rule === rule);
    const worst = (['error', 'warning', 'info'] as const).find((s) => hits.some((f) => f.severity === s));
    const skipped =
      (unreadable && rule.startsWith('frontmatter/')) || (set === 'suite' && hit('suite/schema'));
    return {
      rule,
      about: RULES[rule],
      status: worst ?? (skipped ? 'skipped' : 'passed'),
      count: hits.length,
    };
  });
}
