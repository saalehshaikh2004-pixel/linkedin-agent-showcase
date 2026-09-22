require('dotenv').config();
const fs = require('fs');
const path = require('path');
const Parser = require('rss-parser');
const Anthropic = require('@anthropic-ai/sdk');

const { LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, ANTHROPIC_API_KEY, PERSONA } = process.env;
const STATE_PATH = path.join(__dirname, 'state.json');

const FEEDS = [
  'https://techcrunch.com/category/artificial-intelligence/feed/',
  'https://arstechnica.com/ai/feed/',
  'https://www.wired.com/feed/tag/ai/latest/rss',
  'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml',
];

const persona = PERSONA ||
  'A student early in their career, genuinely curious about AI and building real hands-on projects with it (including this very posting agent). Writes from a business/go-to-market lens, not a deep-technical one: what a given piece of AI news actually means for companies, buyers, and how AI products get adopted. Doesn\'t pretend to be a senior engineer or researcher. Straightforward, no corporate buzzwords, no hype for hype\'s sake.';

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    throw new Error('state.json not found. Run `npm run oauth-setup` first (see README).');
  }
  return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

async function ensureFreshToken(state) {
  const bufferMs = 24 * 60 * 60 * 1000; // refresh a day before expiry
  if (Date.now() < state.accessTokenExpiresAt - bufferMs) return state;

  if (!state.refreshToken) {
    throw new Error('Access token is expired/expiring and there is no refresh token. Rerun `npm run oauth-setup` locally, then commit the updated state.json.');
  }
  console.log('Refreshing LinkedIn access token...');
  const resp = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: state.refreshToken,
      client_id: LINKEDIN_CLIENT_ID,
      client_secret: LINKEDIN_CLIENT_SECRET,
    }),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(`Token refresh failed: ${JSON.stringify(data)}. Rerun \`npm run oauth-setup\` locally.`);
  }
  const now = Date.now();
  state.accessToken = data.access_token;
  state.accessTokenExpiresAt = now + data.expires_in * 1000;
  if (data.refresh_token) {
    state.refreshToken = data.refresh_token;
    state.refreshTokenExpiresAt = data.refresh_token_expires_in ? now + data.refresh_token_expires_in * 1000 : state.refreshTokenExpiresAt;
  }
  saveState(state);
  return state;
}

async function fetchCandidates(postedLinks) {
  const parser = new Parser({
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LinkedInAgent/1.0; personal RSS reader)' },
  });
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  const items = [];
  for (const url of FEEDS) {
    try {
      const feed = await parser.parseURL(url);
      for (const item of feed.items || []) {
        const pubDate = item.isoDate ? new Date(item.isoDate).getTime() : 0;
        if (pubDate >= cutoff && item.link && !postedLinks.includes(item.link)) {
          items.push({
            title: item.title,
            link: item.link,
            snippet: (item.contentSnippet || '').slice(0, 300),
            source: feed.title,
            pubDate,
          });
        }
      }
    } catch (err) {
      console.warn(`Failed to fetch feed ${url}: ${err.message}`);
    }
  }
  items.sort((a, b) => b.pubDate - a.pubDate);
  return items.slice(0, 8);
}

const PICK_TOOL = {
  name: 'write_post',
  description: 'Pick the best AI news item to comment on and write the LinkedIn post.',
  input_schema: {
    type: 'object',
    properties: {
      chosen_index: { type: 'integer', description: 'Index (0-based) of the chosen item from the candidate list.' },
      post_text: {
        type: 'string',
        description: 'The full LinkedIn post text: a hook, your take/insight on the news, and a closing line or question to invite discussion. Plain text only, no markdown, no raw URLs/links, no hashtag spam (0-3 relevant hashtags max).',
      },
    },
    required: ['chosen_index', 'post_text'],
  },
};

