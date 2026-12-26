import type { BlockUpdate, GameState } from '../../src/plugin/api';
import { playerInfoAction } from '../../src/sdk';
import type { Packets } from '../_lib/packets';
import { AcTracker, SELF_UUID } from './AcTracker';
import { AlertManager } from './AlertManager';
import { CHECKS } from './checks';
import type { AcPlayer, AnticheatConfig, CheckContext, CheckDef, CheckTrigger } from './types';

// Index = the 1.8 block_place packet's `direction` field (0-5). -1 (item use, no target face) is ignored.
const FACE_OFFSETS: ReadonlyArray<{ x: number; y: number; z: number }> = [
  { x: 0, y: -1, z: 0 }, // down
  { x: 0, y: 1, z: 0 },  // up
  { x: 0, y: 0, z: -1 }, // north
  { x: 0, y: 0, z: 1 },  // south
  { x: -1, y: 0, z: 0 }, // west
  { x: 1, y: 0, z: 0 },  // east
];

/** Blocks that appear without a player placing them. */
const NON_PLACEABLE_IDS: ReadonlySet<number> = new Set([0, 8, 9, 10, 11, 51]);
/** Generous enough to cover latency drift, tight enough to keep attribution unambiguous. */
const PLACE_ATTRIBUTION_REACH = 6.0;

/**
 * Rotations for observed players travel as a single signed byte covering the full
 * circle, so 256 steps stand in for 360 degrees. The proxy user's own packets are
 * plain float degrees and must not go through this.
 */
function toDegrees(rotationByte: number): number {
  return rotationByte * (360 / 256);
}

export interface EngineDeps {
  getConfig(): AnticheatConfig;
  alerts: AlertManager;
  log: { error(msg: string): void };
  getBlock(x: number, y: number, z: number): { id: number; meta: number } | null;
  checks?: CheckDef[];
  now?(): number;
  /** Told about every alert that actually went out, for the event stream. */
  onViolation?(player: string, check: string, vl: number): void;
}

export class AnticheatEngine {
  readonly tracker = new AcTracker();
  /** Packet names this engine listens to, recorded by subscribe() for schema checks. */
  readonly subscribedPackets = { s2c: new Set<string>(), c2s: new Set<string>() };

