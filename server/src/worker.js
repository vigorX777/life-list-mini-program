const { createPool, withTransaction } = require('./db')
const { shouldRetry } = require('./domain')
const { createWechatClient } = require('./wechat')

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

function requiredReminderConfig(env = process.env) {
  const config = {
    templateId: env.REMINDER_TEMPLATE_ID || '', titleKey: env.REMINDER_TITLE_KEY || '',
    dateKey: env.REMINDER_DATE_KEY || '', spaceKey: env.REMINDER_SPACE_KEY || '',
    miniprogramState: env.MINIPROGRAM_STATE || 'formal',
  }
  const missing = ['templateId', 'titleKey', 'dateKey'].filter((key) => !config[key] || config[key].startsWith('<'))
  return { ...config, valid: missing.length === 0, missing }
}
function pad(value) { return String(value).padStart(2, '0') }
function chinaDateTime(value) {
  const date = new Date(new Date(value).getTime() + 8 * 60 * 60 * 1000)
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}
function truncate(value, max) { return Array.from(String(value || '')).slice(0, max).join('') }
function templateData(row, config) {
  const data = {
    [config.titleKey]: { value: truncate(row.item_title, 20) },
    [config.dateKey]: { value: chinaDateTime(row.scheduled_at) },
  }
  if (config.spaceKey) data[config.spaceKey] = { value: truncate(row.space_name, 20) }
  return data
}

async function cleanup(db) {
  await db.query("UPDATE invites SET status='expired' WHERE status='active' AND expires_at<=now()")
  await db.query("UPDATE reminders SET status='expired',updated_at=now() WHERE status='pending_confirmation' AND scheduled_at<=now()")
  await db.query("UPDATE reminders SET status='delivery_unknown',last_error_code='worker_interrupted',updated_at=now() WHERE status='sending' AND locked_at<now()-interval '5 minutes'")
  const items = await db.query("DELETE FROM items WHERE id IN (SELECT id FROM items WHERE deleted_at<now()-interval '30 days' LIMIT 100) RETURNING id")
  const spaces = await db.query("DELETE FROM spaces WHERE id IN (SELECT id FROM spaces WHERE type='shared' AND deleted_at<now()-interval '30 days' LIMIT 10) RETURNING id")
  return { items: items.rowCount, spaces: spaces.rowCount }
}

async function claimOne(db) {
  return withTransaction(db, async (client) => {
    const result = await client.query(`
      WITH candidate AS (
        SELECT id FROM reminders
        WHERE status='scheduled' AND scheduled_at<=now() AND (next_attempt_at IS NULL OR next_attempt_at<=now())
        ORDER BY scheduled_at FOR UPDATE SKIP LOCKED LIMIT 1
      )
      UPDATE reminders r SET status='sending',locked_at=now(),updated_at=now()
      FROM candidate WHERE r.id=candidate.id RETURNING r.*
    `)
    return result.rows[0] || null
  })
}

async function dispatchOne(db, wechat, config, reminder) {
  const context = await db.query(`
    SELECT r.*,i.title item_title,i.status item_status,i.deleted_at item_deleted_at,
      s.name space_name,s.deleted_at space_deleted_at,u.openid,
      EXISTS(SELECT 1 FROM memberships m WHERE m.space_id=r.space_id AND m.user_id=r.recipient_user_id AND m.status='active') member_active
    FROM reminders r JOIN items i ON i.id=r.item_id JOIN spaces s ON s.id=r.space_id JOIN users u ON u.id=r.recipient_user_id
    WHERE r.id=$1
  `, [reminder.id])
  const row = context.rows[0]
  let invalidReason = ''
  if (!row || row.item_deleted_at) invalidReason = 'item_deleted'
  else if (row.item_status !== 'pending') invalidReason = 'item_completed'
  else if (row.space_deleted_at) invalidReason = 'space_deleted'
  else if (!row.member_active) invalidReason = 'membership_inactive'
  if (invalidReason) {
    await db.query("UPDATE reminders SET status='cancelled',cancelled_reason=$1,updated_at=now() WHERE id=$2 AND status='sending'", [invalidReason, reminder.id])
    return { status: 'cancelled', reason: invalidReason }
  }
  const attemptCount = Number(reminder.attempt_count) + 1
  const delivery = await wechat.sendReminder({
    openid: row.openid, templateId: config.templateId, page: `pages/item-detail/index?id=${reminder.item_id}`,
    miniprogramState: config.miniprogramState, data: templateData(row, config),
  })
  if (delivery.ok) {
    await db.query("UPDATE reminders SET status='sent',sent_at=now(),attempt_count=$1,message_id=$2,updated_at=now() WHERE id=$3 AND status='sending'", [attemptCount, delivery.messageId, reminder.id])
    return { status: 'sent' }
  }
  if (delivery.kind === 'ambiguous') {
    await db.query("UPDATE reminders SET status='delivery_unknown',attempt_count=$1,last_error_code=$2,updated_at=now() WHERE id=$3 AND status='sending'", [attemptCount, delivery.code, reminder.id])
    return { status: 'delivery_unknown' }
  }
  const retry = shouldRetry({ kind: delivery.kind, attemptCount, scheduledAt: reminder.scheduled_at })
  await db.query(`UPDATE reminders SET status=$1,attempt_count=$2,next_attempt_at=$3,failed_at=$4,last_error_code=$5,updated_at=now()
    WHERE id=$6 AND status='sending'`, [retry ? 'scheduled' : 'failed', attemptCount, retry ? new Date(Date.now() + 5 * 60 * 1000) : null, retry ? null : new Date(), delivery.code, reminder.id])
  return { status: retry ? 'retry_scheduled' : 'failed' }
}

async function runWorkerCycle({ db, wechat, env = process.env }) {
  const purged = await cleanup(db)
  const config = requiredReminderConfig(env)
  if (!config.valid) return { ok: false, code: 'CONFIG_REQUIRED', missing: config.missing, purged }
  const results = []
  for (let count = 0; count < 100; count += 1) {
    const reminder = await claimOne(db)
    if (!reminder) break
    results.push(await dispatchOne(db, wechat, config, reminder))
  }
  return { ok: true, scanned: results.length, purged, results }
}

async function startWorker() {
  const db = createPool()
  const wechat = createWechatClient()
  const interval = Math.max(5000, Number(process.env.WORKER_INTERVAL_MS || 15000))
  let stopping = false
  const stop = async () => { stopping = true; await db.end() }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  while (!stopping) {
    try {
      const result = await runWorkerCycle({ db, wechat })
      if (!result.ok && result.code !== 'CONFIG_REQUIRED') console.error('worker-cycle-failed', { code: result.code })
    } catch (error) {
      console.error('worker-cycle-failed', { code: error.code || '', message: error.message })
    }
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

if (require.main === module) startWorker().catch((error) => { console.error('worker-start-failed', { message: error.message }); process.exitCode = 1 })

module.exports = { chinaDateTime, cleanup, dispatchOne, requiredReminderConfig, runWorkerCycle, templateData }
