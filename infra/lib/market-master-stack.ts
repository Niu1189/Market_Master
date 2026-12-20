import * as path from "node:path";
import * as fs from "node:fs";
import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as lambdaNode from "aws-cdk-lib/aws-lambda-nodejs";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import * as apigwv2Integrations from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as iam from "aws-cdk-lib/aws-iam";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as cloudfrontOrigins from "aws-cdk-lib/aws-cloudfront-origins";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as route53Targets from "aws-cdk-lib/aws-route53-targets";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as sns from "aws-cdk-lib/aws-sns";
import * as snsSubs from "aws-cdk-lib/aws-sns-subscriptions";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as events from "aws-cdk-lib/aws-events";
import * as eventsTargets from "aws-cdk-lib/aws-events-targets";
import * as ssm from "aws-cdk-lib/aws-ssm";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { loginFunction, StagingLogin } from "./staging-login";

// This file runs compiled, from infra/dist/lib, so the repo root is three levels up.
const MONOREPO_ROOT = path.join(__dirname, "..", "..", "..");
const LAMBDA_PKG_ROOT = path.join(MONOREPO_ROOT, "packages", "lambda");
const LAMBDA_SRC = path.join(LAMBDA_PKG_ROOT, "src", "handlers");
const CORE_DIST = path.join(MONOREPO_ROOT, "packages", "core", "dist");
const CLIENT_DIST = path.join(MONOREPO_ROOT, "packages", "client", "dist");
const INFRA_ROOT = path.join(__dirname, "..", "..");
const BRAKE_ENTRY = path.join(INFRA_ROOT, "brake", "handler.ts");

export const BUDGET_NAME = "marketmaster-monthly";
/** Dollar levels of the monthly budget: emails at these, and the switch-off at SWITCH_OFF_USD (the brake moves that one after a release). */
export const ALERT_LEVELS = { forecast: 10, actualLow: 20, actualHigh: 40 } as const;
export const SWITCH_OFF_USD = 50;

export interface MarketMasterStackProps extends cdk.StackProps {
  /** "prod" for live, "staging" for the pre-release copy. Also the WebSocket stage name. */
  readonly envName: "prod" | "staging";
  /** Tester logins guarding the staging website (STAGING_LOGINS secret). Required for staging. */
  readonly stagingLogins?: StagingLogin[];
  /** Where spend alerts go (live only; required there so the guard can never be left out). */
  readonly alertEmail?: string;
  /** Custom domain. Omit to use the default CloudFront / execute-api addresses. */
  readonly domain?: {
    readonly zoneName: string; // playmarketmaster.com
    readonly hostedZoneId: string;
    readonly siteHost: string; // playmarketmaster.com
    readonly wsHost: string; // ws.playmarketmaster.com
    /** CloudFront certificate for siteHost (must be in us-east-1, see SiteCertStack). */
    readonly siteCertificate: acm.ICertificate;
  };
}

/** CloudFront only accepts us-east-1 certificates, so the site certificate gets its own small stack there. */
export class SiteCertStack extends cdk.Stack {
  readonly certificate: acm.ICertificate;
  constructor(scope: Construct, id: string, props: cdk.StackProps & { zoneName: string; hostedZoneId: string; siteHost: string }) {
    super(scope, id, props);
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", { zoneName: props.zoneName, hostedZoneId: props.hostedZoneId });
    this.certificate = new acm.Certificate(this, "SiteCertificate", {
      domainName: props.siteHost,
      validation: acm.CertificateValidation.fromDns(zone),
    });
  }
}

/** Fails fast with a clear message if a build step was skipped (otherwise esbuild/CDK errors are cryptic). */
function preflight() {
  const need = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg); };
  need(fs.existsSync(path.join(LAMBDA_PKG_ROOT, "package-lock.json")), 'packages/lambda/package-lock.json is missing: run "npm ci" in packages/lambda.');
  need(fs.existsSync(CORE_DIST) && fs.readdirSync(CORE_DIST).length > 0, 'packages/core/dist is missing: run "npm ci && npm run build" in packages/core first.');
  need(fs.existsSync(path.join(CLIENT_DIST, "index.html")), 'packages/client/dist is missing: run "npm ci && npm run build" in packages/client first.');
}

