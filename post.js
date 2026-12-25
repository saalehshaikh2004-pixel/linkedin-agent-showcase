require('dotenv').config();
const fs = require('fs');
const path = require('path');
const Parser = require('rss-parser');
const Anthropic = require('@anthropic-ai/sdk');
const { AGENT_101, AGENT_PERSONA, TRUTH_RULE, GTM_LANE, HUMAN_STYLE, draftClean } = require('./voice');
const { FEEDS, isRelevant } = require('./feeds');

const MODEL = 'claude-opus-5';

const { LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, ANTHROPIC_API_KEY, PERSONA } = process.env;
const STATE_PATH = path.join(__dirname, 'state.json');
const BUILD_LOG_PATH = path.join(__dirname, 'build-log.md');

// Text posts run Mon/Wed/Fri (carousels Tue/Thu), one lane each, so the profile reads
// as "AI GTM + builds agents + explains AI":
//   Monday    -- AI GTM: this week's news, read for how AI gets built, deployed and sold
//   Wednesday -- Agents 101: one concept explained plainly (the teaching lane)
//   Friday    -- Build story: proof, from the build log
// Days are UTC, which matches Pacific for a morning run.
const NEWS_DAYS = [1];
const LESSON_DAYS = [3];

// Rotated so consecutive build posts don't all read like the same post.
const BUILD_FORMATS = [
  'THE BREAK: lead with the thing that broke or the wall that got hit, what it cost, how it got fixed, and what it says about building on someone else\'s platform.',
  'THE WALKTHROUGH: explain how one agent works end to end, in plain steps a non-engineer could repeat to a friend. Name the real tools. End with what surprised you.',
  'THE DECISION: a deliberate choice about what the agent does NOT do, or a line it won\'t cross, and why. These say more about judgment than features do.',
  'THE NUMBERS: build the post around a real number from the log (a cost, a count, a delay, a duration) and what it means. Only numbers that are in the log.',
  'THE COMPARISON: put two real things from the log side by side (two agents, two platforms, before and after) and say what the difference teaches.',
];

