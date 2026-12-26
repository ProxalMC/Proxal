import type { TeamState } from '../../src/types/state';
import type { AcPlayer, AnticheatConfig } from './types';

export interface IAlertSink {
  sendToClient(name: string, data: Record<string, unknown>): void;
  sendToServer(name: string, data: Record<string, unknown>): void;
}

export class AlertManager {
  private sink: IAlertSink;
  private getConfig: () => AnticheatConfig;
  private prefix: string;
  private getTeams: () => Map<string, TeamState>;
  /** By UUID: the AcPlayer is thrown away whenever someone walks out of view. */
  private reportsSent = new Map<string, number>();

  constructor(
    sink: IAlertSink,
    getConfig: () => AnticheatConfig,
    prefix: string,
    getTeams: () => Map<string, TeamState>,
  ) {
    this.sink = sink;
    this.getConfig = getConfig;
    this.prefix = prefix;
    this.getTeams = getTeams;
  }

  /** A new session, which is what the auto-report limit counts by. */
  resetSession(): void {
    this.reportsSent.clear();
  }

  /** Plain proxy chat line, used by the /proxal ac command output. */
  message(text: string): void {
    this.sink.sendToClient('chat', {
      message: JSON.stringify({ text }),
      position: 0,
    });
  }

  /** Returns true when an alert was actually sent (false = rate limited). */
  flag(player: AcPlayer, checkName: string, vl: number, now: number = Date.now()): boolean {
    const config = this.getConfig();
    if (!this.canSend(player, config, now)) return false;

    const name = player.username;
    const display = this.decorateName(name);

    const components = [
      { text: `${this.prefix} ` },
      { text: display },
      {
        text: ` §7flagged §5${checkName} §8(§7VL: ${vl}§8)`,
        clickEvent: { action: 'run_command', value: `/wdr ${name}` },
        hoverEvent: { action: 'show_text', value: `Click to report ${name} for ${checkName}` },
      },
    ];

    this.sink.sendToClient('chat', {
      message: JSON.stringify(components),
      position: 0,
    });

    this.countAlert(player, config, now);
    this.maybeAutoWdr(player, checkName, config);
    return true;
  }

  private decorateName(name: string): string {
    for (const team of this.getTeams().values()) {
      if (team.members.has(name)) {
        return `${team.prefix ?? ''}${name}${team.suffix ?? ''}`;
      }
    }
    return name;
  }

  private canSend(player: AcPlayer, config: AnticheatConfig, now: number): boolean {
    if (!config.rateLimit.enabled) return true;
    if (now - player.alertWindowStartTime > config.rateLimit.timeWindowMs) return true;
    return player.alertCountInWindow < config.rateLimit.maxAlerts;
  }

  private countAlert(player: AcPlayer, config: AnticheatConfig, now: number): void {
    const windowExpired = now - player.alertWindowStartTime > config.rateLimit.timeWindowMs;
    // The first alert opens the window; later ones open a fresh one once it has elapsed.
    if (player.alertWindowStartTime === 0 || (config.rateLimit.enabled && windowExpired)) {
      player.alertWindowStartTime = now;
      player.alertCountInWindow = 1;
      return;
    }
    player.alertCountInWindow++;
  }

  private maybeAutoWdr(player: AcPlayer, checkName: string, config: AnticheatConfig): void {
    if (!config.autoWdr.enabled) return;
    if (!config.checks[checkName]?.autoWdr) return;
    // Self checks are there to warn the user, not to report them.
    if (player.isSelf) return;
    const reports = this.reportsSent.get(player.uuid) ?? 0;
    if (reports >= config.autoWdr.maxPerPlayerPerSession) return;
    this.reportsSent.set(player.uuid, reports + 1);
    this.sink.sendToServer('chat', { message: `/wdr ${player.username}` });
  }
}
