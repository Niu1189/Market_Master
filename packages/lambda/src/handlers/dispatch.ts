import { ClientMessage } from "core/protocol.js";
import { Deps } from "../lib/deps.js";
import { ConflictError } from "../lib/roomStore.js";
import * as H from "./messageHandlers.js";
import { HandledError } from "../lib/errors.js";
import { Limit, ReqContext, checkWrongCodes, recordWrongCode, takeLimit } from "../lib/limits.js";

const GUESSING = new Set(["view_room", "join_room", "rejoin"]);

async function route(deps: Deps, connectionId: string, msg: ClientMessage, ctx: ReqContext): Promise<void> {
  if (msg.type === "create_room") await takeLimit(deps, Limit.rooms, ctx);
  if (GUESSING.has(msg.type)) {
    await checkWrongCodes(deps, connectionId, ctx);
    try { await routeMessage(deps, connectionId, msg, ctx); }
    catch (err) {
      // A code that matches no room counts as a wrong guess.
      if (err instanceof HandledError && err.message === "Room not found.") await recordWrongCode(deps, connectionId, ctx);
      throw err;
    }
    return;
  }
  return routeMessage(deps, connectionId, msg, ctx);
}

function routeMessage(deps: Deps, connectionId: string, msg: ClientMessage, ctx: ReqContext): Promise<void> {
  switch (msg.type) {
    case "create_room": return H.handleCreateRoom(deps, connectionId, msg);
    case "view_room": return H.handleViewRoom(deps, connectionId, msg);
    case "join_room": return H.handleJoinRoom(deps, connectionId, msg);
    case "rejoin": return H.handleRejoin(deps, connectionId, msg);
    case "set_my_name": return H.handleSetMyName(deps, connectionId, msg);
    case "update_settings": return H.handleUpdateSettings(deps, connectionId, msg);
    case "add_bot": return H.handleAddBot(deps, connectionId, msg);
    case "change_bot_level": return H.handleChangeBotLevel(deps, connectionId, msg);
    case "rename_player": return H.handleRenamePlayer(deps, connectionId, msg);
    case "remove_player": return H.handleRemovePlayer(deps, connectionId, msg);
    case "start_game": return H.handleStartGame(deps, connectionId, ctx);
    case "answer": return H.handleAnswer(deps, connectionId, msg);
    case "pause_turn": return H.handlePauseTurn(deps, connectionId);
    case "nudge": return H.handleNudge(deps, connectionId);
    case "report_overdue": return H.handleReportOverdue(deps, connectionId);
    case "play_again": return H.handlePlayAgain(deps, connectionId, ctx);
    case "back_to_lobby": return H.handleBackToLobby(deps, connectionId);
    default: throw new H.HandledError("Unknown message type.");
  }
}

/**
 * Handles one message from a player. If another save changed the game while it was being handled (ConflictError),
 * it is handled again from a fresh read (up to 3 tries): the checks then run against the new state, so a move that
 * is no longer allowed gets a normal error message instead.
 */
export async function dispatchClientMessage(deps: Deps, connectionId: string, msg: ClientMessage, ctx: ReqContext = {}): Promise<void> {
  try {
    for (let attempt = 1; ; attempt++) {
      try { await route(deps, connectionId, msg, ctx); return; }
      catch (err) { if (err instanceof ConflictError && attempt < 3) continue; throw err; }
    }
  } catch (err) {
    if (err instanceof H.HandledError) await deps.postToConnection(connectionId, { type: "error", message: err.message });
    else if (err instanceof ConflictError) await deps.postToConnection(connectionId, { type: "error", message: "The game moved on - please try again." });
    else { console.error("Unexpected error handling message:", err); await deps.postToConnection(connectionId, { type: "error", message: "Internal server error." }); }
  }
}
