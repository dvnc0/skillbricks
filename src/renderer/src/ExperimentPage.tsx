import { useState } from 'react';
import type { OpResult } from '../../core/ops';
import type { ArmStats } from '../../core/report';
import type { Arm, RunRecord } from '../../core/schema';
import { call, messageOf, useOp } from './api';
import { RunPanel } from './RunPanel';
import { Findings, LetterGrade, Log, Notice, pct, RuleList, secs, usd } from './ui';

const LETTERS = ['F', 'D', 'C', 'B', 'A'];
const gradeOf = (score: number) =>
  score < 0.6 ? 'F' : LETTERS[Math.min(4, Math.floor(score * 10 + 1e-9) - 5)];
const broken = (run: RunRecord) => run.blindness?.some((f) => f.severity === 'error') ?? false;

function describe(run: RunRecord): { state: string; label: string; face: string } {
  if (run.status !== 'done') {
    const words = {
      queued: 'waiting',
      running: 'working',
      grading: 'being graded',
      error: 'did not finish',
      cancelled: 'cancelled',
    };
    return { state: run.status, label: words[run.status], face: run.status === 'error' ? '!' : '' };
  }
  if (broken(run)) return { state: 'flagged', label: 'left out, blindness broken', face: '?' };
  const face = gradeOf(run.score ?? 0);
  return {
    state: run.passed ? 'passed' : 'failed',
    label: `${run.passed ? 'passed' : 'failed'}, grade ${face}, ${pct(run.score)}`,
    face,
  };
}

function Wall({
  arm,
  runs,
  selected,
  onSelect,
}: {
  arm: Arm;
  runs: RunRecord[];
  selected?: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="wall" data-arm={arm}>
      {[...runs]
        .sort((a, b) => a.index - b.index)
        .map((run) => {
          const { state, label, face } = describe(run);
          return (
            <button
              key={run.id}
              className="brick"
              data-state={state}
              aria-pressed={selected === run.id}
              aria-label={`Run ${run.index} ${arm} skill: ${label}`}
              title={`Run ${run.index}: ${label}`}
              onClick={() => onSelect(run.id)}
            >
              {face}
            </button>
          );
        })}
    </div>
  );
}

const rows: [string, (a: ArmStats) => string][] = [
  ['Score', (a) => pct(a.score)],
  ['Passed', (a) => `${a.passed} of ${a.counted}`],
  ['Likely pass rate (95%)', (a) => a.passInterval.map((n) => pct(n)).join(' to ')],
  ['Cost', (a) => usd(a.costUsd)],
  ['Cost per pass', (a) => (a.costPerPass === null ? 'none passed' : usd(a.costPerPass))],
  ['Time', (a) => secs(a.durationMs)],
  ['Output tokens', (a) => Math.round(a.outputTokens).toLocaleString()],
  ['Turns', (a) => a.turns.toFixed(1)],
];

