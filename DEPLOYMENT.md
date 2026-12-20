# Deploying Market Master from GitHub

Every push to `main` is tested, deployed to **staging** and smoke-tested automatically.
Going **live** is a separate workflow that you start by hand after checking staging. Pull
requests only run the tests.

```
push to main ─▶ "Deploy staging"                            you start ─▶ "Deploy to live"
                 core + lambda tests, website build,                     checks staging passed for this
                 infra tests, cdk synth ─▶ MarketMasterStaging              commit ─▶ MarketMasterLive
                 + smoke test                                            (same website build) + smoke test
```

The repo is private, and GitHub's "required reviewers" approval isn't available for private
repos on our plan, so there is no approval step: the gate is that only the repo owner can run
"Deploy to live".

| | Staging | Live |
|---|---|---|
| CloudFormation stacks | `MarketMasterStaging` (+ `MarketMasterStagingSiteCert` in us-east-1) | `MarketMasterLive` (+ `MarketMasterSiteCert` in us-east-1) |
| Region | ap-southeast-2 | ap-southeast-2 |
| Site | https://staging.playmarketmaster.com | https://playmarketmaster.com |
| Game server | wss://ws.staging.playmarketmaster.com | wss://ws.playmarketmaster.com |
| WebSocket stage | `staging` | `prod` |
| Website access | tester login (`STAGING_LOGINS` secret), not indexed | public |
| Game server throttle (all players combined) | 2 requests/s, burst 5 | 10 requests/s, burst 20 |
| Spend guard | none (covered by the account budget) | budget emails + automatic switch-off (below) |
| Tables if the stack is deleted | deleted | kept (`RETAIN`) and deletion-protected |
| Cost tags | `app=marketmaster`, `stage=staging` | `app=marketmaster`, `stage=prod` |

Both stacks get the **same website build**. The page works out its game server from its own
address (`staging.playmarketmaster.com` talks to `wss://ws.staging.playmarketmaster.com`), so there is
nothing to configure per stack. `cdk` refuses to run without `-c stage=staging` or
`-c stage=prod`, so nothing reaches live by accident.

## One-time setup (new AWS account, new GitHub repo)

The domain **playmarketmaster.com** is registered in Route 53 in this account, which also made its hosted zone.

### 1. AWS: role for GitHub, CDK bootstrap (AWS CloudShell, Sydney region)

`scripts/setup-aws.sh` does this in one go and is safe to run again. In CloudShell (ap-southeast-2), with the repo's
GitHub name and the two numeric ids (https://api.github.com/repos/OWNER/NAME shows `id` and `owner.id`):

```bash
REPO=owner/name OWNER_ID=123 REPO_ID=456 bash setup-aws.sh
```

It checks the CDK bootstrap in ap-southeast-2 and us-east-1 (and does it if missing), adds the GitHub sign-in provider,
creates the role `MarketMasterGitHubDeploy` (only workflow runs on this repo's `main` can use it; it can do nothing
except use the CDK bootstrap roles and run the spend-guard controls), and prints the hosted zone id. No AWS keys go
into GitHub. `infra/github-oidc.yaml` is the same role as a CloudFormation template, for reference.

### 2. Settings in the repo

- The hosted zone id printed by the script (the part after `/hostedzone/`) goes in the repository variable `HOSTED_ZONE_ID` (below). The deploy workflows refuse to run without it,
  because without it the page cannot find its game server.
- GitHub → Settings → Secrets and variables → Actions:
  - Variable `AWS_DEPLOY_ROLE_ARN` = `arn:aws:iam::<account>:role/MarketMasterGitHubDeploy`
  - Variable `HOSTED_ZONE_ID` = the hosted zone id for playmarketmaster.com
  - Variable `ALERT_EMAIL` = where spend alerts go. Live refuses to build without it.
  - Secret `STAGING_LOGINS`: one `name:password` per line, passwords 12+ characters. Staging refuses to build without it.

### 3. First deploy

Push to `main`, or Actions → "Deploy staging" → Run workflow. The first staging deploy takes about 15–25 minutes
(certificates and CloudFront). Then Actions → "Deploy to live" (type `live`). **Check the inbox of `ALERT_EMAIL`
after the first live deploy and click Confirm in the "AWS Notification - Subscription Confirmation" email**;
without it the brake's own messages are not delivered (the budget's alert emails come either way).

