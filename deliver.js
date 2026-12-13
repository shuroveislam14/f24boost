// POST /api/deliver  — delivers an EXISTING notification / broadcast record (written by the admin panel)
// as (1) FCM web push (works with the site closed / screen off) and (2) Telegram bot messages.
// Safety rules enforced HERE on the server (not in the browser):
//   * (optional) caller must be a real admin when env REQUIRE_ADMIN_AUTH=1 (adminKey + adminPass checked against admins/{adminKey})
//   * a record is delivered only once (atomic "pushed" flag)
//   * a record linked to a project (projectId) is delivered ONLY if that project is live (admin-approved)
// Env vars: FIREBASE_SERVICE_ACCOUNT (JSON), APP_URL (optional), TELEGRAM_BOT_TOKEN (optional)
const admin = require('firebase-admin');
const crypto = require('crypto');

const APP = (process.env.APP_URL || 'https://f24boostmicrotask.vercel.app/').replace(/\/?$/, '/');
const DB_URL = 'https://f24-boost-default-rtdb.firebaseio.com';

function init() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: DB_URL });
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
async function isAdmin(db, b) {
  const key = String(b.adminKey || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || !b.adminPass) return false;
  const a = (await db.ref('admins/' + key).once('value')).val();
  return !!(a && a.password && safeEq(a.password, b.adminPass));
}
async function tokensFor(db, uids) {
  const out = [];
  for (const uid of uids) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(uid))) continue;
    const s = await db.ref('fcmTokens/' + uid).once('value');
    s.forEach(t => { const v = t.val(); if (v && v.token) out.push({ uid, k: t.key, token: v.token }); });
  }
  return out;
}
async function sendFcm(db, tokens, data) {
  let sent = 0, failed = 0; const bad = [];
  for (let i = 0; i < tokens.length; i += 500) {
    const chunk = tokens.slice(i, i + 500);
    const r = await admin.messaging().sendEachForMulticast({
      tokens: chunk.map(t => t.token), data,
      android: { priority: 'high', ttl: 2419200000 },
      webpush: { headers: { Urgency: 'high', TTL: '2419200' } }
    });
    r.responses.forEach((x, k) => {
      if (x.success) sent++;
      else { failed++; if (/not-registered|invalid-argument|invalid-registration/.test((x.error && x.error.code) || '')) bad.push(chunk[k]); }
    });
  }
  for (const b of bad) await db.ref(`fcmTokens/${b.uid}/${b.k}`).remove();
  return { sent, failed };
}
// Telegram: only users who pressed Allow inside the Mini App (users/{uid}/tgAllowed + telegramId)
async function sendTelegram(db, uids, title, message, url) {
  const T = process.env.TELEGRAM_BOT_TOKEN; if (!T) return { tgSent: 0, tgFailed: 0 };
  let list = [];
  if (uids === 'all') {
    const s = (await db.ref('users').once('value')).val() || {};
    list = Object.entries(s).filter(([, u]) => u && u.telegramId && u.tgAllowed).map(([uid, u]) => ({ uid, id: u.telegramId }));
  } else {
    for (const uid of uids) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(uid))) continue;
      const u = (await db.ref('users/' + uid).once('value')).val();
      if (u && u.telegramId && u.tgAllowed) list.push({ uid, id: u.telegramId });
    }
  }
  let tgSent = 0, tgFailed = 0; const started = Date.now();
  const text = (title ? title + '\n' : '') + (message || '');
  for (let i = 0; i < list.length; i += 25) {
    if (Date.now() - started > Number(process.env.TG_BUDGET_MS || 8000)) { tgFailed += list.length - i; break; }   // stay inside the function time limit (raise TG_BUDGET_MS if your plan allows longer functions)
    const chunk = list.slice(i, i + 25);
    await Promise.all(chunk.map(async c => {
      try {
        const r = await fetch('https://api.telegram.org/bot' + T + '/sendMessage', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: c.id, text: text.slice(0, 3900), reply_markup: { inline_keyboard: [[{ text: '🚀 Open F24 Boost', web_app: { url } }]] } })
        });
        if (r.ok) tgSent++;
        else { tgFailed++; if (r.status === 403) await db.ref('users/' + c.uid).update({ tgAllowed: false }); }   // user blocked the bot / never pressed Start
      } catch (e) { tgFailed++; }
    }));
    if (i + 25 < list.length) await sleep(1000);                                   // Telegram limit ≈ 30 msg/s
  }
  return { tgSent, tgFailed };
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  let locked = null;
  try {
    init(); const db = admin.database();
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    // The admin panel currently has no login. Set env REQUIRE_ADMIN_AUTH=1 on Vercel to demand an admin password again.
    if (process.env.REQUIRE_ADMIN_AUTH === '1' && !(await isAdmin(db, b))) return res.status(401).json({ ok: false, error: 'admin login required' });
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(b.id || ''))) return res.status(400).json({ ok: false, error: 'bad id' });

    let ref, rec;
    if (b.type === 'notification') ref = db.ref('notifications/' + b.id);
    else if (b.type === 'broadcast') ref = db.ref('push_broadcasts/' + b.id);
    else return res.status(400).json({ ok: false, error: 'bad type' });
    rec = (await ref.once('value')).val();
    if (!rec) return res.status(404).json({ ok: false, error: 'not found' });
    if (rec.pushed || rec.status === 'sent') return res.status(200).json({ ok: true, sent: 0, failed: 0, skipped: true });

    // --- approval gate: never announce a project that is not live ---
    if (rec.projectId) {
      const pid = String(rec.projectId);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(pid)) return res.status(400).json({ ok: false, error: 'bad projectId' });
      const p = (await db.ref('projects/' + pid).once('value')).val();
      if (!p || p.status !== 'live' || p.hidden || !p.approvedAt) return res.status(409).json({ ok: false, error: 'project is not approved yet — nothing was sent' });
      if (p.pushedAt) { await ref.update({ pushed: true, status: 'sent', skippedReason: 'project already announced' }); return res.status(200).json({ ok: true, sent: 0, failed: 0, skipped: true }); }
    }

    // atomic once-only lock
    const lock = await ref.child('pushed').transaction(v => (v ? undefined : true));
    if (!lock.committed) return res.status(200).json({ ok: true, sent: 0, failed: 0, skipped: true });
    locked = ref;   // released again if sending crashes, so the record can be retried

    let uids = rec.userIds !== undefined ? rec.userIds : [rec.userId];
    if (uids !== 'all' && !Array.isArray(uids)) uids = Object.values(uids || {});
    const logo = (await db.ref('branding/logoUrl').once('value')).val();
    const icon = (logo && /^https:\/\//.test(logo) && !/image2url/.test(logo)) ? logo : APP + 'assets/f24-icon-192.png';
    const link = String(rec.link || '').replace(/^\//, '');
    const url = APP + link;
    const data = {
      title: String(rec.title || 'F24 Boost'), body: String(rec.message || ''), icon,
      image: /^https:\/\//.test(rec.image || '') ? rec.image : '', url,
      tag: 'n' + (rec.timestamp || rec.ts || Date.now())
    };

    let fcm = { sent: 0, failed: 0 };
    let tokens = [];
    if (uids === 'all') { const s = await db.ref('fcmTokens').once('value'); s.forEach(u => { u.forEach(t => { const v = t.val(); if (v && v.token) tokens.push({ uid: u.key, k: t.key, token: v.token }); }); }); }
    else tokens = await tokensFor(db, uids);
    const seen = new Set(); tokens = tokens.filter(t => !seen.has(t.token) && seen.add(t.token));   // one device = one message
    if (tokens.length) fcm = await sendFcm(db, tokens, data);
    const tg = await sendTelegram(db, uids, data.title, data.body, url);

    await ref.update({ status: 'sent', sent: fcm.sent, failed: fcm.failed, tgSent: tg.tgSent, tgFailed: tg.tgFailed, sentAt: Date.now() });
    locked = null;
    if (rec.projectId) await db.ref('projects/' + rec.projectId).update({ pushedAt: Date.now() });
    return res.status(200).json({ ok: true, ...fcm, ...tg });
  } catch (e) {
    if (locked) { try { await locked.child('pushed').remove(); } catch (x) {} }
    return res.status(500).json({ ok: false, error: String(e.message || e) });
  }
};
