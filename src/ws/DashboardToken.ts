import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Writes a new secret for the stream that is starting, and returns it. A client
 * must present it; one that leaked is worthless after the next start.
 *
 * Checking the Origin header is not enough: a program or page on this computer
 * sends none, or the same "null" as a sandboxed frame on any website. The file
 * is a script because that is the one thing a file:// page can load from beside
 * itself, while a page on the web cannot load it at all.
 */
export function createDashboardToken(file: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, `window.PROXAL_TOKEN = "${token}";\n`, { mode: 0o600 });
  return token;
}
