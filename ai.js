// Free-tier version: Google Gemini (key from aistudio.google.com). Key stays on the server.
export const maxDuration = 60;
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY. See README.' });
  const { prompt, images = [] } = req.body || {};
  if (!prompt) return res.status(400).json({ error: 'Missing prompt' });
  const parts = [
    ...images.slice(0, 6).map(d => ({ inlineData: { mimeType: 'image/jpeg', data: d } })),
    { text: prompt + '\n\nReply with ONLY valid JSON.' }
  ];
  const model = process.env.MODEL || 'gemini-2.5-flash';
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const call = cfg => fetch(url, { method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: cfg }) });
    const cfg = { responseMimeType: 'application/json', maxOutputTokens: 8000, thinkingConfig: { thinkingLevel: 'low' } };
    let r = await call(cfg), d = await r.json();
    if (r.status === 400) { cfg.thinkingConfig = { thinkingBudget: 0 }; r = await call(cfg); d = await r.json(); }
    if (r.status === 400) { delete cfg.thinkingConfig; r = await call(cfg); d = await r.json(); }
    if (r.status === 429) return res.status(429).json({ error: 'Free AI limit reached. Wait a minute and retry.' });
    if (!r.ok) return res.status(502).json({ error: d.error?.message || 'AI provider error' });
    const t = (d.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').replace(/```json|```/g, '').trim();
    res.status(200).json({ data: JSON.parse(t) });
  } catch (e) { res.status(502).json({ error: 'AI response could not be parsed. Please retry.' }); }
}
