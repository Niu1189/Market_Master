#!/usr/bin/env bash
# One-time AWS setup for Market Master, for the NEW standalone AWS account. Run in AWS CloudShell, region ap-southeast-2.
#
#   REPO=owner/name OWNER_ID=123 REPO_ID=456 bash setup-aws.sh
#
# (OWNER_ID and REPO_ID are GitHub's numeric ids: https://api.github.com/repos/owner/name shows "id" and owner "id".)
# It is safe to run again: what already exists is left alone. It does five things:
#   1. checks the CDK bootstrap exists in ap-southeast-2 and us-east-1 (bootstraps them if not)
#   2. creates the GitHub sign-in provider if the account has none
#   3. creates the role MarketMasterGitHubDeploy (only runs on this repo's main branch can use it)
#   4. lets that role run the spend-guard controls (Brake workflow)
#   5. shows the Route 53 hosted zone id for playmarketmaster.com
# Everything runs inside a subshell, so an error stops this script only and never closes your CloudShell window,
# even if the text was pasted into the terminal instead of run as a file.
setup_main() (
set -euo pipefail
# CloudShell can open in any region; everything below runs in Sydney (the checks name their regions too).
export AWS_DEFAULT_REGION=ap-southeast-2 AWS_REGION=ap-southeast-2
: "${REPO:?set REPO=owner/name}" "${OWNER_ID:?set OWNER_ID}" "${REPO_ID:?set REPO_ID}"
OWNER="${REPO%%/*}"; NAME="${REPO##*/}"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
echo "Account: $ACCOUNT   Repo: $REPO"

echo "== 1. CDK bootstrap"
for r in ap-southeast-2 us-east-1; do
  st=$(aws cloudformation describe-stacks --region "$r" --stack-name CDKToolkit --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo NONE)
  echo "$r: $st"
  if [ "$st" = NONE ]; then
    npx --yes aws-cdk@2 bootstrap "aws://$ACCOUNT/$r"
  fi
done

echo "== 2. GitHub sign-in provider"
PROVIDER="arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com"
if aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$PROVIDER" >/dev/null 2>&1; then echo "already there"
else aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1 >/dev/null; echo "created"; fi

echo "== 3. Deploy role"
cat > /tmp/trust.json <<EOF
{ "Version": "2012-10-17", "Statement": [{ "Effect": "Allow", "Principal": { "Federated": "${PROVIDER}" }, "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": { "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    "token.actions.githubusercontent.com:sub": [ "repo:${OWNER}@${OWNER_ID}/${NAME}@${REPO_ID}:ref:refs/heads/main", "repo:${REPO}:ref:refs/heads/main" ] } } }] }
EOF
cat > /tmp/policy.json <<EOF
{ "Version": "2012-10-17", "Statement": [{ "Effect": "Allow", "Action": "sts:AssumeRole", "Resource": "arn:aws:iam::${ACCOUNT}:role/cdk-hnb659fds-*-role-${ACCOUNT}-*" }] }
EOF
cat > /tmp/brake-policy.json <<EOF
{ "Version": "2012-10-17", "Statement": [
  { "Effect": "Allow", "Action": "cloudformation:DescribeStacks", "Resource": "arn:aws:cloudformation:ap-southeast-2:${ACCOUNT}:stack/MarketMasterLive/*" },
  { "Effect": "Allow", "Action": "lambda:InvokeFunction", "Resource": "arn:aws:lambda:ap-southeast-2:${ACCOUNT}:function:MarketMasterLive-BrakeHandler*" } ] }
EOF
if aws iam get-role --role-name MarketMasterGitHubDeploy >/dev/null 2>&1; then
  aws iam update-assume-role-policy --role-name MarketMasterGitHubDeploy --policy-document file:///tmp/trust.json; echo "role existed; trust updated"
else
  aws iam create-role --role-name MarketMasterGitHubDeploy --max-session-duration 3600 --assume-role-policy-document file:///tmp/trust.json --tags Key=app,Value=marketmaster >/dev/null; echo "role created"
fi
aws iam put-role-policy --role-name MarketMasterGitHubDeploy --policy-name AssumeCdkBootstrapRoles --policy-document file:///tmp/policy.json
echo "== 4. Brake controls"
aws iam put-role-policy --role-name MarketMasterGitHubDeploy --policy-name RunSpendGuardControls --policy-document file:///tmp/brake-policy.json

echo "== 5. Domain"
aws route53 list-hosted-zones-by-name --dns-name playmarketmaster.com --max-items 1 --query 'HostedZones[0].[Name,Id]' --output text
echo
echo "AWS_DEPLOY_ROLE_ARN = arn:aws:iam::${ACCOUNT}:role/MarketMasterGitHubDeploy"
echo "Hosted zone id: the part after /hostedzone/ above (it goes in the GitHub variable HOSTED_ZONE_ID)."
)
setup_main
rc=$?
if [ "$rc" -ne 0 ]; then echo; echo "SETUP STOPPED (exit $rc). Copy the lines above this one and send them to Claude."; fi
