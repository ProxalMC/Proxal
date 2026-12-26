import { CheckDef, CheckContext, Vec3 } from '../types';

const EYE_HEIGHT = 1.62;
/** Server-side placement reach ceiling; beyond this the placement is not this player's. */
const MAX_PLACE_REACH = 6.0;
const MIN_PLACE_REACH = 0.4;

/**
 * Angular slack for observed players. Their rotation arrives byte-quantised
 * (1.41° steps) and both rotation and position can be a tick stale relative to
 * the block update, which at bridging range is worth roughly 10-15°.
 */
const REMOTE_TOLERANCE_DEG = 25;
/** The proxy user's own packets carry full float precision; only packet ordering slack is needed. */
const SELF_TOLERANCE_DEG = 12;

const FACE_OFFSETS: ReadonlyArray<Vec3> = [
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: 0, z: 1 },
  { x: -1, y: 0, z: 0 },
  { x: 1, y: 0, z: 0 },
];

/** Blocks a right-click passes straight through, so they cannot be the clicked face. */
const NON_CLICKABLE: ReadonlySet<number> = new Set([0, 8, 9, 10, 11, 51]);

/** Where on a face to sample; the crosshair may land anywhere on the square. */
const FACE_SAMPLES = [0.05, 0.5, 0.95];

function lookDirection(yaw: number, pitch: number): Vec3 {
  const yawRad = (yaw * Math.PI) / 180;
  const pitchRad = (pitch * Math.PI) / 180;
  const cosPitch = Math.cos(pitchRad);
  return { x: -Math.sin(yawRad) * cosPitch, y: -Math.sin(pitchRad), z: Math.cos(yawRad) * cosPitch };
}

/** Angle in degrees between a unit look vector and the ray from `eye` to `point`. */
function angleTo(dir: Vec3, eye: Vec3, point: Vec3): number {
  const vx = point.x - eye.x;
  const vy = point.y - eye.y;
  const vz = point.z - eye.z;
  const length = Math.hypot(vx, vy, vz);
  if (length === 0) return 0;
  const dot = (dir.x * vx + dir.y * vy + dir.z * vz) / length;
  return (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
}

/**
 * Candidate eye positions and look directions to test a placement against.
 *
 * The block update and the player's last movement packet are not synchronised,
 * so the rotation that actually produced the placement may be either the newest
 * one or the one before it. Both are tried and the closest match wins, which
 * keeps a player who is turning while bridging from being flagged.
 */
function viewCandidates(player: CheckContext['player']): Array<{ eye: Vec3; dir: Vec3 }> {
  const positions: Vec3[] = [player.pos];
  if (player.lastPos) positions.push(player.lastPos);

  const rotations: Array<{ yaw: number; pitch: number }> = [{ yaw: player.yaw, pitch: player.pitch }];
  if (player.lastYaw !== null && player.lastPitch !== null) {
    rotations.push({ yaw: player.lastYaw, pitch: player.lastPitch });
  }

  const out: Array<{ eye: Vec3; dir: Vec3 }> = [];
  for (const pos of positions) {
    const eye = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z };
    for (const rot of rotations) out.push({ eye, dir: lookDirection(rot.yaw, rot.pitch) });
  }
  return out;
}

export type SupportResult =
  /** At least one neighbour was not loaded, so nothing can be concluded. */
  | { kind: 'unknown' }
  /** Every neighbour was known and none could have been clicked against. */
  | { kind: 'unsupported' }
  /** A face existed but none of it was in reach, so the placement was not this player's. */
  | { kind: 'unreachable' }
  | { kind: 'face'; angle: number };

/**
 * Smallest angle between the player's view and any point on the face shared
 * between the placed block and a solid neighbour — i.e. the face a vanilla
 * client would have had to click to produce this placement.
 *
 * Unloaded neighbours make the result inconclusive rather than incriminating:
 * a chunk we never received looks exactly like empty space, and treating it as
 * "placed against nothing" would flag players building at the edge of view
 * distance.
 *
 * Only points actually within reach are considered. Filtering afterwards would
 * let a stale tracked position — the zeroed one a player carries until their
 * first movement packet, say — win on angle from far away and mask a real hit.
 */
