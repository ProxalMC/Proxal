import type { ManifestCommand } from '../plugin/Manifest';

const BUILTINS = [
  ['',                   'Open the settings menu'],
  ['help',               'Show this help'],
  ['menu close',         'Close the menu and let server chat through again'],
  ['menu replay',        'Show the server chat held back while the menu was open'],
  ['system',             'Servers, plugins, dashboard and re-auth'],
  ['plugins',            'List the plugins and switch them on or off'],
  ['reload <name|all>',  'Reload plugin(s)'],
  ['server [name]',      'List or switch servers'],
  ['addserver <n> <h:p>','Add a server entry'],
  ['removeserver <n>',   'Remove a server entry'],
  ['dashboard',          'Open the dashboard in a browser'],
  ['dashboard logout',   'Sign all your browsers out of the dashboard'],
  ['ws <on|off>',        'Toggle the event stream for other programs'],
  ['reauth',             'Trigger re-authentication'],
  ['whitelist',          'List who may join'],
  ['whitelist <add|remove> <n>', 'Let a player join, or no longer'],
];

/** The first words `/proxal` understands, for tab completion. */
export function commandNames(commands: ManifestCommand[]): string[] {
  const builtins = BUILTINS.map(([cmd]) => cmd!.split(' ')[0]!).filter(Boolean);
  return [...new Set([...builtins, ...commands.map(c => c.name).filter(name => !name.startsWith('/'))])].sort();
}

/** What `/proxal help` prints. */
export function helpText(commands: ManifestCommand[]): string {
  const lines: string[] = ['§6/proxal §ecommands:'];
  for (const [cmd, desc] of BUILTINS) {
    lines.push(`  §e/proxal${cmd ? ` ${cmd}` : ''} §7— ${desc}`);
  }
  for (const { name, description, help } of commands) {
    lines.push(`  §e${name.startsWith('/') ? name : `/proxal ${name}`} §7— ${description}`);
    for (const [rest, what] of help) lines.push(`  §e/proxal ${rest} §7— ${what}`);
  }
  return lines.join('\n');
}
