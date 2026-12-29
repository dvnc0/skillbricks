import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Config {
  /** Results. Set SKILLBRICKS_HOME to keep checkouts or worktrees apart. */
  dataDir: string;
  /** Where agents work. The path is visible to them, so it must sound ordinary. */
  workspacesRoot: string;
  claudeBin: string;
}

/** Apps started from a desktop launcher often miss the PATH entries a shell adds. */
function findClaude(env: NodeJS.ProcessEnv): string {
  const home = os.homedir();
  const dirs = [
    ...(env.PATH ?? '').split(path.delimiter),
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  const names = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
  return (
    dirs
      .flatMap((d) => names.map((n) => path.join(d, n)))
      .find((f) => path.isAbsolute(f) && fs.existsSync(f)) ?? 'claude'
  );
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cache = env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache');
  return {
    dataDir: path.resolve(env.SKILLBRICKS_HOME ?? path.join(os.homedir(), '.skillbricks')),
    workspacesRoot: path.resolve(env.SKILLBRICKS_WORKSPACES ?? path.join(cache, 'workspaces')),
    claudeBin: env.SKILLBRICKS_CLAUDE_BIN ?? findClaude(env),
  };
}

/**
 * The environment is readable from any shell tool. Drop everything that names this app,
 * a test runner, or a parent Claude session, but keep what authentication needs.
 */
export function agentEnv(cwd: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (
      /^(SKILLBRICKS|ELECTRON|VITE|VITEST|PLAYWRIGHT|TEST_|npm_|INIT_CWD|OLDPWD|NODE_ENV|NODE_OPTIONS|CLAUDECODE|CHROME_DESKTOP)/.test(
        key,
      )
    )
      continue;
    if (/^CLAUDE_CODE_/.test(key) && !/OAUTH|USE_|SKIP_|API|CERT|KEY/.test(key)) continue;
    out[key] = value;
  }
  if (out.PATH)
    out.PATH = out.PATH.split(path.delimiter)
      .filter((p) => !/node_modules|skillbricks/i.test(p))
      .join(path.delimiter);
  out.PWD = cwd;
  out.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  out.DISABLE_AUTOUPDATER = '1';
  return out;
}