  private deps: EngineDeps;
  private checks: CheckDef[];
  private now: () => number;
  private brokenChecks = new Set<string>();
  private graceUntil = 0;
  private selfName = 'Player';

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.checks = deps.checks ?? CHECKS;
    this.now = deps.now ?? (() => Date.now());
  }

  setSelfName(name: string): void {
    this.selfName = name;
  }

  stop(): void {
    this.tracker.clear();
  }

  startGracePeriod(ms?: number): void {
    this.graceUntil = this.now() + (ms ?? this.deps.getConfig().gracePeriodMs);
  }

  flushViolations(): void {
    for (const p of this.tracker.players.values()) {
      p.violations = {};
      p.lastAlerts = {};
      p.alertCountInWindow = 0;
      p.alertWindowStartTime = 0;
    }
  }

  lookup(name: string): AcPlayer | undefined {
    const wanted = name.toLowerCase();
    for (const p of this.tracker.players.values()) {
      if (p.username.toLowerCase() === wanted) return p;
    }
    return undefined;
  }

  runChecks(player: AcPlayer, trigger: CheckTrigger, extra: Partial<CheckContext> = {}): void {
    const config = this.deps.getConfig();
    const now = this.now();
    if (now < this.graceUntil) return;

    for (const check of this.checks) {
      if (check.trigger !== trigger) continue;
      if (this.brokenChecks.has(check.name)) continue;

      const checkConfig = config.checks[check.name];
      if (!checkConfig || !checkConfig.enabled) continue;

      if (check.selfOnly && !player.isSelf) continue;
      if (!check.selfOnly && player.isSelf && !checkConfig.runCheckOnSelf) continue;

      const ctx: CheckContext = {
        player,
        players: this.tracker.players,
        config: checkConfig,
        now,
        getBlock: this.deps.getBlock,
        ...extra,
      };

      let delta: number;
      try {
        delta = check.run(ctx);
      } catch (err) {
        this.brokenChecks.add(check.name);
        this.deps.log.error(
          `Check ${check.name} threw and was disabled for this session: ${(err as Error).message}`,
        );
        continue;
      }

      if (delta > 0) {
        this.addViolation(player, check.name, delta, checkConfig.vl, checkConfig.cooldownMs,
          checkConfig.alertBuffer, now);
      } else if (delta < 0) {
        player.violations[check.name] = Math.max(0, (player.violations[check.name] ?? 0) + delta);
      }
    }
  }

  private addViolation(
    player: AcPlayer,
    checkName: string,
    amount: number,
    threshold: number,
    cooldownMs: number,
    alertBuffer: number,
    now: number,
  ): void {
    const vl = (player.violations[checkName] ?? 0) + amount;
    player.violations[checkName] = vl;

    const buffer = alertBuffer > 0 ? alertBuffer : 1;
    const atThreshold = vl === threshold;
    const pastThreshold = vl > threshold && vl % buffer === 0;
    if (!atThreshold && !pastThreshold) return;

    const lastAlert = player.lastAlerts[checkName] ?? 0;
    // cooldownMs === 0 means no throttle at all.
    if (cooldownMs > 0 && lastAlert !== 0 && now - lastAlert < cooldownMs) return;

    // flag() reports false when its own rate limit swallowed the alert; an
    // event for a line nobody saw would only inflate the numbers.
    if (this.deps.alerts.flag(player, checkName, vl, now)) {
      this.deps.onViolation?.(player.username, checkName, vl);
    }
    player.lastAlerts[checkName] = now;
  }

  /** Picks up a game that was already going on, whose spawns and tab list went by unseen. */
  adopt({ player, entities, tabList }: Readonly<GameState>): void {
    for (const { uuid, name } of tabList.values()) this.tracker.setName(uuid, name);
    const self = this.tracker.getOrCreate(SELF_UUID, this.selfName, player.entityId, true)!;
    self.gameMode = player.gameMode;
    this.tracker.updatePosition(self, player.x, player.y, player.z, player.yaw, player.pitch);
    for (const { type, uuid, entityId, x, y, z, yaw, pitch } of entities.values()) {
      const other = type === 'player' && uuid ? this.tracker.getOrCreate(uuid, '', entityId) : null;
      if (other) this.tracker.updatePosition(other, x, y, z, toDegrees(yaw), toDegrees(pitch));
    }
    this.startGracePeriod();
  }

  subscribe(packets: Packets): void {
    const s2c = (name: string, handler: (d: Record<string, unknown>) => void): void => {
      this.subscribedPackets.s2c.add(name);
      packets.on('s2c', name, (event) => handler(event.data as Record<string, unknown>));
    };
    const c2s = (name: string, handler: (d: Record<string, unknown>) => void): void => {
      this.subscribedPackets.c2s.add(name);
      packets.on('c2s', name, (event) => handler(event.data as Record<string, unknown>));
    };

    s2c('login', (d) => {
      // Another server: nobody seen on the last one is here.
      this.tracker.clear();
      this.tracker.nameByUuid.clear();
      const self = this.tracker.getOrCreate(SELF_UUID, this.selfName, d['entityId'] as number, true);
      if (self) self.gameMode = d['gameMode'] as number;
      this.startGracePeriod();
    });

    s2c('respawn', () => {
      this.tracker.clearOthers();
      this.startGracePeriod();
    });

    s2c('position', (d) => {
      const self = this.tracker.players.get(SELF_UUID);
      if (!self) return;
      const flags = (d['flags'] as number) ?? 0;
      const x = (flags & 0x01) ? self.pos.x + (d['x'] as number) : (d['x'] as number);
      const y = (flags & 0x02) ? self.pos.y + (d['y'] as number) : (d['y'] as number);
      const z = (flags & 0x04) ? self.pos.z + (d['z'] as number) : (d['z'] as number);
      self.lastTeleportTime = this.now();
      this.tracker.updatePosition(self, x, y, z, null, null);
    });

    s2c('named_entity_spawn', (d) => {
      const uuid = d['playerUUID'] as string;
      // 1.8 named_entity_spawn has no name field; the tracker resolves it from the tab list.
      const player = this.tracker.getOrCreate(uuid, '', d['entityId'] as number);
      if (!player) return;
      this.tracker.updatePosition(
        player,
        (d['x'] as number) / 32.0,
        (d['y'] as number) / 32.0,
        (d['z'] as number) / 32.0,
        toDegrees(d['yaw'] as number),
        toDegrees(d['pitch'] as number),
      );
      player.lastTeleportTime = this.now();
    });

    const relMove = (d: Record<string, unknown>, withLook: boolean): void => {
      const player = this.tracker.byEntity(d['entityId'] as number);
      if (!player) return;
      this.tracker.updatePosition(
        player,
        player.pos.x + (d['dX'] as number) / 32.0,
        player.pos.y + (d['dY'] as number) / 32.0,
        player.pos.z + (d['dZ'] as number) / 32.0,
        withLook ? toDegrees(d['yaw'] as number) : null,
        withLook ? toDegrees(d['pitch'] as number) : null,
      );
      this.runChecks(player, 'move');
    };

    s2c('rel_entity_move', (d) => relMove(d, false));
    s2c('entity_move_look', (d) => relMove(d, true));

    s2c('entity_look', (d) => {
      const player = this.tracker.byEntity(d['entityId'] as number);
      if (!player) return;
      this.tracker.updatePosition(
        player, player.pos.x, player.pos.y, player.pos.z,
        toDegrees(d['yaw'] as number), toDegrees(d['pitch'] as number),
      );
      this.runChecks(player, 'move');
    });

    s2c('entity_teleport', (d) => {
      const player = this.tracker.byEntity(d['entityId'] as number);
      if (!player) return;
      player.lastTeleportTime = this.now();
      this.tracker.updatePosition(
        player,
        (d['x'] as number) / 32.0,
        (d['y'] as number) / 32.0,
        (d['z'] as number) / 32.0,
        toDegrees(d['yaw'] as number),
        toDegrees(d['pitch'] as number),
      );
      this.runChecks(player, 'move');
    });

    s2c('entity_destroy', (d) => {
      const ids = d['entityIds'];
      if (!Array.isArray(ids)) return;
      for (const id of ids as number[]) this.tracker.removeByEntityId(id);
    });

    s2c('animation', (d) => {
      const player = this.tracker.byEntity(d['entityId'] as number);
      if (!player) return;
      if ((d['animation'] as number) !== 0) return;
      this.runChecks(player, 'animation');
    });

    s2c('player_info', (d) => {
      // 1.8 maps the action varint to a string ('add_player', 'remove_player', …);
      // numeric actions are tolerated for servers or replays that send them raw.
      const action = playerInfoAction(d['action']);
      const entries = d['data'];
      if (!Array.isArray(entries)) return;
      for (const entry of entries as Array<Record<string, unknown>>) {
        const uuid = (entry['uuid'] ?? entry['UUID']) as string;
        if (!uuid) continue;
        if (action === 'remove_player') {
          this.tracker.removeByUuid(uuid);
          this.tracker.forgetName(uuid);
          continue;
        }
        // The tab list is the only source of player names on 1.8.
        if (typeof entry['name'] === 'string') {
          this.tracker.setName(uuid, entry['name'] as string);
        }
        const player = this.tracker.players.get(uuid);
        if (!player) continue;
        if (entry['gamemode'] !== undefined) {
          const newGameMode = entry['gamemode'] as number;
          this.runChecks(player, 'playerInfo', { newGameMode });
          player.gameMode = newGameMode;
        }
      }
    });

    // ---- client → server ----

    const selfMove = (d: Record<string, unknown>): void => {
      const self = this.tracker.players.get(SELF_UUID);
      if (!self) return;
      const x = d['x'] !== undefined ? (d['x'] as number) : self.pos.x;
      const y = d['y'] !== undefined ? (d['y'] as number) : self.pos.y;
      const z = d['z'] !== undefined ? (d['z'] as number) : self.pos.z;
      this.tracker.updatePosition(
        self, x, y, z,
        d['yaw'] !== undefined ? (d['yaw'] as number) : null,
        d['pitch'] !== undefined ? (d['pitch'] as number) : null,
      );
      this.runChecks(self, 'move');
    };

    c2s('position', selfMove);
    c2s('position_look', selfMove);
    c2s('look', selfMove);
    c2s('flying', selfMove);

    c2s('arm_animation', () => {
      const self = this.tracker.players.get(SELF_UUID);
      if (!self) return;
      this.runChecks(self, 'animation');
    });

    c2s('block_place', (d) => {
      const self = this.tracker.players.get(SELF_UUID);
      if (!self) return;

      const loc = d['location'] as { x: number; y: number; z: number } | undefined;
      const face = d['direction'] as number | undefined;
      // direction 255/-1 means "used the held item", not a placement against a block.
      if (loc && face !== undefined && face >= 0 && face <= 5) {
        const offset = FACE_OFFSETS[face];
        this.runChecks(self, 'blockPlace', {
          placedBlock: {
            x: loc.x + offset.x,
            y: loc.y + offset.y,
            z: loc.z + offset.z,
            // cursorX/Y/Z are sixteenths of a block on the clicked face.
            hit: {
              x: loc.x + (d['cursorX'] as number) / 16,
              y: loc.y + (d['cursorY'] as number) / 16,
              z: loc.z + (d['cursorZ'] as number) / 16,
            },
          },
        });
      }
    });
  }

  /**
   * Attribute a newly appeared block to the player who placed it.
   *
   * A block update carries no author, so attribution is only accepted when it is
   * unambiguous: exactly one player is close enough to have placed it. When two
   * players — or the proxy user and an opponent — are both in range the update is
   * dropped rather than guessed at, since a wrong attribution would flag an
   * innocent player for someone else's placement.
   */
  handleBlockUpdate(update: BlockUpdate): void {
    // Only air → solid is a placement; breaks and liquid/fire spread are not.
    if (update.oldId !== 0) return;
    if (NON_PLACEABLE_IDS.has(update.newId)) return;

    const centre = { x: update.x + 0.5, y: update.y + 0.5, z: update.z + 0.5 };

    let candidate: AcPlayer | null = null;
    for (const player of this.tracker.players.values()) {
      if (player.gameMode === 3) continue;
      const distance = Math.hypot(
        player.pos.x - centre.x,
        player.pos.y + 1.62 - centre.y,
        player.pos.z - centre.z,
      );
      if (distance > PLACE_ATTRIBUTION_REACH) continue;
      if (candidate) return; // ambiguous — two players could have placed it
      candidate = player;
    }

    // The proxy user's own placements are checked from their block_place packet,
    // which carries the exact cursor position and needs no attribution.
    if (!candidate || candidate.isSelf) return;

    this.runChecks(candidate, 'blockPlace', {
      placedBlock: { x: update.x, y: update.y, z: update.z },
    });
  }

}
