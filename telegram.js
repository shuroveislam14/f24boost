// POST /api/tglogin { initData }  ->  { ok, key }
// Telegram Mini App স্বয়ংক্রিয় লগইন: Telegram-এর সইকৃত initData যাচাই করে (HMAC, bot token দিয়ে),
// সেই Telegram আইডির সাথে যুক্ত ইউজারের key ফেরত দেয়। ব্রাউজার স্টোরেজ মুছে গেলেও ইউজারকে আবার লগইন করতে হয় না।
// Env: TELEGRAM_BOT_TOKEN, FIREBASE_SERVICE_ACCOUNT
const admin = require('firebase-admin');
const crypto = require('crypto');
const DB_URL = 'https://f24-boost-default-rtdb.firebaseio.com';
const MAX_AGE = 7 * 86400; // initData সর্বোচ্চ ৭ দিনের পুরনো হলে গ্রহণযোগ্য

function verify(initData, token) {
  const p = new URLSearchParams(String(initData || ''));
  const hash = p.get('hash'); if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  const a = Buffer.from(calc), b = Buffer.from(hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const age = Math.floor(Date.now() / 1000) - Number(p.get('auth_date') || 0);
  if (!(age >= 0 && age <= MAX_AGE)) return null;
  try { const u = JSON.parse(p.get('user') || '{}'); return u && u.id ? u : null; } catch (e) { return null; }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  const T = process.env.TELEGRAM_BOT_TOKEN;
  if (!T || !process.env.FIREBASE_SERVICE_ACCOUNT) return res.status(200).json({ ok: false, error: 'not configured' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const tg = verify(b.initData, T);
    if (!tg) return res.status(401).json({ ok: false, error: 'invalid telegram data' });
    if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: DB_URL });
    const db = admin.database(), id = String(tg.id);
    let key = (await db.ref('tgIndex/' + id).once('value')).val();
    if (!key) {
      // একবারের জন্য সব ইউজারের telegramId ইনডেক্স বানাও (পরে শুধু tgIndex থেকে পড়া হবে)
      const built = (await db.ref('tgIndexBuilt').once('value')).val();
      if (!built) {
        const users = (await db.ref('users').once('value')).val() || {};
        const idx = {}, best = {};
        for (const [uid, u] of Object.entries(users)) {
          if (!u || !u.telegramId) continue;
          const t = String(u.telegramId), act = Number(u.lastActiveAt || u.lastActive || 0);
          if (best[t] === undefined || act >= best[t]) { best[t] = act; idx[t] = uid; }
        }
        if (Object.keys(idx).length) await db.ref('tgIndex').update(idx);
        await db.ref('tgIndexBuilt').set(Date.now());
        key = idx[id] || null;
      }
    }
    if (!key || !/^[A-Za-z0-9_-]{1,64}$/.test(String(key))) return res.status(200).json({ ok: false, error: 'not linked' });
    const u = (await db.ref('users/' + key).once('value')).val();
    if (!u) return res.status(200).json({ ok: false, error: 'not linked' });
    if (u.blocked || u.isBlocked) return res.status(200).json({ ok: false, error: 'blocked' });
    return res.status(200).json({ ok: true, key });
  } catch (e) { return res.status(500).json({ ok: false, error: 'server error' }); }
};