## Day to day

- Merge a pull request into `main`. "Deploy staging" runs by itself.
- Try the game on staging.
- To go live: Actions → **Deploy to live** → Run workflow → branch `main`, type `live` → Run.
  It refuses if staging hasn't passed for the latest commit on `main`.

## Things to know

- **Stack outputs** (shown in each deploy's log) include `WebSocketApiId`, `WebSocketStageName`,
  `TimerFunctionName` and, for live, `BrakeFunctionName`.
- **No reserved concurrency** is set on any function: the brake sets it on the timer function during a
  pause. (A new AWS account can have a total quota of 10, so a reservation would be refused anyway.)
- **Recursive loops** are allowed on the timer function only (bot after bot is a chain of
  queue messages). Our own limit closes a game after 50 timer steps with no human action.
- The staging login covers the **website** only. The staging game server (`ws.staging…`) is
  API Gateway, so it isn't behind the login; its 2/s throttle limits what an outsider could do.
- The throttle is a total for **all players**. A message over the limit is refused; the
  player taps again.
- Live tables are deletion-protected and kept if the stack is deleted. To really delete them,
  switch deletion protection off in the DynamoDB console first, then delete them by hand.
- Staging is a full second copy; at casual use it costs about the same as live (near zero).
- Local play: `npm run dev` in `packages/lambda` starts a local game server on port 8787
  (real WebSockets, in memory); `npm run dev` in `packages/client` opens the page, which
  connects to it on localhost. To point a local page at staging, set `VITE_WS_URL` in
  `packages/client/.env`.

## Spend guard (live)

Emails go to `ALERT_EMAIL` when this month's AWS bill is forecast to pass **$10**, and when it reaches **$20**, **$40** and **$50**.
At **$50** the budget also tells the brake function, which stops the live game in two stages:

1. **At once:** no new connections; games in progress carry on.
2. **After 2 hours:** the whole game API refuses everything and the timer function is stopped. The page still loads.

Bills update a few times a day, so the brake can act some hours after the level is crossed; the throttles (10 requests/s) cover the gap.
Per-address limits in the game server stop one visitor from using much of that anyway.

To release it: Actions → **Brake** → Run workflow → `restore` (or `scripts/brake.sh restore` with the AWS CLI signed in). The game goes back to its saved limits
and, after a budget stop, the switch-off level for the rest of the month rises by $25 (ceiling $100); on the 1st it goes back to $50. `status` shows where things stand;
`pause` stops the game by hand. A new deploy while paused is covered: the brake re-applies its limits every 15 minutes.
Staging is not covered by the brake (its throttle is 2 requests/s and the account budget still counts it).

## Protections built into the game server

Fixed in code (`packages/lambda/src/lib/limits.ts`), no setting to change: per address (salted hash, kept 2 days, never logged) 30 connections / 10 min, 30 rooms / hour,
20 games with computer players / hour, 20 wrong room codes / hour; per connection 10 wrong codes, 60 messages / minute (best effort per running copy), 4 KB per message.
A room nobody has started closes after 30 minutes; a started one 6 hours after its last move. Refusals are logged as `{"event":"limit_refused","rule":...}` with no address.

## Changing the privacy text

It lives in one place: `packages/client/public/privacy.html` (plain HTML, no build step to learn). Edit it on GitHub or locally, update the "Last updated" date, and push to `main`; staging updates by itself and live is released with "Deploy to live". The game links to it from the footer and from Settings.
