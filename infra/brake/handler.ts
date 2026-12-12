import type { Command } from "./brake";
import { run } from "./brake";
import { awsPorts } from "./aws";

const cfg = {
  apiId: process.env.API_ID!, stageName: process.env.STAGE_NAME!, timerFunction: process.env.TIMER_FUNCTION!,
  stateParameter: process.env.STATE_PARAMETER!, budgetName: process.env.BUDGET_NAME!, accountId: process.env.ACCOUNT_ID!, alertTopicArn: process.env.ALERT_TOPIC_ARN!,
};

/** Called by: the budget (through SNS), a 15-minute schedule ("tick"), and by hand ({"action":"status"|"pause"|"restore"}). */
export const handler = async (event: unknown): Promise<unknown> => {
  const e = event as { Records?: { Sns?: unknown }[]; action?: string };
  const cmd: Command = e.Records?.[0]?.Sns ? { action: "budget" } : (e as Command);
  if (!cmd.action) throw new Error("Unknown request");
  const result = await run(cmd, awsPorts(cfg));
  console.log(JSON.stringify({ event: "brake", action: cmd.action, ok: result.ok, message: result.message }));
  return { ok: result.ok, message: result.message, state: result.state };
};
