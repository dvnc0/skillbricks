import { useEffect, useRef, useState } from 'react';
import type { LogEntry, RunRecord } from '../../core/schema';
import { useOp } from './api';
import { Findings, Log, Notice, pct, secs, usd } from './ui';

const TABS = ['Grades', 'Transcript', 'Changes', 'Blindness', 'Judge input', 'Log'] as const;
const LABEL = { thinking: 'Thinking', text: 'Agent', tool_use: 'Used', tool_result: 'Result' };

export function RunPanel({
  experimentId,
  run,
  log,
  onClose,
}: {
  experimentId: string;
  run: RunRecord;
  log: LogEntry[];
  onClose: () => void;
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Grades');
  const active = run.status === 'running' || run.status === 'grading' || run.status === 'queued';
  const { data, error } = useOp('run.get', { id: experimentId, run: run.id }, active ? 1500 : undefined);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    // Returns a promise in current Chromium, which React would mistake for a cleanup function.
    void panel.current?.scrollIntoView({ block: 'nearest' });
  }, [run.id]);

  return (
    <section className="run" ref={panel} aria-label={`Run ${run.id}`}>
      <header className="page-head">
        <div>
          <h2>
            {run.taskId}, run {run.index} {run.arm} the skill
          </h2>
          <p className="quiet">
            {run.score !== undefined && `Score ${pct(run.score)}. `}
            {run.usage &&
              `${usd(run.usage.costUsd)}, ${secs(run.usage.durationMs)}, ${run.usage.turns} turns. `}
            {run.status === 'done' &&
              run.arm === 'with' &&
              (run.skillTriggered ? 'Used the skill.' : 'Did not use the skill.')}
          </p>
        </div>
        <button onClick={onClose}>Close</button>
      </header>
      {run.error && <Notice tone="bad">{run.error}</Notice>}
      {run.stop && run.stop !== 'success' && (
        <Notice tone="warn">The agent was cut off: {run.stop.replaceAll('_', ' ')}</Notice>
      )}
      {Boolean(run.denied?.length) && (
        <Notice tone="warn">Refused permission: {run.denied?.join('; ')}</Notice>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={tab}>
        {tab === 'Grades' && (
          <>
            <h3>Checks</h3>
            {run.checks?.length ? (
              <ul className="facts">
                {run.checks.map((c, i) => (
                  <li key={i} data-ok={c.passed}>
                    <strong>
                      {c.name}
                      {c.required && ' (required)'}
                    </strong>
                    <span>{c.detail}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="quiet">No check results.</p>
            )}
            <h3>Rubric</h3>
            {run.judge?.length ? (
              <ul className="facts">
                {run.judge.map((j) => (
                  <li key={j.id} data-ok={j.score >= 3}>
                    <strong>
                      {j.score} of 4: {j.criterion}
                    </strong>
                    <span>{j.reason}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="quiet">No rubric scores.</p>
            )}
          </>
        )}
        {tab === 'Transcript' && data && (
          <ol className="transcript">
            <li data-kind="prompt">
              <strong>Request</strong>
              <pre>{data.prompt}</pre>
            </li>
            {data.events.map((e, i) => (
              <li key={i} data-kind={e.kind} data-error={e.isError}>
                <strong>
                  {LABEL[e.kind]}
                  {e.tool && ` ${e.tool}`}
                  {e.nested && ' (subagent)'}
                </strong>
                {e.text.length > 1500 ? (
                  <details>
                    <summary>Show {e.text.length.toLocaleString()} characters</summary>
                    <pre>{e.text}</pre>
                  </details>
                ) : (
                  <pre>{e.text}</pre>
                )}
              </li>
            ))}
          </ol>
        )}
        {tab === 'Changes' &&
          data &&
          (data.patch ? (
            <pre className="patch">{data.patch}</pre>
          ) : (
            <p className="quiet">No files changed.</p>
          ))}
        {tab === 'Judge input' &&
          data &&
          (data.judgePrompt ? (
            <>
              <p className="quiet">
                Exactly what the judge was sent. It is not told that other runs exist or whether this agent
                had the skill.
              </p>
              <pre className="patch">{data.judgePrompt}</pre>
            </>
          ) : (
            <p className="quiet">This run was not judged.</p>
          ))}
        {tab === 'Log' && (
          <>
            <Log entries={log.filter((e) => e.run === run.id)} showRun={false} />
            {data?.stderr && (
              <>
                <h3>Error output</h3>
                <pre className="patch">{data.stderr}</pre>
              </>
            )}
            {data && (
              <p className="quiet path">
                Raw files: <code>{data.dir}</code>
              </p>
            )}
          </>
        )}
        {tab === 'Blindness' && (
          <>
            {run.blindness ? (
              <Findings
                list={run.blindness}
                empty="This agent never mentioned being tested and stayed inside its own folder."
              />
            ) : (
              <p className="quiet">Not checked yet.</p>
            )}
            <p className="quiet">
              This reads what the agent wrote and did. Claude Code shares summaries of its reasoning, not all
              of it, so this is not proof.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
