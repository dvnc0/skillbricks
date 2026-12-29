import { Component, type ReactNode } from 'react';
import type { Letter } from '../../core/report';
import type { RuleResult } from '../../core/rules';
import type { Finding, LogEntry } from '../../core/schema';

export function Notice({ tone, children }: { tone: 'bad' | 'warn' | 'good'; children: ReactNode }) {
  return (
    <p className="notice" data-tone={tone} role={tone === 'bad' ? 'alert' : 'status'}>
      {children}
    </p>
  );
}

/** Keeps a crash on one page from taking the whole window with it. */
export class PageBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <h1>This page stopped working</h1>
        <Notice tone="bad">{this.state.error.message}</Notice>
        <p>Your experiments are safe on disk. Reload the page, or pick something else on the left.</p>
        <div className="row">
          <button onClick={() => this.setState({ error: undefined })}>Reload page</button>
        </div>
      </div>
    );
  }
}

export function LetterGrade({ letter }: { letter: Letter | null }) {
  return (
    <span className="letter" data-letter={letter ?? 'none'}>
      {letter ?? 'n/a'}
    </span>
  );
}

const WORD = { error: 'Error', warning: 'Warning', info: 'Note' };
export function Findings({ list, empty }: { list: Finding[]; empty: string }) {
  if (!list.length) return <Notice tone="good">{empty}</Notice>;
  return (
    <ul className="findings">
      {list.map((f, i) => (
        <li key={i} data-severity={f.severity}>
          <strong>{WORD[f.severity]}</strong>
          <span>
            {f.message}
            <small>
              {f.file}
              {f.line ? `, line ${f.line}` : ''} ({f.rule})
            </small>
          </span>
        </li>
      ))}
    </ul>
  );
}

const RESULT = { passed: 'Passed', skipped: 'Not checked', error: 'Error', warning: 'Warning', info: 'Note' };
export function RuleList({ rules, title }: { rules: RuleResult[]; title: string }) {
  const passed = rules.filter((r) => r.status === 'passed').length;
  return (
    <details className="more">
      <summary>
        {title}: {passed} of {rules.length} rules passed
      </summary>
      <ul className="findings" aria-label={title}>
        {rules.map((r) => (
          <li key={r.rule} data-severity={r.status}>
            <strong>{RESULT[r.status]}</strong>
            <span>
              {r.about}
              <small>
                {r.rule}
                {r.count > 1 && `, ${r.count} findings`}
              </small>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Log({ entries, showRun = true }: { entries: LogEntry[]; showRun?: boolean }) {
  if (!entries.length) return <p className="quiet">Nothing was recorded.</p>;
  return (
    <ol className="log">
      {entries.map((e, i) => (
        <li key={i}>
          <time dateTime={e.at}>{new Date(e.at).toLocaleTimeString()}</time>
          <span>
            {showRun && e.run && <strong>{e.run} </strong>}
            {e.message}
          </span>
        </li>
      ))}
    </ol>
  );
}

export const pct = (n: number | undefined) => (n === undefined ? 'n/a' : `${Math.round(n * 100)}%`);
export const usd = (n: number) => `$${n < 0.1 ? n.toFixed(4) : n.toFixed(2)}`;
export const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
