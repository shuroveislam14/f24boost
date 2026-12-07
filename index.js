const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
admin.initializeApp();
const db = admin.database();

async function requireAdmin(uid) {
  if (!uid) throw new HttpsError("unauthenticated", "লগইন প্রয়োজন");
  const s = await db.ref(`admins/${uid}`).get();
  if (!s.exists()) throw new HttpsError("permission-denied", "Admin অনুমতি নেই");
}

// Admin approves a task. Notifications must be sent only after this operation.
exports.approveTask = onCall(async (request) => {
  await requireAdmin(request.auth && request.auth.uid);
  const { taskId } = request.data || {};
  if (!taskId || typeof taskId !== "string") throw new HttpsError("invalid-argument", "taskId প্রয়োজন");
  const taskRef = db.ref(`tasks/${taskId}`);
  let approved = false;
  await taskRef.transaction(task => {
    if (!task || task.status !== "pending_admin") return;
    approved = true;
    return { ...task, status: "live", approvedAt: Date.now(), approvedBy: request.auth.uid };
  });
  if (!approved) return { ok: false, message: "কাজটি pending_admin অবস্থায় নেই" };
  await db.ref("notificationQueue").push({
    type: "new_task", taskId, createdAt: Date.now(), status: "pending"
  });
  return { ok: true };
});

// Public aggregate: values are computed server-side, never supplied by the browser.
exports.refreshPublicStats = onSchedule("every 60 minutes", async () => {
  const [usersSnap, tasksSnap, txSnap, subsSnap] = await Promise.all([
    db.ref("users").get(), db.ref("tasks").get(),
    db.ref("transactions").get(), db.ref("submissions").get()
  ]);
  let totalUsers=0, activeUsers=0, workingToday=0, completedTasks=0;
  let totalEarnedBDT=0, totalWithdrawnBDT=0;
  const now = new Date();
  const dayKey = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka"}).format(now);
  const activeCutoff = Date.now()-30*60*1000;
  usersSnap.forEach(c=>{
    totalUsers++;
    const u=c.val()||{};
    if (Number(u.lastActiveAt||0)>=activeCutoff) activeUsers++;
    if (u.lastWorkDate===dayKey) workingToday++;
  });
  tasksSnap.forEach(c=>{ const t=c.val()||{}; if(t.status==="completed") completedTasks += Number(t.completedCount||1); });
  subsSnap.forEach(c=>{ const s=c.val()||{}; if(s.status==="approved"||s.status==="complete") completedTasks++; });
  txSnap.forEach(c=>{
    const t=c.val()||{};
    const amount=Number(t.amountBDT ?? (t.currency==="BDT"?t.amount:0) ?? 0);
    if (!Number.isFinite(amount) || amount<=0) return;
    if (["task_reward","earning","credit"].includes(t.type) && t.status!=="reversed") totalEarnedBDT+=amount;
    if (t.type==="withdraw" && t.status==="paid") totalWithdrawnBDT+=amount;
  });
  await db.ref("publicStats").set({
    totalUsers,activeUsers,workingToday,completedTasks,
    totalEarnedBDT:Number(totalEarnedBDT.toFixed(2)),
    totalWithdrawnBDT:Number(totalWithdrawnBDT.toFixed(2)),
    updatedAt:Date.now(),dayKey
  });
});

// Clean up only expired/exhausted LIVE tasks; keep submission/audit history.
exports.cleanupTasks = onSchedule("every 6 hours", async () => {
  const snap=await db.ref("tasks").get(), updates={}, now=Date.now();
  snap.forEach(c=>{
    const t=c.val()||{};
    const expired=Number(t.deadline||t.expiresAt||0)>0 && Number(t.deadline||t.expiresAt)<now;
    const exhausted=Number(t.slotsLeft)===0;
    if(t.status==="live" && (expired||exhausted)){
      updates[`tasks/${c.key}/status`]="closed";
      updates[`tasks/${c.key}/closedAt`]=now;
      updates[`tasks/${c.key}/closeReason`]=expired?"expired":"slots_exhausted";
    }
  });
  if(Object.keys(updates).length) await db.ref().update(updates);
});
