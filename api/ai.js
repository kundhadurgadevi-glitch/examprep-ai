// Free-tier Gemini proxy with fast timeouts and automatic model fallback.
export const maxDuration = 60;
const clean = t => t.replace(/```json|```/g, '').trim();
async function ask(model, cfg, parts, key, ms) {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', signal: ac.signal,
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: cfg })
    });
    return { r, d: await r.json() };
  } finally { clearTimeout(timer); }
}
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });
  const { prompt, images = [] } = req.body || {};
  if (!prompt) return res.status(400).json({ error: 'Missing prompt' });
  const parts = [
    ...images.slice(0, 6).map(d => ({ inlineData: { mimeType: 'image/jpeg', data: d } })),
    { text: prompt + '\n\nReply with ONLY valid JSON.' }
  ];
  const models = [...new Set([process.env.MODEL, 'gemini-3.8-flash', 'gemini-3.8-flash-lite', 'gemini-2.5-flash-lite'].filter(Boolean))].slice(0, 3);
  let last = 'AI is busy. Please try again in a minute.';
  for (const m of models) {
    try {
      const base = { responseMimeType: 'application/json', maxOutputTokens: 8000 };
      let { r, d } = await ask(m, { ...base, thinkingConfig: { thinkingLevel: 'low' } }, parts, key, 18000);
      if (r.status === 400) ({ r, d } = await ask(m, base, parts, key, 18000));
      if (r.ok) {
        const t = (d.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        try { return res.status(200).json({ data: JSON.parse(clean(t)) }); } catch { last = 'AI reply was not valid JSON.'; continue; }
      }
      if (r.status === 401 || r.status === 403) return res.status(502).json({ error: 'Google rejected the API key: ' + (d.error?.message || '') });
      last = d.error?.message || last;
    } catch (e) { last = 'AI was too slow (' + m + ').'; }
  }
  res.status(503).json({ error: last });
}
