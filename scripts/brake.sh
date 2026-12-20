#!/usr/bin/env bash
# Market Master spend guard controls (needs the AWS CLI signed in to the Market Master account, ap-southeast-2).
#   scripts/brake.sh status     shows whether the game is paused
#   scripts/brake.sh pause      stops the live game now (stage 2: the game API refuses everything)
#   scripts/brake.sh restore    puts it back; after a budget stop, raises this month's switch-off level by $25 (max $100)
set -euo pipefail
action="${1:-status}"
case "$action" in status|pause|restore) ;; *) echo "usage: $0 status|pause|restore" >&2; exit 2;; esac
fn=$(aws cloudformation describe-stacks --region ap-southeast-2 --stack-name MarketMasterLive --query "Stacks[0].Outputs[?OutputKey=='BrakeFunctionName'].OutputValue" --output text)
[ -n "$fn" ] && [ "$fn" != "None" ] || { echo "MarketMasterLive has no brake function yet (not deployed?)" >&2; exit 1; }
payload="{\"action\":\"$action\",\"by\":\"${GITHUB_ACTOR:-$(whoami)}\"$( [ "$action" = pause ] && echo ',"immediate":true' )}"
aws lambda invoke --region ap-southeast-2 --function-name "$fn" --cli-binary-format raw-in-base64-out --payload "$payload" /tmp/brake-out.json >/dev/null
cat /tmp/brake-out.json; echo