export function ExperimentPage({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const [poll, setPoll] = useState(true);
  const { data, error, reload } = useOp('experiment.get', { id }, poll ? 1000 : undefined);
  const [selected, setSelected] = useState<string>();
  const [proofs, setProofs] = useState<OpResult<'experiment.verify'>>();
  const [message, setMessage] = useState<{ tone: 'bad' | 'good'; text: string }>();
  const [confirming, setConfirming] = useState(false);

  if (!data)
    return (
      <div className="page">
        {error ? <Notice tone="bad">{error}</Notice> : <p className="quiet">Loading</p>}
      </div>
    );
  const { experiment, report, rules, dir, args, suiteText } = data;
  const running = experiment.status === 'running';
  if (poll !== running) setPoll(running);

  const act = async (work: () => Promise<string | void>) => {
    setMessage(undefined);
    try {
      const text = await work();
      if (text) setMessage({ tone: 'good', text });
    } catch (e) {
      setMessage({ tone: 'bad', text: messageOf(e) });
    }
  };
  const exportReport = async () => {
    const file = await window.skillbricks.pickSaveFile(`${id}.md`);
    if (!file) return;
    await call('experiment.export', { id, file });
    return `Saved ${file}`;
  };
  const run = experiment.runs.find((r) => r.id === selected);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{running ? `Testing ${experiment.skillName}` : report.headline}</h1>
          <p className="quiet">
            {experiment.skillName} with {experiment.suite.model}, {experiment.suite.runs} runs per side.{' '}
            {usd(report.totalCostUsd)} spent.
          </p>
        </div>
        <div className="row">
          {running ? (
            <button
              onClick={() =>
                void act(async () => {
                  await call('experiment.cancel', { id });
                  reload();
                  return 'Stopping agents';
                })
              }
            >
              Stop
            </button>
          ) : confirming ? (
            <>
              <span>Delete this experiment and its evidence?</span>
              <button onClick={() => setConfirming(false)}>Keep</button>
              <button
                className="danger"
                onClick={() =>
                  void act(async () => {
                    await call('experiment.delete', { id });
                    onDeleted();
                  })
                }
              >
                Delete
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => void act(async () => setProofs(await call('experiment.verify', { id })))}
              >
                Verify
              </button>
              <button onClick={() => void act(exportReport)}>Export</button>
              <button onClick={() => setConfirming(true)}>Delete</button>
            </>
          )}
        </div>
      </header>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {experiment.error && <Notice tone="bad">{experiment.error}</Notice>}
      {experiment.status === 'interrupted' && (
        <Notice tone="bad">The app or terminal running this experiment closed before it finished.</Notice>
      )}
      {!running &&
        report.caveats.map((c) => (
          <Notice key={c} tone="warn">
            {c}
          </Notice>
        ))}
      {proofs && (
        <ul className="facts" aria-label="Verification">
          {proofs.map((p) => (
            <li key={p.claim} data-ok={p.holds}>
              <strong>{p.claim}</strong>
              <span>{p.detail}</span>
            </li>
          ))}
        </ul>
      )}

      <section className="plate" aria-label="Runs">
        <div className="plate-head">
          <span />
          <h2>With the skill</h2>
          <h2>Without it</h2>
        </div>
        {report.tasks.map((task) => (
          <div className="plate-row" key={task.id}>
            <div>
              <strong>{task.id}</strong>
              {!task.shouldTrigger && <small>Near miss: the skill should stay out of this one</small>}
              {task.arms.with.counted > 0 && (
                <small>
                  Skill used in {task.triggered} of {task.arms.with.counted}
                </small>
              )}
            </div>
            {(['with', 'without'] as const).map((arm) => (
              <Wall
                key={arm}
                arm={arm}
                runs={experiment.runs.filter((r) => r.taskId === task.id && r.arm === arm)}
                selected={selected}
                onSelect={setSelected}
              />
            ))}
          </div>
        ))}
        <p className="legend">
          A solid brick passed. A hollow one failed. Select a brick to see what that agent did.
        </p>
      </section>

      {run && (
        <RunPanel
          experimentId={id}
          run={run}
          log={experiment.log ?? []}
          onClose={() => setSelected(undefined)}
        />
      )}

      {!running && (
        <div className="columns">
          <section>
            <h2>Report card</h2>
            <table className="card">
              <tbody>
                {report.grades.map((g) => (
                  <tr key={g.subject}>
                    <th scope="row">{g.subject}</th>
                    <td>
                      <LetterGrade letter={g.letter} />
                    </td>
                    <td>{g.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section>
            <h2>Average per run</h2>
            <table className="compare">
              <thead>
                <tr>
                  <td />
                  <th scope="col">With</th>
                  <th scope="col">Without</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([name, value]) => (
                  <tr key={name}>
                    <th scope="row">{name}</th>
                    <td>{value(report.arms.with)}</td>
                    <td>{value(report.arms.without)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}

      <h2>Behind the results</h2>
      <details className="more" open={running}>
        <summary>Activity log: {experiment.log?.length ?? 0} entries</summary>
        <Log entries={experiment.log ?? []} />
      </details>
      <details className="more">
        <summary>
          Structure: {experiment.lint.length} {experiment.lint.length === 1 ? 'finding' : 'findings'}
        </summary>
        <Findings list={experiment.lint} empty="Frontmatter, references and scripts all check out." />
      </details>
      <RuleList rules={rules} title="Structure checks" />
      <details className="more">
        <summary>
          Script tests: {experiment.scriptTests.filter((t) => t.passed).length} of{' '}
          {experiment.scriptTests.length} passed
        </summary>
        {experiment.scriptTests.length === 0 && <p className="quiet">The suite has no script tests.</p>}
        <ul className="facts">
          {experiment.scriptTests.map((t) => (
            <li key={t.name} data-ok={t.passed}>
              <strong>{t.name}</strong>
              <span>
                {t.detail} ({t.durationMs} ms)
              </span>
            </li>
          ))}
        </ul>
      </details>
      <details className="more">
        <summary>The plan: tasks, checks and rubric as they were frozen</summary>
        <pre className="patch">{suiteText}</pre>
      </details>
      <details className="more">
        <summary>Setup</summary>
        <dl className="setup">
          <dt>Claude Code</dt>
          <dd>{experiment.claudeVersion ?? 'Unknown'}</dd>
          <dt>Command for every agent</dt>
          <dd>
            <code>claude {args.join(' ')}</code>
          </dd>
          <dt>Launch seed</dt>
          <dd>{experiment.seed}</dd>
          <dt>Skill fingerprint</dt>
          <dd>
            <code>{experiment.skillHash}</code>
          </dd>
          <dt>Suite fingerprint</dt>
          <dd>
            <code>{experiment.suiteHash}</code>
          </dd>
          <dt>Evidence folder</dt>
          <dd>
            <code>{dir}</code>
          </dd>
        </dl>
      </details>
    </div>
  );
}