export class MarketMasterStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: MarketMasterStackProps) {
    super(scope, id, props);
    const isProd = props.envName === "prod";
    if (!isProd && !props.stagingLogins?.length) {
      throw new Error("Staging needs at least one login (the STAGING_LOGINS secret is empty or not passed in).");
    }
    if (isProd && !props.alertEmail) throw new Error("Live needs an alert email (ALERT_EMAIL variable or -c alertEmail=...) for the spend alerts.");
    preflight();

    // ---------- DynamoDB ----------
    // Live: kept if the stack is ever deleted (we may want player history later), and
    // deletion-protected. Staging: thrown away with its stack.
    const tableProps = {
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "ttl", // rooms expire 6 h after their last save (30 min if never started); also holds the per-address usage counters
      removalPolicy: isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
      deletionProtection: isProd,
    };
    const roomsTable = new dynamodb.Table(this, "RoomsTable", { partitionKey: { name: "roomCode", type: dynamodb.AttributeType.STRING }, ...tableProps });
    const connectionsTable = new dynamodb.Table(this, "ConnectionsTable", { partitionKey: { name: "connectionId", type: dynamodb.AttributeType.STRING }, ...tableProps });

    // ---------- Timer queue ----------
    // Every timed thing is one delayed message: a bot move (3 s), a human's turn timeout,
    // the 20 s round-end wait. A message that fails twice goes to the dead-letter queue.
    const timerDlq = new sqs.Queue(this, "TimerDeadLetterQueue", { retentionPeriod: cdk.Duration.days(1) });
    const timerQueue = new sqs.Queue(this, "TimerQueue", {
      visibilityTimeout: cdk.Duration.seconds(60), // at least 6x the timer function's timeout
      retentionPeriod: cdk.Duration.minutes(30),
      deadLetterQueue: { queue: timerDlq, maxReceiveCount: 2 },
    });

    // ---------- Lambda functions ----------
    // No fixed function names (staging and live live side by side) and no reserved
    // concurrency (the brake sets the timer function's during a pause).
    const common: Partial<lambdaNode.NodejsFunctionProps> = {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      projectRoot: LAMBDA_PKG_ROOT,
      depsLockFilePath: path.join(LAMBDA_PKG_ROOT, "package-lock.json"),
      environment: { ROOMS_TABLE: roomsTable.tableName, CONNECTIONS_TABLE: connectionsTable.tableName },
      bundling: { minify: true, sourceMap: true, externalModules: ["@aws-sdk/*"] }, // the Node 24 runtime includes the AWS SDK v3
    };
    const fn = (id: string, file: string, extra: Partial<lambdaNode.NodejsFunctionProps> = {}) =>
      new lambdaNode.NodejsFunction(this, id, { entry: path.join(LAMBDA_SRC, file), handler: "handler", ...common, ...extra });

    const connectFn = fn("ConnectHandler", "connect.ts");
    const disconnectFn = fn("DisconnectHandler", "disconnect.ts");
    const messageFn = fn("MessageHandler", "message.ts");
    const timerFn = fn("TimerHandler", "turnTimeout.ts", {
      // Timer -> timer chains (bot after bot) look like a runaway loop to AWS, which would
      // stop them after ~16 steps. Allowed for this function only; our own limit
      // (MAX_TIMER_STEPS = 50 steps without a human action, in packages/lambda/src/lib/gameFlow.ts)
      // closes abandoned games instead.
      recursiveLoop: lambda.RecursiveLoop.ALLOW,
    });
    timerFn.addEventSource(new SqsEventSource(timerQueue, { batchSize: 1 }));

