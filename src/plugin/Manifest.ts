/** The version of the plugin API this Proxal speaks. Goes up when a change would break plugins. */
export const API_VERSION = 1;

export const PERMISSIONS = {
  'packets:read': 'See packets',
  'packets:modify': 'Change or block packets',
  'packets:raw': 'See and send raw packet bytes',
  'client:send': 'Send packets to the game',
  'server:send': 'Send packets other than chat to the server',
  'server:commands': 'Send a command to the server when you type one',
  'server:auto-commands': 'Send commands to the server on its own',
  'web': 'Answer web requests on the Minecraft port',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export interface ManifestCommand {
  /** `x` is typed as `/proxal x`, and `/x` as just that. */
  name: string;
  aliases: string[];
  description: string;
  /** More lines for `/proxal help`: what follows `/proxal `, and what it does. */
  help: Array<[string, string]>;
  /**
   * `/proxal x on` and `/proxal x off` switch the plugin itself. With this, the plugin
   * gets them to answer, as far as it is on.
   */
  ownSwitch: boolean;
  /** `/proxal x` with nothing behind it switches the plugin on, and off again. */
  toggle: boolean;
}

export interface PluginManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  author: string;
  apiVersion: number;
  /** Has to be active for this plugin to be. */
  dependencies: string[];
  /** Loaded before this plugin where it exists, but not needed. */
  optionalDependencies: string[];
  minecraftVersions: string[];
  servers: string[];
  /** Where it may send commands. Null for wherever it runs. */
  commandServers: string[] | null;
  permissions: Permission[];
  commands: ManifestCommand[];
  /** The title of its dashboard tab, which `dashboard/tab.js` draws. */
  tab: string | null;
}

/** A file in the folder of every plugin that came from the store. Only those are ever replaced or removed by it. */
export const STORE_MARK = '.store';

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const COMMAND = /^\/?[a-z0-9]{1,24}$/;
const SERVER = /^!?(\*|(\*\.)?[a-z0-9_-]+(\.[a-z0-9_-]+)*|[0-9a-f:]*:[0-9a-f:]*)$/;
const MINECRAFT = /^(\*|\d+\.\d+(\.\d+)?)$/;

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Whether a server list reaches servers nobody named. */
export function isGlobal(servers: string[]): boolean {
  return servers.includes('*');
}

/** What is wrong with a server list, or null. */
export function serverListProblem(servers: unknown): string | null {
  if (!Array.isArray(servers) || servers.length === 0) return 'needs at least one server, or "*" for all';
  const wrong = servers.find(server => typeof server !== 'string' || !SERVER.test(server));
  return wrong === undefined ? null : `"${String(wrong)}" is no host name, "*.host" or "*"`;
}

