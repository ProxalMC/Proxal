import * as path from 'path';
import { format } from 'util';
import { DATA_DIR, VERSION, PROXAL_DIR } from './constants';
import { SUPPORTED } from './core/Dialect';
import { Core, createCore } from './core/Core';
import { Logger } from './utils/Logger';
import type { DashboardEvent } from './ws/Dashboard';

async function main() {
  const log = new Logger(DATA_DIR);
  let core: Core | null = null;

  process.on('uncaughtException', (err) => {
    if (core?.plugins.blame(err)) return;
    log.error(`Uncaught exception: ${err.stack ?? err.message}`);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    if (core?.plugins.blame(reason)) return;
    log.error(`Unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
  });

  // Plugins and libraries write to the console, past the logger.
  const printed: DashboardEvent[] = [];
  for (const [method, level] of [['log', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR'], ['debug', 'DEBUG']] as const) {
    const print = console[method];
    console[method] = (...args: unknown[]) => {
      print(...args);
      const line: DashboardEvent = { type: 'log', level, message: format(...args) };
      if (core) core.dashboard.push(line);
      else printed.push(line);
    };
  }

  // Parse CLI args
  const args = process.argv.slice(2);
  const flags: { port?: number; offline?: boolean; unsafeMode?: boolean } = {};

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      flags.port = parseInt(args[++i], 10);
    } else if (args[i] === '--offline') {
      flags.offline = true;
    } else if (args[i] === '--config' && args[i + 1]) {
      // handled by ConfigManager using custom path; future enhancement
      i++;
    } else if (args[i] === '--unsafe-mode') {
      flags.unsafeMode = true;
    }
  }

  core = createCore({
    dashboardDir: path.join(PROXAL_DIR, 'dashboard'),
    dataDir: DATA_DIR,
    // Beside src/, or beside its build in dist/.
    bundledPlugins: path.join(__dirname, '..', 'plugins'),
    log,
    flags,
  });
  const { config, dashboard, plugins } = core;
  printed.forEach(line => dashboard.push(line));

  await core.start();
  plugins.watch();

  if (config.unsafeMode) {
    console.log('⚠  UNSAFE MODE ENABLED — all packets are fully modifiable');
  }

  const listenAddr = `${config.listenHost}:${config.listenPort}`;
  console.log([
    '┌─────────────────────────────────────┐',
    `│  Proxal Proxy v${VERSION.padEnd(22)}│`,
    `│  MC Version : ${SUPPORTED.padEnd(23)}│`,
    `│  Listen     : ${listenAddr.padEnd(23)}│`,
    `│  Default    : ${config.defaultServer.padEnd(23)}│`,
    `│  Plugins    : ${plugins.list().filter(plugin => plugin['enabled']).length.toString().padEnd(23)}│`,
    `│  Mode       : ${(config.auth.offline ? 'offline' : 'online').padEnd(23)}│`,
    '└─────────────────────────────────────┘',
  ].join('\n'));

  let shuttingDown = false;
  const shutDown = async (): Promise<void> => {
    // A second Ctrl+C means now.
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    log.info('Shutting down...');
    await core!.stop();
    log.close();
    process.exit(0);
  };
  process.on('SIGINT', shutDown);
  process.on('SIGTERM', shutDown);
}

main().catch((err) => {
  console.error('[Proxal] Fatal error:', (err as Error).message);
  process.exit(1);
});
