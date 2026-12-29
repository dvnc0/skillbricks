import { ruleResults, type RuleResult } from './rules';
import type { Arm, Experiment, Finding, RunRecord, ScriptTestResult, Suite } from './schema';
import { effect, mean, permutationTest, wilson, type Stratum } from './stats';

export type Letter = 'A' | 'B' | 'C' | 'D' | 'F';
export const letter = (score: number): Letter =>
  score >= 0.9 ? 'A' : score >= 0.8 ? 'B' : score >= 0.7 ? 'C' : score >= 0.6 ? 'D' : 'F';

/** Turn one run's check results and judge scores into a single number and a verdict. */
export function scoreRun(
  run: RunRecord,
  suite: Suite,
): Pick<RunRecord, 'checkScore' | 'judgeScore' | 'score' | 'passed'> {
  const weighted = (items: { weight: number; value: number }[]) => {
    const total = items.reduce((a, i) => a + i.weight, 0);
    return total ? items.reduce((a, i) => a + i.weight * i.value, 0) / total : undefined;
  };
  const checkScore = weighted((run.checks ?? []).map((c) => ({ weight: c.weight, value: c.passed ? 1 : 0 })));
  const judgeScore = weighted((run.judge ?? []).map((j) => ({ weight: j.weight, value: j.score / 4 })));
  const score =
    checkScore === undefined
      ? (judgeScore ?? 0)
      : judgeScore === undefined
        ? checkScore
        : checkScore * suite.check_weight + judgeScore * (1 - suite.check_weight);
  const blocked = (run.checks ?? []).some((c) => c.required && !c.passed);
  return { checkScore, judgeScore, score, passed: !blocked && score >= suite.pass_score };
}

export const isFlagged = (run: RunRecord) => (run.blindness ?? []).some((f) => f.severity === 'error');
/** Runs that count. Infrastructure failures and unblinded runs say nothing fair about the skill. */
export const counts = (run: RunRecord) => run.status === 'done' && !isFlagged(run);

export interface ArmStats {
  runs: number;
  counted: number;
  flagged: number;
  errors: number;
  passed: number;
  passRate: number;
  passInterval: [number, number];
  score: number;
  costUsd: number;
  durationMs: number;
  outputTokens: number;
  turns: number;
  /** Null when nothing passed. */
  costPerPass: number | null;
}

function armStats(runs: RunRecord[]): ArmStats {
  const good = runs.filter(counts);
  const passed = good.filter((r) => r.passed).length;
  const avg = (f: (r: RunRecord) => number) => mean(good.map(f));
  const costUsd = avg((r) => r.usage?.costUsd ?? 0);
  return {
    runs: runs.length,
    counted: good.length,
    flagged: runs.filter(isFlagged).length,
    errors: runs.filter((r) => r.status === 'error').length,
    passed,
    passRate: good.length ? passed / good.length : 0,
    passInterval: wilson(passed, good.length),
    score: avg((r) => r.score ?? 0),
    costUsd,
    durationMs: avg((r) => r.usage?.durationMs ?? 0),
    outputTokens: avg((r) => r.usage?.outputTokens ?? 0),
    turns: avg((r) => r.usage?.turns ?? 0),
    costPerPass: passed ? (costUsd * good.length) / passed : null,
  };
}

export type Verdict =
  'helps' | 'hurts' | 'leaning-better' | 'leaning-worse' | 'no-difference' | 'not-enough-data';

export interface Grade {
  subject: string;
  letter: Letter | null;
  note: string;
}

