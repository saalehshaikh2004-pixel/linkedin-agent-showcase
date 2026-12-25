// Shared voice rules for every generated post, plus a mechanical check for the tells
// that make LinkedIn writing read as machine-made. The prompt asks nicely; the check
// is what actually enforces it, because models drift back to these patterns.

const HUMAN_STYLE = `HOW THIS MUST READ: like a specific person wrote it in one sitting, not like a LinkedIn template. Readers on this platform have seen thousands of AI-written posts and scroll past the moment they recognise the pattern.

Shape:
- Write in short paragraphs of one to three sentences. A single-sentence paragraph is fine now and then for emphasis, but never put every sentence on its own line.
- Mix sentence lengths. Some short, some long enough to carry a real thought with a "because" or a "which means" in it.
- Use contractions and plain words. Write the way a smart 21-year-old talks to a colleague, not the way a keynote sounds.
- American English throughout: the author is in California. Dollars not pounds, "monetize" not "monetise", "color" not "colour".
- First person is fine ("I didn't get this until...", "the way I think about it"), but never invent an experience, a conversation, a job or a result the author didn't have.

Banned, because they are the fingerprints of AI writing:
- The "It isn't X. It's Y." / "This is not about X, it's about Y" construction, in any form.
- Em dashes and en dashes. Use a comma, a full stop, or parentheses.
- "quietly", "here's the thing", "here's the part", "here's what", "the real story", "the obvious take", "nobody is talking about", "most people miss", "let that sink in", "make no mistake", "game-changer", "unlock", "landscape", "delve", "in today's world", "the kicker", "plot twist".
- Runs of three parallel fragments ("No email. No upsell. No data.").
- A colon that sets up a dramatic reveal ("The answer: ...").
- Ending on a lesson phrased as a slogan.
- More than two hashtags. Zero is often better.

What to do instead: say the thing directly, give one concrete example, and stop when the point is made.`;

// The account's lane: the business of AI. Shared by every prompt so the text posts and
// carousels stay on the same beat.
const GTM_LANE = `THE LANE: how AI companies sell, price, grow and compete. Every piece teaches one concept from the business of AI, using this week's news as the way in.

Who is reading: people who work at AI companies or want to (sales, marketing, partnerships, product, ops, recruiting), founders building on AI, and business people trying to understand where the money in AI actually goes. They should finish knowing one thing about how this industry works that they can repeat in a meeting or an interview.

Choosing the story:
- Strongly prefer the biggest names (OpenAI, Anthropic, Google, Microsoft, Nvidia, Meta, Amazon, Apple, Salesforce), then well-known AI startups. Recognisable companies get read and shared; obscure ones get scrolled past.
- Prefer a business move (pricing, a partnership, a distribution deal, a customer win or loss, a new sales motion, a bundle, a free tier, layoffs or hiring in sales) over a model release, benchmark or research result. If only product news is available, teach the business decision behind the product.

Concepts that fit the lane, as examples of the move rather than a list to work through: usage-based versus per-seat pricing; why inference cost squeezes gross margin; why AI labs give away free tiers; bundling as distribution (Copilot inside Office); land-and-expand in enterprise sales; forward-deployed engineers as a sales motion; cloud marketplaces as a channel; switching costs and why models are becoming interchangeable; why "wrapper" startups struggle; open-source models as a go-to-market strategy; who captures the margin when an AI agent buys on someone's behalf.`;

const BANNED_PHRASES = [
  'quietly', "here's the thing", 'here is the thing', "here's the part", "here's what",
  'the real story', 'the obvious take', 'nobody is talking about', "nobody's talking about",
  'most people miss', 'let that sink in', 'make no mistake', 'game-changer', 'game changer',
  'unlock', 'landscape', 'delve', "in today's world", 'the kicker', 'plot twist',
];