const persona = AGENT_PERSONA;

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
  for (const source of FEEDS) {
    const { url } = source;
    try {
      const feed = await parser.parseURL(url);
      for (const item of feed.items || []) {
        const pubDate = item.isoDate ? new Date(item.isoDate).getTime() : 0;
        if (pubDate >= cutoff && item.link && !postedLinks.includes(item.link) && isRelevant(source, item)) {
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
  // More sources now, and the model chooses by lane, so give it a wider pick.
  return items.slice(0, 12);
}

const TEACH_TOOL = {
  name: 'write_post',
  description: 'Pick the AI story that matters most to people building or using AI agents and write a LinkedIn post about it from a builder\'s point of view.',
  input_schema: {
    type: 'object',
    properties: {
      chosen_index: { type: 'integer', description: 'Index (0-based) of the chosen story.' },
      concept: { type: 'string', description: 'The one idea this post is about, in a few words. e.g. "agents that buy on your behalf", "platform rules decide what agents can do".' },
      post_text: {
        type: 'string',
        description: 'The full LinkedIn post. 120-220 words, short paragraphs, plain text, no markdown, no links.',
      },
    },
    required: ['chosen_index', 'concept', 'post_text'],
  },
};

// Ways in, rotated so consecutive posts don't open the same way.
const OPENERS = [
  'Start from what happened, said plainly, in a way that makes the reader curious how it works.',
  'Start from the question a smart, non-technical coworker would ask after seeing this news.',
  'Start from something people commonly believe about this that is slightly wrong, and say so directly.',
  'Start from an everyday comparison that makes the concept click, then connect it to the news.',
];

async function draftPost(candidates, recentConcepts, recentStories = []) {
  const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  const list = candidates.map((c, i) => `${i}. [${c.source}] ${c.title}\n   ${c.snippet}`).join('\n\n');
  const opener = OPENERS[Math.floor(Math.random() * OPENERS.length)];
  // Ending every post on a question is one of the strongest tells, so only some may.
  const ending = Math.random() < 0.25
    ? 'You may end with one specific question if it genuinely fits. Never "thoughts?" or "agree?".'
    : 'Do not end with a question. End on the most useful sentence and stop.';
  const avoid = recentConcepts.length
    ? `\n\nConcepts taught recently. Do not teach these again:\n${recentConcepts.map((c) => `- ${c}`).join('\n')}`
    : '';

  const system = `You ghostwrite LinkedIn posts for a real person who builds AI agents. Each post takes one piece of this week's AI news and says what it means for how AI products get built, deployed and sold, from the seat of someone who builds agents and thinks about go-to-market.
Voice: ${persona}

${GTM_LANE}

Also good: news about agents, AI tools that take actions, and platform or API changes that decide what agents are allowed to do.

How to build the post:
1. Say what happened, plainly. Mention the source once in plain text ("TechCrunch reported...").
2. Say what it means in practice: for the company's go-to-market, for customers, or for people building agents.
3. Where it genuinely connects, tie it to one real experience from the build log below ("my LinkedIn agent ran into exactly this..."). Only if it truly fits; never force it, and never invent an experience.
Use only facts from the story snippet and the build log. The opinion is yours; the facts are not to be invented.

Build log (the only source for any first-person experience). Stories already told recently, so don't use them as the tie-in: ${recentStories.length ? recentStories.slice(-6).map((s) => s.slice(0, 90)).join(' | ') : 'none'}

${fs.readFileSync(BUILD_LOG_PATH, 'utf8')}

Opening: LinkedIn shows roughly the first two lines before "see more". Those lines have to make someone want the rest, and make sense with no context. ${opener}
Ending: ${ending}

${HUMAN_STYLE}

Always respond by calling the write_post tool.`;

  const input = await draftClean(anthropic, {
    model: MODEL,
    system,
    userContent: `Stories from this week:\n\n${list}${avoid}`,
    tool: TEACH_TOOL,
    getText: (i) => i.post_text,
  });
  return { ...input, chosen: candidates[input.chosen_index] };
}

const BUILD_TOOL = {
  name: 'write_build_post',
  description: 'Write a build-in-public LinkedIn post from the build log.',
  input_schema: {
    type: 'object',
    properties: {
      entry_used: { type: 'string', description: 'The single build-log bullet this post is about, quoted verbatim. Used to avoid repeating the same story.' },
      post_text: { type: 'string', description: 'The full LinkedIn post. 120-220 words, short paragraphs, plain text, no markdown, no links.' },
    },
    required: ['entry_used', 'post_text'],
  },
};

const LESSON_TOOL = {
  name: 'write_lesson',
  description: 'Write an "Agents 101" LinkedIn post that explains one concept about building, deploying or selling AI agents.',
  input_schema: {
    type: 'object',
    properties: {
      concept: { type: 'string', description: 'The concept explained, in a few words.' },
      post_text: { type: 'string', description: 'The full LinkedIn post. 120-220 words, short paragraphs, plain text, no markdown, no links.' },
    },
    required: ['concept', 'post_text'],
  },
};

async function draftLessonPost(recentConcepts) {
  const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  const fresh = AGENT_101.filter((t) => !recentConcepts.some((c) => c.toLowerCase().includes(t.slice(0, 20).toLowerCase())));
  const options = (fresh.length ? fresh : AGENT_101).sort(() => Math.random() - 0.5).slice(0, 6);
  return draftClean(anthropic, {
    model: MODEL,
    tool: LESSON_TOOL,
    getText: (i) => i.post_text,
    userContent: `Pick ONE of these concepts:\n${options.map((o) => `- ${o}`).join('\n')}\n\nRecently explained, don't repeat: ${recentConcepts.slice(-10).join('; ') || 'none'}\n\nBuild log (optional real examples):\n\n${fs.readFileSync(BUILD_LOG_PATH, 'utf8')}`,
    system: `You ghostwrite "Agents 101" LinkedIn posts: each one explains a single concept about building, deploying or selling AI agents, so that a smart non-engineer (a recruiter, a salesperson, a founder) actually understands it by the end.
Voice: ${persona}

How to build it:
1. Open with the concept framed as something the reader has wondered or gotten wrong, in plain words.
2. Explain how it actually works, with one everyday comparison.
3. Show it in practice. If the build log has a real example, use it ("my LinkedIn agent..."). If not, use a clearly general example ("say you build an agent that..."). Never present a hypothetical as something that happened.
4. End on the practical takeaway and stop.
The explanation must be accurate. No invented statistics or studies.

${TRUTH_RULE}

Opening: LinkedIn shows roughly the first two lines before "see more". They must make sense with no context and make someone want the rest.

${HUMAN_STYLE}

Always respond by calling the write_lesson tool.`,
  });
}

async function draftBuildPost(usedEntries, formatIdx) {
  const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  const format = BUILD_FORMATS[formatIdx % BUILD_FORMATS.length];
  const log = fs.readFileSync(BUILD_LOG_PATH, 'utf8');
  const recent = usedEntries.length
    ? `\n\nAlready posted about recently. Pick a different story entirely -- not another entry about the same incident or the same agent problem:\n${usedEntries.map((e) => `- ${e}`).join('\n')}`
    : '';

  return draftClean(anthropic, {
    model: MODEL,
    getText: (i) => i.post_text,
    tool: BUILD_TOOL,
    userContent: `Build log:\n\n${log}${recent}`,
    system: `You ghostwrite LinkedIn posts for a real person, about the AI agents they have actually built and run.
Voice: ${persona}

Pick ONE entry from the build log (you may pull supporting detail from other entries about the same agent) and write a post about it. Not a summary of the log -- one specific thing, told properly.

Format for this post: ${format}

Today's date is ${new Date().toISOString().slice(0, 10)}. Each log entry starts with the date it happened. Never write "last week", "yesterday", "recently" or similar unless that is actually true against today's date; if the entry is older, say the month ("Back in October...") or leave timing out. If a later entry changes how an earlier story ended, tell the story with the later outcome included.

${TRUTH_RULE} Writing something false here damages a real person's credibility.

What makes these posts work:
- Specifics beat reflections. "LinkedIn only issues refresh tokens to approved partners, so the refresh code in my agent had never run" is worth reading. "I learned a lot about APIs" is not.
- Lead with the thing that went wrong or the thing that was surprising. A post about a bug that cost a day is more interesting than a post about a feature that worked.
- No false modesty and no bragging. Describe what happened and what it cost.
- Do not pretend to be a senior engineer. The interesting angle is a business student who ships working things, not an expert lecturing.
- End on what it actually means, concretely, and then stop. No "what are your thoughts?".

Opening: LinkedIn shows roughly the first two lines before "see more". They need to make sense to someone who has never heard of this person or project, and make them want the rest.

${HUMAN_STYLE}

Always respond by calling the write_build_post tool.`,
  });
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
  const forceBuild = process.argv.includes('--build');
  const forceNews = process.argv.includes('--news');
  const forceLesson = process.argv.includes('--lesson');
  const day = new Date().getUTCDay();
  const lessonDay = forceLesson || (!forceBuild && !forceNews && LESSON_DAYS.includes(day));
  const buildDay = !lessonDay && (forceBuild || (!forceNews && !NEWS_DAYS.includes(day)));

  let state = loadState();
  if (!dryRun) state = await ensureFreshToken(state);

  let postText;
  let onPublish = () => {};

  if (lessonDay) {
    console.log('Agents 101 day.');
    const { post_text, concept } = await draftLessonPost(state.conceptsTaught || []);
    console.log(`Concept: ${concept}`);
    postText = post_text;
    onPublish = () => {
      state.conceptsTaught = [...(state.conceptsTaught || []), concept].slice(-20);
    };
  } else if (buildDay) {
    console.log('Build-in-public day — writing from build-log.md.');
    const formatIdx = state.buildFormatIdx || 0;
    console.log(`Format: ${BUILD_FORMATS[formatIdx % BUILD_FORMATS.length].split(':')[0]}`);
    const { post_text, entry_used } = await draftBuildPost(state.buildEntriesUsed || [], formatIdx);
    postText = post_text;
    // Keep a short memory of which stories have been told, so the agent works through
    // the log instead of posting its favourite entry every Tuesday.
    onPublish = () => {
      state.buildEntriesUsed = [...(state.buildEntriesUsed || []), entry_used].slice(-20);
      state.buildFormatIdx = formatIdx + 1;
    };
  } else {
    const candidates = await fetchCandidates(state.postedLinks || []);
    if (candidates.length === 0) {
      console.log('No fresh, unposted AI news found in the last 48h. Skipping today.');
      return;
    }
    const { post_text, chosen, concept } = await draftPost(candidates, state.conceptsTaught || [], state.buildEntriesUsed || []);
    console.log(`Teaching: ${concept}`);
    postText = post_text;
    onPublish = () => {
      state.postedLinks = [...(state.postedLinks || []), chosen.link].slice(-200);
      // Two weeks of memory, so the feed doesn't explain the same idea every few days.
      state.conceptsTaught = [...(state.conceptsTaught || []), concept].slice(-14);
    };
  }

  console.log('--- Drafted post ---\n' + postText + '\n--------------------');

  if (dryRun) {
    console.log('(dry run — not published, state not updated)');
    return;
  }

  const postId = await publish(state, postText);
  console.log(`Published: ${postId}`);

  onPublish();
  saveState(state);
}

main().catch((err) => {
  console.error('post.js failed:', err.message);
  if (err.cause) console.error('Cause:', err.cause);
  console.error(err.stack);
  process.exitCode = 1;
});
