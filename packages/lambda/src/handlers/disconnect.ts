import type { APIGatewayProxyWebsocketHandlerV2 } from "aws-lambda";
import { createAwsDeps } from "../lib/awsDeps.js";
import { handleDisconnect } from "./messageHandlers.js";
import { forgetConnection } from "../lib/limits.js";
import { ConflictError } from "../lib/roomStore.js";

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  const connectionId = event.requestContext.connectionId;
  const { domainName, stage } = event.requestContext;
  // Replies always go through the execute-api address (WS_MANAGEMENT_ENDPOINT): with a custom
  // domain, domainName + stage gives a path API Gateway refuses (".../staging/POST/staging/@connections").
  const deps = createAwsDeps(process.env.WS_MANAGEMENT_ENDPOINT || `https://${domainName}/${stage}`);

  forgetConnection(connectionId);
  try {
    // Retried if a game save got in between (see lib/roomStore.ts).
    for (let attempt = 1; ; attempt++) {
      try { await handleDisconnect(deps, connectionId); break; }
      catch (err) { if (err instanceof ConflictError && attempt < 3) continue; throw err; }
    }
  } catch (err) {
    // Best-effort cleanup - log but don't fail the disconnect route itself.
    console.error("Error during disconnect cleanup:", err);
  }

  return { statusCode: 200, body: "Disconnected." };
};