    for (const f of [connectFn, disconnectFn, messageFn, timerFn]) {
      roomsTable.grantReadWriteData(f);
      connectionsTable.grantReadWriteData(f);
    }
    // The message handler (after a human action) and the timer function (after a bot move or
    // timeout) both queue the next timer.
    for (const f of [messageFn, timerFn]) {
      timerQueue.grantSendMessages(f);
      f.addEnvironment("TIMER_QUEUE_URL", timerQueue.queueUrl);
    }

    // ---------- WebSocket API ----------
    const webSocketApi = new apigwv2.WebSocketApi(this, "MarketMasterWebSocketApi", {
      connectRouteOptions: { integration: new apigwv2Integrations.WebSocketLambdaIntegration("ConnectIntegration", connectFn) },
      disconnectRouteOptions: { integration: new apigwv2Integrations.WebSocketLambdaIntegration("DisconnectIntegration", disconnectFn) },
      defaultRouteOptions: { integration: new apigwv2Integrations.WebSocketLambdaIntegration("DefaultIntegration", messageFn) },
    });
    const stage = new apigwv2.WebSocketStage(this, "Stage", {
      webSocketApi,
      stageName: props.envName,
      autoDeploy: true,
      // Totals for ALL players combined (connects + messages). The page only sends when
      // someone acts (plus one overdue report per due timer), so a game averages well under 1/s.
      throttle: isProd ? { rateLimit: 10, burstLimit: 20 } : { rateLimit: 2, burstLimit: 5 },
    });
    const manageConnections = new iam.PolicyStatement({
      actions: ["execute-api:ManageConnections"],
      resources: [this.formatArn({ service: "execute-api", resource: webSocketApi.apiId, resourceName: `${stage.stageName}/POST/@connections/*` })],
    });
    // Replies to players always use the execute-api address: through the custom domain, the
    // address the handler would otherwise build (domain + stage) is refused by API Gateway.
    const wsManagementEndpoint = `https://${webSocketApi.apiId}.execute-api.${this.region}.amazonaws.com/${stage.stageName}`;
    for (const f of [disconnectFn, messageFn, timerFn]) {
      f.addToRolePolicy(manageConnections);
      f.addEnvironment("WS_MANAGEMENT_ENDPOINT", wsManagementEndpoint);
    }

    const domain = props.domain;
    const zone = domain ? route53.HostedZone.fromHostedZoneAttributes(this, "Zone", { zoneName: domain.zoneName, hostedZoneId: domain.hostedZoneId }) : undefined;

    // Custom domain for the WebSocket API (regional certificate, ap-southeast-2). Players connect
    // to wss://<wsHost>; broadcasts keep using the execute-api address, which still works.
    let publicWsUrl = stage.url;
    if (domain && zone) {
      const wsCert = new acm.Certificate(this, "WsCertificate", { domainName: domain.wsHost, validation: acm.CertificateValidation.fromDns(zone) });
      const wsDomain = new apigwv2.DomainName(this, "WsDomain", { domainName: domain.wsHost, certificate: wsCert });
      new apigwv2.ApiMapping(this, "WsApiMapping", { api: webSocketApi, domainName: wsDomain, stage });
      new route53.ARecord(this, "WsAliasRecord", {
        zone,
        recordName: domain.wsHost,
        target: route53.RecordTarget.fromAlias(new route53Targets.ApiGatewayv2DomainProperties(wsDomain.regionalDomainName, wsDomain.regionalHostedZoneId)),
      });
      publicWsUrl = `wss://${domain.wsHost}`;
    }

