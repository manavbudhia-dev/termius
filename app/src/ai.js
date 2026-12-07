// AI assistant: natural language -> command, explain output, inline autocomplete.
// Uses the user's own API key (Anthropic or any OpenAI-compatible endpoint). Requests go through
// the native layer so there are no browser CORS limits.
import { native } from './transport.js';
import { store } from './vault.js';

export async function complete(system, user, maxTokens = 400) {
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

/** Pull the first JSON object out of a model reply (tolerates code fences and prose around it). */
export function parseJSON(text) {
  const t = text.replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('AI reply was not in the expected format');
  return JSON.parse(t.slice(a, b + 1));
}

const LANG = 'Reply in simple English a beginner understands. If the user writes Hindi or Hinglish, reply in Hinglish.';

/** Explain a failed command and propose fix commands. */
export async function fixError({ command, output, host }) {
  const sys = `You help a beginner fix errors on a Linux server over SSH. ${LANG}
Return ONLY JSON: {"problem":"one or two short sentences, what went wrong","steps":[{"explain":"what this does","command":"exact shell command"}],"note":"optional warning or empty"}
Rules: at most 4 steps; commands must be safe and specific to the output; never delete data, volumes or databases unless the user asked; prefer checking commands first (e.g. who uses a port) before changing things; if a step would stop another app, say so in explain.`;
  const r = await complete(sys, `Server: ${host || 'Linux'}\nCommand: ${command || '(unknown)'}\nOutput (last part):\n${output.slice(-5000)}`, 900);
  return parseJSON(r);
}

/** One step of the agent loop: given the goal and what happened so far, propose the next command or finish. */
export async function agentStep({ goal, history, host }) {
  const sys = `You are an assistant operating a Linux server over SSH for a beginner, one command at a time. The user approves every command before it runs. ${LANG}
Return ONLY JSON, either {"thought":"short reason","command":"next single shell command","risky":true|false}
or {"done":true,"summary":"what was done / what the user should know"}.
Rules: non-interactive commands only (no editors, no prompts; use -y where safe); prefer read-only checks before changes; never delete volumes, databases or user data unless the goal explicitly says so; mark risky=true for anything that stops/removes/overwrites; stop after the goal is met; at most 12 steps.`;
  const hist = history.map((h, i) => `Step ${i + 1}: $ ${h.command}\nexit ${h.code}\n${(h.output || '').slice(-1500)}`).join('\n\n');
  return parseJSON(await complete(sys, `Server: ${host}\nGoal: ${goal}\n\n${hist || 'No commands run yet.'}`, 700));
}

/** Summarise terminal session logs, optionally answering a question about them. */
export async function summarize(text, question) {
  const sys = `You read terminal session logs from the user's servers. ${LANG} Be concise: bullet points of what was done, what failed, and anything left unfinished.`;
  return complete(sys, `${question ? 'Question: ' + question + '\n\n' : ''}Logs:\n${text.slice(-60000)}`, 1200);
}

/** Natural-language voice/text request -> command (re-uses generateCommand but allows Hinglish). */
export async function commandFromSpeech(text, ctx = {}) {
  return generateCommand(`${text} (the request may be in Hindi or Hinglish)`, ctx);
}
