import type { ChatComponent, IconLookup } from './MenuUi';
import { ProxalConfig, ServerEntry } from '../types/config';
import { breadcrumb, closeButton, footer, onOff, treeRow } from './MenuUi';

function cmd(value: string): { action: string; value: string } {
  return { action: 'run_command', value };
}

function hover(value: string): { action: string; value: string } {
  return { action: 'show_text', value };
}

/** `/proxal` — one branch per plugin, each with the state worth knowing at a glance. */
export function renderRoot(
  entries: Array<{ label: string; summary: string; command: string; icon?: string }>,
  glyph: IconLookup,
): ChatComponent[] {
  const rows: Array<[string, string, string, string]> = [
    ...entries.map(entry => [entry.label, entry.summary, entry.command, entry.icon ?? ''] as [string, string, string, string]),
    ['System', 'servers, plugins, …', '/proxal system', 'system'],
  ];

  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal' }])];
  rows.forEach(([label, summary, command, name], index) => {
    out.push(...treeRow(index === rows.length - 1, label, summary, command, undefined, glyph(name)));
  });

  out.push({ text: '\n' });
  out.push({ text: '\n§b[? Commands]', clickEvent: cmd('/proxal help'), hoverEvent: hover('§7Every /proxal command as text') });
  out.push({ text: '  ' });
  out.push(closeButton());
  return out;
}

export interface SystemInfo {
  servers: ServerEntry[];
  currentServer: string | null;
  pluginCount: number;
}

/** `/proxal system` — servers, plugins, dashboard, re-auth. */
export function renderSystem(config: ProxalConfig, info: SystemInfo): ChatComponent[] {
  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: 'System' }])];

  out.push({ text: '\n§7Servers §8(click to switch)' });
  info.servers.forEach((server, index) => {
    const current = server.name === info.currentServer;
    out.push({ text: `\n§8${index === info.servers.length - 1 ? '└' : '├'} ` });
    out.push({
      text: `${current ? '§a' : '§e'}${server.name} §8${server.host}:${server.port}${current ? ' §7(connected)' : ''}`,
      clickEvent: cmd(`/proxal server ${server.name}`),
      hoverEvent: hover(`§7Switch to ${server.name}`),
    });
  });
  if (info.servers.length === 0) out.push({ text: '\n§8└ none' });

  out.push({ text: '\n' });
  out.push({ text: `\n§7Plugins      §f${info.pluginCount} on  ` });
  out.push({ text: '§e[list]', clickEvent: cmd('/proxal plugins'), hoverEvent: hover('§7List the plugins and switch them on or off') });
  out.push({ text: ' ' });
  out.push({ text: '§e[reload all]', clickEvent: cmd('/proxal reload all'), hoverEvent: hover('§7Reload every plugin') });

  out.push({ text: '\n§7Dashboard    ' });
  out.push({ text: '§e[open]', clickEvent: cmd('/proxal dashboard'), hoverEvent: hover('§7Plugins, chat and logs in your browser') });

  out.push({ text: '\n§7Event stream ' });
  out.push({ text: '§a[on]', clickEvent: cmd('/proxal ws on'), hoverEvent: hover(`§7Start the WebSocket stream for other programs on port ${config.webSocket.port}`) });
  out.push({ text: ' ' });
  out.push({ text: '§c[off]', clickEvent: cmd('/proxal ws off'), hoverEvent: hover('§7Stop the WebSocket stream') });

  out.push({ text: '\n§7Account      ' });
  out.push({ text: '§e[re-auth]', clickEvent: cmd('/proxal reauth'), hoverEvent: hover('§7Sign in to Microsoft again') });

  out.push(...footer('/proxal'));
  return out;
}

/** `/proxal plugins` — what is there, and why something does not run. */
export function renderPlugins(plugins: Array<{ id: string; name: string; status: string; enabled: boolean; reason: string | null; description?: string }>): ChatComponent[] {
  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: 'System', command: '/proxal system' }, { label: 'Plugins' }])];
  for (const { id, name, status, enabled, reason, description } of plugins) {
    out.push({ text: `\n§8├ ${{ active: '§a', waiting: '§e', broken: '§c' }[status] ?? '§7'}${name} ` });
    if (status !== 'broken' || enabled) {
      out.push({
        text: `[${onOff(enabled)}§f]`,
        clickEvent: cmd(`/proxal plugins ${id} ${enabled ? 'off' : 'on'}`),
        hoverEvent: hover(`§f${description ?? ''}\n§eClick to turn ${enabled ? '§coff' : '§aon'}`),
      });
    }
    if (reason) out.push({ text: ` §8${reason}` });
  }
  if (plugins.length === 0) out.push({ text: '\n§8└ none' });
  out.push(...footer('/proxal system'));
  return out;
}
