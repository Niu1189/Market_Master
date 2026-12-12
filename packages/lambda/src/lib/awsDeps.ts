import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { RoomRecord, ConnectionRecord } from "./records.js";
import { Deps, TimerMessage } from "./deps.js";
import { ConflictError } from "./roomStore.js";
import { ServerMessage } from "core/protocol.js";
import { randomBytes } from "node:crypto";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sqs = new SQSClient({});

const ROOMS_TABLE = process.env.ROOMS_TABLE as string;
const CONNECTIONS_TABLE = process.env.CONNECTIONS_TABLE as string;
const TIMER_QUEUE_URL = process.env.TIMER_QUEUE_URL as string;
const MAX_SQS_DELAY_SECONDS = 900;
let cachedSalt: string | null = null;

/** What actually goes on the queue: the timer message plus where to broadcast results. */
export type TimerQueueBody = TimerMessage & { apiGatewayEndpoint: string };

/**
 * Builds a Deps implementation backed by real DynamoDB tables, the
 * WebSocket API's Management API, and the SQS timer queue (turn timeouts,
 * the round-end backstop and bot moves). `managementEndpoint` is derived
 * per-request from the incoming event (domainName + stage), since it varies
 * by deployment and can't be hardcoded - it's also embedded in each timer
 * message so the later, separate timer Lambda invocation can construct its
 * own client.
 */
export function createAwsDeps(managementEndpoint: string): Deps {
  const apigw = new ApiGatewayManagementApiClient({ endpoint: managementEndpoint });

  return {
    async getRoom(roomCode: string): Promise<RoomRecord | null> {
      const result = await ddb.send(new GetCommand({ TableName: ROOMS_TABLE, Key: { roomCode } }));
      return (result.Item as RoomRecord) ?? null;
    },

    async putRoom(room: RoomRecord): Promise<void> {
      const expected = room.version ?? 0;
      const item = { ...room, version: expected + 1 };
      try {
        await ddb.send(new PutCommand({
          TableName: ROOMS_TABLE,
          Item: item,
          ...(expected === 0
            ? { ConditionExpression: "attribute_not_exists(roomCode)" }
            : { ConditionExpression: "version = :v", ExpressionAttributeValues: { ":v": expected } }),
        }));
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "ConditionalCheckFailedException") throw new ConflictError();
        throw err;
      }
      room.version = expected + 1;
    },

    async getConnection(connectionId: string): Promise<ConnectionRecord | null> {
      const result = await ddb.send(new GetCommand({ TableName: CONNECTIONS_TABLE, Key: { connectionId } }));
      return (result.Item as ConnectionRecord) ?? null;
    },

    async putConnection(record: ConnectionRecord): Promise<void> {
      await ddb.send(new PutCommand({ TableName: CONNECTIONS_TABLE, Item: record }));
    },

    async deleteConnection(connectionId: string): Promise<void> {
      await ddb.send(new DeleteCommand({ TableName: CONNECTIONS_TABLE, Key: { connectionId } }));
    },

    async postToConnection(connectionId: string, message: ServerMessage): Promise<void> {
      try {
        await apigw.send(
          new PostToConnectionCommand({
            ConnectionId: connectionId,
            Data: Buffer.from(JSON.stringify(message)),
          })
        );
      } catch (err: unknown) {
        // A stale connection (client already gone) is not an operational
        // error - the next $disconnect event (or the client's own reconnect
        // flow) will clean things up. Any other error should surface.
        const statusCode = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
        if (statusCode !== 410) throw err;
      }
    },

    async bumpCounter(key: string, by: number, ttlSeconds: number): Promise<number> {
      // Counters live in the connections table under a "limit#" key and expire through its time-to-live attribute.
      const r = await ddb.send(new UpdateCommand({
        TableName: CONNECTIONS_TABLE,
        Key: { connectionId: `limit#${key}` },
        UpdateExpression: "ADD hits :by SET #t = if_not_exists(#t, :t)",
        ExpressionAttributeNames: { "#t": "ttl" },
        ExpressionAttributeValues: { ":by": by, ":t": Math.floor(Date.now() / 1000) + ttlSeconds },
        ReturnValues: "ALL_NEW",
      }));
      return Number(r.Attributes?.hits ?? 0);
    },

    async getIpSalt(): Promise<string> {
      if (cachedSalt) return cachedSalt;
      const key = { connectionId: "secret#ip-salt" };
      const got = await ddb.send(new GetCommand({ TableName: CONNECTIONS_TABLE, Key: key }));
      if (got.Item?.salt) return (cachedSalt = got.Item.salt as string);
      try { await ddb.send(new PutCommand({ TableName: CONNECTIONS_TABLE, Item: { ...key, salt: randomBytes(24).toString("hex") }, ConditionExpression: "attribute_not_exists(connectionId)" })); }
      catch (err) { if ((err as { name?: string })?.name !== "ConditionalCheckFailedException") throw err; }
      const again = await ddb.send(new GetCommand({ TableName: CONNECTIONS_TABLE, Key: key }));
      return (cachedSalt = again.Item?.salt as string);
    },

    async sendTimer(message: TimerMessage, delayMs: number): Promise<void> {
      const delaySeconds = Math.min(MAX_SQS_DELAY_SECONDS, Math.max(0, Math.ceil(delayMs / 1000)));
      const body: TimerQueueBody = { ...message, apiGatewayEndpoint: managementEndpoint };
      await sqs.send(new SendMessageCommand({
        QueueUrl: TIMER_QUEUE_URL,
        DelaySeconds: delaySeconds,
        MessageBody: JSON.stringify(body),
      }));
    },
  };
}
