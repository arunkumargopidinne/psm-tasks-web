// Text generation for the reference documents. Providers are tried in order:
//   1. Claude (ANTHROPIC_API_KEY, model ANTHROPIC_MODEL, default claude-opus-5-5) through the official SDK
//   2. OpenAI (OPENAI_API_KEY, OPENAI_API_KEY_2, ...; model OPENAI_MODEL, default gpt-4.1-mini)
//   3. Mistral (MISTRAL_API_KEY; model MISTRAL_MODEL, default mistral-small-latest)
// A key that is rejected (401/403) is skipped until the server restarts; a rate-limited key just moves on to the next.
import Anthropic from '@anthropic-ai/sdk';

const CLAUDE_MODEL = () => process.env.ANTHROPIC_MODEL?.trim() || 'claude-opus-5-5';
const OPENAI_MODEL = () => process.env.OPENAI_MODEL?.trim() || 'gpt-4.1-mini';
const MISTRAL_MODEL = () => process.env.MISTRAL_MODEL?.trim() || 'mistral-small-latest';
// models that take the server-side refusal fallback (`fallbacks: "default"`)
const SERVER_FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-fable-5-2']);
// models where adaptive thinking must be switched on explicitly (newer ones run it by default)
const EXPLICIT_THINKING_MODELS = /^claude-(opus|sonnet)-4-[678]$/;

const rejected = new Set(); // "provider:keyIndex" that failed authentication
const keysOf = (base) => [base, `${base}_2`, `${base}_3`, `${base}_4`, `${base}_5`].map((k) => process.env[k]?.trim()).filter(Boolean);

class ProviderError extends Error {
  constructor(provider, message, { auth = false, rateLimit = false } = {}) {
    super(`${provider}: ${message}`);
    Object.assign(this, { provider, auth, rateLimit });
  }
}

// ---------- Claude ----------
let claudeClients = new Map();
const claudeFor = (key) => {
  if (!claudeClients.has(key)) claudeClients.set(key, new Anthropic({ apiKey: key }));
  return claudeClients.get(key);
};

async function callClaude(key, { system, user, maxTokens, effort }) {
  const model = CLAUDE_MODEL();
  const client = claudeFor(key);
  const params = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort },
    ...(EXPLICIT_THINKING_MODELS.test(model) && { thinking: { type: 'adaptive' } }),
  };
  try {
    // Streaming: long reference sections can take a while; finalMessage() returns the complete response.
    const message = SERVER_FALLBACK_MODELS.has(model)
      ? await client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }).finalMessage()
      : await client.messages.stream(params).finalMessage();
    if (message.stop_reason === 'refusal') throw new ProviderError('Claude', `declined (${message.stop_details?.category || 'refusal'})`);
    const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (!text.trim()) throw new ProviderError('Claude', `empty response (stop: ${message.stop_reason})`);
    return { text, model: message.model };
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new ProviderError('Claude', 'key rejected', { auth: true });
    if (e instanceof Anthropic.RateLimitError) throw new ProviderError('Claude', 'rate limited', { rateLimit: true });
    if (e instanceof Anthropic.APIError) throw new ProviderError('Claude', `HTTP ${e.status} ${String(e.message).slice(0, 200)}`);
    throw new ProviderError('Claude', e.message);
  }
}

// ---------- OpenAI / Mistral (chat completions) ----------
async function callChat(provider, url, key, model, { system, user, maxTokens, temperature }) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, max_tokens: maxTokens, temperature, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new ProviderError(provider, `HTTP ${res.status} ${body}`, { auth: res.status === 401 || res.status === 403, rateLimit: res.status === 429 });
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  if (!text.trim()) throw new ProviderError(provider, `empty response (finish: ${data?.choices?.[0]?.finish_reason})`);
  return { text, model: data.model || model };
}

function providers() {
  return [
    ...keysOf('ANTHROPIC_API_KEY').map((key, i) => ({ id: `claude:${i}`, name: 'Claude', run: (o) => callClaude(key, o) })),
    ...keysOf('OPENAI_API_KEY').map((key, i) => ({ id: `openai:${i}`, name: 'OpenAI', run: (o) => callChat('OpenAI', 'https://api.openai.com/v1/chat/completions', key, OPENAI_MODEL(), o) })),
    ...keysOf('MISTRAL_API_KEY').map((key, i) => ({ id: `mistral:${i}`, name: 'Mistral', run: (o) => callChat('Mistral', 'https://api.mistral.ai/v1/chat/completions', key, MISTRAL_MODEL(), o) })),
  ];
}

/** Which providers are configured, and which were rejected (for Settings). Never returns keys. */
export function aiStatus() {
  return {
    order: providers().map((p) => ({ name: p.name, rejected: rejected.has(p.id) })),
    models: { claude: CLAUDE_MODEL(), openai: OPENAI_MODEL(), mistral: MISTRAL_MODEL() },
    notion: !!(process.env.NOTION_TOKEN && process.env.NOTION_DATABASE_ID),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Generate text. `effort` is used by Claude (low | medium | high); `temperature` by OpenAI / Mistral.
 * Returns { text, provider, model }. Throws when every provider failed, with each one's reason.
 */
export async function generate({ system, user, maxTokens = 4000, effort = 'medium', temperature = 0.3 }) {
  const list = providers().filter((p) => !rejected.has(p.id));
  if (!list.length) throw new Error('No AI provider is configured (set ANTHROPIC_API_KEY, OPENAI_API_KEY or MISTRAL_API_KEY in .env)');
  const reasons = [];
  for (let round = 0; round < 3; round++) {
    let onlyRateLimits = true;
    for (const p of list) {
      if (rejected.has(p.id)) continue;
      try {
        const r = await p.run({ system, user, maxTokens, effort, temperature });
        return { ...r, provider: p.name };
      } catch (e) {
        reasons.push(e.message);
        if (e.auth) rejected.add(p.id);
        if (!e.rateLimit) onlyRateLimits = false;
      }
    }
    if (!onlyRateLimits) break;
    await sleep(2000 * 2 ** round); // every provider was busy: wait, then try again
  }
  throw new Error(`All AI providers failed: ${[...new Set(reasons)].slice(-4).join(' | ')}`);
}
