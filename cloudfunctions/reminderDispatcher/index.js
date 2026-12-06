const cloud = require('wx-server-sdk')
const {
  buildTemplateData,
  classifyWechatError,
  requiredConfig,
  shouldRetry,
} = require('./lib/reminder')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

async function getOne(collection, id) {
  try {
    const result = await db.collection(collection).doc(id).get()
    return result.data
  } catch (error) {
    return null
  }
}

async function cancelReminder(reminderId, reason) {
  await db.collection('reminders').doc(reminderId).update({
    data: {
      status: 'cancelled',
      cancelledReason: reason,
      updatedAt: new Date(),
    },
  })
}

async function purgeExpiredTrash(timestamp) {
  const cutoff = new Date(timestamp.getTime() - TRASH_RETENTION_MS)
  const [items, spaces] = await Promise.all([
    db.collection('items').where({
      deletedAt: _.neq('').and(_.lte(cutoff)),
    }).limit(100).get(),
    db.collection('spaces').where({
      type: 'shared',
      deletedAt: _.neq('').and(_.lte(cutoff)),
    }).limit(10).get(),
  ])

  for (const item of items.data) {
    await db.collection('reminders').where({ itemId: item._id }).remove()
    await db.collection('items').doc(item._id).remove()
  }

  for (const space of spaces.data) {
    for (const collection of ['invites', 'reminders', 'activities', 'items', 'lists', 'memberships']) {
      await db.collection(collection).where({ spaceId: space._id }).remove()
    }
    await db.collection('spaces').doc(space._id).remove()
  }

  return { items: items.data.length, spaces: spaces.data.length }
}

async function validateDeliveryContext(reminder) {
  const [item, space, recipient, membership] = await Promise.all([
    getOne('items', reminder.itemId),
    getOne('spaces', reminder.spaceId),
    getOne('users', reminder.recipientUserId),
    db.collection('memberships').where({
      spaceId: reminder.spaceId,
      userId: reminder.recipientUserId,
      status: 'active',
    }).limit(1).get(),
  ])
  if (!item || item.deletedAt) return { valid: false, reason: 'item_deleted' }
  if (item.status !== 'pending') return { valid: false, reason: 'item_completed' }
  if (!space || space.deletedAt) return { valid: false, reason: 'space_deleted' }
  if (!recipient || !recipient.openid) return { valid: false, reason: 'recipient_unavailable' }
  if (!membership.data.length) return { valid: false, reason: 'membership_inactive' }
  return { valid: true, item, space, recipient }
}

async function claimReminder(reminder) {
  const result = await db.collection('reminders').where({
    _id: reminder._id,
    status: 'scheduled',
  }).update({
    data: {
      status: 'sending',
      lockedAt: new Date(),
      updatedAt: new Date(),
    },
  })
  return result.stats.updated === 1
}

async function dispatchOne(reminder, config) {
  if (reminder.nextAttemptAt && new Date(reminder.nextAttemptAt).getTime() > Date.now()) {
    return { reminderId: reminder._id, status: 'waiting_retry' }
  }
  if (!(await claimReminder(reminder))) {
    return { reminderId: reminder._id, status: 'already_claimed' }
  }

  const context = await validateDeliveryContext(reminder)
  if (!context.valid) {
    await cancelReminder(reminder._id, context.reason)
    return { reminderId: reminder._id, status: 'cancelled', reason: context.reason }
  }

  const attemptCount = Number(reminder.attemptCount || 0) + 1
  try {
    const response = await cloud.openapi.subscribeMessage.send({
      touser: context.recipient.openid,
      templateId: config.templateId,
      page: `pages/item-detail/index?id=${reminder.itemId}`,
      miniprogramState: config.miniprogramState,
      lang: 'zh_CN',
      data: buildTemplateData({
        item: context.item,
        space: context.space,
        reminder,
        config,
      }),
    })
    const errorCode = Number(response.errCode ?? response.errcode ?? 0)
    if (errorCode !== 0) throw response
    await db.collection('reminders').doc(reminder._id).update({
      data: {
        status: 'sent',
        sentAt: new Date(),
        attemptCount,
        messageId: response.msgid || response.msgId || '',
        updatedAt: new Date(),
      },
    })
    return { reminderId: reminder._id, status: 'sent' }
  } catch (error) {
    const retry = shouldRetry({
      error,
      attemptCount,
      scheduledAt: reminder.scheduledAt,
    })
    const classification = classifyWechatError(error)
    await db.collection('reminders').doc(reminder._id).update({
      data: retry
        ? {
            status: 'scheduled',
            attemptCount,
            nextAttemptAt: new Date(Date.now() + 60 * 1000),
            lastErrorCode: classification.code,
            updatedAt: new Date(),
          }
        : {
            status: 'failed',
            attemptCount,
            failedAt: new Date(),
            lastErrorCode: classification.code,
            updatedAt: new Date(),
          },
    })
    return {
      reminderId: reminder._id,
      status: retry ? 'retry_scheduled' : 'failed',
      errorCode: classification.code,
    }
  }
}

exports.main = async () => {
  const timestamp = new Date()
  const purged = await purgeExpiredTrash(timestamp)
  const config = requiredConfig(process.env)
  if (!config.valid) {
    console.error('Reminder dispatcher is not configured', config.missing)
    return { ok: false, code: 'CONFIG_REQUIRED', missing: config.missing, purged }
  }

  await Promise.all([
    db.collection('reminders').where({
      status: 'pending_confirmation',
      scheduledAt: _.lte(timestamp),
    }).update({ data: { status: 'expired', updatedAt: timestamp } }),
    db.collection('reminders').where({
      status: 'sending',
      lockedAt: _.lt(new Date(timestamp.getTime() - 5 * 60 * 1000)),
    }).update({ data: { status: 'scheduled', updatedAt: timestamp } }),
  ])

  const due = await db.collection('reminders').where({
    status: 'scheduled',
    scheduledAt: _.lte(timestamp),
  }).orderBy('scheduledAt', 'asc').limit(100).get()

  const results = []
  for (const reminder of due.data) {
    results.push(await dispatchOne(reminder, config))
  }
  return { ok: true, scanned: due.data.length, purged, results }
}
