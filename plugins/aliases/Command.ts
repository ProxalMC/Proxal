import { breadcrumb, footer } from '../../src/sdk';
import type { ChatComponent } from '../../src/sdk';
import type { CommandContext } from '../_lib/command';

/**
 * A chat command alias. `/pc` on its own runs `command`; `/pc <text>` runs
 * `withArgs` with `{args}` replaced by the text, so one alias can both switch
 * channels and send a single message to that channel.
 */
export interface AliasEntry {
  name: string;
  command: string;
  withArgs?: string;
}

export interface AliasesConfig {
  aliases: AliasEntry[];
}

export function findAlias(aliases: AliasEntry[], name: string): AliasEntry | undefined {
  const wanted = name.toLowerCase();
  return aliases.find(a => a.name.toLowerCase() === wanted);
}

/**
 * Bare alias → its `command`. With text after it → `withArgs` with `{args}`
 * substituted, falling back to appending the text to `command`.
 */
export function expandAlias(alias: AliasEntry, args: string): string {
  if (!args) return alias.command;
  if (alias.withArgs) {
    return alias.withArgs.includes('{args}')
      ? alias.withArgs.replace(/\{args\}/g, () => args)
      : `${alias.withArgs} ${args}`;
  }
  return `${alias.command} ${args}`;
}

/**
 * `/proxal alias [list]`
 * `/proxal alias add <name> <command> [| <command with {args}>]`
 * `/proxal alias args <name> [command with {args}]`
 * `/proxal alias remove <name>`
 * A bare `/proxal alias <name> <command...>` still works as a shorthand for add.
 */
export function aliasCommand(ctx: CommandContext<AliasesConfig>, args: string[]): void {
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === '' || sub === 'list') {
    showAliasList(ctx);
    return;
  }

  if (sub === 'remove' || sub === 'delete') {
    const name = aliasName(args[1] ?? '');
    if (!name) {
      ctx.sendChat('§cUsage: /proxal alias remove <name>');
      return;
    }
    const existing = findAlias(ctx.config.aliases, name);
    if (!existing) {
      ctx.sendChat(`§cNo alias named /${name}.`);
      return;
    }
    ctx.config.aliases = ctx.config.aliases.filter(a => a !== existing);
    ctx.save();
    ctx.sendChat(`§aRemoved alias §e/${existing.name}§a.`);
    showAliasList(ctx);
    return;
  }

  if (sub === 'args') {
    const name = aliasName(args[1] ?? '');
    const existing = name ? findAlias(ctx.config.aliases, name) : undefined;
    if (!existing) {
      ctx.sendChat('§cUsage: /proxal alias args <existing alias> [command with {args}]');
      return;
    }
    const template = args.slice(2).join(' ').trim();
    if (template) {
      existing.withArgs = template;
    } else {
      delete existing.withArgs;
    }
    ctx.save();
    ctx.sendChat(
      template
        ? `§aAlias §e/${existing.name} <text>§a → §f${template}`
        : `§aAlias §e/${existing.name}§a no longer has a separate message form.`,
    );
    return;
  }

  const rest = sub === 'add' ? args.slice(1) : args;
  const name = aliasName(rest[0] ?? '');
  const target = rest.slice(1).join(' ').trim();
  if (!name || !target) {
    ctx.sendChat('§cUsage: /proxal alias add <name> <command> [| <command with {args}>]');
    ctx.sendChat('§7Example: §e/proxal alias add pc /chat p | /pc {args}');
    return;
  }

  const [command, withArgs] = target.split('|').map(part => part.trim());
  if (!command) {
    ctx.sendChat('§cThe part before the | must be a command.');
    return;
  }

  const entry: AliasEntry = { name, command };
  if (withArgs) entry.withArgs = withArgs;

  const existing = findAlias(ctx.config.aliases, name);
  if (existing) {
    Object.assign(existing, entry);
    if (!withArgs) delete existing.withArgs;
  } else {
    ctx.config.aliases.push(entry);
  }
  ctx.save();
  ctx.sendChat(`§aAlias §e/${name}§a → §f${command}${withArgs ? ` §7| §f${withArgs}` : ''}`);
}

/** Alias names are stored without the slash, and matched case-insensitively. */
function aliasName(raw: string): string {
  return raw.replace(/^\//, '').trim();
}

function showAliasList(ctx: CommandContext<AliasesConfig>): void {
  const aliases = ctx.config.aliases;
  const components: ChatComponent[] = [
    ...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: `Aliases (${aliases.length})` }]),
  ];

  if (aliases.length === 0) {
    components.push({ text: '\n  §7none yet' });
  }

  for (const alias of aliases) {
    components.push({ text: `\n  §e/${alias.name} §7→ §f${alias.command}` });
    if (alias.withArgs) {
      components.push({ text: `\n      §7with text: §f${alias.withArgs}` });
    }
    components.push(
      { text: '  §b[edit]',
        clickEvent: {
          action: 'suggest_command',
          value: `/proxal alias add ${alias.name} ${alias.command}${alias.withArgs ? ` | ${alias.withArgs}` : ''}`,
        },
        hoverEvent: { action: 'show_text', value: '§7Prefills the command so you can change it' } },
      { text: ' §c[x]',
        clickEvent: { action: 'run_command', value: `/proxal alias remove ${alias.name}` },
        hoverEvent: { action: 'show_text', value: `§cDelete /${alias.name}` } },
    );
  }

  components.push(
    { text: '\n§7Add: ',
      },
    { text: '§a[new alias]',
      clickEvent: { action: 'suggest_command', value: '/proxal alias add <name> <command> | <command with {args}>' },
      hoverEvent: { action: 'show_text', value: '§7/proxal alias add pc /chat p | /pc {args}' } },
    ...footer('/proxal'),
  );

  ctx.showMenu(components);
}
