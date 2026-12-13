// GET /api/health — diagnostics for the admin panel (never returns secret values).
const admin = require('firebase-admin');
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Cache-Control', 'no-store');
  const E = process.env, env = { FIREBASE_SERVICE_ACCOUNT: !!E.FIREBASE_SERVICE_ACCOUNT, TELEGRAM_BOT_TOKEN: !!E.TELEGRAM_BOT_TOKEN, GEMINI_API_KEY: !!E.GEMINI_API_KEY, CRON_SECRET: !!E.CRON_SECRET };
  const h = { ok: true, env, firebase: 'not configured', vapidKeySaved: false, pushDevices: 0, pushUsers: 0, hints: [] };
  try {
    if (env.FIREBASE_SERVICE_ACCOUNT) {
      if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(E.FIREBASE_SERVICE_ACCOUNT)), databaseURL: 'https://f24-boost-default-rtdb.firebaseio.com' });
      const db = admin.database();
      const c = (await db.ref('settings/pushConfig').once('value')).val() || {};
      h.vapidKeySaved = String(c.vapidKey || '').length > 40;
      const t = (await db.ref('fcmTokens').once('value'));
      t.forEach(u => { h.pushUsers++; u.forEach(() => { h.pushDevices++; }); });
      h.firebase = 'connected';
    }
  } catch (e) { h.firebase = String(e.message || e).slice(0, 120); }
  if (!env.FIREBASE_SERVICE_ACCOUNT) h.hints.push('Vercel → Settings → Environment Variables-এ FIREBASE_SERVICE_ACCOUNT যোগ করে Redeploy করুন।');
  if (!h.vapidKeySaved) h.hints.push('অ্যাডমিনে Push কনফিগে VAPID public key সেভ না করলে কোনো নোটিফিকেশন যাবে না।');
  if (!env.CRON_SECRET) h.hints.push('CRON_SECRET না থাকলে অটো ক্লিন-আপ ও inactive রিমাইন্ডার চলবে না।');
  if (h.pushDevices === 0) h.hints.push('এখনো কোনো ডিভাইস Allow দেয়নি — ইউজারকে লগইন করে Notification Allow দিতে হবে।');
  res.status(200).json(h);
};
