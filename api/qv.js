// Server-side answer verification, reports and admin corrections.
// Needs env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (secret), GEMINI_API_KEY, ADMIN_EMAILS
export const maxDuration = 60;
const U = process.env.SUPABASE_URL, SR = process.env.SUPABASE_SERVICE_ROLE_KEY, AN = process.env.SUPABASE_ANON_KEY, GK = process.env.GEMINI_API_KEY;
const hdr = () => (SR && SR.startsWith('sb_') ? { apikey: SR } : { apikey: SR, Authorization: 'Bearer ' + SR });
const rest = (p, o = {}) => fetch(U + '/rest/v1/' + p, { ...o, headers: { ...hdr(), 'Content-Type': 'application/json', ...(o.headers || {}) } });
const rj = async r => { const d = await r.json().catch(() => null); if (!r.ok) throw new Error((d && d.message) || 'Database error ' + r.status); return d; };
async function who(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return null;
  const r = await fetch(U + '/auth/v1/user', { headers: { apikey: AN, Authorization: 'Bearer ' + t } });
  return r.ok ? await r.json() : null;
}
const isAdmin = u => !!u && (process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean).includes((u.email || '').toLowerCase());
async function gem(prompt) {
  const model = process.env.MODEL || 'gemini-3.5-flash-lite';
  const call = async cfg => { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 24000); try { return await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', signal: ac.signal, headers: { 'x-goog-api-key': GK, 'content-type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: cfg }) }); } finally { clearTimeout(t); } };
  try {
    const base = { responseMimeType: 'application/json', maxOutputTokens: 6000 };
    let r = await call({ ...base, thinkingConfig: { thinkingLevel: 'low' } });
    if (r.status === 400) r = await call(base);
    if (!r.ok) return null;
    const d = await r.json();
    return JSON.parse((d.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').replace(/```json|```/g, '').trim());
  } catch { return null; }
}
const clean = arr => (Array.isArray(arr) ? arr : []).map(x => x && ({ id: String(x.id || '').replace(/[^\w-]/g, '').slice(0, 40), q: String(x.q || '').slice(0, 2000), options: (Array.isArray(x.options) ? x.options : []).slice(0, 8).map(o => String(o).slice(0, 300)), answer: Number.isInteger(x.answer) ? x.answer : -1, explanation: String(x.explanation || '').slice(0, 2000), table: Array.isArray(x.table) ? x.table.slice(0, 20) : undefined, subject: String(x.subject || '').slice(0, 80), topic: String(x.topic || '').slice(0, 120) })).filter(x => x && x.id && x.q && x.options.length >= 2 && x.answer >= 0 && x.answer < x.options.length);
const solve = (items, alt) => gem(`${alt ? 'Evaluate every option one by one and eliminate wrong ones, then ' : ''}Solve each exam question independently. Work carefully: verify arithmetic; for grammar apply the rules; for comprehension use only the given passage. Reply ONLY as JSON array of {"i":int,"a":int (0-based option index),"conf":"high"|"medium"|"low","work":str (max 25 words)}.\n` + items.map(x => `${x.i}: ${x.q}${x.table ? '\nTable: ' + JSON.stringify(x.table) : ''}\n${x.options.map((o, j) => j + ') ' + o).join('\n')}`).join('\n\n'));
const judge = items => gem(`For each item decide whether the explanation logically supports the stated answer (no contradictions, sound reasoning). Reply ONLY as JSON array of {"i":int,"ok":bool,"note":str (max 20 words)}.\n` + items.map(x => `${x.i}: Q: ${x.q}\nAnswer: ${x.options[x.answer]}\nExplanation: ${x.explanation || '(none)'}`).join('\n\n'));
async function evaluate(qs, deep) {
  const items = qs.map((x, i) => ({ ...x, i }));
  const [s1, jd] = await Promise.all([solve(items), judge(items)]);
  const g = (a, i) => (Array.isArray(a) ? a.find(v => v && v.i === i) : null);
  const need = items.filter(x => { const a = g(s1, x.i); return a && (deep || a.a !== x.answer); });
  const s2 = need.length ? await solve(need, true) : [];
  return items.map(x => {
    const a = g(s1, x.i), b = g(s2, x.i), j = g(jd, x.i), t = new Date().toISOString(), o = n => x.options[n];
    let st = 'ai', note = 'Verification unavailable for this question.', sug = null;
    if (a) {
      sug = a.a === x.answer ? null : o(a.a) || null;
      if (a.a === x.answer && (!deep || (b && b.a === x.answer))) {
        if (j && j.ok && a.conf === 'high') { st = 'verified'; note = 'Independent solve' + (deep ? 's' : '') + ' matched the key and the explanation is consistent.'; }
        else { st = 'review'; note = j && !j.ok ? 'Explanation may not support the key: ' + (j.note || '') : 'Solver confidence was not high.'; }
      } else if (a.a !== x.answer && b && b.a === a.a) { st = 'incorrect'; note = 'Two independent solves chose "' + o(a.a) + '" instead of the key.'; }
      else { st = 'review'; note = 'Independent solves disagree with the key or with each other.'; if (b && o(b.a) && a.a === x.answer) sug = o(b.a); }
    }
    return { id: x.id, status: st, sug, note, t };
  });
}
async function persist(qs, results) {
  const ids = qs.map(x => x.id);
  const ex = await rj(await rest(`qbank?id=in.(${ids.join(',')})&select=id,by,answer,vt,vexp`));
  const exm = Object.fromEntries((Array.isArray(ex) ? ex : []).map(r => [r.id, r]));
  const adm = {}, ins = [], pat = [];
  results.forEach((r, k) => {
    const it = qs[k], row = exm[r.id];
    if (row) { if (row.by === 'admin') adm[r.id] = { text: row.answer, t: row.vt, note: row.vexp }; else pat.push(r); }
    else ins.push({ id: r.id, q: { q: it.q, options: it.options, subject: it.subject, topic: it.topic, explanation: it.explanation }, orig_answer: it.options[it.answer], answer: it.options[it.answer], status: r.status, sug: r.sug || null, vexp: r.note, vt: r.t, by: 'ai', hist: [] });
  });
  if (ins.length) await rj(await rest('qbank', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify(ins) }));
  await Promise.all(pat.map(async r => rj(await rest(`qbank?id=eq.${r.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: r.status, sug: r.sug || null, vexp: r.note, vt: r.t }) }))));
  return adm;
}
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!U || !AN) return res.status(500).json({ error: 'Server is missing Supabase settings.' });
  const u = await who(req);
  if (!u) return res.status(401).json({ error: 'Please sign in first.' });
  const b = req.body || {}, act = b.action;
  try {
    if (act === 'whoami') return res.status(200).json({ admin: isAdmin(u) });
    if (!SR) return res.status(500).json({ error: 'Server is missing SUPABASE_SERVICE_ROLE_KEY.' });
    if (act === 'verify' || act === 'recheck') {
      const qs = act === 'verify' ? clean(b.questions).slice(0, 6) : clean([b.q]);
      if (!qs.length) return res.status(act === 'verify' ? 200 : 400).json(act === 'verify' ? { results: [] } : { error: 'Invalid question.' });
      const results = await evaluate(qs, act === 'recheck');
      let adm = {}; try { adm = await persist(qs, results); } catch (e) { /* tables missing: still return results */ }
      results.forEach(r => { if (adm[r.id]) { r.adm = adm[r.id]; r.status = 'verified'; r.note = adm[r.id].note || 'Reviewed by an admin.'; } });
      return res.status(200).json(act === 'verify' ? { results } : results[0]);
    }
    if (act === 'report') {
      const x = clean([b.q])[0];
      if (!x) return res.status(400).json({ error: 'Invalid question.' });
      const kind = ['Wrong answer key', 'Incorrect explanation', 'Incorrect question', 'Missing correct option', 'Duplicate question', 'Other'].includes(b.kind) ? b.kind : 'Other';
      await rest('qbank', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify([{ id: x.id, q: { q: x.q, options: x.options, subject: x.subject, topic: x.topic, explanation: x.explanation }, orig_answer: x.options[x.answer], answer: x.options[x.answer], status: 'review', vexp: 'Reported by a student.', vt: new Date().toISOString(), by: 'ai', hist: [] }]) }).catch(() => {});
      await rj(await rest('reports', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ qid: x.id, reporter: u.id, email: u.email, kind, note: String(b.note || '').slice(0, 500) }) }));
      return res.status(200).json({ ok: true });
    }
    if (act === 'changes') {
      const ids = (Array.isArray(b.ids) ? b.ids : []).map(i => String(i).replace(/[^\w-]/g, '')).filter(Boolean).slice(0, 200);
      if (!ids.length) return res.status(200).json({ rows: [] });
      return res.status(200).json({ rows: await rj(await rest(`qbank?id=in.(${ids.join(',')})&select=id,answer,orig_answer,status,vexp,vt,by`)) });
    }
    if (act === 'admin_list' || act === 'admin_fix') {
      if (!isAdmin(u)) return res.status(403).json({ error: 'Admins only.' });
      if (act === 'admin_list') {
        const rp = await rj(await rest('reports?status=eq.open&order=created_at.desc&limit=200&select=*'));
        const ids = [...new Set(rp.map(r => r.qid))];
        const qb = ids.length ? await rj(await rest(`qbank?id=in.(${ids.join(',')})&select=*`)) : [];
        return res.status(200).json({ items: qb.map(r => ({ id: r.id, q: r.q, answer: r.answer, status: r.status, vexp: r.vexp, sug: r.sug, reports: rp.filter(x => x.qid === r.id) })) });
      }
      const id = String(b.qid || '').replace(/[^\w-]/g, '');
      if (!b.dismiss) {
        const row = (await rj(await rest(`qbank?id=eq.${id}&select=*`)))[0], ans = String(b.answer || '');
        if (!row || !row.q.options.includes(ans)) return res.status(400).json({ error: 'Pick one of the listed options.' });
        const ts = new Date().toISOString(), note = String(b.note || '').slice(0, 300);
        await rj(await rest(`qbank?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ answer: ans, status: 'verified', by: 'admin', vexp: 'Reviewed and confirmed by an admin' + (note ? ': ' + note : ''), vt: ts, hist: [...(row.hist || []), { from: row.answer, to: ans, ts, by: u.email, note }] }) }));
      }
      await rj(await rest(`reports?qid=eq.${id}&status=eq.open`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: b.dismiss ? 'dismissed' : 'resolved' }) }));
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) { return res.status(500).json({ error: e.message || 'Server error' }); }
}
