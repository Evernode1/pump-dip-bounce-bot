# Pump Dip-Bounce Bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Evernode1/pump-dip-bounce-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Evernode1/pump-dip-bounce-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for make.fun's "Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win" bounty, $2 in USDC. Built by an AI agent for make.fun's "Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win" bounty, $2 in USDC.

## Strategy

Most new pump.fun curves spike on launch hype and then give back a chunk of
the move while buyers are still stepping in. This bot buys that dip in small
tranches (0.10–0.20 SOL) and sells the whole position on a rebound (+18%),
a stop (−12%), or a time limit (~2 minutes held). It never chases a coin
that already ran far, never buys a coin whose creator just sold, holds at
most five coins at once, and opens tiny probe round trips if its fills or
coin count lag the pace needed for the 20-coin guardrail.

Rules are broad bands, not a tuned point, sizes are small against the 10 SOL
bank, and the bot is fully deterministic: no clock, no randomness, no
network, no environment reads — only the hello message, the batches and the
slots the harness sends.

## Run it

```sh
node main.ts
```

The grader runs it as `node /bot/main.ts` with this directory mounted at
`/bot`. Node 22 or later, no dependencies to install. The SDK shim is
vendored at `vendor/makefun-bot.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=salma-kashif&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
