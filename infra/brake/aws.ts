import { ApiGatewayV2Client, GetStageCommand, UpdateStageCommand } from "@aws-sdk/client-apigatewayv2";
import { LambdaClient, DeleteFunctionConcurrencyCommand, GetFunctionConcurrencyCommand, PutFunctionConcurrencyCommand } from "@aws-sdk/client-lambda";
import { SSMClient, GetParameterCommand, PutParameterCommand } from "@aws-sdk/client-ssm";
import { BudgetsClient, UpdateNotificationCommand } from "@aws-sdk/client-budgets";
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";
import type { Limits, Ports, Saved, State } from "./brake";

export interface Config { apiId: string; stageName: string; timerFunction: string; stateParameter: string; budgetName: string; accountId: string; alertTopicArn: string }

export function awsPorts(c: Config): Ports {
  const apigw = new ApiGatewayV2Client({}); const lambda = new LambdaClient({}); const ssm = new SSMClient({});
  const budgets = new BudgetsClient({ region: "us-east-1" }); const sns = new SNSClient({});

  const readLimits = (r?: { ThrottlingRateLimit?: number; ThrottlingBurstLimit?: number }): Limits => ({ rate: r?.ThrottlingRateLimit, burst: r?.ThrottlingBurstLimit });
  const toRoute = (l: Limits) => ({ ThrottlingRateLimit: l.rate, ThrottlingBurstLimit: l.burst });

  async function stage() { return apigw.send(new GetStageCommand({ ApiId: c.apiId, StageName: c.stageName })); }

  return {
    async getLimits(): Promise<Saved> {
      const s = await stage();
      const conn = s.RouteSettings?.["$connect"];
      const conc = await lambda.send(new GetFunctionConcurrencyCommand({ FunctionName: c.timerFunction }));
      return { defaultRoute: readLimits(s.DefaultRouteSettings), connectRoute: conn ? readLimits(conn) : null, timerReserved: conc.ReservedConcurrentExecutions ?? null };
    },
    async setDefaultRoute(l) {
      const s = await stage(); // keeps the stage's other route settings (metrics, logging)
      await apigw.send(new UpdateStageCommand({ ApiId: c.apiId, StageName: c.stageName, DefaultRouteSettings: { ...s.DefaultRouteSettings, ...toRoute(l) } }));
    },
    async setConnectRoute(l) {
      const s = await stage();
      const routes = { ...(s.RouteSettings ?? {}) };
      if (l) routes["$connect"] = { ...routes["$connect"], ...toRoute(l) }; else delete routes["$connect"];
      // UpdateStage replaces the route settings it is given, so a removal means sending the rest without it
      await apigw.send(new UpdateStageCommand({ ApiId: c.apiId, StageName: c.stageName, RouteSettings: routes }));
    },
    async setTimerReserved(n) {
      if (n === null) await lambda.send(new DeleteFunctionConcurrencyCommand({ FunctionName: c.timerFunction }));
      else await lambda.send(new PutFunctionConcurrencyCommand({ FunctionName: c.timerFunction, ReservedConcurrentExecutions: n }));
    },
    async loadState(): Promise<State | null> {
      try { return JSON.parse((await ssm.send(new GetParameterCommand({ Name: c.stateParameter }))).Parameter!.Value!) as State; }
      catch (e) { if ((e as { name?: string }).name === "ParameterNotFound") return null; throw e; }
    },
    async saveState(s) { await ssm.send(new PutParameterCommand({ Name: c.stateParameter, Value: JSON.stringify(s), Type: "String", Overwrite: true })); },
    async setSwitchOffLevel(from, to) {
      const n = (threshold: number) => ({ NotificationType: "ACTUAL" as const, ComparisonOperator: "GREATER_THAN" as const, Threshold: threshold, ThresholdType: "ABSOLUTE_VALUE" as const });
      await budgets.send(new UpdateNotificationCommand({ AccountId: c.accountId, BudgetName: c.budgetName, OldNotification: n(from), NewNotification: n(to) }));
    },
    async email(subject, body) { await sns.send(new PublishCommand({ TopicArn: c.alertTopicArn, Subject: subject.slice(0, 99), Message: body })); },
    now: () => new Date(),
  };
}