/** Reads a manifest. Throws with everything that is wrong with it, for the player to read. */
export function parseManifest(raw: unknown, folder: string): PluginManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('manifest.json has to hold an object');
  const given = raw as Record<string, unknown>;
  const problems: string[] = [];
  const check = (ok: boolean, problem: string): void => { if (!ok) problems.push(problem); };

  for (const field of ['id', 'name', 'description', 'version', 'author']) check(isText(given[field]), `"${field}" is missing`);
  if (isText(given['id'])) {
    check(ID.test(given['id']), '"id" may only hold a-z, 0-9 and -');
    check(given['id'] === folder, `"id" is ${given['id']}, but the folder is called ${folder}`);
  }
  if (isText(given['version'])) check(VERSION.test(given['version']), '"version" has to look like 1.0.0');
  if (given['apiVersion'] !== API_VERSION) {
    problems.push(typeof given['apiVersion'] === 'number'
      ? `it was made for plugin API ${given['apiVersion']}, this Proxal has ${API_VERSION}`
      : '"apiVersion" is missing');
  }

  const list = (field: string, pattern: RegExp, fallback?: string[]): string[] => {
    const value = given[field] ?? fallback;
    if (!Array.isArray(value)) {
      problems.push(`"${field}" ${value === undefined ? 'is missing' : 'has to be a list'}`);
      return [];
    }
    for (const entry of value) check(typeof entry === 'string' && pattern.test(entry), `"${field}" holds ${JSON.stringify(entry)}, which is not valid`);
    return value as string[];
  };

  const dependencies = list('dependencies', ID);
  const optionalDependencies = list('optionalDependencies', ID, []);
  const minecraftVersions = list('minecraftVersions', MINECRAFT);
  check(minecraftVersions.length > 0, '"minecraftVersions" names no version');
  const servers = (given['servers'] ?? ['*']) as string[];
  const commandServers = (given['commandServers'] ?? null) as string[] | null;
  for (const [field, value] of [['servers', servers], ['commandServers', commandServers ?? servers]] as const) {
    const problem = serverListProblem(value);
    if (problem) problems.push(`"${field}" ${problem}`);
  }
  const permissions = list('permissions', /./);
  for (const permission of permissions) check(Object.hasOwn(PERMISSIONS, permission), `there is no permission "${permission}"`);

  if (permissions.includes('server:auto-commands') && Array.isArray(servers) && Array.isArray(commandServers ?? [])) {
    check(!isGlobal(servers) || !isGlobal(commandServers ?? servers),
      'a plugin that sends commands on its own has to name the servers it does so on, in "commandServers"');
  }

  const commands = Array.isArray(given['commands'] ?? []) ? (given['commands'] ?? []) as unknown[] : [];
  check(Array.isArray(given['commands'] ?? []), '"commands" has to be a list');
  const parsedCommands = commands.map((entry): ManifestCommand => {
    const { name, aliases = [], description, help = [], ownSwitch = false, toggle = false } = Object(entry) as Record<string, unknown>;
    const names = [name, ...(Array.isArray(aliases) ? aliases : [null])];
    check(names.every(n => typeof n === 'string' && COMMAND.test(n)), `"commands" holds ${JSON.stringify(name)}, whose name or aliases are not valid`);
    check(isText(description), `the command ${JSON.stringify(name)} has no description`);
    check(Array.isArray(help) && help.every(row => Array.isArray(row) && row.length === 2 && row.every(isText)), `the "help" of ${JSON.stringify(name)} has to be a list of pairs`);
    for (const [field, value] of Object.entries({ ownSwitch, toggle })) check(typeof value === 'boolean', `the "${field}" of ${JSON.stringify(name)} has to be true or false`);
    return { name, aliases, description, help, ownSwitch, toggle } as ManifestCommand;
  });
  check(given['tab'] === undefined || isText(given['tab']), '"tab" has to be the title of the tab');

  if (problems.length > 0) throw new Error(problems.join('; '));
  return {
    id: given['id'], name: given['name'], description: given['description'], version: given['version'], author: given['author'],
    apiVersion: API_VERSION, dependencies, optionalDependencies, minecraftVersions, servers, commandServers,
    permissions: permissions as Permission[], commands: parsedCommands, tab: given['tab'] ?? null,
  } as PluginManifest;
}

/** What the dashboard tells about a plugin, whether it is here or in the store. */
export function describe(manifest: PluginManifest) {
  return {
    description: manifest.description, version: manifest.version, author: manifest.author,
    servers: manifest.servers, commandServers: manifest.commandServers ?? manifest.servers,
    minecraftVersions: manifest.minecraftVersions,
    dependencies: manifest.dependencies,
    permissions: manifest.permissions.map(permission => PERMISSIONS[permission]),
    sendsCommands: manifest.permissions.some(permission => permission === 'server:commands' || permission === 'server:auto-commands'),
    commands: manifest.commands.map(({ name, aliases, description }) => ({ name, aliases, description })),
  };
}

/** `*` is every server, `*.a.b` is a.b and what is below it, `!` in front leaves servers out again. */
export function matchesServer(patterns: string[], host: string): boolean {
  const name = host.trim().toLowerCase().replace(/\.$/, '');
  const hits = (pattern: string): boolean => (pattern.startsWith('*.')
    ? name === pattern.slice(2) || name.endsWith(pattern.slice(1))
    : pattern === '*' || name === pattern);
  return patterns.some(p => !p.startsWith('!') && hits(p)) && !patterns.some(p => p.startsWith('!') && hits(p.slice(1)));
}

/** `1.8` is 1.8 and every 1.8.x. */
export function matchesVersion(patterns: string[], version: string): boolean {
  return patterns.some(p => p === '*' || version === p || version.startsWith(`${p}.`));
}
