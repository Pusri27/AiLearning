// Server-side OpenRouter free-only proxy (v2)
const FREE_MODELS = [
  'openrouter/free',
  'nvidia/nemotron-3.5-lightning:free',
  'google/gemma-4-26b-a4b-it:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
];

const DEPRECATED_MODELS = new Set([
  'nvidia/nemotron-3-super-120b-a12b:free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemini-pro-1.5-exp:free',
  'google/gemini-2.0-flash-exp:free',
]);

function isAllowedFreeModel(model) {
  if (!model || typeof model !== 'string') return false;
  const trimmed = model.trim();
  if (!trimmed || DEPRECATED_MODELS.has(trimmed)) return false;
  return trimmed === 'openrouter/free' || trimmed.endsWith(':free');
}

function needsReasoningDisable(model) {
  return model === 'openrouter/free' || model.includes('nemotron') || model.includes('reasoning');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'AI service not configured on server' });
  }

  const { messages, max_tokens = 1000, temperature = 0.6 } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages array is required' });
  }

  const cleanMessages = messages
    .slice(-16)
    .filter((m) => m && m.role && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content }));

  const candidates = [];
  const envModel = process.env.OPENROUTER_MODEL;
  if (isAllowedFreeModel(envModel)) candidates.push(envModel.trim());
  for (const m of FREE_MODELS) {
    if (!candidates.includes(m)) candidates.push(m);
  }

  let lastError = 'All free models failed';
  for (const model of candidates) {
    try {
      const payload = {
        model,
        messages: cleanMessages,
        max_tokens: Math.min(Number(max_tokens) || 1000, 1600),
        temperature,
      };
      if (needsReasoningDisable(model)) {
        payload.reasoning = { effort: 'none' };
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 22000);
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': process.env.APP_URL || 'https://harin-ailearning.vercel.app',
          'X-Title': 'Harin Learning',
        },
        body: JSON.stringify(payload),
      });
      clearTimeout(timeout);

      if (!response.ok) {
        lastError = `Model ${model} returned ${response.status}`;
        continue;
      }

      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content?.trim();
      if (!content) {
        lastError = `Model ${model} returned empty content`;
        continue;
      }

      return res.status(200).json({
        choices: [{ message: { role: 'assistant', content } }],
        model,
      });
    } catch (err) {
      lastError = err?.message || 'Request failed';
    }
  }

  return res.status(502).json({ error: lastError });
}
