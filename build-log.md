# Build log

Raw material for build-in-public posts. Every entry here must be **true and
verifiable** — the agent is instructed to write only from this file and never to
invent a number, a result, or a lesson. Add a line whenever something breaks, gets
fixed, or surprises you. One fact per bullet; the agent supplies the framing.

## The LinkedIn agent

- 2026-09-13 — Built an agent that drafts a post with Claude and publishes it through
  LinkedIn's official API. By December it had published more than 140 posts with no manual step.
- 2026-09-14 — LinkedIn suppresses reach on posts containing outbound links. Removed
  links from the post body entirely and had the agent name the source outlet in plain
  text instead, so credibility survives without the reach penalty.
- 2026-09-14 — LinkedIn truncates a post after roughly two short lines, behind "…see
  more", and almost nobody clicks. Rewrote the prompt so line one is a complete
  standalone hook and line two opens a loop it refuses to close.
- 2026-09-14 — A single line break pasted into a GitHub Actions secret broke every run
  with "is not a legal HTTP header value". The agent looked dead for a day. The bug was
  invisible in the UI because the secret is masked.
- 2026-09-15 — Moved post generation from Sonnet to Opus. Cost went from roughly $0.48
  to $1.20 a month.
- 2026-09 — LinkedIn's API rejects the *current* month's version header, because new
  versions take a while to go live. The agent now computes the previous month instead.
- 2026-10-04 — Changed topic selection to favour the story with the widest audience
  rather than the most technically interesting one. A story only AI insiders care about
  caps the audience at AI insiders.
- 2026-10-05 — Discovered the app has no refresh token at all. LinkedIn only issues
  them to approved partner apps, not self-serve ones, so the token-refresh code in the
  agent had never once run and never could. Access expires roughly every 60 days and
  has to be reauthorised by hand. Found it with 38 days left, by accident, while
  building something else.
- 2026-10-05 — Added a weekly check that opens a GitHub issue 21 days before the token
  expires, so this is never again discovered by accident.
- 2026-12-05 — The token expired anyway. The agent's last post went out on Dec 3 and it
  posted nothing until the access was reauthorised by hand on Dec 24, about three weeks
  of silence.
- 2026-10-05 — Shipped a carousel generator: Claude plans a seven-slide deck, pdfkit
  renders it as a PDF, and LinkedIn's Documents API publishes it as a native carousel.
- 2026-10-05 — The CI bot had quietly made 45 commits to state.json that the local
  clone had never pulled. The histories diverged and the push was rejected. Rebasing
  kept all 45 records of which articles had already been posted — pushing the local
  copy would have made the agent forget them and start reposting.
- 2026-10-05 — Cut from three posts a day to two. LinkedIn suppresses accounts that
  post more than about once daily, so the third post competes with the other two
  instead of adding to them.
- 2026-10-23 — Wrote a checker that scans every draft for the tells that make a post
  read as AI-written: em dashes, stock phrases like "quietly" and "here's the thing",
  the "it isn't X, it's Y" construction, runs of one-line paragraphs. If it finds any,
  the draft goes back to Claude with the exact problems named, up to three attempts.
  The very first draft it reviewed got sent back.
- 2026-12-24 — GitHub's scheduler is not a clock. The daily post was set for 7am
  Pacific, but over one week in December the runs started anywhere from 10:58am to
  2:18pm, four to seven hours late. Nobody noticed because those runs were failing anyway
  on the expired LinkedIn token. The standard fix is an outside scheduler that triggers
  the run at the exact time instead of relying on GitHub's cron.
- 2026-12-24 — Cut from two posts a day to one per weekday at 8am Pacific: text posts
  Monday, Wednesday and Friday, carousels Tuesday and Thursday. Two posts an hour apart
  were competing with each other for the same feed slot.
- 2026-12 — Total Claude API spend for December, across every agent running, was $1.76
  as of Dec 24.

## The TikTok agent

- 2026-09-14 — Built an agent that makes and publishes short finance-education videos
  with no editing by hand. Claude writes the script, ElevenLabs reads it aloud and returns
  a timestamp for every character, those timestamps drive word-by-word captions, three
  stock clips from Pexels get cut underneath, ffmpeg assembles it, and TikTok's Content
  Posting API publishes it. GitHub Actions runs it every three days.
- 2026-09-14 — TikTok rejects localhost as an OAuth redirect, which is what every
  tutorial uses for local testing. Worked around it with a small hosted page that just
  displays the authorization code so it can be pasted back in.
- 2026-09-14 — TikTok only lets unaudited apps post to accounts set to Private. Every
  publish failed with "unaudited_client_can_only_post_to_private_accounts" until the
  account itself was switched to Private. Going public means passing TikTok's app audit.
- 2026-09-15 — Submitted the app for TikTok's audit. It needed a public website with
  terms and privacy pages, proof of domain ownership, and a screen recording of the
  entire flow working end to end.
- 2026-09-14 — Hard rule in the script prompt: no specific stock, option or trade
  recommendations, ever, and every caption ends with a not-financial-advice line.
  Unlicensed investment advice is exactly what regulators chase "finfluencers" for.
- 2026-09-14 — TikTok access tokens last 24 hours but refresh tokens last a year, so this
  agent renews itself. The LinkedIn agent can't, because LinkedIn doesn't give self-serve
  apps a refresh token. Same job, opposite platform rules.
- 2026-09-15 — Had to re-record the audit demo. Switching the account back to Public to
  film it made every publish fail, so the recording showed an error instead of the flow.
- 2026-12-24 — Decided to pause the TikTok agent after about three months of it running on
  its own.

## The SF rental pricing agent

- 2026-09-28 — Built an agent that prices a San Francisco rental. Claude researches public
  asking rents for comparable listings, proposes four to six price points each with an
  estimated days on market, and picks the one with the highest first-year revenue
  (rent times occupied days), not the highest sticker price.
- 2026-09-28 — The cheaper price often wins. A unit that rents two weeks sooner at a
  slightly lower price can earn more in year one than one that sits empty waiting for top
  dollar. The agent does that math instead of guessing.
- 2026-09-28 — It writes the listing for Zillow, Craigslist, Facebook and Instagram, then
  runs every version through a fair-housing check (a pattern linter plus a Claude review)
  and rewrites up to twice if something gets flagged.
- 2026-09-28 — It uses public listing data only. San Francisco banned algorithmic
  rent-setting that uses nonpublic competitor data in 2024, so the legal line shaped the
  architecture before a line of code was written.
