// Telegram bot webhook: /start shows a button that opens F24 Boost as a Mini App.
// "/start <uid>" (deep link t.me/<bot>?start=<uid>) also saves the user's Telegram chat id, so deliver.js can message them.
// Setup (once): set env TELEGRAM_BOT_TOKEN (and optionally TELEGRAM_WEBHOOK_SECRET), then open in a browser:
//   https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<your-domain>/api/telegram&secret_token=<TELEGRAM_WEBHOOK_SECRET>
const admin = require('firebase-admin');
const APP = (process.env.APP_URL || 'https://f24boost.vercel.app/').replace(/\/?$/, '/');
const DB_URL = 'https://f24-boost-default-rtdb.firebaseio.com';

// চ্যাট আইডি সেভ: শুধু তখনই লিখবে যদি ইউজারের আগে কোনো telegramId না থাকে (অন্যের uid দিয়ে হাইজ্যাক ঠেকাতে)
async function saveChat(uid, m) {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT || !/^[A-Za-z0-9_-]{1,64}$/.test(uid)) return;
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)), databaseURL: DB_URL });
  const ref = admin.database().ref('users/' + uid);
  const u = (await ref.once('value')).val();
  if (!u) return;
  const chatId = String(m.chat.id), from = m.from || {};
  if (u.telegramId && String(u.telegramId) !== chatId) return;
  await ref.update({ telegramId: chatId, tgName: String(from.username || '').slice(0, 60), tgAllowed: true });
}

module.exports = async (req, res) => {
  const T = process.env.TELEGRAM_BOT_TOKEN;
  if (req.method !== 'POST' || !T) return res.status(200).send('ok');
  const S = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (S && req.headers['x-telegram-bot-api-secret-token'] !== S) return res.status(401).send('unauthorized');
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const m = body.message; const chat = m && m.chat && m.chat.id;
    if (chat) {
      const text = (m.text || '').trim();
      let saved = false;
      if (text.startsWith('/start')) {
        const uid = text.split(/\s+/)[1];
        if (uid) { try { await saveChat(uid, m); saved = true; } catch (e) { /* চ্যাট আইডি সেভ ব্যর্থ হলেও বাটন পাঠানো হবে */ } }
      }
      const msg = text.startsWith('/start')
        ? '👋 F24 Boost-এ স্বাগতম!\nছোট ছোট কাজ করে ডলার আয় করুন।\n\nনিচের বাটনে চাপ দিয়ে অ্যাপ খুলুন। নতুন কাজ, অ্যাপ্রুভ ও পেমেন্টের নোটিফিকেশন এখানেই পাবেন।' + (saved ? '\n\n✅ আপনার অ্যাকাউন্ট সংযুক্ত হয়েছে।' : '')
        : 'F24 Boost খুলতে নিচের বাটনে চাপ দিন।';
      await fetch('https://api.telegram.org/bot' + T + '/sendMessage', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: msg, reply_markup: { inline_keyboard: [[{ text: '🚀 F24 Boost খুলুন', web_app: { url: APP } }]] } })
      });
    }
  } catch (e) { /* always answer 200 so Telegram does not retry */ }
  res.status(200).send('ok');
};
