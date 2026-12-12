import type { APIGatewayProxyWebsocketHandlerV2 } from "aws-lambda";
import { createAwsDeps } from "../lib/awsDeps.js";
import { connectionAllowed, hashIp } from "../lib/limits.js";

// Nothing to persist yet - a connectionId only becomes meaningful once it's associated with a room+player via
// create_room/join_room/rejoin. The one thing decided here: too many new connections from one address are refused.
export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  const ip = (event.requestContext as { identity?: { sourceIp?: string } }).identity?.sourceIp;
  if (ip) {
    const deps = createAwsDeps("https://unused.invalid"); // only the counters are used here
    if (!(await connectionAllowed(deps, { ipHash: await hashIp(deps, ip) }))) return { statusCode: 429, body: "Too many connections." };
  }
  return { statusCode: 200, body: "Connected." };
};
