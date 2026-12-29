import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config';
import { snapshot, writeJson } from './fsutil';
import type { Experiment } from './schema';

export const EXPERIMENT_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;

export function experimentDir(config: Config, id: string): string {
  if (!EXPERIMENT_ID.test(id)) throw new Error(`Not a valid experiment id: ${id}`);
  return path.join(config.dataDir, 'experiments', id);
}
export function runDir(config: Config, id: string, runId: string): string {
  if (!EXPERIMENT_ID.test(runId)) throw new Error(`Not a valid run id: ${runId}`);
  return path.join(experimentDir(config, id), 'runs', runId);
}

export const saveExperiment = (config: Config, exp: Experiment) =>
  writeJson(path.join(experimentDir(config, exp.id), 'experiment.json'), exp);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function loadExperiment(config: Config, id: string): Experiment {
  const file = path.join(experimentDir(config, id), 'experiment.json');
  if (!fs.existsSync(file)) throw new Error(`No experiment called ${id}`);
  const exp = JSON.parse(fs.readFileSync(file, 'utf8')) as Experiment;
  // The process running it is gone, so nothing will ever finish it.
  if (exp.status === 'running' && !alive(exp.pid)) exp.status = 'interrupted';
  return exp;
}

export function listExperiments(config: Config): Experiment[] {
  const root = path.join(config.dataDir, 'experiments');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((id) => EXPERIMENT_ID.test(id) && fs.existsSync(path.join(root, id, 'experiment.json')))
    .map((id) => loadExperiment(config, id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const cancelFile = (config: Config, id: string) => path.join(experimentDir(config, id), 'cancel');

/** A file rather than a signal, so the app can stop a CLI run and the other way round. */
export function requestCancel(config: Config, id: string) {
  const exp = loadExperiment(config, id);
  if (exp.status !== 'running') throw new Error(`${id} is not running (${exp.status})`);
  fs.writeFileSync(cancelFile(config, id), '');
}
export const cancelRequested = (config: Config, id: string) => fs.existsSync(cancelFile(config, id));

export function deleteExperiment(config: Config, id: string) {
  if (loadExperiment(config, id).status === 'running')
    throw new Error(`${id} is still running. Cancel it first`);
  fs.rmSync(experimentDir(config, id), { recursive: true, force: true });
}

const MANIFEST = 'manifest.json';
export const evidence = (config: Config, id: string) =>
  snapshot(experimentDir(config, id), (rel) => rel === MANIFEST || rel === 'cancel');

/** Record a fingerprint of every file, so later edits to the evidence are visible. */
export const seal = (config: Config, id: string) =>
  writeJson(path.join(experimentDir(config, id), MANIFEST), evidence(config, id));

export function readSeal(config: Config, id: string): Record<string, string> | undefined {
  const file = path.join(experimentDir(config, id), MANIFEST);
  return fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>)
    : undefined;
}