// Returns human-readable descriptions of each tell found, or [] if the text is clean.
function findTells(text) {
  const problems = [];
  const lower = text.toLowerCase().replace(/’/g, "'");

  if (/[—–]/.test(text)) problems.push('contains an em or en dash');

  for (const phrase of BANNED_PHRASES) {
    if (lower.includes(phrase)) problems.push(`uses the banned phrase "${phrase}"`);
  }

  // "isn't X. It's Y." and "not X, it's Y" in their common shapes.
  if (/\b(?:is|was|are|were)n't\b[^.!?\n]{0,80}[.,;]\s*(?:it|this|that|they)(?:'(?:s|re)| (?:is|was|are|were))\b/i.test(lower)
    || /\bnot (?:just |only |really |about )?[^.!?\n]{1,60}[,;]\s*(?:it|this|that)'s\b/i.test(lower)
    || /\b(?:is|was|are|were) not\b[^.!?\n]{0,60}[.,;]\s*(?:it|this|that|they)(?:'(?:s|re)| (?:is|was|are|were))\b/i.test(lower)) {
    problems.push('uses the "it isn\'t X, it\'s Y" construction');
  }

  // "Not buggy code. Code that..." -- a dismissive "Not X." fragment, same move as isn't/it's.
  if (/(?:^|[.!?]\s+)not [^.!?\n]{1,40}\.\s/i.test(lower)) {
    problems.push('uses a "Not X." sentence fragment to set up a reveal');
  }

  if (/(?:^|[.!?]\s+)no [^.!?\n]{1,40}\.\s+no [^.!?\n]{1,40}\.\s+no /i.test(lower)) {
    problems.push('has a run of three "No X." fragments');
  }

  const hashtags = (text.match(/(^|\s)#\w+/g) || []).length;
  if (hashtags > 2) problems.push(`has ${hashtags} hashtags (max 2)`);

  // The one-sentence-per-line "broetry" format.
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !p.startsWith('#'));
  if (paragraphs.length >= 6) {
    const single = paragraphs.filter((p) => (p.match(/[.!?](\s|$)/g) || []).length <= 1).length;
    if (single / paragraphs.length > 0.7) {
      problems.push('puts nearly every sentence on its own line; group related sentences into short paragraphs');
    }
  }

  return problems;
}

// pdfkit's built-in Helvetica only covers the WinAnsi character set. Anything outside
// it renders as garbage, so map the common offenders and drop the rest.
function toWinAnsi(text) {
  return String(text)
    .replace(/[—–]/g, ', ')
    .replace(/→/g, 'to')
    .replace(/≈/g, '~')
    .replace(/[^\x20-\x7E -ÿ‘’“”•…€\n]/g, '');
}

// Draft with a forced tool call, check the text for tells, and send it back for a
// rewrite (up to twice) naming exactly what to fix. If it still isn't clean after
// that, publish the draft with the fewest tells rather than skip the day.
async function draftClean(anthropic, { model, system, userContent, tool, getText, maxTokens = 1500 }) {
  const messages = [{ role: 'user', content: userContent }];
  let best = null;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await anthropic.messages.create({
      model,
      max_tokens: maxTokens,
      system,
      messages,
      tools: [tool],
      tool_choice: { type: 'tool', name: tool.name },
    });
    const toolUse = response.content.find((b) => b.type === 'tool_use');
    const tells = findTells(getText(toolUse.input));
    if (!best || tells.length < best.tells.length) best = { input: toolUse.input, tells };
    if (tells.length === 0) break;

    console.log(`Draft ${attempt} reads as AI-written (${tells.join('; ')}). Rewriting.`);
    messages.push({ role: 'assistant', content: response.content });
    messages.push({
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: `Rewrite this. It reads as AI-written because it ${tells.join('; it ')}. Fix every one of those, keep the same story and the same point, and call the tool again with the full rewritten version.`,
      }],
    });
  }

  if (best.tells.length) console.warn(`Publishing best draft with remaining tells: ${best.tells.join('; ')}`);
  return best.input;
}


// Who the account is now: a business student who actually builds and runs AI agents,
// showing exactly how. The credibility is that every agent mentioned is real and running.
const AGENT_PERSONA = 'Builds and deploys AI agents with Claude, and explains how AI products get built, shipped and sold. Business and go-to-market background rather than engineering, which is the point: understands both how an agent works under the hood and how an AI company takes it to market. The person a team would want explaining AI to customers, sales or leadership. Straightforward, specific, a little dry. No hype, no guru tone, no corporate buzzwords.';

// The one rule that protects the account. Invented results get found out, and for
// someone applying to AI companies, a fabricated build story is a career risk.
const TRUTH_RULE = `THE ABSOLUTE RULE: every concrete fact, number, date, tool and outcome must come from the build log you were given. Never invent a metric, an engagement number, a client, revenue, a result or a lesson that isn't supported there. Confident framing is fine; invented facts are not. If a point isn't supported by the log, make a different point.
Also: don't guess at what the log doesn't say (whether he saw an alert, how he felt, what he did next). Don't imply he used an agent on his own life (owning a rental, getting a job, getting calls) unless the log says so. Don't strengthen qualifiers ("often" stays "often", never "usually"). Keep dates exact: when the last post went out and when a token expired are different dates.
Nothing personal, ever: no school, job hunting, family, health, money, location or private life. The account is only about building, deploying and selling AI.`;

// "Agents 101": evergreen concepts the account teaches, no news needed. Explaining how
// things work is general knowledge, so it needs no build-log proof, only accuracy.
const AGENT_101 = [
  'what actually makes something an "agent" vs a chatbot (it takes actions with tools)',
  'tool use / function calling: how a model asks your code to do things',
  'forcing structured output so the agent\'s answer can be used by code',
  'running an agent on a schedule (cron, GitHub Actions) and why free schedulers run late',
  'state: how an agent remembers what it already did between runs',
  'OAuth and access tokens: how an agent gets permission to act on a platform',
  'refresh tokens and why some platforms make you re-login every 60 days',
  'guardrails: hard rules in the prompt vs checks in code',
  'self-review loops: having the model check and rewrite its own output',
  'human-in-the-loop: which actions should never be fully automated',
  'cost per run: what it actually costs to run an agent daily on an API',
  'choosing a model: bigger model vs cheaper model for a given job',
  'rate limits, retries and what to do when an API says no',
  'platform rules (audits, approval tiers) that decide what your agent is allowed to do',
  'secrets and API keys: where they live and the classic ways they leak',
  'evals: how you know an agent is getting better, not just different',
  'deploying an agent: from a script on your laptop to something that runs without you',
  'monitoring: how you find out an agent silently stopped working',
  'how AI companies price agents (per seat vs per task vs usage)',
  'forward-deployed engineers and why AI companies sell with them',
  'why "AI wrapper" startups can still win: distribution, workflow, data',
  'agent marketplaces and app stores: who owns the customer',
];

module.exports = { AGENT_101, AGENT_PERSONA, TRUTH_RULE, GTM_LANE, HUMAN_STYLE, findTells, toWinAnsi, draftClean };
