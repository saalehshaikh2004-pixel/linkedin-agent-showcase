require('dotenv').config();
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const Anthropic = require('@anthropic-ai/sdk');
const { AGENT_101, AGENT_PERSONA, TRUTH_RULE, HUMAN_STYLE, draftClean, toWinAnsi } = require('./voice');

const { LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, ANTHROPIC_API_KEY, PERSONA } = process.env;
const STATE_PATH = path.join(__dirname, 'state.json');
const OUT_DIR = path.join(__dirname, 'carousels');
const BUILD_LOG_PATH = path.join(__dirname, 'build-log.md');
const MODEL = 'claude-opus-5';

const persona = AGENT_PERSONA;

// LinkedIn renders carousels largest at 4:5 portrait -- maximum feed real estate on mobile.
const W = 1080;
const H = 1350;
const M = 88;

// The "How I built it" series theme. One look every day so the feed recognises
// it before reading it: deep navy, warm cream type, one gold accent used for the
// highlighted phrase and the interactive bits.
const THEME = {
  series: 'HOW I BUILT IT',
  bg: '#0B1A2E',
  card: '#13263F',
  cardEdge: '#1F3858',
  text: '#F5EFE0',
  muted: '#93A4BC',
  accent: '#FFC93C',
  onAccent: '#0B1A2E',
};
const FOLLOW_LINE = 'Follow for how AI agents get built and sold.';
// Tuesday: "How I built it" (proof). Thursday: "Agents 101" (teaching). Same theme,
// different series label, so both read as one account. Days are UTC.
const LESSON_DAYS = [4];
const SERIES = { build: 'HOW I BUILT IT', lesson: 'AGENTS 101' };

// ---------------------------------------------------------------- planning

const HIGHLIGHT_RULE = 'Wrap exactly one key phrase (2 to 5 words) in *asterisks*; it is shown in the accent colour.';

const CAROUSEL_TOOL = {
  name: 'write_carousel',
  description: 'Pick one real agent or build story from the log and write an eight-slide carousel showing exactly how it was built.',
  input_schema: {
    type: 'object',
    properties: {
      agent: { type: 'string', description: 'Which build-log agent this draws on, exactly as its section is named (e.g. "The TikTok agent"), or "none".' },
      concept: { type: 'string', description: 'The specific angle of this carousel in a few words, e.g. "TikTok agent end-to-end pipeline", "why the job agent never auto-applies".' },
      title: { type: 'string', description: 'Document title LinkedIn shows under the carousel. Max 8 words, plain, the way a person would name it.' },
      hook: {
        type: 'string',
        description: `Slide 1, and the thumbnail in the feed. Under 90 characters. The concrete thing the agent does or the surprising thing that happened, in plain words, no context assumed. Make a non-engineer think "wait, you can build that?" ${HIGHLIGHT_RULE}`,
      },
      slides: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Two to four words naming this step, e.g. "Claude writes the script", "The wall I hit", "What it costs". Concrete, not a category.' },
            text: { type: 'string', description: `One to three sentences, under 200 characters. One thought. ${HIGHLIGHT_RULE}` },
          },
          required: ['label', 'text'],
        },
        description: 'Exactly 5 slides that walk through the build in order.',
      },
      recap: {
        type: 'array',
        items: { type: 'string', description: 'One takeaway, under 70 characters, no asterisks.' },
        description: 'Exactly 3 takeaways for the cheat-sheet slide: what someone should know before building an agent like this. Worth screenshotting.',
      },
      question: {
        type: 'string',
        description: 'The "your turn" slide. A genuine judgment call about building or using agents like this, with no obviously right answer, under 90 characters. e.g. "Would you let an agent apply to jobs for you?"',
      },
      option_a: { type: 'string', description: 'Answer A, under 40 characters.' },
      option_b: { type: 'string', description: 'Answer B, under 40 characters. A real alternative to A, not a strawman.' },
      caption: {
        type: 'string',
        description: 'The post text above the carousel. Two to four sentences in one or two short paragraphs, first person. The first sentence must work on its own, since it is most of what shows before "see more". Can mention the A-or-B question at the end. Plain text, no links, at most 2 hashtags.',
      },
    },
    required: ['agent', 'concept', 'title', 'hook', 'slides', 'recap', 'question', 'option_a', 'option_b', 'caption'],
  },
};