const HOOK_STYLES = [
  'Contrarian/hot-take: open with a bold, slightly provocative opinion that challenges the obvious take on this news.',
  'Reframe/explainer: open by naming what most people are missing or getting wrong about this news, in plain business terms.',
  'Question-led: open with a sharp, specific question the rest of the post answers.',
  'Prediction: open with a forward-looking, somewhat bold claim about where this leads.',
];

async function draftPost(candidates) {
  const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  const list = candidates.map((c, i) => `${i}. [${c.source}] ${c.title}\n   ${c.snippet}\n   ${c.link}`).join('\n\n');
  const hookStyle = HOOK_STYLES[Math.floor(Math.random() * HOOK_STYLES.length)];

  const response = await anthropic.messages.create({
    model: 'claude-opus-5',
    max_tokens: 600,
    system: `You write LinkedIn posts for a real person's personal profile, commenting on AI news.
Voice: ${persona}
Angle: focus on what the news means for businesses, buyers, and how AI actually gets adopted/sold/used — not deep technical analysis. Think like someone trying to break into an AI company's go-to-market/business side, not a researcher.
Hook (critical — this determines whether anyone stops scrolling): the first line must earn attention on its own, with no context needed. Never open with "X just announced Y" or any flat restatement of the headline. For this post, use this specific opening style: ${hookStyle}
Rules: Pick whichever candidate story is most genuinely interesting or discussable for that audience — not necessarily the first one. Write 3-6 short sentences/lines, like a real post, not an essay. No markdown formatting, no bullet lists, no emoji spam (a couple is fine if it fits the voice). Do NOT include the article URL or a raw link anywhere in the post — LinkedIn's algorithm suppresses reach on posts with outbound links. Instead, name the source outlet in plain text (e.g. "TechCrunch reported that...") for credibility without a clickable link. Never fabricate details beyond what's in the snippet — stick to what's given, add your own analysis/opinion rather than invented facts.
Always respond by calling the write_post tool.`,
    messages: [{ role: 'user', content: `Candidate stories:\n\n${list}` }],
    tools: [PICK_TOOL],
    tool_choice: { type: 'tool', name: 'write_post' },
  });

  const toolUse = response.content.find((b) => b.type === 'tool_use');
  return { ...toolUse.input, chosen: candidates[toolUse.input.chosen_index] };
}

async function publish(state, text) {
  // LinkedIn releases a new API version each month but it can take a little while to
  // go live, so the *current* calendar month sometimes isn't active yet. Using last
  // month is a safe default (versions stay valid for a year); bump if this ever drifts.
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  const version = d.toISOString().slice(0, 7).replace('-', ''); // YYYYMM
  const resp = await fetch('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${state.accessToken}`,
      'Content-Type': 'application/json',
      'LinkedIn-Version': version,
      'X-Restli-Protocol-Version': '2.0.0',
    },
    body: JSON.stringify({
      author: state.personUrn,
      commentary: text,
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    }),
  });
  if (resp.status !== 201) {
    const body = await resp.text();
    throw new Error(`LinkedIn post failed (${resp.status}): ${body}`);
  }
  return resp.headers.get('x-restli-id');
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  let state = loadState();
  if (!dryRun) state = await ensureFreshToken(state);

  const candidates = await fetchCandidates(state.postedLinks || []);
  if (candidates.length === 0) {
    console.log('No fresh, unposted AI news found in the last 48h. Skipping today.');
    return;
  }

  const { post_text, chosen } = await draftPost(candidates);
  console.log('--- Drafted post ---\n' + post_text + '\n--------------------');

  if (dryRun) {
    console.log('(dry run — not published, state not updated)');
    return;
  }

  const postId = await publish(state, post_text);
  console.log(`Published: ${postId}`);

  state.postedLinks = [...(state.postedLinks || []), chosen.link].slice(-200);
  saveState(state);
}

main().catch((err) => {
  console.error('post.js failed:', err.message);
  if (err.cause) console.error('Cause:', err.cause);
  console.error(err.stack);
  process.exitCode = 1;
});
