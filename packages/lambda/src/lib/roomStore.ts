import { RoomRecord, freshTtl, ROOM_TTL_SECONDS, LOBBY_TTL_SECONDS } from "./records.js";
import { Deps } from "./deps.js";

/** Another save got in first and changed the game itself: this save is dropped. */
export class ConflictError extends Error {
  constructor(message = "The room changed while this action was being handled.") {
    super(message);
    this.name = "ConflictError";
  }
}

/** The room without the bits that change independently of the game (who is connected, version, expiry). */
function gamePart(room: RoomRecord): string {
  const { version: _v, ttl: _t, ...rest } = room;
  return JSON.stringify({ ...rest, players: rest.players.map(({ connected: _c, connectionId: _id, ...p }) => p) });
}

/** The game part of each room object as last read or saved by this invocation. */
const base = new WeakMap<RoomRecord, string>();

/** Reads a room and remembers how it looked, so saveRoom can tell what changed underneath it. */
export async function loadRoom(deps: Deps, roomCode: string): Promise<RoomRecord | null> {
  const room = await deps.getRoom(roomCode);
  // DynamoDB removes expired items late (up to a day or two), so an expired room is treated as gone here.
  if (room && room.ttl && room.ttl < Math.floor(Date.now() / 1000)) return null;
  if (room) base.set(room, gamePart(room));
  return room;
}

/**
 * Saves the room, but only if nobody else saved it since we read it (version
 * check). If someone did, and the only thing they changed is who is
 * connected (a player dropped or rejoined), their change is kept and ours is
 * saved on top. If they changed the game itself, ConflictError is thrown:
 * timer handlers treat that as "already done", message handlers retry.
 * The room must have come from loadRoom (or be new).
 */
export async function saveRoom(deps: Deps, room: RoomRecord): Promise<void> {
  room.ttl = freshTtl(room.status === "lobby" ? LOBBY_TTL_SECONDS : ROOM_TTL_SECONDS);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await deps.putRoom(room); // conditional on room.version; bumps it on success
      base.set(room, gamePart(room));
      return;
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
      const fresh = await deps.getRoom(room.roomCode);
      if (!fresh) throw err;
      const before = base.get(room);
      // Only connection changes happened in between: carry them over and try again.
      if (before !== undefined && gamePart(fresh) === before) {
        for (const p of room.players) {
          const f = fresh.players.find((x) => x.id === p.id);
          if (f && !p.isBot) { p.connected = f.connected; p.connectionId = f.connectionId; }
        }
        room.version = fresh.version;
        continue;
      }
      throw err;
    }
  }
  throw new ConflictError();
}
