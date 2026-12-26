import * as fs from 'fs';
import * as path from 'path';

/**
 * Walks up from `startDir` to the nearest ancestor containing package.json.
 *
 * `path.resolve(__dirname, '..')` used to stand in for this, but it silently
 * breaks depending on how deep __dirname sits: in dev mode (tsx src/index.ts)
 * __dirname is <repo>/src, one level down from the repo root, but tsc's
 * outDir preserves the src/ folder name under dist/, so the compiled build
 * runs from <repo>/dist/src — two levels down. The same "one level up" logic
 * pointed at <repo>/dist instead of <repo>, so config.json, logs/ and
 * auth_cache/ silently split into two divergent copies depending on whether
 * the app was started via `npm run dev` or the compiled `dist/src/index.js`.
 */
export function findRepoRoot(startDir: string): string {
  let dir = startDir;
  while (!fs.existsSync(path.join(dir, 'package.json'))) {
    const parent = path.dirname(dir);
    if (parent === dir) return startDir; // hit the filesystem root; give up
    dir = parent;
  }
  return dir;
}

export const PROXAL_DIR = findRepoRoot(__dirname);
/** Everything Proxal writes. In a container this is the one folder that outlives an update. */
export const DATA_DIR = process.env.PROXAL_DATA_DIR ?? PROXAL_DIR;
export const MC_VERSION = '1.8.9';
// Not an import: tsc would copy package.json into dist/, and findRepoRoot would stop there.
export const VERSION: string = JSON.parse(fs.readFileSync(path.join(PROXAL_DIR, 'package.json'), 'utf8')).version;
export const DEFAULT_PORT = 25565;

export const UNSAFE_PACKETS: ReadonlySet<string> = new Set([
  'rel_entity_move',
  'entity_move_look',
  'entity_teleport',
  'flying',
  'position',
  'block_place',
  'block_dig',
  'use_entity',
  'keep_alive',
]);