const BUILD_PROMPT = `You write LinkedIn carousels for a series called "How I built it". Each one takes one real AI agent the author built, or one real thing that happened while building it, and shows exactly how it works, step by step, so a curious non-engineer finishes it understanding the build and thinking they could try it.
Voice: ${persona}

${TRUTH_RULE}

The eight slides:
1. Hook: the concrete thing the agent does, or the thing that went wrong. Specific beats impressive.
2-6. Five numbered steps through the build: what it does, how the pieces connect (name the real tools from the log: Claude, ElevenLabs, Twilio, GitHub Actions, ffmpeg...), the wall that got hit or the deliberate design choice, and what it costs or what it means. Somewhere in steps 3 to 5 is the most surprising detail. Build towards it. Never restate slide 1 in step 1.
7. Cheat sheet: three things to know before building something like this.
8. Your turn: an A-or-B question people will want to answer in the comments. A real judgment call that smart people would split on.

Write in first person ("I built", "my agent"). The author is a business student, not a senior engineer; the interest is that a non-engineer built this. Never mention the author's name.

Slide text is displayed large, so keep each slide short. No markdown, bullets or emoji in slide text; the only formatting allowed is the single *highlighted* phrase where asked for.

${HUMAN_STYLE}

Always respond by calling the write_carousel tool.`;

const LESSON_PROMPT = `You write LinkedIn carousels for a series called "Agents 101". Each one explains a single concept about building, deploying or selling AI agents, so a smart non-engineer (a recruiter, a salesperson, a founder) finishes it able to explain the concept to someone else.
Voice: ${persona}

The eight slides:
1. Hook: the concept framed as something people wonder about or get wrong.
2-6. Five numbered steps: what it is in plain words, an everyday comparison, how it actually works, a real example, and the common mistake or what to watch for. If the build log has a real example, use it in first person; otherwise use a clearly general example ("say you build an agent that..."). Never present a hypothetical as something that happened.
7. Cheat sheet: three takeaways worth saving.
8. Your turn: an A-or-B question that smart people would split on.

The explanation must be accurate. No invented statistics or studies. Never mention the author's name.

${TRUTH_RULE}

Slide text is displayed large, so keep each slide short. No markdown, bullets or emoji in slide text; the only formatting allowed is the single *highlighted* phrase where asked for.

${HUMAN_STYLE}

Always respond by calling the write_carousel tool.`;

function loadState() {
  if (!fs.existsSync(STATE_PATH)) throw new Error('state.json not found. Run `npm run oauth-setup` first.');
  return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}




