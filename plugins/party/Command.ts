import { CommandContext, stepSetting } from '../_lib/command';
import * as PartyMenu from './ConfigMenu';
import type { PartyConfig } from './types';

export interface IPartyForCmd {
  /** Takes a party invite — the last one when no name is given. */
  accept(username?: string): void;
}

/** `/proxal party` — chat-channel syncing plus the party counter. */
export function partyCommand(ctx: CommandContext<PartyConfig>, party: IPartyForCmd, args: string[]): void {
  const cfg = ctx.config;
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === '' || sub === 'config') {
    const section = PartyMenu.parseSection(args[1]);
    ctx.showMenu(section ? PartyMenu.renderSection(cfg, section) : PartyMenu.renderIndex(cfg));
    return;
  }

  if (sub === 'on' || sub === 'off') {
    cfg.enabled = sub === 'on';
    ctx.save();
    ctx.sendChat(`§aParty chat syncing ${sub === 'on' ? 'enabled' : 'disabled'}.`);
    return;
  }

  if (sub === 'accept') {
    party.accept(args[1]);
    return;
  }

  if (sub === 'stats') {
    const state = (args[1] ?? '').toLowerCase();
    if (state !== 'on' && state !== 'off') {
      ctx.sendChat('§cUsage: /proxal party stats <on|off>');
      return;
    }
    cfg.inviteStats = state === 'on';
    ctx.save();
    ctx.sendChat(`§aInviter stats ${state === 'on' ? 'enabled' : 'disabled'}.`);
    return;
  }

  if (sub === 'counter') {
    const state = (args[1] ?? '').toLowerCase();
    if (state !== 'on' && state !== 'off') {
      ctx.sendChat('§cUsage: /proxal party counter <on|off>');
      return;
    }
    cfg.counter.enabled = state === 'on';
    ctx.save();
    ctx.sendChat(`§aParty counter ${state === 'on' ? 'enabled' : 'disabled'}.`);
    return;
  }

  // Emitted by the config menu's buttons.
  if (sub === 'set') {
    const field = stepSetting(ctx, '/proxal party set', args.slice(1), (name, dir) => PartyMenu.applyStep(cfg, name, dir));
    if (!field) return;
    ctx.showMenu(PartyMenu.renderSection(cfg, PartyMenu.sectionOf(field)));
    return;
  }

  ctx.sendChat(`§cUnknown subcommand: /proxal party ${sub}. Use /proxal help.`);
}
