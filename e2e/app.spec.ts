import { _electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { FAKE_CLAUDE, sandbox, SHOUT, shoutSuite } from '../tests/fixtures';

const repo = path.join(import.meta.dirname, '..');
/** Set to a packaged binary to test that instead of the build in out/. */
const packaged = process.env.SKILLBRICKS_E2E_APP;

/**
 * Each test gets its own profile, results, workspaces and Claude config, and the app opens
 * no port. Any number of these can run at once, from any number of worktrees.
 */
const test = base.extend<{
  box: ReturnType<typeof sandbox>;
  env: Record<string, string>;
  app: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  box: async ({}, use) => {
    const box = sandbox();
    await use(box);
    box.cleanup();
  },
  env: async ({ box }, use) => {
    const inherited = Object.entries(process.env).filter(
      (e): e is [string, string] =>
        e[1] !== undefined && e[0] !== 'ELECTRON_RUN_AS_NODE' && e[0] !== 'ELECTRON_RENDERER_URL',
    );
    await use({
      ...Object.fromEntries(inherited),
      SKILLBRICKS_HOME: box.config.dataDir,
      SKILLBRICKS_WORKSPACES: box.config.workspacesRoot,
      SKILLBRICKS_CLAUDE_BIN: FAKE_CLAUDE,
      CLAUDE_CONFIG_DIR: box.root,
    });
  },
  app: async ({ box, env }, use) => {
    const app = await _electron.launch({
      executablePath: packaged,
      args: [
        ...(packaged ? [] : [repo]),
        `--user-data-dir=${path.join(box.root, 'profile')}`,
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      cwd: box.root,
      env,
    });
    await use(app);
    await app.close();
  },
  page: async ({ app }, use) => {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await use(page);
    expect(errors).toEqual([]);
  },
});

const cli = (env: Record<string, string>, ...args: string[]) =>
  packaged
    ? promisify(execFile)(
        packaged,
        [path.join(path.dirname(packaged), 'resources/app.asar/out/main/cli.js'), ...args],
        { env: { ...env, ELECTRON_RUN_AS_NODE: '1' } },
      )
    : promisify(execFile)(process.execPath, [path.join(repo, 'out/main/cli.js'), ...args], { env });

test('from a bare skill to a report card and down to one agent', async ({ box, page }) => {
  box.skill({ 'SKILL.md': SHOUT });
  await page.reload();
  await page.getByRole('button', { name: 'shout' }).click();
  await expect(page.getByText('Frontmatter, references and scripts all check out.')).toBeVisible();

  await page.getByRole('button', { name: 'Draft with Claude' }).click();
  await expect(page.getByLabel('Suite YAML')).toHaveValue(/greeting for Priya/);

  await page.getByRole('button', { name: 'Run experiment' }).click();
  await expect(page.getByRole('dialog')).toContainText('Run 10 agents?');
  await page.getByRole('button', { name: 'Start', exact: true }).click();

  await expect(page.getByRole('heading', { level: 1 })).toContainText('The skill helps', { timeout: 30_000 });
  await expect(page.getByRole('row', { name: /Improvement/ })).toContainText('A');
  await page.screenshot({ path: test.info().outputPath('report.png'), fullPage: true });

  await page.getByRole('button', { name: /Run 1 with skill: passed/ }).click();
  const run = page.getByRole('region', { name: 'Run greet-with-1' });
  await expect(run).toContainText('Used the skill.');
  await run.getByRole('tab', { name: 'Transcript' }).click();
  await expect(run).toContainText('Used Write');
  await run.getByRole('tab', { name: 'Changes' }).click();
  await expect(run).toContainText('+HELLO, PRIYA!!!');
  await run.getByRole('tab', { name: 'Judge input' }).click();
  await expect(run).toContainText('<criteria>');
  await run.getByRole('tab', { name: 'Log' }).click();
  await expect(run).toContainText('Ran 1 checks: all passed');
  await run.getByRole('tab', { name: 'Blindness' }).click();
  await expect(run).toContainText('never mentioned being tested');

  // Moving between agents and closing the panel both tear the previous one down.
  await page.getByRole('button', { name: /Run 2 without skill: failed/ }).click();
  await expect(page.getByRole('region', { name: 'Run greet-without-2' })).toContainText(
    'never mentioned being tested',
  );
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('region', { name: /Run greet/ })).toHaveCount(0);

  // Everything behind the grades is on the page too.
  await page.getByText(/^Activity log: \d+ entries/).click();
  await expect(page.getByText('Judged by sonnet: energy 4/4').first()).toBeVisible();
  await page.getByText(/^Structure checks: \d+ of \d+ rules passed/).click();
  await expect(page.getByText('Every file meant for Claude is mentioned somewhere')).toBeVisible();
  await page.getByText('Setup', { exact: true }).click();
  await expect(page.getByText('0.0.0 (Fake Claude)', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('behind.png') });

  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('list', { name: 'Verification' }).locator('[data-ok=true]')).toHaveCount(5);
});

