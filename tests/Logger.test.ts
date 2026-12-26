import { afterEach, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Logger } from '../src/utils/Logger';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-log-'));
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

it.each([
  ['debug', ['DEBUG', 'INFO', 'WARN', 'ERROR']],
  ['warn', ['WARN', 'ERROR']],
  ['nonsense', ['INFO', 'WARN', 'ERROR']],
])('logLevel %s lets through %s', (level, expected) => {
  const out: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => { out.push(String(line)); return true; });
  const log = new Logger(dir);
  log.setLevel(level);
  log.debug('x'); log.info('x'); log.warn('x'); log.error('x');
  expect(out.map(l => /\] \[(\w+)\]/.exec(l)![1])).toEqual(expected);
});
