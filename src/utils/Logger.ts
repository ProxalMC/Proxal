import * as fs from 'fs';
import * as path from 'path';

const LEVELS = ['debug', 'info', 'warn', 'error'];

export class Logger {
  private logFile: string;
  private minLevel = 0;
  /** Also gets every line that is written. */
  onLine: ((level: string, msg: string) => void) | null = null;

  constructor(proxalDir: string) {
    const logsDir = path.join(proxalDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    this.logFile = path.join(logsDir, 'proxal.log');
  }

  /** Drops everything below `level`. An unknown name counts as info. */
  setLevel(level: string): void {
    this.minLevel = LEVELS.includes(level) ? LEVELS.indexOf(level) : LEVELS.indexOf('info');
  }

  private write(level: string, msg: string): void {
    if (LEVELS.indexOf(level.toLowerCase()) < this.minLevel) return;
    const ts = new Date().toISOString();
    const line = `[${ts}] [${level}] ${msg}\n`;
    process.stdout.write(line);
    try { fs.appendFileSync(this.logFile, line); } catch { /* ignore write errors */ }
    this.onLine?.(level, msg);
  }

  info(msg: string): void  { this.write('INFO',  msg); }
  warn(msg: string): void  { this.write('WARN',  msg); }
  error(msg: string): void { this.write('ERROR', msg); }
  debug(msg: string): void { this.write('DEBUG', msg); }

  close(): void { /* no-op, sync writes need no teardown */ }
}
