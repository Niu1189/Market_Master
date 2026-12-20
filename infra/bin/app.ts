#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { MarketMasterStack, SiteCertStack } from "../lib/market-master-stack";
import { parseLogins } from "../lib/staging-login";

const app = new cdk.App();

// Pick the copy with `-c stage=staging` or `-c stage=prod` (no default, so nothing is
// deployed to live by accident). Only one copy is synthesized per run.
//   prod    -> stack MarketMasterLive    (playmarketmaster.com)
//   staging -> stack MarketMasterStaging (staging.playmarketmaster.com, tester login)
const stageCtx = app.node.tryGetContext("stage");
if (stageCtx !== "prod" && stageCtx !== "staging") {
  throw new Error(`Say which copy: -c stage=staging or -c stage=prod (got "${stageCtx}")`);
}
const envName: "prod" | "staging" = stageCtx;
const isProd = envName === "prod";
const account = process.env.CDK_DEFAULT_ACCOUNT;
// Spend alerts go here (GitHub variable ALERT_EMAIL, or -c alertEmail=...). Live refuses to build without it.
const alertEmail = process.env.ALERT_EMAIL || app.node.tryGetContext("alertEmail") || undefined;

// Custom domain settings live in cdk.json ("domain"). An empty hostedZoneId turns the
// custom domain off and the stacks use the default AWS addresses.
interface DomainCtx { zoneName: string; hostedZoneId: string; prodSiteHost: string; stagingSiteHost: string }
const domainFromJson = app.node.tryGetContext("domain") as DomainCtx | undefined;
// The hosted zone id can come from the HOSTED_ZONE_ID environment variable (GitHub variable of the same name), so it needs no code change.
const domainCtx = domainFromJson ? { ...domainFromJson, hostedZoneId: process.env.HOSTED_ZONE_ID || domainFromJson.hostedZoneId } : undefined;
const useDomain = !!domainCtx?.hostedZoneId;

let domain: ConstructorParameters<typeof MarketMasterStack>[2]["domain"];
if (useDomain && domainCtx) {
  const siteHost = isProd ? domainCtx.prodSiteHost : domainCtx.stagingSiteHost;
  const certStack = new SiteCertStack(app, isProd ? "MarketMasterSiteCert" : "MarketMasterStagingSiteCert", {
    env: { account, region: "us-east-1" }, // CloudFront only accepts us-east-1 certificates
    crossRegionReferences: true,
    zoneName: domainCtx.zoneName,
    hostedZoneId: domainCtx.hostedZoneId,
    siteHost,
    description: `Market Master (${isProd ? "live" : "staging"}) - CloudFront certificate for ${siteHost}`,
  });
  domain = {
    zoneName: domainCtx.zoneName,
    hostedZoneId: domainCtx.hostedZoneId,
    siteHost,
    wsHost: `ws.${siteHost}`,
    siteCertificate: certStack.certificate,
  };
}

new MarketMasterStack(app, isProd ? "MarketMasterLive" : "MarketMasterStaging", {
  envName,
  // Staging's website asks for a tester login: STAGING_LOGINS is the GitHub secret of the
  // same name ("name:password" per line, 12+ character passwords). Only read for staging.
  alertEmail: isProd ? alertEmail : undefined,
  stagingLogins: isProd ? undefined : parseLogins(process.env.STAGING_LOGINS),
  domain,
  crossRegionReferences: useDomain,
  env: { account, region: "ap-southeast-2" }, // pinned to Sydney (the AWS account only allows certain regions)
  description: `Market Master (${isProd ? "live" : "staging"}) - WebSocket API, Lambda, DynamoDB, SQS turn timers, S3+CloudFront site.`,
});

// Cost tags on every resource, including the certificate stack.
cdk.Tags.of(app).add("app", "marketmaster");
cdk.Tags.of(app).add("stage", envName);
