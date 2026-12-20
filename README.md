# Market Master

Online multiplayer version of the Market Master board game, 2 to 6 players with friends or computer players. Hosted on its own at **playmarketmaster.com** (its own GitHub repo and AWS account).

- Rules: change log v1.3 (R1–R12). The engine in `packages/core` is a TypeScript port of the Python reference and passes worked scenarios S01–S22. Players: 2–6; computer levels Easy, Medium, Hard.
- Dice and shuffles come from a seedable generator; a game is saved at the start of every turn and carried on (`resumeTurn`) with the same result as playing straight through. Computer players see only the public game.
- Design source of truth: the Figma file "Updated Market Master (without originals) for playmarketmaster.com", page "SCREENS – final".

## Checks (Node 24; also run on 22)
```
cd packages/core   && npm ci && npm run build && npm test
cd ../lambda       && npm ci && npm test            # server, limits, whole games with a fake AWS
cd ../client       && npm ci && npm run build       # needs packages/core built first
cd ../../infra     && npm ci && npm test            # stacks, headers, spend guard
```
Local play: `npm run dev` in `packages/lambda` (game server on port 8787) and in `packages/client` (the page).

## Structure
```
packages/
  core/    - game engine, computer players, save/resume (no dependencies)
  client/  - React + Vite page (lobby, game, How to play, Privacy, Settings; privacy and 404 pages are plain HTML in public/ — edit `packages/client/public/privacy.html` to change the privacy text; the app links to it)
  lambda/  - WebSocket server on AWS Lambda (plus a local dev server); per-address limits in src/lib/limits.ts
infra/     - AWS CDK: MarketMasterStaging / MarketMasterLive; brake/ is the spend guard
scripts/   - setup-aws.sh (one-time), smoke-test.mjs (after deploy), brake.sh (pause/restore)
.github/   - Deploy staging on push to main; Deploy to live and Brake by hand (see DEPLOYMENT.md)
```
