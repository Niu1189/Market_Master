import type { APIGatewayProxyWebsocketHandlerV2 } from "aws-lambda";
import { createAwsDeps } from "../lib/awsDeps.js";
import { dispatchClientMessage } from "./dispatch.js";
import { ClientMessage } from "core/protocol.js";
import { MAX_MESSAGE_BYTES, hashIp, messageAllowed } from "../lib/limits.js";

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  const connectionId = event.requestContext.connectionId;
  const { domainName, stage } = event.requestContext;
  // Replies always go through the execute-api address (WS_MANAGEMENT_ENDPOINT): with a custom
  // domain, domainName + stage gives a path API Gateway refuses (".../staging/POST/staging/@connections").
  const deps = createAwsDeps(process.env.WS_MANAGEMENT_ENDPOINT || `https://${domainName}/${stage}`);

  if (Buffer.byteLength(event.body ?? "") > MAX_MESSAGE_BYTES) {
    await deps.postToConnection(connectionId, { type: "error", message: "Message too large." });
    return { statusCode: 200, body: "" };
  }
  if (!messageAllowed(connectionId)) {
    await deps.postToConnection(connectionId, { type: "error", message: "You are sending messages too fast. Please slow down." });
    return { statusCode: 200, body: "" };
  }

  let msg: ClientMessage;
  try {
    msg = JSON.parse(event.body ?? "{}");
  } catch {
    await deps.postToConnection(connectionId, { type: "error", message: "Malformed message." });
    return { statusCode: 200, body: "" };
  }
  const ip = (event.requestContext as { identity?: { sourceIp?: string } }).identity?.sourceIp;
  await dispatchClientMessage(deps, connectionId, msg, { ipHash: ip ? await hashIp(deps, ip) : undefined });
  return { statusCode: 200, body: "" };
};
