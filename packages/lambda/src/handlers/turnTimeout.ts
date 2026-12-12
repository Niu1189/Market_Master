import type { SQSEvent } from "aws-lambda";
import { createAwsDeps, TimerQueueBody } from "../lib/awsDeps.js";
import { handleTimerMessage } from "./messageHandlers.js";

/**
 * Consumer of the timer queue (batch size 1). Three kinds of delayed message:
 *  - botStep:         play ONE bot move, then queue whatever comes next;
 *  - turnTimeout:     a human's turn ran out - auto-pass or auto-play;
 *  - roundEndTimeout: the 30s round-end wait ran out - deal the next round.
 * Late or repeated messages are recognised and ignored by the handlers.
 * An error is re-thrown so SQS retries the message once more, then moves it
 * to the dead-letter queue.
 */
export const handler = async (event: SQSEvent) => {
  for (const record of event.Records) {
    const { apiGatewayEndpoint, ...msg } = JSON.parse(record.body) as TimerQueueBody;
    try {
      await handleTimerMessage(createAwsDeps(process.env.WS_MANAGEMENT_ENDPOINT || apiGatewayEndpoint), msg);
    } catch (err) {
      console.error("[timer] error handling timer message", { msg, error: err });
      throw err;
    }
  }
};
