// Telegram bot webhook: /start shows a button that opens F24 Boost as a Mini App.
// Setup: set env TELEGRAM_BOT_TOKEN, then open in a browser:
// https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://f24boostmicrotask.vercel.app/api/telegram
const APP = process.env.APP_URL || 'https://f24boostmicrotask.vercel.app/';
module.exports = async (req, res) => {
  const T = process.env.TELEGRAM_BOT_TOKEN;
  if (req.method !== 'POST' || !T) return res.status(200).send('ok');
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const m = body.message; const chat = m && m.chat && m.chat.id;
    if (chat) {
      const text = (m.text || '').trim();
      const payload = { chat_id: chat, text: text.startsWith('/start') ? '👋 Welcome to *F24 Boost*!\nComplete small tasks and earn dollars. Tap the button to open the app.' : 'Tap the button to open F24 Boost.', parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '🚀 Open F24 Boost', web_app: { url: APP } }]] } };
      await fetch('https://api.telegram.org/bot' + T + '/sendMessage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    }
  } catch (e) {}
  res.status(200).send('ok');
};
