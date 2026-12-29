import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** Every regular file under root as sorted posix-style relative paths. Symlinks are not followed. */
export function walk(root: string, skip: (rel: string) => boolean = () => false): string[] {
  const out: string[] = [];
  const visit = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (skip(rel)) continue;
      if (entry.isDirectory()) visit(path.join(dir, entry.name), rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  if (fs.existsSync(root)) visit(root, '');
  return out.sort();
}

export type Snapshot = Record<string, string>;

export function snapshot(root: string, skip?: (rel: string) => boolean): Snapshot {
  return Object.fromEntries(
    walk(root, skip).map((rel) => [rel, sha256(fs.readFileSync(path.join(root, rel)))]),
  );
}

export const hashTree = (root: string, skip?: (rel: string) => boolean) =>
  sha256(JSON.stringify(Object.entries(snapshot(root, skip))));

export function copyTree(from: string, to: string, skip?: (rel: string) => boolean) {
  for (const rel of walk(from, skip)) {
    const target = path.join(to, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(from, rel), target);
  }
}

export function writeFiles(root: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

/** Readers never see a half-written file, even from another process. */
export function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export const isBinary = (data: Buffer) => data.subarray(0, 8000).includes(0);

/** Resolve rel inside root, refusing anything that escapes, including through symlinks. */
export function resolveInside(root: string, rel: string): string {
  const target = path.resolve(root, rel);
  const real = fs.existsSync(target) ? fs.realpathSync(target) : target;
  const base = fs.existsSync(target) ? fs.realpathSync(root) : path.resolve(root);
  if (real !== base && !real.startsWith(base + path.sep)) throw new Error(`Path escapes its folder: ${rel}`);
  return target;
}