export function bestSupportAngle(
  ctx: CheckContext,
  block: { x: number; y: number; z: number },
): SupportResult {
  const views = viewCandidates(ctx.player);
  let bestAngle: number | null = null;
  let sawFace = false;
  let sawUnknown = false;

  for (const offset of FACE_OFFSETS) {
    const neighbour = ctx.getBlock(block.x + offset.x, block.y + offset.y, block.z + offset.z);
    if (!neighbour) {
      sawUnknown = true;
      continue;
    }
    if (NON_CLICKABLE.has(neighbour.id)) continue;
    sawFace = true;

    // The shared face is the unit square on the boundary plane between the two blocks.
    const planeX = block.x + (offset.x > 0 ? 1 : 0);
    const planeY = block.y + (offset.y > 0 ? 1 : 0);
    const planeZ = block.z + (offset.z > 0 ? 1 : 0);

    for (const u of FACE_SAMPLES) {
      for (const v of FACE_SAMPLES) {
        const point: Vec3 =
          offset.x !== 0 ? { x: planeX, y: block.y + u, z: block.z + v }
          : offset.y !== 0 ? { x: block.x + u, y: planeY, z: block.z + v }
          : { x: block.x + u, y: block.y + v, z: planeZ };

        for (const view of views) {
          const distance = Math.hypot(point.x - view.eye.x, point.y - view.eye.y, point.z - view.eye.z);
          if (distance < MIN_PLACE_REACH || distance > MAX_PLACE_REACH) continue;
          const angle = angleTo(view.dir, view.eye, point);
          if (bestAngle === null || angle < bestAngle) bestAngle = angle;
        }
      }
    }
  }

  if (bestAngle !== null) return { kind: 'face', angle: bestAngle };
  if (sawFace) return { kind: 'unreachable' };
  return sawUnknown ? { kind: 'unknown' } : { kind: 'unsupported' };
}

/**
 * Scaffold — geometric placement validation.
 *
 * A vanilla client can only place a block by right-clicking a face of a block
 * that already exists, and the crosshair has to be on that face. Scaffold mods
 * bypass this by sending placements with the rotation the player is actually
 * looking in (forwards) rather than the one the placement would require
 * (down/behind), or by placing against nothing at all.
 *
 * Rather than guessing from movement, this measures that directly: it takes the
 * face the placement must have come from and checks whether the player was
 * plausibly looking at it. That leaves normal bridging — including sprint and
 * eagle bridging, which look identical to a cheat in movement data — untouched,
 * because a legitimate client's crosshair really is on the block it clicks.
 *
 * Derived from MOG-ANTICHEAT's world.Scaffold `checkLookingAtBlock` signal; its
 * place-speed and pitch-jump signals are deliberately left out, as both flag
 * ordinary fast bridging.
 */
export const ScaffoldA: CheckDef = {
  name: 'ScaffoldA',
  trigger: 'blockPlace',
  run: (ctx) => {
    const { player, now, placedBlock } = ctx;
    if (!placedBlock) return 0;

    // Creative reach and spectator ghosting both break the geometry assumptions.
    if (player.gameMode === 1 || player.gameMode === 3) return 0;
    if (now - player.lastTeleportTime < 1000) return 0;

    if (placedBlock.hit) {
      // Own placements carry the exact interaction point the client claims to
      // have clicked, so the crosshair must be on it almost exactly.
      const hit = placedBlock.hit;
      let bestAngle: number | null = null;
      for (const view of viewCandidates(player)) {
        const distance = Math.hypot(hit.x - view.eye.x, hit.y - view.eye.y, hit.z - view.eye.z);
        if (distance < MIN_PLACE_REACH || distance > MAX_PLACE_REACH) continue;
        const angle = angleTo(view.dir, view.eye, hit);
        if (bestAngle === null || angle < bestAngle) bestAngle = angle;
      }
      if (bestAngle === null) return 0;
      return bestAngle > SELF_TOLERANCE_DEG ? 1 : -1;
    }

    const support = bestSupportAngle(ctx, placedBlock);
    // Neither an unloaded neighbour nor an unreachable face says anything about
    // this player, so both stay silent.
    if (support.kind === 'unknown' || support.kind === 'unreachable') return 0;
    // Nothing existed to click against, which no vanilla placement can do.
    if (support.kind === 'unsupported') return 1;
 
    return support.angle > REMOTE_TOLERANCE_DEG ? 1 : -1;
  },
};

/**
 * The window a placement rate is measured over. Long enough that a burst of
 * packets arriving together does not read as a high rate on its own.
 */
const RATE_WINDOW_MS = 1000;
const PLACE_HISTORY_CAP = 40;

/**
 * FastPlace — placing blocks faster than a hand can click.
 *
 * Deliberately measured as a sustained rate rather than as the gap between two
 * placements. A single short gap proves nothing: a human burst-clicking reaches
 * 100 ms gaps, and for observed players the timestamps are packet arrivals, so
 * network jitter alone can bunch two placements together.
 *
 * The default ceiling sits well above real play — bridging is bounded by how
 * fast you move, around five blocks a second, and towering is no faster — while
 * staying far below a scaffold mod placing on every tick, which is twenty.
 */
export const FastPlaceA: CheckDef = {
  name: 'FastPlaceA',
  trigger: 'blockPlace',
  run: ({ player, now, config }) => {
    const history = player.placeTimestamps;
    history.push(now);
    while (history.length > PLACE_HISTORY_CAP) history.shift();

    const cutoff = now - RATE_WINDOW_MS;
    while (history.length > 0 && history[0] < cutoff) history.shift();

    return history.length > (config.maxPlacesPerSecond ?? 12) ? 1 : 0;
  },
};
