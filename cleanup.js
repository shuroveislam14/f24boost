// Automatic + manual data clean-up.
//   * Vercel cron (daily) calls GET /api/cleanup  (Authorization: Bearer CRON_SECRET)
//   * the admin panel calls POST /api/cleanup { adminKey, adminPass, dryRun, config }
// Retention settings live in settings/retention (edited in the admin panel -> "ডেটা ক্লিন-আপ").
// Safe rules: pending submissions are NEVER deleted; wallet/transaction records are never touched;
// before an approved submission is deleted, a permanent "done" marker is stored on the user
// (users/{uid}/doneProjects/{projectId}) so the finished task can never reappear for that user.
const admin = require('firebase-admin');
const crypto = require('crypto');

const DB_URL = 'https://f24-boost-default-rtdb.firebaseio.com';
const DEFAULTS = { enabled: true, submissionsDays: 3, projectsDays: 7, notificationsDays: 7, broadcastsDays: 7, resetsDays: 7 };
const DAY = 864e5;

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
function clampDays(v, d) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : d; }
function cleanConfig(c) {
  c = c || {};
  return {
    enabled: c.enabled !== false,
    submissionsDays: clampDays(c.submissionsDays, DEFAULTS.submissionsDays),
    projectsDays: clampDays(c.projectsDays, DEFAULTS.projectsDays),
    notificationsDays: clampDays(c.notificationsDays, DEFAULTS.notificationsDays),
    broadcastsDays: clampDays(c.broadcastsDays, DEFAULTS.broadcastsDays),
    resetsDays: clampDays(c.resetsDays, DEFAULTS.resetsDays)
  };
}

async function buildPlan(db, cfg) {
  const now = Date.now();
  const [subsS, projS, notS, bcS, rsS] = await Promise.all([
    db.ref('submissions').once('value'), db.ref('projects').once('value'), db.ref('notifications').once('value'),
    db.ref('push_broadcasts').once('value'), db.ref('password_reset_requests').once('value')
  ]);
  const subs = subsS.val() || {}, projs = projS.val() || {};
  const plan = { submissions: new Set(), projects: new Set(), notifications: [], broadcasts: [], resets: [], doneMarks: {} };

  const cutS = now - cfg.submissionsDays * DAY, cutP = now - cfg.projectsDays * DAY;
  const byProject = {};
  for (const [k, s] of Object.entries(subs)) {
    if (!s) continue;
    const t = Number(s.approvedAt || s.submittedAt || 0);
    const info = byProject[s.projectId] || (byProject[s.projectId] = { pending: 0, last: 0, keys: [] });
    info.keys.push(k); info.last = Math.max(info.last, t);
    if (s.status === 'pending') { info.pending++; continue; }                 // never delete pending work
    if ((s.status === 'approved' || s.status === 'rejected') && t && t < cutS) plan.submissions.add(k);
  }
  // finished projects (nobody can work on them any more) -> removed together with their reviewed submissions
  for (const [pid, p] of Object.entries(projs)) {
    if (!p) continue;
    const finished = ['completed', 'closed', 'rejected'].includes(p.status) || (p.status === 'live' && Number(p.participants) > 0 && Number(p.remaining) <= 0);
    if (!finished) continue;
    const info = byProject[pid] || { pending: 0, last: 0, keys: [] };
    if (info.pending > 0) continue;
    const last = Math.max(info.last, Number(p.approvedAt || 0), Number(p.timestamp || 0));
    if (last && last < cutP) { plan.projects.add(pid); info.keys.forEach(k => plan.submissions.add(k)); }
  }
  // permanent "done" markers for approved submissions that are about to disappear
  for (const k of plan.submissions) {
    const s = subs[k];
    if (s && s.status === 'approved' && s.userId && s.projectId) plan.doneMarks[`users/${s.userId}/doneProjects/${s.projectId}`] = Number(s.approvedAt || s.submittedAt || now);
  }
  const cutN = now - cfg.notificationsDays * DAY, cutNunread = now - cfg.notificationsDays * 3 * DAY;
  Object.entries(notS.val() || {}).forEach(([k, n]) => { if (!n) return; const t = Number(n.timestamp || 0); if (t && (n.read ? t < cutN : t < cutNunread)) plan.notifications.push(k); });
  const cutB = now - cfg.broadcastsDays * DAY;
  Object.entries(bcS.val() || {}).forEach(([k, b]) => { if (!b) return; const t = Number(b.sentAt || b.ts || b.timestamp || 0); if (t && t < cutB) plan.broadcasts.push(k); });
  const cutR = now - cfg.resetsDays * DAY;
  Object.entries(rsS.val() || {}).forEach(([k, r]) => { if (!r) return; const t = Number(r.createdAt || 0); if ((r.status === 'approved' || r.status === 'rejected') && t && t < cutR) plan.resets.push(k); });
  return plan;
}
async function applyPlan(db, plan) {
  const ups = Object.assign({}, plan.doneMarks);
  plan.submissions.forEach(k => { ups['submissions/' + k] = null; });
  plan.projects.forEach(k => { ups['projects/' + k] = null; });
  plan.notifications.forEach(k => { ups['notifications/' + k] = null; });
  plan.broadcasts.forEach(k => { ups['push_broadcasts/' + k] = null; });
  plan.resets.forEach(k => { ups['password_reset_requests/' + k] = null; });
  // done markers first (so a task never reappears), then deletions, in small multi-path batches
  const marks = Object.entries(plan.doneMarks), dels = Object.entries(ups).filter(([k]) => !(k in plan.doneMarks));
  for (let i = 0; i < marks.length; i += 400) await db.ref().update(Object.fromEntries(marks.slice(i, i + 400)));
  for (let i = 0; i < dels.length; i += 400) await db.ref().update(Object.fromEntries(dels.slice(i, i + 400)));
}
const counts = p => ({ submissions: p.submissions.size, projects: p.projects.size, notifications: p.notifications.length, broadcasts: p.broadcasts.length, resets: p.resets.length });

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    init(); const db = admin.database();
    let cfg, dry = false, manual = false;
    if (req.method === 'GET') {                                                   // Vercel cron
      if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).json({ ok: false, error: 'unauthorized' });
      cfg = cleanConfig((await db.ref('settings/retention').once('value')).val());
      if (!cfg.enabled) return res.status(200).json({ ok: true, skipped: 'auto clean-up is switched off' });
    } else if (req.method === 'POST') {                                           // admin panel
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const strict = process.env.REQUIRE_ADMIN_AUTH === '1';
      if (strict && !(await isAdmin(db, b))) return res.status(401).json({ ok: false, error: 'admin login required' });
      manual = true; dry = !!b.dryRun;
      // without admin login the server only ever applies the SAVED policy (settings/retention) — a caller cannot choose "1 day"
      cfg = cleanConfig(strict && b.config ? b.config : (await db.ref('settings/retention').once('value')).val());
    } else return res.status(405).json({ error: 'GET or POST only' });

    const plan = await buildPlan(db, cfg);
    const c = counts(plan);
    if (!dry) {
      await applyPlan(db, plan);
      await db.ref('settings/retentionLast').set({ at: Date.now(), by: manual ? 'admin' : 'auto', counts: c });
    }
    return res.status(200).json({ ok: true, dryRun: dry, config: cfg, counts: c });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e.message || e) });
  }
};
