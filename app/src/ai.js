// AI assistant: natural language -> command, explain output, inline autocomplete.
// Uses the user's own API key (Anthropic or any OpenAI-compatible endpoint). Requests go through
// the native layer so there are no browser CORS limits.
import { native } from './transport.js';
import { store } from './vault.js';

async function complete(system, user, maxTokens = 400) {
  const ai = store.settings.ai || {};
  if (!ai.apiKey) throw new Error('Add an AI API key in Settings → AI assistant');
  if (ai.provider === 'anthropic') {
    const r = await native.call('http', {
      url: 'https://api.anthropic.com/v1/messages', method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': ai.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: ai.model || 'claude-sonnet-5-5', max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
    });
    const j = JSON.parse(r.body);
    if (r.status >= 400) throw new Error(j.error?.message || `AI error ${r.status}`);
    return (j.content || []).map((c) => c.text || '').join('').trim();
  }
  const base = (ai.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  const r = await native.call('http', {
    url: `${base}/chat/completions`, method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ai.apiKey}` },
    body: JSON.stringify({ model: ai.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  const j = JSON.parse(r.body);
  if (r.status >= 400) throw new Error(j.error?.message || `AI error ${r.status}`);
  return (j.choices?.[0]?.message?.content || '').trim();
}

const strip = (s) => s.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();

export async function generateCommand(request, ctx = {}) {
  const sys = 'You turn requests into a single shell command for a remote server terminal. Reply with ONLY the command, no explanation, no code fences. Prefer safe, non-destructive flags. If the request is ambiguous, pick the most common interpretation.';
  return strip(await complete(sys, `Server context: ${ctx.os || 'Linux'}${ctx.cwdHint ? `, recent output: ${ctx.cwdHint.slice(-600)}` : ''}\nRequest: ${request}`, 300));
}

export async function explain(text) {
  const sys = 'You explain terminal commands and output to a busy engineer. Be concise: what it means, likely cause if it is an error, and the fix command if there is one. Max 8 short lines.';
  return complete(sys, text.slice(-6000), 600);
}

export async function suggestCompletion(prefix, history) {
  const sys = 'Complete the partially typed shell command. Reply with ONLY the full completed command on one line. No explanation.';
  const out = strip(await complete(sys, `Recent commands:\n${history.slice(-15).join('\n')}\nPartial: ${prefix}`, 60));
  return out.split('\n')[0];
}

export const aiReady = () => !!store.settings.ai?.apiKey;