async function planCarousel(mode, recentAngles, recentAgents) {
  const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  const log = fs.readFileSync(BUILD_LOG_PATH, 'utf8');
  const avoid = [
    recentAngles.length ? `Carousels already done. Do not repeat these angles:\n${recentAngles.map((c) => `- ${c}`).join('\n')}` : '',
    recentAgents.length ? `The last carousels covered these agents, in order. Prefer a different agent this time:\n${recentAgents.map((a) => `- ${a}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  return draftClean(anthropic, {
    model: MODEL,
    system: mode === 'lesson' ? LESSON_PROMPT : BUILD_PROMPT,
    userContent: mode === 'lesson'
      ? `Pick ONE concept from this list that isn't in the already-done list:\n${AGENT_101.map((t) => `- ${t}`).join('\n')}\n\nAlready done: ${recentAngles.join('; ') || 'none'}\n\nBuild log (optional real examples):\n\n${log}`
      : `Today's date: ${new Date().toISOString().slice(0, 10)}\n\nBuild log:\n\n${log}${avoid ? '\n\n' + avoid : ''}`,
    tool: CAROUSEL_TOOL,
    // Slides are separate by nature, so join them into one paragraph for the check;
    // otherwise the one-sentence-per-line rule would flag every carousel.
    getText: (i) => `${[i.hook, ...i.slides.map((s) => s.text), ...i.recap, i.question].join(' ').replace(/\*/g, '')}\n\n${i.caption}`,
  });
}

// ---------------------------------------------------------------- rendering

const CW = W - M * 2;
const TOP = M + 120; // below the series badge
const BOTTOM = H - M - 70; // above the progress dots

// "*phrase*" marks the highlight. Returns [{ text, hl }] segments; stray or unpaired
// asterisks are dropped rather than printed.
function segments(raw) {
  const parts = toWinAnsi(raw).trim().split('*');
  if (parts.length % 2 === 0) return [{ text: parts.join(''), hl: false }];
  const segs = parts.map((text, i) => ({ text, hl: i % 2 === 1 }));
  // pdfkit treats a segment boundary as a break opportunity, so punctuation right
  // after a highlight can wrap onto a line of its own. Glue it to the highlight.
  for (let i = 1; i < segs.length; i += 1) {
    const lead = segs[i].text.match(/^[.,;:!?)'"’”]+/);
    if (lead && segs[i - 1].hl) {
      segs[i - 1].text += lead[0];
      segs[i].text = segs[i].text.slice(lead[0].length);
    }
  }
  return segs.filter((s) => s.text);
}

const plain = (segs) => segs.map((s) => s.text).join('');

// Shrink until it fits rather than letting pdfkit overflow the slide.
function fitText(doc, text, { font, size, width, maxHeight, minSize = 30, lineGap = 0 }) {
  let s = size;
  doc.font(font);
  while (s > minSize) {
    doc.fontSize(s);
    if (doc.heightOfString(text, { width, lineGap }) <= maxHeight) break;
    s -= 2;
  }
  doc.fontSize(s);
  return s;
}

// Draw highlighted text as one flowing paragraph, switching colour mid-line.
function richText(doc, segs, x, y, { width, lineGap, color = THEME.text }) {
  segs.forEach((seg, i) => {
    doc.fillColor(seg.hl ? THEME.accent : color);
    const opts = { width, lineGap, continued: i < segs.length - 1 };
    if (i === 0) doc.text(seg.text, x, y, opts);
    else doc.text(seg.text, opts);
  });
}

// Measure, fit and draw a rich paragraph. Returns its height.
function paragraph(doc, raw, x, y, { font, size, minSize, width, maxHeight, lineGap, color }) {
  const segs = segments(raw);
  fitText(doc, plain(segs), { font, size, width, maxHeight, minSize, lineGap });
  const h = doc.heightOfString(plain(segs), { width, lineGap });
  richText(doc, segs, x, y, { width, lineGap, color });
  return h;
}

function measure(doc, raw, { font, size, minSize, width, maxHeight, lineGap }) {
  const text = plain(segments(raw));
  const s = fitText(doc, text, { font, size, width, maxHeight, minSize, lineGap });
  return { size: s, height: doc.heightOfString(text, { width, lineGap }) };
}

function pill(doc, x, y, label, { filled = false, size = 20, padX = 22, h = 46 } = {}) {
  doc.font('Helvetica-Bold').fontSize(size);
  const w = doc.widthOfString(label, { characterSpacing: 2 }) + padX * 2;
  if (filled) doc.roundedRect(x, y, w, h, h / 2).fill(THEME.accent);
  else doc.roundedRect(x, y, w, h, h / 2).lineWidth(2).stroke(THEME.accent);
  doc.fillColor(filled ? THEME.onAccent : THEME.accent)
    .text(label, x + padX, y + (h - size) / 2 + 1, { lineBreak: false, characterSpacing: 2 });
  return w;
}

// Shared on every slide: background, a soft accent shape for depth, the series badge,
// the page counter, and progress dots so people can see how much is left.
function frame(doc, index, total) {
  doc.addPage();
  doc.rect(0, 0, W, H).fill(THEME.bg);
  doc.save().circle(W - 40, 120, 300).fillOpacity(0.07).fill(THEME.accent).restore();
  doc.save().circle(-60, H - 80, 220).fillOpacity(0.05).fill(THEME.accent).restore();

  pill(doc, M, M, THEME.series);
  doc.font('Helvetica-Bold').fontSize(24).fillColor(THEME.muted)
    .text(`${String(index + 1).padStart(2, '0')}/${String(total).padStart(2, '0')}`, M, M + 12, { width: CW, align: 'right', lineBreak: false });

  const dot = 12;
  const gap = 14;
  const rowW = total * dot + (total - 1) * gap + 18; // the current dot is a wider bar
  let x = (W - rowW) / 2;
  const y = H - M - 6;
  for (let i = 0; i < total; i += 1) {
    if (i === index) {
      doc.roundedRect(x, y, dot + 18, dot, dot / 2).fill(THEME.accent);
      x += dot + 18 + gap;
    } else {
      doc.save().circle(x + dot / 2, y + dot / 2, dot / 2).fillOpacity(0.3).fill(THEME.text).restore();
      x += dot + gap;
    }
  }
}

function card(doc, x, y, w, h, { outline = false } = {}) {
  if (outline) {
    doc.roundedRect(x, y, w, h, 28).lineWidth(2.5).stroke(THEME.accent);
  } else {
    doc.roundedRect(x, y, w, h, 28).fill(THEME.card);
    doc.roundedRect(x, y, w, h, 28).lineWidth(1.5).stroke(THEME.cardEdge);
  }
}

function hookSlide(doc, plan, total) {
  frame(doc, 0, total);
  const hookOpts = { font: 'Helvetica-Bold', size: 92, minSize: 56, width: CW, maxHeight: 560, lineGap: 8 };
  const { height } = measure(doc, plan.hook, hookOpts);
  const sub = `Today: ${toWinAnsi(plan.title)}`;
  doc.font('Helvetica').fontSize(32);
  const subH = doc.heightOfString(sub, { width: CW });
  const block = height + 48 + subH;
  const y = TOP + Math.max(0, (BOTTOM - 100 - TOP - block) * 0.45);

  doc.save().rect(M, y - 36, 90, 8).fill(THEME.accent).restore();
  paragraph(doc, plan.hook, M, y, hookOpts);
  doc.font('Helvetica').fontSize(32).fillColor(THEME.muted).text(sub, M, y + height + 48, { width: CW });

  // A filled call to action in the corner, the one thing on this slide that asks
  // the reader to do something.
  const label = 'SWIPE';
  doc.font('Helvetica-Bold').fontSize(24);
  const w = doc.widthOfString(label, { characterSpacing: 2 }) + 44 + 52;
  const px = W - M - w;
  const py = BOTTOM - 40;
  doc.roundedRect(px, py, w, 64, 32).fill(THEME.accent);
  doc.fillColor(THEME.onAccent).text(label, px + 28, py + 21, { lineBreak: false, characterSpacing: 2 });
  const ax = px + w - 62;
  const ay = py + 32;
  doc.save().lineWidth(4).lineCap('round').lineJoin('round').strokeColor(THEME.onAccent)
    .moveTo(ax, ay).lineTo(ax + 32, ay)
    .moveTo(ax + 20, ay - 11).lineTo(ax + 32, ay).lineTo(ax + 20, ay + 11)
    .stroke()
    .restore();
}

function stepSlide(doc, step, n, index, total) {
  frame(doc, index, total);
  const pad = 56;
  const innerW = CW - pad * 2;
  const textOpts = { font: 'Helvetica', size: 54, minSize: 36, width: innerW, maxHeight: 640, lineGap: 14 };
  const { height } = measure(doc, step.text, textOpts);
  const headH = 64;
  const cardH = height + pad * 2;
  const block = headH + 40 + cardH;
  const y = TOP + Math.max(0, (BOTTOM - TOP - block) * 0.42);

  // Number chip and label.
  const num = String(n).padStart(2, '0');
  doc.font('Helvetica-Bold').fontSize(30);
  const chipW = doc.widthOfString(num) + 40;
  doc.roundedRect(M, y, chipW, headH, 18).fill(THEME.accent);
  doc.fillColor(THEME.onAccent).text(num, M + 20, y + 18, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(30).fillColor(THEME.text)
    .text(toWinAnsi(step.label).toUpperCase(), M + chipW + 24, y + 18, { lineBreak: false, characterSpacing: 2, width: CW - chipW - 24 });

  const cy = y + headH + 40;
  card(doc, M, cy, CW, cardH);
  paragraph(doc, step.text, M + pad, cy + pad, textOpts);
}

function recapSlide(doc, recap, index, total) {
  frame(doc, index, total);
  const rowPad = 34;
  const badge = 56;
  const textW = CW - rowPad * 2 - badge - 28;
  doc.font('Helvetica-Bold').fontSize(40);
  const rows = recap.map((r) => {
    const text = toWinAnsi(r).replace(/\*/g, '');
    const size = fitText(doc, text, { font: 'Helvetica-Bold', size: 40, minSize: 30, width: textW, maxHeight: 150, lineGap: 6 });
    return { text, size, h: Math.max(badge, doc.heightOfString(text, { width: textW, lineGap: 6 })) + rowPad * 2 };
  });
  const headH = 140;
  const block = headH + rows.reduce((s, r) => s + r.h, 0) + 24 * (rows.length - 1) + 70;
  let y = TOP + Math.max(0, (BOTTOM - TOP - block) * 0.4);

  doc.font('Helvetica-Bold').fontSize(26).fillColor(THEME.accent)
    .text('CHEAT SHEET', M, y, { characterSpacing: 3, lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(64).fillColor(THEME.text).text('The short version', M, y + 44, { lineBreak: false });
  y += headH;

  rows.forEach((r, i) => {
    card(doc, M, y, CW, r.h);
    const bx = M + rowPad;
    const by = y + (r.h - badge) / 2;
    doc.circle(bx + badge / 2, by + badge / 2, badge / 2).fill(THEME.accent);
    doc.font('Helvetica-Bold').fontSize(28).fillColor(THEME.onAccent);
    const nw = doc.widthOfString(String(i + 1));
    doc.text(String(i + 1), bx + badge / 2 - nw / 2, by + 15, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(r.size);
    const th = doc.heightOfString(r.text, { width: textW, lineGap: 6 });
    doc.fillColor(THEME.text).text(r.text, bx + badge + 28, y + (r.h - th) / 2, { width: textW, lineGap: 6 });
    y += r.h + 24;
  });

  doc.font('Helvetica').fontSize(30).fillColor(THEME.muted).text('Worth saving for later.', M, y + 22, { lineBreak: false });
}

function questionSlide(doc, plan, index, total) {
  frame(doc, index, total);
  const qOpts = { font: 'Helvetica-Bold', size: 66, minSize: 44, width: CW, maxHeight: 330, lineGap: 8 };
  const q = toWinAnsi(plan.question).replace(/\*/g, '');
  const qSize = fitText(doc, q, qOpts);
  const qH = doc.heightOfString(q, { width: CW, lineGap: 8 });

  const optPad = 34;
  const badge = 64;
  const optTextW = CW - optPad * 2 - badge - 30;
  const options = [['A', plan.option_a], ['B', plan.option_b]].map(([letter, raw]) => {
    const text = toWinAnsi(raw).replace(/\*/g, '');
    const size = fitText(doc, text, { font: 'Helvetica-Bold', size: 42, minSize: 30, width: optTextW, maxHeight: 120, lineGap: 4 });
    const h = Math.max(badge, doc.heightOfString(text, { width: optTextW, lineGap: 4 })) + optPad * 2;
    return { letter, text, size, h };
  });

  const block = 44 + qH + 56 + options.reduce((s, o) => s + o.h, 0) + 26 + 60 + 50 + 40;
  let y = TOP + Math.max(0, (BOTTOM - TOP - block) * 0.4);

  doc.font('Helvetica-Bold').fontSize(26).fillColor(THEME.accent).text('YOUR TURN', M, y, { characterSpacing: 3, lineBreak: false });
  y += 44;
  doc.font('Helvetica-Bold').fontSize(qSize).fillColor(THEME.text).text(q, M, y, { width: CW, lineGap: 8 });
  y += qH + 56;

  options.forEach((o) => {
    card(doc, M, y, CW, o.h, { outline: true });
    const bx = M + optPad;
    const by = y + (o.h - badge) / 2;
    doc.roundedRect(bx, by, badge, badge, 16).fill(THEME.accent);
    doc.font('Helvetica-Bold').fontSize(34).fillColor(THEME.onAccent);
    const lw = doc.widthOfString(o.letter);
    doc.text(o.letter, bx + badge / 2 - lw / 2, by + 16, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(o.size);
    const th = doc.heightOfString(o.text, { width: optTextW, lineGap: 4 });
    doc.fillColor(THEME.text).text(o.text, bx + badge + 30, y + (o.h - th) / 2, { width: optTextW, lineGap: 4 });
    y += o.h + 26;
  });

  y += 30;
  doc.font('Helvetica-Bold').fontSize(40).fillColor(THEME.accent).text('Comment A or B.', M, y, { lineBreak: false });
  doc.font('Helvetica').fontSize(30).fillColor(THEME.muted).text(FOLLOW_LINE, M, y + 60, { lineBreak: false });
}

function renderPdf(plan, outPath) {
  const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false });
  const stream = fs.createWriteStream(outPath);
  doc.pipe(stream);

  const total = plan.slides.length + 3;
  hookSlide(doc, plan, total);
  plan.slides.forEach((s, i) => stepSlide(doc, s, i + 1, i + 1, total));
  recapSlide(doc, plan.recap, total - 2, total);
  questionSlide(doc, plan, total - 1, total);

  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(outPath));
    stream.on('error', reject);
  });
}

// ---------------------------------------------------------------- linkedin

function linkedinVersion() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7).replace('-', '');
}

