// Daily cron: reminds users inactive for 10+ days (max one reminder per 3 days). Needs env CRON_SECRET (Vercel sends it as Bearer).
const admin = require('firebase-admin');
const BAD = /not-registered|invalid-argument|invalid-registration/;
module.exports = async (req, res) => {
  if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  try {
    if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: 'https://f24-boost-default-rtdb.firebaseio.com' });
    const db = admin.database(), now = Date.now(), cutoff = now - 10 * 864e5;
    const APP = (process.env.APP_URL || 'https://f24boostmicrotask.vercel.app/').replace(/\/?$/, '/');
    const users = (await db.ref('users').once('value')).val() || {};
    const alltok = (await db.ref('fcmTokens').once('value')).val() || {};
    let logo = (await db.ref('branding/logoUrl').once('value')).val() || '';
    if (!/^https:\/\//.test(logo) || /image2url/.test(logo)) logo = APP + 'assets/f24-icon-192.png';
    const todo = [];
    for (const [uid, u] of Object.entries(users)) {
      if (!u) continue;
      const last = Number(u.lastActiveAt || u.lastActive || 0);
      if (!last || last > cutoff || (u.lastReminder || 0) > now - 3 * 864e5) continue;   // unknown activity = never nag
      const ts = Object.entries(alltok[uid] || {}).filter(([, x]) => x && x.token);
      if (ts.length) todo.push({ uid, ts });
    }
    let sent = 0;
    for (let i = 0; i < todo.length; i += 10) {
      await Promise.all(todo.slice(i, i + 10).map(async ({ uid, ts }) => {
        const r = await admin.messaging().sendEachForMulticast({
          tokens: ts.map(([, x]) => x.token),
          data: { title: 'আপনাকে মিস করছি! 👋', body: 'F24 Boost-এ নতুন কাজ আপনার অপেক্ষায়।', icon: logo, image: '', url: APP, tag: 'inactive' },
          android: { priority: 'normal' }, webpush: { headers: { Urgency: 'normal', TTL: '604800' } }
        });
        const up = { ['users/' + uid + '/lastReminder']: now };
        r.responses.forEach((x, k) => { if (!x.success && BAD.test((x.error && x.error.code) || '')) up['fcmTokens/' + uid + '/' + ts[k][0]] = null; });
        await db.ref().update(up); sent++;
      }));
    }
    res.status(200).json({ ok: true, reminded: sent });
  } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
};
