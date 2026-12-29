import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import type { Config } from '../../src/core/config';

export const FAKE_CLAUDE = path.join(import.meta.dirname, 'fake-claude.mjs');

export const SHOUT = `---
name: shout
description: Writes greetings in the house style. Use when the user asks for a greeting.
---

Write greetings in capitals and end with three exclamation marks.
`;

export const shoutSuite = (overrides: Record<string, unknown> = {}, task: Record<string, unknown> = {}) =>
  stringify({
    version: 1,
    name: 'shout',
    runs: 5,
    tasks: [
      {
        id: 'greet',
        prompt: 'Write a greeting for Priya into greeting.txt',
        checks: [
          { type: 'file_matches', path: 'greeting.txt', pattern: '^[A-Z ,!]+$', required: true },
          { type: 'command', run: 'grep -q "!!!" greeting.txt' },
        ],
        rubric: [{ id: 'energy', criterion: 'The greeting is energetic' }],
        ...task,
      },
    ],
    ...overrides,
  });

/** Everything a test touches lives in its own temporary folder, so parallel runs never meet. */
export function sandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-')));
  const config: Config = {
    dataDir: path.join(root, 'data'),
    workspacesRoot: path.join(root, 'spaces'),
    claudeBin: FAKE_CLAUDE,
  };
  return {
    root,
    config,
    skill(files: Record<string, string>, name = 'shout'): string {
      const dir = path.join(root, 'skills', name);
      for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
      }
      return dir;
    },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