    // ---------- Website: S3 + CloudFront ----------
    const siteBucket = new s3.Bucket(this, "ClientBucket", {
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    });
    // Security headers on every page, live and staging. The page only talks to its own game server (wss), loads
    // everything from its own address, and cannot be put in a frame.
    const connectSrc = domain ? `wss://${domain.wsHost}` : `wss://*.execute-api.${this.region}.amazonaws.com`;
    const csp = [
      "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
      `connect-src 'self' ${connectSrc}`, "manifest-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
    ].join("; ");
    const responseHeadersPolicy = new cloudfront.ResponseHeadersPolicy(this, "SiteHeaders", {
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: csp, override: true },
        strictTransportSecurity: { accessControlMaxAge: cdk.Duration.days(730), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: "permissions-policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()", override: true },
          // Staging is not for search engines.
          ...(isProd ? [] : [{ header: "x-robots-tag", value: "noindex, nofollow", override: true }]),
        ],
      },
    });
    // Staging only: a tester login on every request.
    const stagingOnly = isProd ? {} : {
      functionAssociations: [{
        eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
        function: new cloudfront.Function(this, "StagingLogin", {
          runtime: cloudfront.FunctionRuntime.JS_2_0,
          comment: "Asks testers for a username and password",
          code: cloudfront.FunctionCode.fromInline(loginFunction(props.stagingLogins!)),
        }),
      }],
    };
    const distribution = new cloudfront.Distribution(this, "ClientDistribution", {
      ...(domain ? { domainNames: [domain.siteHost], certificate: domain.siteCertificate } : {}),
      defaultRootObject: "index.html",
      defaultBehavior: {
        origin: cloudfrontOrigins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy,
        ...stagingOnly,
      },
      // The game lives at "/" (rooms are ?room=CODE), so any other address that isn't a file is a real "not found".
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 404, responsePagePath: "/404.html" },
        { httpStatus: 404, responseHttpStatus: 404, responsePagePath: "/404.html" },
      ],
    });
    // The same client build goes to staging and live. The page finds its game server from its
    // own address (marketmaster... -> wss://ws.marketmaster...), so there is no per-stack config.
    new s3deploy.BucketDeployment(this, "ClientDeployment", {
      sources: [s3deploy.Source.asset(CLIENT_DIST)],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ["/*"],
    });
    if (domain && zone) {
      const target = route53.RecordTarget.fromAlias(new route53Targets.CloudFrontTarget(distribution));
      new route53.ARecord(this, "SiteAliasRecord", { zone, recordName: domain.siteHost, target });
      new route53.AaaaRecord(this, "SiteAliasRecordV6", { zone, recordName: domain.siteHost, target });
    }

    // ---------- Spend guard (live only): budget emails and the automatic switch-off ----------
    if (isProd) {
      const alertTopic = new sns.Topic(this, "AlertTopic", { displayName: "Market Master alerts" });
      alertTopic.addSubscription(new snsSubs.EmailSubscription(props.alertEmail!));
      const triggerTopic = new sns.Topic(this, "BrakeTriggerTopic");
      triggerTopic.addToResourcePolicy(new iam.PolicyStatement({
        actions: ["SNS:Publish"], resources: [triggerTopic.topicArn], principals: [new iam.ServicePrincipal("budgets.amazonaws.com")],
        conditions: { StringEquals: { "aws:SourceAccount": this.account } },
      }));
      const stateParam = new ssm.StringParameter(this, "BrakeState", { parameterName: "/marketmaster/brake/state", stringValue: JSON.stringify({ paused: false, stage: null, reason: null, since: null, saved: null, level: SWITCH_OFF_USD, levelMonth: "" }) });
      const brakeFn = new lambdaNode.NodejsFunction(this, "BrakeHandler", {
        entry: BRAKE_ENTRY, handler: "handler",
        runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: 256, timeout: cdk.Duration.seconds(30),
        projectRoot: INFRA_ROOT, depsLockFilePath: path.join(INFRA_ROOT, "package-lock.json"),
        // No reserved concurrency: a new AWS account can have a total quota of 10, and reserving any would be refused.
        bundling: { minify: true, sourceMap: true, externalModules: ["@aws-sdk/*"] },
        environment: {
          API_ID: webSocketApi.apiId, STAGE_NAME: stage.stageName, TIMER_FUNCTION: timerFn.functionName, STATE_PARAMETER: stateParam.parameterName,
          BUDGET_NAME: BUDGET_NAME, ACCOUNT_ID: this.account, ALERT_TOPIC_ARN: alertTopic.topicArn,
        },
      });
      triggerTopic.addSubscription(new snsSubs.LambdaSubscription(brakeFn));
      alertTopic.grantPublish(brakeFn);
      stateParam.grantRead(brakeFn);
      brakeFn.addToRolePolicy(new iam.PolicyStatement({ actions: ["ssm:PutParameter"], resources: [stateParam.parameterArn] }));
      brakeFn.addToRolePolicy(new iam.PolicyStatement({
        actions: ["apigateway:GET", "apigateway:PATCH"],
        resources: [`arn:${this.partition}:apigateway:${this.region}::/apis/${webSocketApi.apiId}/stages/${stage.stageName}`],
      }));
      brakeFn.addToRolePolicy(new iam.PolicyStatement({
        actions: ["lambda:GetFunctionConcurrency", "lambda:PutFunctionConcurrency", "lambda:DeleteFunctionConcurrency"],
        resources: [timerFn.functionArn],
      }));
      brakeFn.addToRolePolicy(new iam.PolicyStatement({
        actions: ["budgets:ModifyBudget"],
        resources: [`arn:${this.partition}:budgets::${this.account}:budget/${BUDGET_NAME}`],
      }));
      // Every 15 minutes: moves stage 1 to stage 2 after 2 hours and re-applies the limits while paused.
      new events.Rule(this, "BrakeTick", { schedule: events.Schedule.rate(cdk.Duration.minutes(15)), targets: [new eventsTargets.LambdaFunction(brakeFn, { event: events.RuleTargetInput.fromObject({ action: "tick" }) })] });

      const email = { subscriptionType: "EMAIL", address: props.alertEmail! };
      const note = (type: "ACTUAL" | "FORECASTED", threshold: number, subscribers: { subscriptionType: string; address: string }[]) => ({
        notification: { notificationType: type, comparisonOperator: "GREATER_THAN", threshold, thresholdType: "ABSOLUTE_VALUE" },
        subscribers,
      });
      new budgets.CfnBudget(this, "MonthlyBudget", {
        // Only this account's own spend counts. (In an AWS organisation's management account an unfiltered budget would add up every member account.)
        budget: { budgetName: BUDGET_NAME, budgetType: "COST", timeUnit: "MONTHLY", budgetLimit: { amount: SWITCH_OFF_USD, unit: "USD" }, costFilters: { LinkedAccount: [this.account] } },
        notificationsWithSubscribers: [
          note("FORECASTED", ALERT_LEVELS.forecast, [email]),
          note("ACTUAL", ALERT_LEVELS.actualLow, [email]),
          note("ACTUAL", ALERT_LEVELS.actualHigh, [email]),
          note("ACTUAL", SWITCH_OFF_USD, [email, { subscriptionType: "SNS", address: triggerTopic.topicArn }]),
        ],
      });
      new cdk.CfnOutput(this, "BrakeFunctionName", { value: brakeFn.functionName });
    }

    // ---------- Outputs ----------
    new cdk.CfnOutput(this, "FrontendURL", { value: domain ? `https://${domain.siteHost}` : `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, "CloudFrontURL", { value: `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, "PublicWebSocketURL", { value: publicWsUrl });
    new cdk.CfnOutput(this, "WebSocketEndpoint", { value: `https://${webSocketApi.apiId}.execute-api.${this.region}.amazonaws.com/${stage.stageName}` });
    new cdk.CfnOutput(this, "WebSocketApiId", { value: webSocketApi.apiId });
    new cdk.CfnOutput(this, "WebSocketStageName", { value: stage.stageName });
    new cdk.CfnOutput(this, "TimerFunctionName", { value: timerFn.functionName });
    new cdk.CfnOutput(this, "RoomsTableName", { value: roomsTable.tableName });
  }
}
