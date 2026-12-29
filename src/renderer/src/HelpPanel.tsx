import { useEffect, useRef, useState } from 'react';
import type { GuideBlock } from '../../core/guide';
import { useOp } from './api';
import { Notice } from './ui';

/** Keep a block if it mentions the query. Tables keep only the rows that do. */
function narrow(block: GuideBlock, query: string): GuideBlock[] {
  if (block.kind !== 'fields') return block.text.toLowerCase().includes(query) ? [block] : [];
  const fields = block.fields.filter((f) => `${f.name} ${f.values} ${f.about}`.toLowerCase().includes(query));
  return fields.length ? [{ kind: 'fields', fields }] : [];
}

function Block({ block }: { block: GuideBlock }) {
  if (block.kind === 'fields')
    return (
      <dl className="fields">
        {block.fields.map((f) => (
          <div key={f.name}>
            <dt>
              <code>{f.name}</code>
              {f.required && <strong>Required</strong>}
            </dt>
            <dd>
              {f.about}
              {(f.values || f.default !== undefined) && (
                <small>
                  {f.values}
                  {f.default !== undefined && `. Default: ${f.default}`}
                </small>
              )}
            </dd>
          </div>
        ))}
      </dl>
    );
  if (block.kind === 'heading') return <h3>{block.text}</h3>;
  if (block.kind === 'text') return <p>{block.text}</p>;
  return <pre>{block.text}</pre>;
}

/** Opens beside the page rather than replacing it, so unsaved edits stay put. */
export function HelpPanel({
  topic,
  onTopic,
  onClose,
}: {
  topic: string;
  onTopic: (id: string) => void;
  onClose: () => void;
}) {
  const guide = useOp('guide', {});
  const [search, setSearch] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const query = search.trim().toLowerCase();
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [topic, query]);

  const shown = query
    ? (guide.data ?? [])
        .map((t) => ({ ...t, blocks: t.blocks.flatMap((b) => narrow(b, query)) }))
        .filter((t) => t.blocks.length)
    : (guide.data ?? []).filter((t) => t.id === topic);

  return (
    <aside className="help" aria-label="Help">
      <header className="page-head">
        <h2>Help</h2>
        <button onClick={onClose}>Close help</button>
      </header>
      <input
        type="search"
        placeholder="Search fields and values"
        aria-label="Search help"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <select
        aria-label="Topic"
        value={topic}
        onChange={(e) => {
          setSearch('');
          onTopic(e.target.value);
        }}
      >
        {guide.data?.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
          </option>
        ))}
      </select>
      {guide.error && <Notice tone="bad">{guide.error}</Notice>}
      <div className="help-body" ref={body}>
        {guide.data && !shown.length && <p>Nothing mentions “{search}”. Try a field name, such as runs.</p>}
        {shown.map((t) => (
          <section key={t.id}>
            <h2>{t.title}</h2>
            {t.blocks.map((b, i) => (
              <Block key={i} block={b} />
            ))}
          </section>
        ))}
      </div>
    </aside>
  );
}
