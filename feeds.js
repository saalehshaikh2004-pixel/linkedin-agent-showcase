// News sources for both post types. The AI-category feeds carry the product side; the
// business feeds carry the money side (deals, pricing, partnerships, earnings), which
// is the account's lane. Business feeds also cover non-AI tech, so their items have to
// mention AI or a major AI company to count.
const FEEDS = [
  { url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { url: 'https://arstechnica.com/ai/feed/' },
  { url: 'https://www.wired.com/feed/tag/ai/latest/rss' },
  { url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
  { url: 'https://www.cnbc.com/id/19854910/device/rss/rss.html', aiOnly: true },
  { url: 'https://feeds.bloomberg.com/technology/news.rss', aiOnly: true },
  { url: 'https://techcrunch.com/category/enterprise/feed/', aiOnly: true },
];

const AI_PATTERN = /\b(AI|A\.I\.|artificial intelligence|OpenAI|Anthropic|ChatGPT|Claude|Gemini|Copilot|Nvidia|LLMs?|chatbots?|agents?|xAI|Grok|Mistral|Perplexity|Llama)\b/i;

function isRelevant(feed, item) {
  if (!feed.aiOnly) return true;
  return AI_PATTERN.test(`${item.title || ''} ${item.contentSnippet || ''}`);
}

module.exports = { FEEDS, isRelevant };
