# LinkedIn Agent

Posts once a day to your personal LinkedIn feed: pulls recent AI news, has Claude pick
the most interesting story and write a commentary post in your voice, and publishes it
through LinkedIn's official API — no browser automation, no scraping, fully within
LinkedIn's terms.

**What this does NOT do**, on purpose: auto-follow, auto-connect, auto-like, or
auto-comment on other people's posts. That kind of engagement automation is what
actually gets LinkedIn accounts restricted, and it wasn't part of the ask. Growing
followers still depends on the posts themselves landing with people — this handles the
"show up every day with something to say" part, not the audience-building itself.

## ⚠️ Security note

`state.json` holds your live LinkedIn access/refresh tokens once you run setup. It is
**not** in `.gitignore` on purpose — the daily workflow needs it committed so it
persists between runs. This means **the GitHub repo you push this to must be
private**. Never make it public.

## 1. Create a LinkedIn Developer app

LinkedIn requires every API app to be linked to a Company Page, even though this app
will only ever post as *you*, personally.

1. If you don't have one, create a LinkedIn Company Page (Work icon → Create a Company
   Page — a placeholder page, e.g. named after yourself, is fine).
2. Go to [linkedin.com/developers/apps](https://www.linkedin.com/developers/apps) →
   Create app. Link it to that company page, upload a logo (required), verify the app
   when prompted.
3. In the app's **Products** tab, add:
   - **Sign In with LinkedIn using OpenID Connect**
   - **Share on LinkedIn** (this grants the `w_member_social` scope — self-serve, no
     approval wait)
4. In the app's **Auth** tab, add `http://localhost:3000/callback` under "Authorized
   redirect URLs for your app". Copy the **Client ID** and **Client Secret**.

## 2. Local one-time authorization

```bash
cp .env.example .env
```

Fill in `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, and your `ANTHROPIC_API_KEY`.

```bash
npm install
npm run oauth-setup
```

It prints a LinkedIn authorization URL — open it, log in, approve. It writes
`state.json` with your access token, refresh token (if LinkedIn issues one), and your
person URN.

Test a single post right away:

```bash
npm run post
```

Check your LinkedIn profile — you should see a new post.

## 3. Push to a private GitHub repo

```bash
git init
git add .
git commit -m "Initial commit"
```

Create a **private** repo on GitHub and push this to it (`gh repo create` or via the
website). Confirm `state.json` is actually tracked (`git ls-files | grep state.json`)
— it should be, since it's intentionally not gitignored.

## 4. Add secrets and enable the schedule

In the repo's Settings → Secrets and variables → Actions, add:
- `LINKEDIN_CLIENT_ID`
- `LINKEDIN_CLIENT_SECRET`
- `ANTHROPIC_API_KEY`
- `PERSONA` (optional — a sentence describing your voice/angle; see `.env.example`)

The workflow at `.github/workflows/daily-post.yml` runs once a day (14:00 UTC by
default — edit the cron line to change the time) and commits the updated
`state.json` back to the repo after each run. You can also trigger it manually from
the Actions tab ("Run workflow") to test before waiting for the schedule.

## Token expiry

LinkedIn access tokens last 60 days. If a refresh token was issued, `post.js` renews
it automatically. If not (or if the refresh token itself expires), the workflow will
fail with a clear error in the Actions log — rerun `npm run oauth-setup` locally,
then commit and push the new `state.json`.

## Tuning

- `PERSONA` (env var / GitHub secret) controls the voice — edit it to match how you
  actually want to sound.
- News sources are TechCrunch AI, VentureBeat AI, and The Verge AI (`post.js`,
  `FEEDS` array) — add or swap RSS feeds there.
- Posting time: edit the `cron` line in the workflow file.
- Already-posted stories are tracked in `state.json` (`postedLinks`) so the same news
  item won't get posted twice.