async function ensureFreshToken(state) {
  const bufferMs = 24 * 60 * 60 * 1000;
  if (Date.now() < state.accessTokenExpiresAt - bufferMs) return state;
  if (!state.refreshToken) {
    throw new Error('Access token expired and no refresh token. Rerun `npm run oauth-setup` locally, then commit state.json.');
  }
  const resp = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: state.refreshToken,
      client_id: LINKEDIN_CLIENT_ID, client_secret: LINKEDIN_CLIENT_SECRET,
    }),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(`Token refresh failed: ${JSON.stringify(data)}`);
  const now = Date.now();
  state.accessToken = data.access_token;
  state.accessTokenExpiresAt = now + data.expires_in * 1000;
  if (data.refresh_token) state.refreshToken = data.refresh_token;
  saveState(state);
  return state;
}

async function uploadDocument(state, pdfPath) {
  const version = linkedinVersion();
  const headers = {
    Authorization: `Bearer ${state.accessToken}`,
    'Content-Type': 'application/json',
    'LinkedIn-Version': version,
    'X-Restli-Protocol-Version': '2.0.0',
  };
  const initResp = await fetch('https://api.linkedin.com/rest/documents?action=initializeUpload', {
    method: 'POST', headers,
    body: JSON.stringify({ initializeUploadRequest: { owner: state.personUrn } }),
  });
  const init = await initResp.json();
  if (!initResp.ok) throw new Error(`Document init failed: ${JSON.stringify(init)}`);

  const buf = fs.readFileSync(pdfPath);
  const putResp = await fetch(init.value.uploadUrl, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${state.accessToken}`, 'Content-Type': 'application/octet-stream' },
    body: buf,
  });
  if (!putResp.ok) throw new Error(`Document upload failed (${putResp.status}): ${await putResp.text()}`);
  return init.value.document;
}

async function publishCarousel(state, documentUrn, plan) {
  const resp = await fetch('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${state.accessToken}`,
      'Content-Type': 'application/json',
      'LinkedIn-Version': linkedinVersion(),
      'X-Restli-Protocol-Version': '2.0.0',
    },
    body: JSON.stringify({
      author: state.personUrn,
      commentary: plan.caption,
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { title: plan.title, id: documentUrn } },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    }),
  });
  if (resp.status !== 201) throw new Error(`Carousel post failed (${resp.status}): ${await resp.text()}`);
  return resp.headers.get('x-restli-id');
}


