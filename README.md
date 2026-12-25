# LinkedIn Agent

An AI agent that writes and publishes to LinkedIn on its own, every weekday, through LinkedIn's official API. Built with Claude and running in production since September 2026, with 160+ posts and carousels published so far.

No scraping, no browser automation, and no engagement automation (auto-liking, auto-commenting, auto-following). It publishes content and that's all.

## What it posts

| Day | Format | Source |
|---|---|---|
| Mon | AI news, read for how AI gets built, deployed and sold | RSS feeds (TechCrunch, Wired, The Verge, Bloomberg, CNBC...) |
| Tue | "How I built it" carousel | `build-log.md` |
| Wed | "Agents 101": one concept explained plainly | Topic list in `voice.js` |
| Thu | "Agents 101" carousel | Topic list in `voice.js` |
| Fri | Build story | `build-log.md` |

## How it works

```
GitHub Actions (cron, weekdays)
   └─ post.js / post-carousel.js
        ├─ pick material: news feeds, the build log, or the Agents 101 list
        ├─ Claude drafts using forced tool use, so the output is structured
        ├─ voice.js checks the draft for robotic-writing patterns
        │     └─ if it finds any, Claude rewrites with each problem named (up to 3 tries)
        ├─ carousels: pdfkit renders 8 slides at 1080×1350
        ├─ LinkedIn Posts API, plus the Documents API for carousels
        └─ state.json records what was posted, committed back to the repo
```

## Things worth looking at

- **`voice.js`: the style checker.** Detects em dashes, stock phrases, the "it isn't X, it's Y" construction, runs of one-line paragraphs and more. Failing drafts go back to the model with specific feedback instead of a vague "sound more human".
- **`build-log.md`: the truth source.** Build-in-public posts may only use facts from this file. The prompt forbids inventing metrics, results or lessons.
- **`post-carousel.js`: the carousel renderer.** Claude plans the slides, and pdfkit renders a themed PDF with progress dots, highlighted phrases, a cheat-sheet slide and an A/B "your turn" slide.
- **`check-token.js`: the expiry watchdog.** LinkedIn doesn't issue refresh tokens to self-serve apps, so access expires about every 60 days. A weekly workflow opens a GitHub issue 21 days before it does.
- **The LinkedIn version header.** The API rejects the current month's version until it goes live, so the agent computes the previous month instead.

## Running your own

1. Create a LinkedIn developer app with **Sign In with LinkedIn (OpenID Connect)** and **Share on LinkedIn**, and add `http://localhost:3000/callback` as a redirect URL.
2. `cp .env.example .env` and fill in your keys.
3. `npm install`, then `node oauth-setup.js` to authorize. This writes `state.json`.
4. Try it without publishing: `node post.js --dry-run` or `node post-carousel.js --dry-run`.
5. To run on a schedule, push to a **private** repo (`state.json` holds your access token), add your keys as Actions secrets, and the workflows in `.github/workflows` take it from there.

Edit `build-log.md` with your own real build history, and `AGENT_PERSONA` in `voice.js` with your own angle.
