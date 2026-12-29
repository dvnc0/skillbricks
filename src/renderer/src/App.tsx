import { useState } from 'react';
import { useOp } from './api';
import { ExperimentPage } from './ExperimentPage';
import { HelpPanel } from './HelpPanel';
import { SkillPage } from './SkillPage';
import { Notice, PageBoundary } from './ui';

type Route = { page: 'home' } | { page: 'skill'; path: string } | { page: 'experiment'; id: string };

const ADDED = 'added-folders';
const loadAdded = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(ADDED) ?? '[]') as string[];
  } catch {
    return [];
  }
};

export function App() {
  const [route, setRoute] = useState<Route>({ page: 'home' });
  const [added, setAdded] = useState(loadAdded);
  const [help, setHelp] = useState<string>();
  const [filter, setFilter] = useState('');
  const skills = useOp('skill.list', { dir: added });
  const experiments = useOp('experiment.list', {}, 2000);

  const addFolder = async () => {
    const dir = await window.skillbricks.pickFolder();
    if (!dir || added.includes(dir)) return;
    localStorage.setItem(ADDED, JSON.stringify([...added, dir]));
    setAdded([...added, dir]);
  };
  const shown = (skills.data ?? []).filter((s) => s.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="shell" data-help={help !== undefined}>
      <nav className="side" aria-label="Skills and experiments">
        <button className="brand" onClick={() => setRoute({ page: 'home' })}>
          <span className="brand-brick" aria-hidden />
          SkillBricks
        </button>
        <button
          aria-expanded={help !== undefined}
          onClick={() => setHelp(help === undefined ? 'start' : undefined)}
        >
          Help
        </button>
        <section>
          <h2>Experiments</h2>
          {experiments.error && <Notice tone="bad">{experiments.error}</Notice>}
          {experiments.data?.length === 0 && <p className="quiet">None yet. Pick a skill and run one.</p>}
          <ul>
            {experiments.data?.map((e) => (
              <li key={e.id}>
                <button
                  className="nav-item"
                  aria-current={route.page === 'experiment' && route.id === e.id ? 'page' : undefined}
                  onClick={() => setRoute({ page: 'experiment', id: e.id })}
                >
                  <span>{e.skillName}</span>
                  <small>
                    {e.status === 'running'
                      ? `${e.finished} of ${e.total} finished`
                      : new Date(e.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="grow">
          <h2>Skills</h2>
          <div className="row">
            <input
              type="search"
              placeholder="Filter"
              aria-label="Filter skills"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button onClick={() => void addFolder()}>Add folder</button>
          </div>
          {skills.error && <Notice tone="bad">{skills.error}</Notice>}
          <ul>
            {shown.map((s) => (
              <li key={s.path}>
                <button
                  className="nav-item"
                  title={s.path}
                  aria-current={route.page === 'skill' && route.path === s.path ? 'page' : undefined}
                  onClick={() => setRoute({ page: 'skill', path: s.path })}
                >
                  <span>{s.name}</span>
                  <small>
                    {s.source}
                    {s.hasSuite && ', has a suite'}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </nav>
      <main>
        <PageBoundary key={JSON.stringify(route)}>
          {route.page === 'home' && <Home />}
          {route.page === 'skill' && (
            <SkillPage
              key={route.path}
              path={route.path}
              onStarted={(id) => {
                experiments.reload();
                setRoute({ page: 'experiment', id });
              }}
              onSuiteChange={skills.reload}
              onHelp={setHelp}
            />
          )}
          {route.page === 'experiment' && (
            <ExperimentPage
              key={route.id}
              id={route.id}
              onDeleted={() => {
                experiments.reload();
                setRoute({ page: 'home' });
              }}
            />
          )}
        </PageBoundary>
      </main>
      {help !== undefined && <HelpPanel topic={help} onTopic={setHelp} onClose={() => setHelp(undefined)} />}
    </div>
  );
}

function Home() {
  const doctor = useOp('doctor', {});
  return (
    <div className="page">
      <h1>Does the skill actually help?</h1>
      <p className="lead">
        SkillBricks gives the same task to several fresh agents, some with a skill and some without, and none
        of them told why. Then it grades the work and compares.
      </p>
      <p>Choose a skill on the left to check it and set up an experiment.</p>
      <h2>This machine</h2>
      {doctor.error && <Notice tone="bad">{doctor.error}</Notice>}
      {!doctor.data && !doctor.error && <p className="quiet">Checking</p>}
      <ul className="facts">
        {doctor.data?.map((item) => (
          <li key={item.name} data-ok={item.ok}>
            <strong>{item.name}</strong>
            <span>{item.detail}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
