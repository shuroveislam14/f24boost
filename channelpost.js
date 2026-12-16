// POST /api/channelpost — Telegram চ্যানেলে কাজের পোস্ট (সার্ভার থেকে; বট টোকেন কখনও ব্রাউজারে/ডেটাবেসে থাকে না)
// Body: { projectId, adminKey, adminPass }  অথবা  { test: true, adminKey, adminPass }
// Env: TELEGRAM_BOT_TOKEN, FIREBASE_SERVICE_ACCOUNT, APP_URL (optional), REQUIRE_ADMIN_AUTH (optional)
// সেটিং: settings/channelPost = { enabled, channelUsername | channelId, postTemplate, autoPostOnApprove }
// নিরাপত্তা: * কাজ শুধু live + অ্যাডমিন-অ্যাপ্রুভড হলেই পোস্ট হয়  * প্রতিটি কাজ মাত্র একবার (atomic লক)  * টেস্ট পোস্ট ১০ সেকেন্ডে একবার
const admin = require('firebase-admin');
const crypto = require('crypto');
const APP = (process.env.APP_URL || 'https://f24boost.vercel.app/').replace(/\/?$/, '/');
const DB_URL = 'https://f24-boost-default-rtdb.firebaseio.com';
const DEFAULT_TPL = '🎯 নতুন কাজ এসেছে!\n\n📌 {title}\n💰 রিওয়ার্ড: ${reward}\n📱 প্ল্যাটফর্ম: {platform}\n🔗 কাজ দেখুন: {url}';

function init() {
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: DB_URL });
}
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
async function isAdmin(db, b) {
  const key = String(b.adminKey || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || !b.adminPass) return false;
  const a = (await db.ref('admins/' + key).once('value')).val();
  return !!(a && a.password && eq(a.password, b.adminPass));
}
async function tg(token, chat, text, url) {
  const body = { chat_id: chat, text: String(text).slice(0, 4000), disable_web_page_preview: false };
  if (url) body.reply_markup = { inline_keyboard: [[{ text: '🚀 কাজ শুরু করুন', url }]] };
  const r = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: !!(j && j.ok), error: (j && j.description) || ('HTTP ' + r.status) };
}
const fill = (t, p, url) => String(t || DEFAULT_TPL)
  .replace(/\{title\}/g, p.title || 'কাজ').replace(/\{reward\}/g, p.reward != null ? p.reward : '0')
  .replace(/\{platform\}/g, p.platform || '').replace(/\{url\}/g, url)
  .replace(/\{slots\}/g, p.remaining != null ? p.remaining : (p.participants || p.totalTasks || '0'));

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  const T = process.env.TELEGRAM_BOT_TOKEN;
  if (!T) return res.status(200).json({ ok: false, error: 'Vercel-এ TELEGRAM_BOT_TOKEN সেট করা নেই' });
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return res.status(200).json({ ok: false, error: 'FIREBASE_SERVICE_ACCOUNT সেট করা নেই' });
  let locked = null;
  try {
    init(); const db = admin.database();
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (process.env.REQUIRE_ADMIN_AUTH === '1' && !(await isAdmin(db, b))) return res.status(401).json({ ok: false, error: 'admin login required' });
    const cref = db.ref('settings/channelPost');
    const cfg = (await cref.once('value')).val() || {};
    const chat = cfg.channelUsername ? '@' + String(cfg.channelUsername).replace(/^@/, '') : String(cfg.channelId || '');
    if (!chat) return res.status(200).json({ ok: false, error: 'চ্যানেল Username বা ID সেভ করা নেই' });

    if (b.test) {
      const last = Number(cfg.lastTestAt || 0);
      if (Date.now() - last < 10000) return res.status(429).json({ ok: false, error: '১০ সেকেন্ড পরে আবার চেষ্টা করুন' });
      await cref.update({ lastTestAt: Date.now() });
      const r = await tg(T, chat, '🧪 F24 Boost টেস্ট পোস্ট\n\nসিস্টেম কাজ করছে! ✅', APP);
      await cref.update(r.ok ? { lastError: '' } : { lastError: r.error });
      return res.status(200).json(r.ok ? { ok: true } : { ok: false, error: r.error });
    }

    if (cfg.enabled === false || cfg.autoPostOnApprove === false) return res.status(200).json({ ok: true, skipped: 'চ্যানেল পোস্টিং বন্ধ' });
    const id = String(b.projectId || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return res.status(400).json({ ok: false, error: 'bad projectId' });
    const pref = db.ref('projects/' + id);
    const p = (await pref.once('value')).val();
    if (!p) return res.status(404).json({ ok: false, error: 'project not found' });
    if (p.status !== 'live' || p.hidden || !p.approvedAt) return res.status(409).json({ ok: false, error: 'কাজটি এখনও অ্যাপ্রুভড/লাইভ নয় — পোস্ট হয়নি' });
    const lock = await pref.child('channelPostedAt').transaction(v => (v ? undefined : Date.now()));
    if (!lock.committed) return res.status(200).json({ ok: true, skipped: 'আগেই পোস্ট হয়েছে' });
    locked = pref;
    const url = APP + 'task/' + id;
    const r = await tg(T, chat, fill(cfg.postTemplate, p, url), url);
    if (!r.ok) { await locked.child('channelPostedAt').remove(); locked = null; await cref.update({ lastError: r.error }); return res.status(200).json({ ok: false, error: r.error }); }
    locked = null;
    await cref.update({ lastPostAt: Date.now(), lastPostProjectId: id, lastError: '', totalPosted: admin.database.ServerValue.increment(1) });
    return res.status(200).json({ ok: true });
  } catch (e) {
    if (locked) { try { await locked.child('channelPostedAt').remove(); } catch (x) {} }
    return res.status(500).json({ ok: false, error: String(e.message || e) });
  }
};
