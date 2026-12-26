import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../.github/version.sh');
let dir: string;

function run(command: string, ...args: string[]): string {
  // Without the settings of whoever runs this, such as signing.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  return execFileSync(command, args, { cwd: dir, env, encoding: 'utf8' });
}

function merge(...titles: string[]): void {
  for (const title of titles) run('git', '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '--allow-empty', '-m', title);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-version-'));
  run('git', 'init', '-q');
  merge('feat: the start');
  run('git', 'tag', 'v0.2.3');
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it.each([
  [[], '0.2.3', false],
  [['docs: a word', 'build(deps): bump x', 'Bump y (#6)', 'feature without a colon'], '0.2.3', false],
  [['fix: a bug', 'fix(store): another'], '0.2.4', true],
  [['feat: a store', 'docs: a word'], '0.3.0', true],
  [['feat(store)!: a store', 'fix: a bug', 'feat: more'], '0.3.0', true],
])('makes the version out of what was merged: %j', (titles, version, release) => {
  merge(...titles);
  expect(run('bash', SCRIPT)).toContain(`version=${version}\nrelease=${release}\n`);
});

it('counts from the last release on, and tells what is new without letting a title change the output', () => {
  merge('feat: old');
  run('git', 'tag', 'v0.3.0');
  merge('fix: $(touch hacked) `touch hacked` (#7)', 'END', 'version=9.9.9', 'build: x');
  expect(run('bash', SCRIPT)).toBe('version=0.3.1\nrelease=true\nnotes<<END\n- $(touch hacked) `touch hacked` (#7)\nEND\n');
  expect(fs.existsSync(path.join(dir, 'hacked'))).toBe(false);
});
