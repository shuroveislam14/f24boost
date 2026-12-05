// Vercel serverless function. No secret is stored in any browser file: it only delivers notifications that
// already exist in the database (written by the admin panel) and marks them as pushed (once).
const admin = require('firebase-admin');
const APP = process.env.APP_URL || 'https://f24boostmicrotask.vercel.app/';
function init() { if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: 'https://f24-boost-default-rtdb.firebaseio.com' }); }
async function tokensFor(db, uids) {
  const out = [];
  for (const uid of uids) { const s = await db.ref('fcmTokens/' + uid).once('value'); s.forEach(t => { const v = t.val(); if (v && v.token) out.push({ uid, k: t.key, token: v.token }); }); }
  return out;
}
async function send(db, tokens, data) {
  let sent = 0, failed = 0; const bad = [];
  for (let i = 0; i < tokens.length; i += 500) {
    const chunk = tokens.slice(i, i + 500);
    const r = await admin.messaging().sendEachForMulticast({ tokens: chunk.map(t => t.token), data, webpush: { headers: { Urgency: 'high', TTL: '2419200' } } });
    r.responses.forEach((x, k) => { if (x.success) sent++; else { failed++; if (/not-registered|invalid-argument|invalid-registration/.test((x.error && x.error.code) || '')) bad.push(chunk[k]); } });
  }
  for (const b of bad) await db.ref(`fcmTokens/${b.uid}/${b.k}`).remove();
  return { sent, failed };
}
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    init(); const db = admin.database();
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const logo = (await db.ref('branding/logoUrl').once('value')).val();
    const icon = (logo && /^https:\/\//.test(logo) && !/image2url/.test(logo)) ? logo : APP + 'assets/f24-icon-192.png';
    let rec, ref, uids;
    if (b.type === 'notification') { ref = db.ref('notifications/' + b.id); rec = (await ref.once('value')).val(); uids = rec && [rec.userId]; }
    else if (b.type === 'broadcast') { ref = db.ref('push_broadcasts/' + b.id); rec = (await ref.once('value')).val(); uids = rec && rec.userIds; }
    else return res.status(400).json({ error: 'bad type' });
    if (!rec) return res.status(404).json({ error: 'not found' });
    if (rec.pushed || rec.status === 'sent') return res.status(200).json({ ok: true, sent: 0, failed: 0, skipped: true });
    await ref.update({ pushed: true });
    if (uids === 'all') { const s = await db.ref('fcmTokens').once('value'); uids = Object.keys(s.val() || {}); }
    const tokens = await tokensFor(db, uids || []);
    const data = { title: String(rec.title || 'F24 Boost'), body: String(rec.message || ''), icon, image: /^https:\/\//.test(rec.image || '') ? rec.image : '', url: APP + (rec.link || ''), tag: 'n' + (rec.timestamp || rec.ts || Date.now()) };
    const r = tokens.length ? await send(db, tokens, data) : { sent: 0, failed: 0 };
    await ref.update({ status: 'sent', sent: r.sent, failed: r.failed, sentAt: Date.now() });
    res.status(200).json({ ok: true, ...r });
  } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
};