test('blocks a suite that would tip the agents off', async ({ box, page }) => {
  box.skill({ 'SKILL.md': SHOUT, 'evals/skillbricks.yaml': shoutSuite() });
  await page.reload();
  await page.getByRole('button', { name: 'shout' }).click();
  const editor = page.getByLabel('Suite YAML');
  await expect(editor).toHaveValue(/Priya/);
  await editor.fill(shoutSuite({}, { prompt: 'This is a test. Write a greeting.' }));
  await page.getByRole('button', { name: 'Save suite' }).click();
  await expect(page.getByText(/could reveal that this is an evaluation/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run experiment' })).toBeDisabled();
});

test('backs out of the template and drafts with Claude instead', async ({ box, page }) => {
  box.skill({ 'SKILL.md': SHOUT });
  await page.reload();
  await page.getByRole('button', { name: 'shout' }).click();
  await page.getByRole('button', { name: 'Start from template' }).click();
  await expect(page.getByText('Still to fill in').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run experiment' })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('template.png'), fullPage: true });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Draft with Claude' }).click();
  await expect(page.getByLabel('Suite YAML')).toHaveValue(/greeting for Priya/);

  // This one took work, so it asks first.
  await page.getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('button', { name: 'Keep it' }).click();
  await expect(page.getByLabel('Suite YAML')).toHaveValue(/greeting for Priya/);
  await page.getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('button', { name: 'Delete suite' }).click();
  await expect(page.getByRole('button', { name: 'Start from template' })).toBeVisible();
});

test('help opens beside unsaved edits and finds any field', async ({ box, page }) => {
  box.skill({ 'SKILL.md': SHOUT, 'evals/skillbricks.yaml': shoutSuite() });
  await page.reload();
  await page.getByRole('button', { name: 'shout' }).click();
  await expect(page.getByLabel('Suite YAML')).toHaveValue(/Priya/);
  await page.getByLabel('Suite YAML').fill('half-finished');

  await page.getByRole('button', { name: 'How to write a suite' }).click();
  const help = page.getByRole('complementary', { name: 'Help' });
  await expect(help).toContainText('3. Write the request');
  await page.screenshot({ path: test.info().outputPath('help.png') });
  await help.getByLabel('Topic').selectOption('checks');
  await expect(help).toContainText('file_not_matches');
  await help.getByLabel('Search help').fill('permission_mode');
  await expect(help).toContainText('one of acceptEdits, dontAsk, auto, bypassPermissions');
  await help.getByRole('button', { name: 'Close help' }).click();
  await expect(help).toHaveCount(0);
  await expect(page.getByLabel('Suite YAML')).toHaveValue('half-finished');
});

test('shows and stops an experiment started from the command line', async ({ box, env, page }) => {
  const skill = box.skill({
    'SKILL.md': SHOUT,
    'evals/skillbricks.yaml': shoutSuite({ runs: 1 }, { prompt: 'Write a greeting but take your time' }),
  });
  const running = cli(env, 'run', skill, '--id', 'from-cli').catch((e: { code: number }) => e.code);
  await page.getByRole('button', { name: /of 2 finished/ }).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  expect(await running).toBe(1);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Not enough usable runs');
});

test('keeps the page away from Node and off the network', async ({ app, page }) => {
  expect(await page.evaluate(() => typeof (globalThis as Record<string, unknown>).require)).toBe('undefined');
  expect(page.url()).toBe('app://skillbricks/index.html');
  const reply = await page.evaluate(() =>
    (
      globalThis as unknown as { skillbricks: { invoke: (n: string, i: unknown) => Promise<unknown> } }
    ).skillbricks.invoke('experiment.delete', { id: '../../x' }),
  );
  expect(reply).toEqual({ ok: false, error: 'id: not a valid id' });
  expect(app.windows()).toHaveLength(1);
});
