import { useEffect, useRef, useState } from 'react';
import type { OpResult } from '../../core/ops';
import { call, messageOf, useOp } from './api';
import { Findings, Notice, RuleList } from './ui';

export function SkillPage({
  path,
  onStarted,
  onSuiteChange,
  onHelp,
}: {
  path: string;
  onStarted: (id: string) => void;
  onSuiteChange: () => void;
  onHelp: (topic: string) => void;
}) {
  const lint = useOp('skill.lint', { skill: path });
  const suite = useOp('suite.get', { skill: path });
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [progress, setProgress] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [tests, setTests] = useState<OpResult<'skill.test'>>();
  const [startingOver, setStartingOver] = useState(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(
    () =>
      window.skillbricks.onProgress((name, message) => {
        if (name === 'suite.generate') setProgress((lines) => [...lines, message]);
      }),
    [],
  );

  const act = async (label: string, work: () => Promise<unknown>) => {
    setBusy(label);
    setProgress([]);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(undefined);
    }
  };
  const refresh = () => {
    setDraft(undefined);
    setTests(undefined);
    setStartingOver(false);
    suite.reload();
    onSuiteChange();
  };
  const run = () =>
    act('Starting', async () => {
      confirm.current?.close();
      const name = path
        .split(/[/\\]/)
        .at(-1)!
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-');
      const id = `${name}-${Date.now().toString(36)}`;
      // Resolves only when the experiment ends, so watch for it to appear instead.
      let failure: unknown;
      call('experiment.run', { skill: path, id }).catch((e: unknown) => (failure = e));
      while (mounted.current) {
        if (failure) throw failure as Error;
        const found = await call('experiment.get', { id }).catch(() => undefined);
        if (found) return onStarted(id);
        await new Promise((r) => setTimeout(r, 150));
      }
    });

  const startOver = () =>
    act('Removing the suite', () => call('suite.delete', { skill: path }).then(refresh));

  const view = suite.data;
  const text = draft ?? view?.text ?? '';
  const dirty = draft !== undefined && draft !== view?.text;
  const lintErrors = lint.data?.findings.filter((f) => f.severity === 'error').length ?? 0;
  const suiteErrors = view?.findings.filter((f) => f.severity === 'error').length ?? 0;
  const blocked = lintErrors
    ? 'Fix the errors under Structure before running.'
    : suiteErrors
      ? 'Fix the errors in the suite before running.'
      : dirty
        ? 'Save the suite before running.'
        : undefined;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{path.split(/[/\\]/).at(-1)}</h1>
          <p className="quiet path">{path}</p>
        </div>
        {view?.exists && (
          <button
            className="primary"
            disabled={Boolean(busy || blocked || !lint.data)}
            title={blocked}
            onClick={() => confirm.current?.showModal()}
          >
            Run experiment
          </button>
        )}
      </header>
      {error && <Notice tone="bad">{error}</Notice>}
      {busy && <Notice tone="warn">{busy}</Notice>}
      {progress.length > 0 && (
        <ol className="log" aria-label="Progress">
          {progress.map((line, i) => (
            <li key={i}>
              <span>{line}</span>
            </li>
          ))}
        </ol>
      )}

      <h2>Structure</h2>
      {lint.error && <Notice tone="bad">{lint.error}</Notice>}
      {lint.data ? (
        <Findings list={lint.data.findings} empty="Frontmatter, references and scripts all check out." />
      ) : (
        !lint.error && <p className="quiet">Checking</p>
      )}

      {lint.data && (
        <>
          <p className="quiet">
            {lint.data.size.files} {lint.data.size.files === 1 ? 'file' : 'files'}. The instructions are{' '}
            {lint.data.size.lines} lines, roughly {lint.data.size.tokens.toLocaleString()} tokens each time
            the skill is used.
          </p>
          <RuleList rules={lint.data.rules} title="Structure checks" />
        </>
      )}

      <div className="page-head">
        <h2>Suite</h2>
        <button onClick={() => onHelp('start')}>How to write a suite</button>
      </div>
      {suite.error && <Notice tone="bad">{suite.error}</Notice>}
      {view && !view.exists && (
        <div className="empty">
          <p>
            A suite holds the tasks, the checks and the rubric. Claude can read this skill and draft one,
            which costs one model call, or you can fill in a template yourself. You can come back and switch.
          </p>
          <div className="row">
            <button
              className="primary"
              disabled={Boolean(busy)}
              onClick={() =>
                void act('Claude is writing the suite. This can take a few minutes.', () =>
                  call('suite.generate', { skill: path }).then(refresh),
                )
              }
            >
              Draft with Claude
            </button>
            <button
              disabled={Boolean(busy)}
              onClick={() => void act('Creating', () => call('suite.init', { skill: path }).then(refresh))}
            >
              Start from template
            </button>
          </div>
        </div>
      )}
      {view?.exists && (
        <>
          <textarea
            className="editor"
            aria-label="Suite YAML"
            spellCheck={false}
            value={text}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="row">
            <button
              disabled={!dirty || Boolean(busy)}
              onClick={() =>
                void act('Saving', () => call('suite.save', { skill: path, text }).then(refresh))
              }
            >
              Save suite
            </button>
            {dirty && <button onClick={() => setDraft(undefined)}>Discard changes</button>}
            {view.untouched && !dirty ? (
              <button disabled={Boolean(busy)} onClick={() => void startOver()}>
                Cancel
              </button>
            ) : (
              !startingOver && (
                <button disabled={Boolean(busy)} onClick={() => setStartingOver(true)}>
                  Start over
                </button>
              )
            )}
            {Boolean(view.plan?.scriptTests) && (
              <button
                disabled={dirty || Boolean(busy)}
                onClick={() =>
                  void act('Testing scripts', async () => setTests(await call('skill.test', { skill: path })))
                }
              >
                Test scripts
              </button>
            )}
          </div>
          {startingOver && (
            <div className="row" role="group" aria-label="Start over">
              <span>Delete this suite and choose again? Past experiments are kept.</span>
              <button onClick={() => setStartingOver(false)}>Keep it</button>
              <button className="danger" disabled={Boolean(busy)} onClick={() => void startOver()}>
                Delete suite
              </button>
            </div>
          )}
          {!dirty && (
            <Findings
              list={view.findings}
              empty="The suite is valid, and nothing in it gives the experiment away."
            />
          )}
          {!dirty && <RuleList rules={view.rules} title="Suite checks" />}
          {tests && (
            <ul className="facts" aria-label="Script tests">
              {tests.map((t) => (
                <li key={t.name} data-ok={t.passed}>
                  <strong>{t.name}</strong>
                  <span>{t.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <dialog ref={confirm} aria-labelledby="confirm-title">
        {view?.plan && (
          <>
            <h2 id="confirm-title">Run {view.plan.agents} agents?</h2>
            <p>
              Half get the skill and half do not, across {view.plan.tasks}{' '}
              {view.plan.tasks === 1 ? 'task' : 'tasks'}. No new agents start once ${view.plan.maxTotalUsd}{' '}
              has been spent.
            </p>
            {view.plan.commands.length > 0 && (
              <>
                <p>The suite also runs these commands on your machine:</p>
                <pre>{view.plan.commands.join('\n')}</pre>
              </>
            )}
            <div className="row end">
              <button onClick={() => confirm.current?.close()}>Cancel</button>
              <button className="primary" onClick={() => void run()}>
                Start
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
