import { afterEach, describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findRepoRoot, VERSION, PROXAL_DIR } from '../src/constants';

function makeTree(...dirs: string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-root-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  let deepest = root;
  for (const dir of dirs) {
    deepest = path.join(deepest, dir);
    fs.mkdirSync(deepest, { recursive: true });
  }
  return root;
}

describe('findRepoRoot', () => {
  it('returns the start dir when it already has package.json (dev mode: src/)', () => {
    const root = makeTree('src');
    expect(findRepoRoot(path.join(root, 'src'))).toBe(root);
  });

  it('walks up two levels for the compiled layout (dist/src/)', () => {
    const root = makeTree('dist', 'src');
    expect(findRepoRoot(path.join(root, 'dist', 'src'))).toBe(root);
  });

  it('walks up an arbitrary depth', () => {
    const root = makeTree('a', 'b', 'c', 'd');
    expect(findRepoRoot(path.join(root, 'a', 'b', 'c', 'd'))).toBe(root);
  });

  it('falls back to the start dir instead of looping forever when nothing has package.json', () => {
    const orphan = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-orphan-'));
    // Guaranteed not to contain a package.json of its own.
    const nested = path.join(orphan, 'nowhere');
    fs.mkdirSync(nested);
    // This only holds if none of nested's real ancestors (e.g. /tmp) have a
    // package.json, which is true for a fresh mkdtemp under the OS temp dir.
    expect(findRepoRoot(nested)).toBe(nested);
  });
});

describe('DATA_DIR', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('is the repo folder unless told otherwise', async () => {
    delete process.env.PROXAL_DATA_DIR;
    vi.resetModules();
    expect((await import('../src/constants')).DATA_DIR).toBe(PROXAL_DIR);
  });

  it('follows PROXAL_DATA_DIR, while the program folder stays put', async () => {
    vi.stubEnv('PROXAL_DATA_DIR', '/data');
    vi.resetModules();
    const constants = await import('../src/constants');
    expect(constants.DATA_DIR).toBe('/data');
    expect(constants.PROXAL_DIR).toBe(PROXAL_DIR);
  });
});

it('VERSION is the one in package.json, which a release is tagged from', () => {
  expect(VERSION).toBe(JSON.parse(fs.readFileSync(path.join(PROXAL_DIR, 'package.json'), 'utf8')).version);
});
