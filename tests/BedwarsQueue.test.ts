import * as fs from 'fs';
import * as path from 'path';
import { expect, it } from 'vitest';
import BedwarsQueue from '../plugins/bedwarsqueue';
import { hostRig, PLUGINS } from './helpers/plugin';

it('has a mode for every command of its manifest', () => {
  const { commands } = JSON.parse(fs.readFileSync(path.join(PLUGINS, 'bedwarsqueue', 'manifest.json'), 'utf8')) as { commands: Array<{ name: string }> };
  const host = hostRig('bedwarsqueue', new BedwarsQueue());
  host.start();
  for (const { name } of commands) expect(host.run(name)).toBe(true);
  expect(host.commanded).toHaveLength(commands.length);
  expect(new Set(host.commanded).size).toBe(commands.length);
  for (const sent of host.commanded) expect(sent).toMatch(/^\/play bedwars_[a-z_]+$/);
  expect(host.commanded.slice(0, 2)).toEqual(['/play bedwars_eight_one', '/play bedwars_eight_two']);
});
