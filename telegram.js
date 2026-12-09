// Telegram bot webhook: /start shows a button that opens F24 Boost as a Mini App.
// Setup (once): set env TELEGRAM_BOT_TOKEN (and optionally TELEGRAM_WEBHOOK_SECRET), then open in a browser:
//   https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://f24boostmicrotask.vercel.app/api/telegram&secret_token=<TELEGRAM_WEBHOOK_SECRET>
// Pressing /start in the bot is also what lets the bot send notification messages to the user.
const APP = (process.env.APP_URL || 'https://f24boostmicrotask.vercel.app/').replace(/\/?$/, '/');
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
      const msg = text.startsWith('/start')
        ? '👋 Welcome to F24 Boost!\nComplete small tasks and earn dollars.\n\nTap the button to open the app. Notifications (new tasks, approvals, payments) will arrive here in this chat.'
        : 'Tap the button to open F24 Boost.';
      await fetch('https://api.telegram.org/bot' + T + '/sendMessage', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: msg, reply_markup: { inline_keyboard: [[{ text: '🚀 Open F24 Boost', web_app: { url: APP } }]] } })
      });
    }
  } catch (e) { /* always answer 200 so Telegram does not retry */ }
  res.status(200).send('ok');
};