export interface Report {
  verdict: Verdict;
  headline: string;
  caveats: string[];
  delta: number;
  pValue: number;
  /** With / without. Null when the baseline cost nothing. */
  costRatio: number | null;
  timeRatio: number | null;
  arms: Record<Arm, ArmStats>;
  tasks: {
    id: string;
    shouldTrigger: boolean;
    triggered: number;
    delta: number;
    arms: Record<Arm, ArmStats>;
  }[];
  grades: Grade[];
  totalCostUsd: number;
  judgeCostUsd: number;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const points = (n: number) => `${Math.abs(Math.round(n * 100))} points`;

/** A pure function of the experiment, so it can be recomputed and compared at any time. */
export function buildReport(exp: Experiment): Report {
  const byArm = (runs: RunRecord[]) => ({
    with: armStats(runs.filter((r) => r.arm === 'with')),
    without: armStats(runs.filter((r) => r.arm === 'without')),
  });
  const scores = (runs: RunRecord[]): Stratum => ({
    with: runs.filter((r) => r.arm === 'with' && counts(r)).map((r) => r.score ?? 0),
    without: runs.filter((r) => r.arm === 'without' && counts(r)).map((r) => r.score ?? 0),
  });
  const tasks = exp.suite.tasks.map((task) => {
    const runs = exp.runs.filter((r) => r.taskId === task.id);
    return {
      id: task.id,
      shouldTrigger: task.should_trigger,
      triggered: runs.filter((r) => r.arm === 'with' && counts(r) && r.skillTriggered).length,
      delta: effect([scores(runs)]),
      arms: byArm(runs),
    };
  });

  // The verdict rests on tasks the skill is meant for. Near-misses show up under Triggering.
  const target = new Set(exp.suite.tasks.filter((t) => t.should_trigger).map((t) => t.id));
  const relevant = exp.runs.filter((r) => !target.size || target.has(r.taskId));
  const arms = byArm(relevant);
  const strata = [...new Set(relevant.map((r) => r.taskId))].map((id) =>
    scores(relevant.filter((r) => r.taskId === id)),
  );
  const delta = effect(strata);
  const pValue = permutationTest(strata);
  const ratio = (a: number, b: number) => (a && b ? a / b : null);
  const costRatio = ratio(arms.with.costUsd, arms.without.costUsd);
  const timeRatio = ratio(arms.with.durationMs, arms.without.durationMs);

  const enough = strata.some((s) => s.with.length >= 3 && s.without.length >= 3);
  let verdict: Verdict;
  if (!enough) verdict = 'not-enough-data';
  else if (pValue < 0.05 && Math.abs(delta) >= 0.05) verdict = delta > 0 ? 'helps' : 'hurts';
  else if (Math.abs(delta) >= 0.1) verdict = delta > 0 ? 'leaning-better' : 'leaning-worse';
  else verdict = 'no-difference';

  const headline = {
    helps: `The skill helps: scores are ${points(delta)} higher with it.`,
    hurts: `The skill hurts: scores are ${points(delta)} lower with it.`,
    'leaning-better': `Scores are ${points(delta)} higher with the skill, but this could be chance.`,
    'leaning-worse': `Scores are ${points(delta)} lower with the skill, but this could be chance.`,
    'no-difference': 'The skill made no measurable difference.',
    'not-enough-data': 'Not enough usable runs to compare.',
  }[verdict];

  const caveats: string[] = [];
  if (enough && arms.without.score >= 0.95)
    caveats.push(
      'Agents already do nearly perfectly without the skill, so these tasks leave little room to improve. Try harder ones.',
    );
  if (verdict.startsWith('leaning')) caveats.push('Add runs to settle it.');
  const flagged = exp.runs.filter(isFlagged).length;
  if (flagged)
    caveats.push(`${flagged} of ${exp.runs.length} runs were left out because blindness was broken.`);
  const errors = exp.runs.filter((r) => r.status === 'error').length;
  if (errors) caveats.push(`${errors} runs failed for reasons unrelated to the work and were left out.`);
  const cancelled = exp.runs.filter((r) => r.status === 'cancelled').length;
  if (cancelled) caveats.push(`${cancelled} runs never finished.`);

  const denied = exp.runs.filter((r) => counts(r) && r.denied?.length);
  if (denied.length) {
    const inArm = (arm: Arm) => denied.filter((r) => r.arm === arm).length;
    caveats.push(
      `Agents were refused a tool in ${inArm('with')} runs with the skill and ${inArm('without')} without, for example "${(denied.find((r) => r.arm === 'with') ?? denied[0]).denied![0].slice(0, 120)}". If the skill needs it, add it to allowed_tools in the suite or allowed-tools in the skill.`,
    );
  }

  const lintErrors = exp.lint.filter((f) => f.severity === 'error').length;
  const lintWarnings = exp.lint.filter((f) => f.severity === 'warning').length;
  const scriptsPassed = exp.scriptTests.filter((t) => t.passed).length;
  const withRuns = exp.runs.filter((r) => r.arm === 'with' && counts(r));
  const triggeredRight = withRuns.filter(
    (r) =>
      Boolean(r.skillTriggered) === (exp.suite.tasks.find((t) => t.id === r.taskId)?.should_trigger ?? true),
  ).length;
  const finished = exp.runs.filter((r) => r.status === 'done');
  const improvement: Record<Verdict, Letter | null> = {
    helps: delta >= 0.2 ? 'A' : 'B',
    'leaning-better': 'C',
    'no-difference': 'D',
    'leaning-worse': 'D',
    hurts: 'F',
    'not-enough-data': null,
  };
  const costLetter = (r: number): Letter =>
    r <= 1.05 ? 'A' : r <= 1.25 ? 'B' : r <= 1.75 ? 'C' : r <= 2.5 ? 'D' : 'F';
  const grades: Grade[] = [
    {
      subject: 'Structure',
      letter: letter(1 - lintErrors * 0.25 - lintWarnings * 0.05),
      note: `${lintErrors} errors, ${lintWarnings} warnings`,
    },
    {
      subject: 'Scripts',
      letter: exp.scriptTests.length ? letter(scriptsPassed / exp.scriptTests.length) : null,
      note: exp.scriptTests.length
        ? `${scriptsPassed} of ${exp.scriptTests.length} unit tests pass`
        : 'No script tests',
    },
    {
      subject: 'Triggering',
      letter: withRuns.length ? letter(triggeredRight / withRuns.length) : null,
      note: withRuns.length ? `Right call in ${triggeredRight} of ${withRuns.length} runs` : 'No usable runs',
    },
    {
      subject: 'Results',
      letter: arms.with.counted ? letter(arms.with.score) : null,
      note: arms.with.counted ? `${pct(arms.with.score)} average score with the skill` : 'No usable runs',
    },
    {
      subject: 'Improvement',
      letter: improvement[verdict],
      note: enough
        ? `${delta >= 0 ? '+' : '−'}${points(delta)}, ${pValue < 0.001 ? 'p < 0.001' : `p = ${pValue.toFixed(3)}`}`
        : 'Not enough data',
    },
    {
      subject: 'Cost',
      letter: costRatio === null ? null : costLetter(costRatio),
      note:
        costRatio === null
          ? 'Not enough data'
          : `${costRatio.toFixed(2)} times the cost of working without it`,
    },
    {
      subject: 'Blindness',
      letter: finished.length ? letter(1 - finished.filter(isFlagged).length / finished.length) : null,
      note: finished.length
        ? `${finished.length - finished.filter(isFlagged).length} of ${finished.length} runs clean`
        : 'No finished runs',
    },
  ];
  const judgeCostUsd = exp.runs.reduce((a, r) => a + (r.judgeCostUsd ?? 0), 0);
  return {
    verdict,
    headline,
    caveats,
    delta,
    pValue,
    costRatio,
    timeRatio,
    arms,
    tasks,
    grades,
    judgeCostUsd,
    totalCostUsd: judgeCostUsd + exp.runs.reduce((a, r) => a + (r.usage?.costUsd ?? 0), 0),
  };
}

export const usd = (n: number) => `$${n < 0.1 ? n.toFixed(4) : n.toFixed(2)}`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function reportMarkdown(exp: Experiment, report = buildReport(exp)): string {
  const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  const { with: w, without: o } = report.arms;
  const interval = (a: ArmStats) => `${a.passed}/${a.counted} (${a.passInterval.map(pct).join(' to ')})`;
  return [
    `# ${exp.skillName}: report card`,
    '',
    `**${report.headline}**`,
    '',
    ...report.caveats.map((c) => `- ${c}`),
    ...(report.caveats.length ? [''] : []),
    row(['Subject', 'Grade', 'Why']),
    row(['---', '---', '---']),
    ...report.grades.map((g) => row([g.subject, g.letter ?? 'n/a', g.note])),
    '',
    row(['Average per run', 'With skill', 'Without']),
    row(['---', '---', '---']),
    row(['Score', pct(w.score), pct(o.score)]),
    row(['Passed (95% interval)', interval(w), interval(o)]),
    row(['Cost', usd(w.costUsd), usd(o.costUsd)]),
    row([
      'Cost per pass',
      w.costPerPass === null ? 'none passed' : usd(w.costPerPass),
      o.costPerPass === null ? 'none passed' : usd(o.costPerPass),
    ]),
    row(['Time', secs(w.durationMs), secs(o.durationMs)]),
    row(['Output tokens', Math.round(w.outputTokens), Math.round(o.outputTokens)]),
    '',
    '## Runs',
    '',
    row(['Run', 'Grade', 'Score', 'Checks', 'Judge', 'Skill used', 'Cost', 'Time', 'Status']),
    row(['---', '---', '---', '---', '---', '---', '---', '---', '---']),
    ...exp.runs.map((r) =>
      row([
        r.id,
        r.score === undefined ? '' : letter(r.score),
        r.score === undefined ? '' : pct(r.score),
        r.checks?.length ? `${r.checks.filter((c) => c.passed).length}/${r.checks.length}` : '',
        r.judgeScore === undefined ? '' : pct(r.judgeScore),
        r.arm === 'without' ? 'not installed' : r.skillTriggered ? 'yes' : 'no',
        r.usage ? usd(r.usage.costUsd) : '',
        r.usage ? secs(r.usage.durationMs) : '',
        isFlagged(r)
          ? 'left out: not blind'
          : r.status === 'done'
            ? r.passed
              ? 'passed'
              : 'failed'
            : r.status,
      ]),
    ),
    '',
    `Total spent: ${usd(report.totalCostUsd)}, of which ${usd(report.judgeCostUsd)} on judging.`,
    '',
  ].join('\n');
}

const MARK: Record<RuleResult['status'], string> = {
  passed: 'ok  ',
  skipped: 'skip',
  error: 'FAIL',
  warning: 'warn',
  info: 'note',
};
export const rulesText = (rules: RuleResult[]) =>
  rules
    .map((r) => `${MARK[r.status]} ${r.about}${r.count > 1 ? ` (${r.count} findings)` : ''}  [${r.rule}]`)
    .join('\n');
export const findingsText = (list: Finding[]) =>
  list
    .map((f) => `${f.severity.padEnd(7)} ${f.file}${f.line ? `:${f.line}` : ''}  ${f.message}  [${f.rule}]`)
    .join('\n') || 'No problems found.';
export const scriptTestsText = (tests: ScriptTestResult[]) =>
  tests.map((t) => `${t.passed ? 'ok  ' : 'FAIL'} ${t.name}  ${t.detail}`).join('\n') || 'No script tests.';

/** Everything behind the report card: what was checked, how it was set up, what happened when. */
export function detailsMarkdown(
  exp: Experiment,
  extra: { dir: string; args: string[]; suiteText: string },
): string {
  const block = (title: string, text: string, lang = 'text') =>
    `## ${title}\n\n\`\`\`\`${lang}\n${text}\n\`\`\`\`\n`;
  return [
    block('Structure', `${findingsText(exp.lint)}\n\n${rulesText(ruleResults('skill', exp.lint))}`),
    block('Script tests', scriptTestsText(exp.scriptTests)),
    block(
      'Setup',
      [
        `Claude Code: ${exp.claudeVersion ?? 'unknown'}`,
        `Launch seed: ${exp.seed}`,
        `Skill fingerprint: ${exp.skillHash}`,
        `Suite fingerprint: ${exp.suiteHash}`,
        `Evidence: ${extra.dir}`,
        `Every agent was started with: claude ${extra.args.join(' ')}`,
      ].join('\n'),
    ),
    block('Plan', extra.suiteText, 'yaml'),
    block(
      'Activity',
      (exp.log ?? [])
        .map((l) => `${l.at.slice(11, 19)} ${l.run ? `${l.run}: ` : ''}${l.message}`)
        .join('\n') || 'Not recorded.',
    ),
  ].join('\n');
}
