// POST /api/help { question, userKey, name } -> { ok, answer, video, ticketId }
// 1) matches admin-written help_kb (q/a/video)  2) else asks Gemini (env GEMINI_API_KEY) using the kb as context
// 3) if unsure, opens help_tickets/{id} for the admin (admin replies from the panel).
const admin = require('firebase-admin');
const words = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 1);
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const q = String(b.question || '').trim().slice(0, 500); if (q.length < 2) return res.status(400).json({ ok: false, error: 'প্রশ্ন লিখুন' });
    if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: 'https://f24-boost-default-rtdb.firebaseio.com' });
    const db = admin.database();
    const kb = Object.values((await db.ref('help_kb').once('value')).val() || {}).filter(x => x && x.active !== false && x.q && x.a);
    const qw = new Set(words(q));
    let best = null, score = 0;
    for (const k of kb) { const kw = words(k.q + ' ' + (k.keywords || '')); const s = kw.filter(w => qw.has(w)).length / Math.max(3, kw.length); if (s > score) { score = s; best = k; } }
    if (best && score >= 0.5) return res.status(200).json({ ok: true, answer: best.a, video: best.video || '' });
    const key = process.env.GEMINI_API_KEY;
    if (key) {
      const ctx = kb.slice(0, 40).map(k => 'প্রশ্ন: ' + k.q + '\nউত্তর: ' + k.a).join('\n\n');
      const prompt = 'তুমি F24 Boost (মাইক্রো-টাস্ক সাইট) এর বাংলা সাপোর্ট সহকারী। শুধু নিচের তথ্য থেকে ছোট করে উত্তর দাও। উত্তর নিশ্চিত না জানলে শুধু একটি শব্দ লেখো: UNSURE\n\n' + ctx + '\n\nইউজারের প্রশ্ন: ' + q;
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=' + encodeURIComponent(key), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
        const j = await r.json(); const t = String(j && j.candidates && j.candidates[0] && j.candidates[0].content.parts[0].text || '').trim();
        if (t && !/UNSURE/i.test(t)) return res.status(200).json({ ok: true, answer: t.slice(0, 1500) });
      } catch (e) { /* fall through to the admin ticket */ }
    }
    const ref = db.ref('help_tickets').push();
    await ref.set({ question: q, userKey: String(b.userKey || ''), name: String(b.name || '').slice(0, 60), status: 'open', createdAt: Date.now() });
    res.status(200).json({ ok: true, answer: 'প্রশ্নটি আমাদের অ্যাডমিনের কাছে পাঠানো হয়েছে। উত্তর এলে এখানেই দেখতে পাবেন।', ticketId: ref.key });
  } catch (e) { res.status(500).json({ ok: false, error: 'সার্ভারে সমস্যা' }); }
};