// ---------------------------------------------------------------- main

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  fs.mkdirSync(OUT_DIR, { recursive: true });

  let state = loadState();
  console.log('Planning carousel with Claude...');
  const mode = process.argv.includes('--lesson') || (!process.argv.includes('--build') && LESSON_DAYS.includes(new Date().getUTCDay())) ? 'lesson' : 'build';
  THEME.series = SERIES[mode];
  console.log(`Series: ${THEME.series}`);
  const plan = await planCarousel(mode, state.carouselAngles || [], state.carouselAgents || []);
  console.log(`\nAgent: ${plan.agent} | Angle: ${plan.concept}`);
  console.log(`Title: ${plan.title}`);
  console.log(`  1. ${plan.hook}`);
  plan.slides.forEach((s, i) => console.log(`  ${i + 2}. [${s.label}] ${s.text}`));
  console.log(`  ${plan.slides.length + 2}. Cheat sheet: ${plan.recap.join(' | ')}`);
  console.log(`  ${plan.slides.length + 3}. ${plan.question}  A) ${plan.option_a}  B) ${plan.option_b}`);
  console.log(`\n--- Caption ---\n${plan.caption}\n---------------`);

  const pdfPath = path.join(OUT_DIR, `carousel-${Date.now()}.pdf`);
  await renderPdf(plan, pdfPath);
  console.log(`\nRendered: ${pdfPath}`);

  if (dryRun) {
    console.log('(dry run — not uploaded or published)');
    return;
  }

  state = await ensureFreshToken(state);
  console.log('Uploading document...');
  const documentUrn = await uploadDocument(state, pdfPath);
  const postId = await publishCarousel(state, documentUrn, plan);
  console.log(`Published carousel: ${postId}`);

  state.carouselAngles = [...(state.carouselAngles || []), plan.concept].slice(-30);
  if (plan.agent && plan.agent !== 'none') state.carouselAgents = [...(state.carouselAgents || []), plan.agent].slice(-3);
  saveState(state);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('post-carousel.js failed:', err.message);
    console.error(err.stack);
    process.exitCode = 1;
  });
}

// Exported so the layout can be exercised against worst-case text without
// burning an API call.
module.exports = { renderPdf, BOTTOM };
