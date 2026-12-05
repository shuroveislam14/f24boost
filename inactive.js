// Daily cron (see vercel.json): reminds users who have not opened the app for 10+ days.
const admin = require('firebase-admin');
module.exports = async (req, res) => {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: 'https://f24-boost-default-rtdb.firebaseio.com' });
  const db = admin.database(), now = Date.now(), cutoff = now - 10 * 864e5;
  const users = (await db.ref('users').once('value')).val() || {};
  let logo = (await db.ref('branding/logoUrl').once('value')).val() || ''; if (!/^https:\/\//.test(logo) || /image2url/.test(logo)) logo = (process.env.APP_URL || 'https://f24boostmicrotask.vercel.app/') + 'assets/f24-icon-192.png';
  let sent = 0;
  for (const [uid, u] of Object.entries(users)) {
    if ((u.lastActive || 0) > cutoff || (u.lastReminder || 0) > now - 3 * 864e5) continue;
    const ts = (await db.ref('fcmTokens/' + uid).once('value')).val(); if (!ts) continue;
    const tokens = Object.values(ts).map(x => x.token).filter(Boolean); if (!tokens.length) continue;
    await admin.messaging().sendEachForMulticast({ tokens, data: { title: 'We miss you! 👋', body: 'New tasks and features are waiting for you on F24 Boost.', icon: logo, image: '', url: '/', tag: 'inactive' }, webpush: { headers: { Urgency: 'normal', TTL: '604800' } } });
    await db.ref('users/' + uid).update({ lastReminder: now }); sent++;
  }
  res.status(200).json({ ok: true, reminded: sent });
};
