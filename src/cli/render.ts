import type { OpName, OpResult } from '../core/ops';
import { guideText } from '../core/guide';
import {
  detailsMarkdown,
  findingsText,
  reportMarkdown,
  rulesText,
  scriptTestsText,
  usd,
} from '../core/report';

const findings = findingsText;
const table = (rows: string[][]) => {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => r[i].length))) ?? [];
  return rows
    .map((r) =>
      r
        .map((c, i) => c.padEnd(widths[i]))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
};
const mark = (ok: boolean) => (ok ? 'ok  ' : 'FAIL');

const renderers: { [N in OpName]: (r: OpResult<N>) => string } = {
  'skill.list': (r) =>
    r.length
      ? table(r.map((s) => [s.name, s.source, s.hasSuite ? 'has suite' : 'no suite', s.path]))
      : 'No skills found.',
  'skill.lint': (r) => `${findings(r.findings)}

${rulesText(r.rules)}`,
  'skill.test': scriptTestsText,
  'suite.get': (r) =>
    r.exists
      ? `${r.text}\n${findings(r.findings)}\n\n${rulesText(r.rules)}`
      : `No suite yet. It would live at ${r.path}`,
  'suite.init': (r) => `Created ${r.path}`,
  'suite.delete': (r) => `Deleted ${r.path}`,
  'suite.generate': (r) => `Created ${r.path} for ${usd(r.costUsd)}\n${findings(r.findings)}`,
  'suite.save': (r) => `Saved ${r.path}\n${findings(r.findings)}`,
  'experiment.run': (r) =>
    `${reportMarkdown(r.experiment, r.report)}\n${r.experiment.error ? `${r.experiment.error}\n` : ''}Experiment ${r.experiment.id}: ${r.experiment.status}`,
  'experiment.list': (r) =>
    r.length
      ? table(r.map((e) => [e.id, e.status, `${e.finished}/${e.total}`, usd(e.costUsd), e.headline]))
      : 'No experiments yet.',
  'experiment.get': (r) =>
    `${reportMarkdown(r.experiment, r.report)}\n${r.experiment.error ? `${r.experiment.error}\n` : ''}Status: ${r.experiment.status}${r.details ? `\n\n${detailsMarkdown(r.experiment, r)}` : ''}`,
  'experiment.export': (r) => `Wrote ${r.path}`,
  'experiment.cancel': (r) => `Stopping ${r.id}`,
  'experiment.delete': (r) => `Deleted ${r.id}`,
  'experiment.verify': (r) => r.map((p) => `${mark(p.holds)} ${p.claim}\n     ${p.detail}`).join('\n'),
  'run.get': (r) =>
    [
      `# ${r.run.id}: ${r.run.status}`,
      r.run.error ?? '',
      `## Request\n${r.prompt}`,
      `## Transcript\n${r.events.map((e) => `[${e.kind}${e.tool ? ` ${e.tool}` : ''}${e.isError ? ' error' : ''}]\n${e.text}`).join('\n\n')}`,
      `## Changes\n${r.patch || 'No files changed.'}`,
      `## Checks\n${(r.run.checks ?? []).map((c) => `${mark(c.passed)} ${c.name}  ${c.detail}`).join('\n') || 'None'}`,
      `## Judge\n${(r.run.judge ?? []).map((j) => `${j.score}/4 ${j.criterion}\n    ${j.reason}`).join('\n') || 'None'}`,
      `## Blindness\n${findings(r.run.blindness ?? [])}`,
      `## Judge input\n${r.judgePrompt || 'Not judged.'}`,
      `Raw files: ${r.dir}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  guide: guideText,
  doctor: (r) => r.map((i) => `${mark(i.ok)} ${i.name}  ${i.detail}`).join('\n'),
};

export const render = <N extends OpName>(name: N, result: OpResult<N>): string => renderers[name](result);
