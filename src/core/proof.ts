import fs from 'node:fs';
import path from 'node:path';
import { diffSnapshots, runChecks } from './checks';
import { agentArgs, parseTranscript } from './claude';
import type { Config } from './config';
import { sha256 } from './fsutil';
import { buildReport, scoreRun } from './report';
import { hashSkill } from './skill';
import { evidence, experimentDir, loadExperiment, readSeal, runDir } from './store';

export interface Proof {
  claim: string;
  holds: boolean;
  detail: string;
}

/**
 * Check a finished experiment against its own evidence, without calling a model.
 * Judge scores are taken as recorded; everything computed from them is recomputed.
 */
export async function verifyExperiment(config: Config, id: string): Promise<Proof[]> {
  const exp = loadExperiment(config, id);
  const dir = experimentDir(config, id);
  const proofs: Proof[] = [];
  const claim = (text: string, problems: string[], ok: string) =>
    proofs.push({ claim: text, holds: !problems.length, detail: problems.slice(0, 5).join('; ') || ok });

  const sealed = readSeal(config, id);
  if (!sealed) throw new Error(`${id} has not finished, so there is nothing to verify yet`);
  const edits = diffSnapshots(sealed, evidence(config, id));
  claim(
    'The evidence has not been edited since the run',
    edits.map((e) => `${e.path} was ${e.change}`),
    `${Object.keys(sealed).length} files match their fingerprints`,
  );

  const frozen: string[] = [];
  if (sha256(JSON.stringify(exp.suite)) !== exp.suiteHash)
    frozen.push('the suite differs from its fingerprint');
  if (hashSkill(path.join(dir, 'skill', exp.skillName)) !== exp.skillHash)
    frozen.push('the skill differs from its fingerprint');
  claim(
    'Tasks, checks, rubric and skill were fixed before the first agent ran',
    frozen,
    'Both fingerprints match',
  );

  const done = exp.runs.filter((r) => r.status === 'done');
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'agent-args.json'), 'utf8')) as string[];
  const arms: string[] = [];
  if (JSON.stringify(args) !== JSON.stringify(agentArgs(exp.suite)))
    arms.push('recorded arguments differ from what the suite implies');
  const models = new Set(done.map((r) => r.model));
  if (models.size > 1) arms.push(`more than one model answered: ${[...models].join(', ')}`);
  for (const run of done) {
    const visible = parseTranscript(
      fs.readFileSync(path.join(runDir(config, id, run.id), 'transcript.jsonl'), 'utf8'),
    ).skills.includes(exp.skillName);
    if (visible !== (run.arm === 'with')) arms.push(`${run.id}: skill ${visible ? 'present' : 'missing'}`);
  }
  claim(
    'The two arms differed only in whether the skill was installed',
    arms,
    `Same model and arguments; skill listing confirmed in ${done.length} transcripts`,
  );

  const drift: string[] = [];
  await Promise.all(
    done.map(async (run) => {
      const out = runDir(config, id, run.id);
      const task = exp.suite.tasks.find((t) => t.id === run.taskId)!;
      const again = await runChecks(task.checks, {
        dir: path.join(out, 'workspace'),
        changes: run.changes ?? [],
        events: parseTranscript(fs.readFileSync(path.join(out, 'transcript.jsonl'), 'utf8')).events,
        response: run.response ?? '',
      });
      again.forEach((c, i) => {
        if (c.passed !== run.checks?.[i]?.passed)
          drift.push(`${run.id}: "${c.name}" now ${c.passed ? 'passes' : 'fails'}`);
      });
    }),
  );
  claim(
    'Every check gives the same answer when run again',
    drift,
    `${done.reduce((a, r) => a + (r.checks?.length ?? 0), 0)} checks repeated`,
  );

  const sums = done
    .filter((r) => scoreRun(r, exp.suite).score !== r.score)
    .map((r) => `${r.id} has a different score`);
  const stored = fs.readFileSync(path.join(dir, 'report.json'), 'utf8');
  if (stored !== JSON.stringify(buildReport(exp), null, 2)) sums.push('the report card differs');
  claim('Scores, statistics and grades follow from the recorded results', sums, 'Recomputed and identical');
  return proofs;
}
