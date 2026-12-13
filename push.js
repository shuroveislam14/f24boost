// POST /api/push — generic server-to-server push (NOT used by the admin panel; use /api/deliver for that).
// Body: { secret, userIds: 'all' | [uid...], title, body, url, image, tag }. Requires env PUSH_SECRET.
const admin = require('firebase-admin');
const crypto = require('crypto');
function init() {
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: 'https://f24-boost-default-rtdb.firebaseio.com' });
}
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
async function sendTo(tokens, data) {
  const bad = []; let sent = 0;
  for (let i = 0; i < tokens.length; i += 500) {
    const chunk = tokens.slice(i, i + 500);
    const r = await admin.messaging().sendEachForMulticast({ tokens: chunk.map(t => t.token), data, android: { priority: 'high' }, webpush: { headers: { Urgency: 'high', TTL: '2419200' } } });
    r.responses.forEach((x, k) => { if (x.success) sent++; else if (/not-registered|invalid-argument|invalid-registration/.test((x.error && x.error.code) || '')) bad.push(chunk[k]); });
  }
  for (const b of bad) await admin.database().ref(`fcmTokens/${b.uid}/${b.k}`).remove();
  return sent;
}
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  let b; try { b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); } catch (e) { return res.status(400).json({ error: 'bad json' }); }
  if (!process.env.PUSH_SECRET || !b.secret || !eq(b.secret, process.env.PUSH_SECRET)) return res.status(401).json({ error: 'unauthorized' });
  try {
    init();
    const db = admin.database(); const tokens = [];
    const collect = (uid, snap) => snap.forEach(t => { const v = t.val(); if (v && v.token) tokens.push({ uid, k: t.key, token: v.token }); });
    if (b.userIds === 'all') { const s = await db.ref('fcmTokens').once('value'); s.forEach(u => collect(u.key, u)); }
    else for (const uid of (Array.isArray(b.userIds) ? b.userIds : [])) { if (/^[A-Za-z0-9_-]{1,64}$/.test(String(uid))) collect(uid, await db.ref('fcmTokens/' + uid).once('value')); }
    const logo = (await db.ref('branding/logoUrl').once('value')).val() || '';
    const data = { title: String(b.title || 'F24 Boost'), body: String(b.body || ''), icon: (/^https:\/\//.test(logo) && !/image2url/.test(logo)) ? logo : '', image: String(b.image || ''), url: String(b.url || '/'), tag: String(b.tag || 'f24') };
    const sent = tokens.length ? await sendTo(tokens, data) : 0;
    res.status(200).json({ ok: true, sent });
  } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
};
