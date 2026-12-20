/**
 * Infra tests: the staging login, and that each stack gets the protection settings it should.
 * Run with `npm test` in infra/ (needs packages/core/dist and packages/client/dist, like `cdk synth`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import * as cdk from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { MarketMasterStack } from '../lib/market-master-stack';
import { loginFunction, parseLogins } from '../lib/staging-login';

const env = { account: '111111111111', region: 'ap-southeast-2' };
const LOGINS = [{ user: 'tester', password: 'correct-horse-battery' }];

function template(envName: 'prod' | 'staging') {
  const app = new cdk.App();
  const stack = new MarketMasterStack(app, envName === 'prod' ? 'MarketMasterLive' : 'MarketMasterStaging', {
    envName, env, stagingLogins: envName === 'staging' ? LOGINS : undefined, alertEmail: envName === 'prod' ? 'alerts@example.com' : undefined,
  });
  return Template.fromStack(stack);
}
const prod = template('prod');
const staging = template('staging');

test('staging logins: one name:password per line or comma, 12+ character passwords', () => {
  assert.deepEqual(parseLogins('amy:aaaaaaaaaaaa\n bob:b:bbbbbbbbbbb ,'), [
    { user: 'amy', password: 'aaaaaaaaaaaa' },
    { user: 'bob', password: 'b:bbbbbbbbbbb' },
  ]);
  assert.deepEqual(parseLogins(undefined), []);
  assert.throws(() => parseLogins('amy:short'), /12 characters/);
  assert.throws(() => parseLogins('nopassword'), /name:password/);
});

test('staging login function lets in only the listed logins', () => {
  const code = loginFunction([{ user: 'amy', password: 'aaaaaaaaaaaa' }]);
  const run = (authorization?: string) =>
    runInNewContext(`${code}; handler(event)`, {
      event: { request: { uri: '/', headers: authorization ? { authorization: { value: authorization } } : {} } },
    });
  const basic = (s: string) => 'Basic ' + Buffer.from(s).toString('base64');
  assert.equal(run(basic('amy:aaaaaaaaaaaa')).uri, '/');
  assert.equal(run(basic('amy:wrong-password')).statusCode, 401);
  assert.equal(run().statusCode, 401);
  assert.match(run().headers['www-authenticate'].value, /Basic realm=/);
});

test('staging refuses to build with no logins', () => {
  assert.throws(
    () => new MarketMasterStack(new cdk.App(), 'S', { envName: 'staging', env, stagingLogins: [] }),
    /needs at least one login/,
  );
});

test('WebSocket stage is throttled: live 10/s burst 20, staging 2/s burst 5', () => {
  prod.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
    StageName: 'prod',
    DefaultRouteSettings: Match.objectLike({ ThrottlingRateLimit: 10, ThrottlingBurstLimit: 20 }),
  });
  staging.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
    StageName: 'staging',
    DefaultRouteSettings: Match.objectLike({ ThrottlingRateLimit: 2, ThrottlingBurstLimit: 5 }),
  });
});

test('live tables are kept on stack delete and deletion-protected; staging tables are not', () => {
  const tables = (t: Template) => Object.values(t.findResources('AWS::DynamoDB::Table'));
  assert.equal(tables(prod).length, 2);
  for (const tbl of tables(prod)) {
    assert.equal(tbl.DeletionPolicy, 'Retain');
    assert.equal(tbl.UpdateReplacePolicy, 'Retain');
    assert.equal(tbl.Properties.DeletionProtectionEnabled, true);
  }
  for (const tbl of tables(staging)) {
    assert.equal(tbl.DeletionPolicy, 'Delete');
    assert.notEqual(tbl.Properties.DeletionProtectionEnabled, true);
  }
});

test('staging website asks for a login and is not indexed; live is open', () => {
  staging.resourceCountIs('AWS::CloudFront::Function', 1);
  staging.hasResourceProperties('AWS::CloudFront::Distribution', {
    DistributionConfig: Match.objectLike({
      DefaultCacheBehavior: Match.objectLike({
        FunctionAssociations: [Match.objectLike({ EventType: 'viewer-request' })],
        ResponseHeadersPolicyId: Match.anyValue(),
      }),
    }),
  });
  staging.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
    ResponseHeadersPolicyConfig: Match.objectLike({
      CustomHeadersConfig: { Items: Match.arrayWith([{ Header: 'x-robots-tag', Value: 'noindex, nofollow', Override: true }]) },
    }),
  });
  const prodHeaders = JSON.stringify(Object.values(prod.findResources('AWS::CloudFront::ResponseHeadersPolicy')));
  assert.ok(!prodHeaders.includes('x-robots-tag'), 'live pages may be indexed');
  prod.resourceCountIs('AWS::CloudFront::Function', 0);
});

test('both stages send the security headers and a CSP that only allows the game server', () => {
  for (const t of [prod, staging]) {
    t.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({ ContentSecurityPolicy: Match.stringLikeRegexp("default-src 'self'.*connect-src 'self' wss://\\*\\.execute-api.*frame-ancestors 'none'") }),
          StrictTransportSecurity: Match.objectLike({ IncludeSubdomains: true, Override: true }),
          ContentTypeOptions: { Override: true },
          FrameOptions: { FrameOption: 'DENY', Override: true },
          ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
        }),
        CustomHeadersConfig: { Items: Match.arrayWith([Match.objectLike({ Header: 'permissions-policy' })]) },
      }),
    });
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CustomErrorResponses: Match.arrayWith([Match.objectLike({ ErrorCode: 404, ResponseCode: 404, ResponsePagePath: '/404.html' })]),
      }),
    });
  }
});

test('live has the spend guard: budget emails at $10/$20/$40/$50, switch-off at $50; staging has none', () => {
  prod.hasResourceProperties('AWS::Budgets::Budget', {
    Budget: Match.objectLike({ BudgetName: 'marketmaster-monthly', TimeUnit: 'MONTHLY', BudgetLimit: { Amount: 50, Unit: 'USD' }, CostFilters: { LinkedAccount: ['111111111111'] } }),
    NotificationsWithSubscribers: Match.arrayWith([
      Match.objectLike({ Notification: Match.objectLike({ NotificationType: 'FORECASTED', Threshold: 10 }) }),
      Match.objectLike({ Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 20 }) }),
      Match.objectLike({ Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 40 }) }),
      Match.objectLike({ Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 50 }), Subscribers: Match.arrayWith([Match.objectLike({ SubscriptionType: 'SNS' })]) }),
    ]),
  });
  prod.hasResourceProperties('AWS::SNS::TopicPolicy', { PolicyDocument: Match.objectLike({ Statement: Match.arrayWith([Match.objectLike({ Principal: { Service: 'budgets.amazonaws.com' } })]) }) });
  prod.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(15 minutes)' });
  const brake = (Object.values(prod.findResources('AWS::Lambda::Function')) as any[]).filter((f) => f.Properties.Environment?.Variables?.BUDGET_NAME);
  assert.equal(brake.length, 1);
  assert.equal(brake[0].Properties.ReservedConcurrentExecutions, undefined);
  staging.resourceCountIs('AWS::Budgets::Budget', 0);
  staging.resourceCountIs('AWS::Events::Rule', 0);
});

test('live refuses to build without an alert email', () => {
  assert.throws(() => new MarketMasterStack(new cdk.App(), 'L', { envName: 'prod', env }), /alert email/);
});

test('turn timers: SQS queue, batch size 1, dead-letter queue (2 tries, kept 1 day)', () => {
  for (const t of [prod, staging]) {
    t.hasResourceProperties('AWS::SQS::Queue', { MessageRetentionPeriod: 86400 });
    t.hasResourceProperties('AWS::SQS::Queue', { RedrivePolicy: Match.objectLike({ maxReceiveCount: 2 }) });
    t.hasResourceProperties('AWS::Lambda::EventSourceMapping', { BatchSize: 1 });
    t.resourceCountIs('AWS::Scheduler::ScheduleGroup', 0);
  }
});

test('only the timer function may run timer chains (recursive loops allowed there alone)', () => {
  for (const t of [prod, staging]) {
    const fns = Object.values(t.findResources('AWS::Lambda::Function')).filter((f: any) => f.Properties.Runtime === 'nodejs24.x' && f.Properties.Environment?.Variables?.ROOMS_TABLE);
    assert.equal(fns.length, 4);
    const allowed = fns.filter((f: any) => f.Properties.RecursiveLoop === 'Allow');
    assert.equal(allowed.length, 1);
  }
});

test('no reserved concurrency (the brake sets it on the timer function during a pause), no fixed function names, no public function URLs', () => {
  for (const t of [prod, staging]) {
    for (const f of Object.values(t.findResources('AWS::Lambda::Function')) as any[]) {
      assert.equal(f.Properties.ReservedConcurrentExecutions, undefined);
      if (f.Properties.Environment?.Variables?.ROOMS_TABLE) assert.equal(f.Properties.FunctionName, undefined);
    }
    t.resourceCountIs('AWS::Lambda::Url', 0);
  }
});

test('replies to players go through the execute-api address, not the custom domain', () => {
  for (const t of [prod, staging]) {
    const fns = Object.values(t.findResources('AWS::Lambda::Function')).filter((f: any) => f.Properties.Environment?.Variables?.ROOMS_TABLE) as any[];
    const withEndpoint = fns.filter((f) => JSON.stringify(f.Properties.Environment.Variables.WS_MANAGEMENT_ENDPOINT ?? '').includes('execute-api'));
    assert.equal(withEndpoint.length, 3); // message, disconnect, timer (connect never replies)
  }
});

test('each stack deploys the page and outputs what the brake list needs', () => {
  for (const t of [prod, staging]) {
    const outputs = Object.keys(t.findOutputs('*'));
    for (const o of ['WebSocketApiId', 'WebSocketStageName', 'TimerFunctionName', 'FrontendURL', 'PublicWebSocketURL']) assert.ok(outputs.includes(o), o);
    t.resourceCountIs('Custom::CDKBucketDeployment', 1);
  }
});

test('both stacks take the same four handlers and the timer queue address where needed', () => {
  for (const t of [prod, staging]) {
    const fns = Object.values(t.findResources('AWS::Lambda::Function')).filter((f: any) => f.Properties.Environment?.Variables?.ROOMS_TABLE) as any[];
    const withQueue = fns.filter((f) => f.Properties.Environment.Variables.TIMER_QUEUE_URL !== undefined);
    assert.equal(withQueue.length, 2); // message and timer queue the next timer
    for (const f of fns) assert.equal(f.Properties.Architectures[0], 'arm64');
  }
});
