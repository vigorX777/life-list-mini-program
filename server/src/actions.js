const crypto = require('node:crypto')
const { AppError } = require('./errors')
const { withTransaction } = require('./db')
const {
  ACTIVE_REMINDER_STATUSES, FIXED_LISTS, activityLabel, assertItemStatusTransition, initialForName,
  optionalText, reminderStatusLabel, requireText, requireUuid, sha256, validateDateOnly, validateScheduledAt,
} = require('./domain')

const MAX_QUERY = 100
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

function userView(row) {
  return { _id: row.id, displayName: row.display_name || '', initial: initialForName(row.display_name), createdAt: row.created_at }
}
function spaceView(row) {
  return {
    _id: row.id, type: row.type, name: row.name, ownerUserId: row.owner_user_id,
    deletedAt: row.deleted_at || '', createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.member_count !== undefined ? { memberCount: Number(row.member_count) } : {}),
  }
}
function listView(row) {
  return {
    _id: row.id, spaceId: row.space_id, category: row.category, verb: row.verb, icon: row.verb,
    name: row.name, hint: row.hint, sortOrder: row.sort_order, isPreset: true, archivedAt: '',
    createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.pending_count !== undefined ? { pendingCount: Number(row.pending_count) } : {}),
  }
}
function itemView(row) {
  return {
    _id: row.id, spaceId: row.space_id, listId: row.list_id, title: row.title, note: row.note,
    planDate: row.plan_date ? String(row.plan_date).slice(0, 10) : '', status: row.status, version: row.version,
    createdBy: row.created_by, updatedBy: row.updated_by, completedBy: row.completed_by || '', deletedBy: row.deleted_by || '',
    createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at || '', deletedAt: row.deleted_at || '',
    ...(row.list_name !== undefined ? { listName: row.list_name } : {}),
    ...(row.list_verb !== undefined ? { listVerb: row.list_verb } : {}),
    ...(row.creator_name !== undefined ? { creatorName: row.creator_name || '已注销成员' } : {}),
    ...(row.completer_name !== undefined ? { completerName: row.completer_name || '' } : {}),
  }
}
function memberView(row) {
  return {
    _id: row.id, spaceId: row.space_id, userId: row.user_id, role: row.role, status: row.status,
    joinedAt: row.joined_at, lastReadActivityAt: row.last_read_activity_at,
    displayName: row.display_name || '已注销成员', initial: initialForName(row.display_name || '已注销成员'),
  }
}
function reminderView(row) {
  return {
    _id: row.id, spaceId: row.space_id, itemId: row.item_id, proposerUserId: row.proposer_user_id,
    recipientUserId: row.recipient_user_id, scheduledAt: row.scheduled_at, status: row.status,
    attemptCount: row.attempt_count, createdAt: row.created_at, updatedAt: row.updated_at,
    cancelledReason: row.cancelled_reason || '', lastErrorCode: row.last_error_code || '',
    statusLabel: reminderStatusLabel(row.status),
    ...(row.item_title !== undefined ? { itemTitle: row.item_title || '已删除事项' } : {}),
    ...(row.space_name !== undefined ? { spaceName: row.space_name || '已删除空间' } : {}),
    ...(row.proposer_name !== undefined ? { proposerName: row.proposer_name || '已注销成员' } : {}),
    ...(row.recipient_name !== undefined ? { recipientName: row.recipient_name || '已注销成员' } : {}),
  }
}
function activityView(row) {
  return {
    _id: row.id, spaceId: row.space_id, actorUserId: row.actor_user_id || '', actorName: row.actor_name,
    action: row.action, actionLabel: activityLabel(row.action), targetType: row.target_type,
    targetId: row.target_id || '', targetTitle: row.target_title, createdAt: row.created_at,
  }
}

async function one(db, sql, params, message = '记录不存在') {
  const result = await db.query(sql, params)
  if (!result.rowCount) throw new AppError('NOT_FOUND', message)
  return result.rows[0]
}

async function requireMember(db, spaceId, userId) {
  requireUuid(spaceId, '空间标识')
  const row = await one(db, `
    SELECT s.*, m.id membership_id, m.role membership_role, m.last_read_activity_at
    FROM spaces s JOIN memberships m ON m.space_id = s.id
    WHERE s.id = $1 AND s.deleted_at IS NULL AND m.user_id = $2 AND m.status = 'active'
  `, [spaceId, userId], '空间不存在或你不是有效成员')
  return { space: row, membership: { id: row.membership_id, role: row.membership_role, last_read_activity_at: row.last_read_activity_at } }
}

async function requireOwner(db, spaceId, userId) {
  const context = await requireMember(db, spaceId, userId)
  if (context.space.owner_user_id !== userId) throw new AppError('FORBIDDEN', '只有空间所有者可以执行这个操作')
  return context
}

async function seedFixedLists(db, spaceId, userId) {
  for (const [sortOrder, entry] of FIXED_LISTS.entries()) {
    await db.query(`
      INSERT INTO lists(space_id, category, verb, name, hint, sort_order, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (space_id, category) DO UPDATE
      SET verb = EXCLUDED.verb, name = EXCLUDED.name, hint = EXCLUDED.hint, sort_order = EXCLUDED.sort_order, updated_at = now()
    `, [spaceId, entry.category, entry.verb, entry.name, entry.hint, sortOrder, userId])
  }
}

async function ensurePersonalSpace(db, userId) {
  const space = await one(db, `
    INSERT INTO spaces(type, name, owner_user_id, personal_user_id)
    VALUES ('personal', '我的人生清单', $1, $1)
    ON CONFLICT (personal_user_id) DO UPDATE SET updated_at = spaces.updated_at
    RETURNING *
  `, [userId])
  await db.query(`
    INSERT INTO memberships(space_id, user_id, role, status)
    VALUES ($1,$2,'owner','active')
    ON CONFLICT (space_id, user_id) DO UPDATE SET role = 'owner', status = 'active', removed_at = NULL
  `, [space.id, userId])
  await seedFixedLists(db, space.id, userId)
  return space
}

async function getSpacesForUser(db, userId) {
  const result = await db.query(`
    SELECT s.*, COUNT(active.id) AS member_count
    FROM memberships mine
    JOIN spaces s ON s.id = mine.space_id AND s.deleted_at IS NULL
    LEFT JOIN memberships active ON active.space_id = s.id AND active.status = 'active'
    WHERE mine.user_id = $1 AND mine.status = 'active'
    GROUP BY s.id
    ORDER BY CASE WHEN s.type = 'personal' THEN 0 ELSE 1 END, s.created_at
  `, [userId])
  return result.rows.map(spaceView)
}

async function getMembers(db, spaceId) {
  const result = await db.query(`
    SELECT m.*, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.space_id = $1 AND m.status = 'active' ORDER BY m.joined_at
  `, [spaceId])
  return result.rows.map(memberView)
}

async function getLists(db, spaceId) {
  const result = await db.query(`
    SELECT l.*, COUNT(i.id) FILTER (WHERE i.status = 'pending' AND i.deleted_at IS NULL) AS pending_count
    FROM lists l LEFT JOIN items i ON i.list_id = l.id
    WHERE l.space_id = $1 GROUP BY l.id ORDER BY l.sort_order
  `, [spaceId])
  return result.rows.map(listView)
}

async function addActivity(db, { spaceId, user, action, targetType, targetId, targetTitle }) {
  try {
    await db.query(`
      INSERT INTO activities(space_id, actor_user_id, actor_name, action, target_type, target_id, target_title)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
    `, [spaceId, user.id, user.display_name || '一位成员', action, targetType, targetId, targetTitle || ''])
  } catch (error) {
    console.error('activity-write-failed', { action, targetType, errorCode: error.code || '' })
  }
}

async function cancelActiveReminders(db, whereSql, params, reason) {
  await db.query(`UPDATE reminders SET status = 'cancelled', cancelled_reason = $${params.length + 1}, updated_at = now()
    WHERE ${whereSql} AND status = ANY($${params.length + 2}::text[])`, [...params, reason, ACTIVE_REMINDER_STATUSES])
}

function publicTemplateId(value) {
  const templateId = String(value || '').trim()
  return /^[0-9A-Za-z_-]{1,128}$/.test(templateId) ? templateId : ''
}

async function bootstrap({ db, user, reminderTemplateId }) {
  const personal = await withTransaction(db, (client) => ensurePersonalSpace(client, user.id))
  const spaces = await getSpacesForUser(db, user.id)
  return {
    user: userView(user),
    spaces,
    currentSpace: spaces.find((space) => space._id === personal.id) || spaces[0],
    reminderTemplateId: publicTemplateId(reminderTemplateId),
  }
}

async function getSpaceOverview({ db, user, payload }) {
  const { space, membership } = await requireMember(db, payload.spaceId, user.id)
  const lists = await getLists(db, space.id)
  const recent = await db.query(`
    SELECT i.*, l.name list_name, l.verb list_verb FROM items i JOIN lists l ON l.id = i.list_id
    WHERE i.space_id = $1 AND i.deleted_at IS NULL ORDER BY i.created_at DESC LIMIT 8
  `, [space.id])
  const stats = await one(db, `
    SELECT
      COUNT(*) FILTER (WHERE status='pending' AND deleted_at IS NULL) pending,
      COUNT(*) FILTER (WHERE status='completed' AND deleted_at IS NULL) completed,
      COUNT(*) FILTER (WHERE status='pending' AND deleted_at IS NULL AND plan_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 30) upcoming,
      COUNT(*) FILTER (WHERE status='completed' AND deleted_at IS NULL AND completed_at >= date_trunc('month', now())) completed_this_month
    FROM items WHERE space_id = $1
  `, [space.id])
  const unread = await one(db, `SELECT COUNT(*) count FROM activities WHERE space_id=$1 AND created_at > $2`, [space.id, membership.last_read_activity_at])
  return {
    spaceEdition: space.id.replaceAll('-', '').slice(-6).toUpperCase(), lists,
    recentItems: recent.rows.map(itemView),
    stats: { pending: Number(stats.pending), completed: Number(stats.completed), upcoming: Number(stats.upcoming), completedThisMonth: Number(stats.completed_this_month) },
    unreadActivities: Number(unread.count), listIds: lists.map((list) => list._id),
  }
}

async function getListItems({ db, user, payload }) {
  const listId = requireUuid(payload.listId, '清单标识')
  const list = await one(db, 'SELECT * FROM lists WHERE id=$1', [listId], '清单不存在')
  await requireMember(db, list.space_id, user.id)
  const [pending, completed] = await Promise.all([
    db.query("SELECT * FROM items WHERE list_id=$1 AND status='pending' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT $2", [list.id, MAX_QUERY]),
    db.query("SELECT * FROM items WHERE list_id=$1 AND status='completed' AND deleted_at IS NULL ORDER BY completed_at DESC LIMIT 10", [list.id]),
  ])
  return { list: listView(list), pendingItems: pending.rows.map(itemView), completedItems: completed.rows.map(itemView) }
}

async function getItemEditorData({ db, user, payload }) {
  let item = null
  let spaceId = payload.spaceId
  if (payload.itemId) {
    const itemId = requireUuid(payload.itemId, '事项标识')
    item = await one(db, 'SELECT * FROM items WHERE id=$1 AND deleted_at IS NULL', [itemId], '事项不存在或已删除')
    spaceId = item.space_id
  }
  const { space } = await requireMember(db, spaceId, user.id)
  return { item: item ? itemView(item) : null, space: spaceView(space), lists: await getLists(db, space.id) }
}

async function saveItem({ db, user, payload, wechat }) {
  const title = requireText(payload.title, '事项标题', 40)
  const note = optionalText(payload.note, '简短说明', 500)
  const planDate = validateDateOnly(payload.planDate)
  const spaceId = requireUuid(payload.spaceId, '空间标识')
  const listId = requireUuid(payload.listId, '清单标识')
  const list = await one(db, 'SELECT * FROM lists WHERE id=$1 AND space_id=$2', [listId, spaceId], '所选清单不可用')
  await requireMember(db, spaceId, user.id)
  await wechat.checkTextSafety(user.openid, [title, note])
  if (payload.itemId) {
    const itemId = requireUuid(payload.itemId, '事项标识')
    const version = Number(payload.version)
    if (!Number.isInteger(version) || version < 1) throw new AppError('VALIDATION_FAILED', '事项版本不正确')
    const updated = await db.query(`
      UPDATE items SET list_id=$1,title=$2,note=$3,plan_date=$4,updated_by=$5,updated_at=now(),version=version+1
      WHERE id=$6 AND space_id=$7 AND version=$8 AND deleted_at IS NULL RETURNING *
    `, [list.id, title, note, planDate, user.id, itemId, spaceId, version])
    if (!updated.rowCount) throw new AppError('CONFLICT', '这条事项刚被别人修改，请刷新后再编辑')
    await addActivity(db, { spaceId, user, action: 'item_updated', targetType: 'item', targetId: itemId, targetTitle: title })
    return { item: itemView(updated.rows[0]) }
  }
  const created = await one(db, `
    INSERT INTO items(space_id,list_id,title,note,plan_date,created_by,updated_by)
    VALUES($1,$2,$3,$4,$5,$6,$6) RETURNING *
  `, [spaceId, list.id, title, note, planDate, user.id])
  await addActivity(db, { spaceId, user, action: 'item_created', targetType: 'item', targetId: created.id, targetTitle: title })
  return { item: itemView(created) }
}

async function getItem({ db, user, payload }) {
  const itemId = requireUuid(payload.itemId, '事项标识')
  const item = await one(db, `
    SELECT i.*, l.name list_name, creator.display_name creator_name, completer.display_name completer_name
    FROM items i JOIN lists l ON l.id=i.list_id JOIN users creator ON creator.id=i.created_by
    LEFT JOIN users completer ON completer.id=i.completed_by
    WHERE i.id=$1 AND i.deleted_at IS NULL
  `, [itemId], '事项不存在或已删除')
  await requireMember(db, item.space_id, user.id)
  const reminders = await db.query(`
    SELECT r.*, u.display_name recipient_name FROM reminders r JOIN users u ON u.id=r.recipient_user_id
    WHERE r.item_id=$1 ORDER BY r.created_at DESC LIMIT 30
  `, [itemId])
  return { item: itemView(item), members: await getMembers(db, item.space_id), reminders: reminders.rows.map(reminderView) }
}

async function setItemStatus({ db, user, payload }) {
  const itemId = requireUuid(payload.itemId, '事项标识')
  const item = await one(db, 'SELECT * FROM items WHERE id=$1 AND deleted_at IS NULL', [itemId], '事项不存在或已删除')
  await requireMember(db, item.space_id, user.id)
  assertItemStatusTransition(item.status, payload.status)
  const completed = payload.status === 'completed'
  const completedBy = completed ? user.id : null
  const updated = await db.query(`
    UPDATE items SET status=$1,completed_by=$2,completed_at=$3,updated_by=$4,updated_at=now(),version=version+1
    WHERE id=$5 AND status=$6 AND deleted_at IS NULL RETURNING *
  `, [payload.status, completedBy, completed ? new Date() : null, user.id, itemId, item.status])
  if (!updated.rowCount) throw new AppError('CONFLICT', '事项状态刚被别人修改，请刷新后重试')
  if (completed) await cancelActiveReminders(db, 'item_id=$1', [itemId], 'item_completed')
  await addActivity(db, { spaceId: item.space_id, user, action: completed ? 'item_completed' : 'item_reopened', targetType: 'item', targetId: itemId, targetTitle: item.title })
  return { item: itemView(updated.rows[0]) }
}

async function deleteItem({ db, user, payload }) {
  const itemId = requireUuid(payload.itemId, '事项标识')
  const item = await one(db, 'SELECT * FROM items WHERE id=$1 AND deleted_at IS NULL', [itemId], '事项不存在或已删除')
  const { space } = await requireMember(db, item.space_id, user.id)
  if (item.created_by !== user.id && space.owner_user_id !== user.id) throw new AppError('FORBIDDEN', '只有事项创建者或空间所有者可以删除')
  await db.query('UPDATE items SET deleted_at=now(),deleted_by=$1,updated_at=now(),version=version+1 WHERE id=$2', [user.id, itemId])
  await cancelActiveReminders(db, 'item_id=$1', [itemId], 'item_deleted')
  await addActivity(db, { spaceId: item.space_id, user, action: 'item_deleted', targetType: 'item', targetId: itemId, targetTitle: item.title })
  return { deleted: true }
}

async function restoreItem({ db, user, payload }) {
  const itemId = requireUuid(payload.itemId, '事项标识')
  const item = await one(db, 'SELECT * FROM items WHERE id=$1', [itemId], '事项不存在')
  await requireOwner(db, item.space_id, user.id)
  if (!item.deleted_at) throw new AppError('CONFLICT', '事项不在回收站中')
  if (Date.now() - new Date(item.deleted_at).getTime() > RETENTION_MS) throw new AppError('NOT_FOUND', '事项已超过可恢复期限')
  const restored = await one(db, 'UPDATE items SET deleted_at=NULL,deleted_by=NULL,updated_at=now(),version=version+1 WHERE id=$1 RETURNING *', [itemId])
  await addActivity(db, { spaceId: item.space_id, user, action: 'item_restored', targetType: 'item', targetId: itemId, targetTitle: item.title })
  return { item: itemView(restored) }
}

async function getCalendarItems({ db, user, payload }) {
  const spaceId = requireUuid(payload.spaceId, '空间标识')
  const startDate = validateDateOnly(payload.startDate)
  const endDate = validateDateOnly(payload.endDate)
  await requireMember(db, spaceId, user.id)
  const result = await db.query(`
    SELECT i.*,l.name list_name,creator.display_name creator_name,completer.display_name completer_name
    FROM items i JOIN lists l ON l.id=i.list_id JOIN users creator ON creator.id=i.created_by
    LEFT JOIN users completer ON completer.id=i.completed_by
    WHERE i.space_id=$1 AND i.status='pending' AND i.deleted_at IS NULL AND i.plan_date >= $2 AND i.plan_date < $3
    ORDER BY i.plan_date LIMIT $4
  `, [spaceId, startDate, endDate, MAX_QUERY])
  return { items: result.rows.map(itemView) }
}

async function getCompletedItems({ db, user, payload }) {
  const spaceId = requireUuid(payload.spaceId, '空间标识')
  await requireMember(db, spaceId, user.id)
  const params = [spaceId]
  let listFilter = ''
  if (payload.listId) { params.push(requireUuid(payload.listId, '清单标识')); listFilter = `AND i.list_id=$${params.length}` }
  params.push(MAX_QUERY)
  const result = await db.query(`
    SELECT i.*,l.name list_name,creator.display_name creator_name,completer.display_name completer_name
    FROM items i JOIN lists l ON l.id=i.list_id JOIN users creator ON creator.id=i.created_by
    LEFT JOIN users completer ON completer.id=i.completed_by
    WHERE i.space_id=$1 AND i.status='completed' AND i.deleted_at IS NULL ${listFilter}
    ORDER BY i.completed_at DESC LIMIT $${params.length}
  `, params)
  return { items: result.rows.map(itemView), lists: await getLists(db, spaceId) }
}

async function getActivities({ db, user, payload }) {
  const { membership } = await requireMember(db, payload.spaceId, user.id)
  const result = await db.query('SELECT * FROM activities WHERE space_id=$1 ORDER BY created_at DESC LIMIT 60', [payload.spaceId])
  await db.query('UPDATE memberships SET last_read_activity_at=now() WHERE id=$1', [membership.id])
  return { activities: result.rows.map(activityView) }
}

async function createSpace({ db, user, payload, wechat }) {
  const name = requireText(payload.name, '空间名称', 20)
  await wechat.checkTextSafety(user.openid, [name])
  return withTransaction(db, async (client) => {
    const space = await one(client, "INSERT INTO spaces(type,name,owner_user_id) VALUES('shared',$1,$2) RETURNING *", [name, user.id])
    await client.query("INSERT INTO memberships(space_id,user_id,role,status) VALUES($1,$2,'owner','active')", [space.id, user.id])
    await seedFixedLists(client, space.id, user.id)
    await addActivity(client, { spaceId: space.id, user, action: 'space_created', targetType: 'space', targetId: space.id, targetTitle: name })
    return { space: spaceView(space) }
  })
}

async function getSpaceSettings({ db, user, payload }) {
  const { space } = await requireMember(db, payload.spaceId, user.id)
  const members = await getMembers(db, space.id)
  const lists = await getLists(db, space.id)
  let recycleItems = []
  let inviteActive = false
  if (space.owner_user_id === user.id) {
    const recycle = await db.query('SELECT * FROM items WHERE space_id=$1 AND deleted_at >= now() - interval \'30 days\' ORDER BY deleted_at DESC LIMIT 30', [space.id])
    recycleItems = recycle.rows.map(itemView)
    if (payload.inviteId) {
      const inviteId = requireUuid(payload.inviteId, '邀请标识')
      const active = await db.query("SELECT 1 FROM invites WHERE id=$1 AND space_id=$2 AND status='active' AND expires_at>now()", [inviteId, space.id])
      inviteActive = active.rowCount === 1
    }
  }
  return { space: spaceView(space), members, lists, recycleItems, inviteActive }
}

async function createInvite({ db, user, payload }) {
  const { space } = await requireOwner(db, payload.spaceId, user.id)
  if (space.type !== 'shared') throw new AppError('VALIDATION_FAILED', '个人空间不能邀请成员')
  const token = crypto.randomBytes(24).toString('base64url')
  const tokenHash = sha256(token)
  return withTransaction(db, async (client) => {
    await client.query("UPDATE invites SET status='revoked',revoked_at=now() WHERE space_id=$1 AND status='active'", [space.id])
    const invite = await one(client, `
      INSERT INTO invites(space_id,token_hash,created_by,expires_at)
      VALUES($1,decode($2,'hex'),$3,now()+interval '7 days') RETURNING *
    `, [space.id, tokenHash, user.id])
    return { invite: { _id: invite.id, token, expiresAt: invite.expires_at } }
  })
}

async function revokeInvite({ db, user, payload }) {
  const inviteId = requireUuid(payload.inviteId, '邀请标识')
  const invite = await one(db, "SELECT * FROM invites WHERE id=$1 AND status='active'", [inviteId], '邀请不存在或已失效')
  await requireOwner(db, invite.space_id, user.id)
  await db.query("UPDATE invites SET status='revoked',revoked_at=now() WHERE id=$1", [inviteId])
  return { revoked: true }
}

async function resolveInvite(db, token) {
  const value = requireText(token, '邀请凭证', 128)
  const row = await one(db, `
    SELECT i.*,s.name space_name,s.owner_user_id,u.display_name owner_name
    FROM invites i JOIN spaces s ON s.id=i.space_id JOIN users u ON u.id=s.owner_user_id
    WHERE i.token_hash=decode($1,'hex') AND i.status='active' AND i.expires_at>now()
      AND s.type='shared' AND s.deleted_at IS NULL
  `, [sha256(value)], '邀请不存在、已撤销或已经过期')
  return row
}

async function getInvite({ db, payload }) {
  const invite = await resolveInvite(db, payload.token)
  return { invite: { _id: invite.id, spaceName: invite.space_name, ownerName: invite.owner_name || '一位成员', expiresAt: invite.expires_at } }
}

async function joinSpace({ db, user, payload, wechat }) {
  const displayName = requireText(payload.displayName, '称呼', 12)
  await wechat.checkTextSafety(user.openid, [displayName])
  const invite = await resolveInvite(db, payload.token)
  return withTransaction(db, async (client) => {
    await client.query(`
      INSERT INTO memberships(space_id,user_id,role,status,joined_at,last_read_activity_at)
      VALUES($1,$2,'member','active',now(),now())
      ON CONFLICT(space_id,user_id) DO UPDATE
      SET status='active',role=CASE WHEN memberships.role='owner' THEN 'owner' ELSE 'member' END,
          joined_at=now(),last_read_activity_at=now(),removed_at=NULL
    `, [invite.space_id, user.id])
    await client.query('UPDATE users SET display_name=$1,updated_at=now() WHERE id=$2', [displayName, user.id])
    const actingUser = { ...user, display_name: displayName }
    await addActivity(client, { spaceId: invite.space_id, user: actingUser, action: 'member_joined', targetType: 'space', targetId: invite.space_id, targetTitle: invite.space_name })
    const space = await one(client, 'SELECT * FROM spaces WHERE id=$1', [invite.space_id])
    return { space: spaceView(space) }
  })
}

async function transferOwnership({ db, user, payload }) {
  const spaceId = requireUuid(payload.spaceId, '空间标识')
  const targetUserId = requireUuid(payload.targetUserId, '成员标识')
  if (targetUserId === user.id) throw new AppError('VALIDATION_FAILED', '不能把空间转让给自己')
  return withTransaction(db, async (client) => {
    const { space } = await requireOwner(client, spaceId, user.id)
    if (space.type !== 'shared') throw new AppError('VALIDATION_FAILED', '个人空间不能转让')
    await one(client, "SELECT 1 FROM memberships WHERE space_id=$1 AND user_id=$2 AND status='active' FOR UPDATE", [spaceId, targetUserId], '目标成员不在空间中')
    const updated = await client.query('UPDATE spaces SET owner_user_id=$1,updated_at=now() WHERE id=$2 AND owner_user_id=$3', [targetUserId, spaceId, user.id])
    if (!updated.rowCount) throw new AppError('CONFLICT', '空间所有权刚被修改，请刷新后重试')
    await client.query("UPDATE memberships SET role=CASE WHEN user_id=$1 THEN 'owner' ELSE 'member' END WHERE space_id=$2 AND user_id=ANY($3::uuid[])", [targetUserId, spaceId, [user.id, targetUserId]])
    return { transferred: true }
  })
}

async function removeMember({ db, user, payload }) {
  const targetUserId = requireUuid(payload.targetUserId, '成员标识')
  const { space } = await requireOwner(db, payload.spaceId, user.id)
  if (targetUserId === user.id) throw new AppError('VALIDATION_FAILED', '所有者不能把自己移出空间')
  const result = await db.query("UPDATE memberships SET status='removed',removed_at=now() WHERE space_id=$1 AND user_id=$2 AND status='active'", [space.id, targetUserId])
  if (!result.rowCount) throw new AppError('NOT_FOUND', '目标成员不在空间中')
  await cancelActiveReminders(db, 'space_id=$1 AND recipient_user_id=$2', [space.id, targetUserId], 'member_removed')
  return { removed: true }
}

async function leaveSpace({ db, user, payload }) {
  const { space } = await requireMember(db, payload.spaceId, user.id)
  if (space.type === 'personal') throw new AppError('VALIDATION_FAILED', '不能离开个人空间')
  if (space.owner_user_id === user.id) throw new AppError('CONFLICT', '请先转让空间所有权')
  await db.query("UPDATE memberships SET status='left',removed_at=now() WHERE space_id=$1 AND user_id=$2", [space.id, user.id])
  await cancelActiveReminders(db, 'space_id=$1 AND recipient_user_id=$2', [space.id, user.id], 'member_left')
  return { left: true }
}

async function deleteSpace({ db, user, payload }) {
  const { space } = await requireOwner(db, payload.spaceId, user.id)
  if (space.type === 'personal') throw new AppError('VALIDATION_FAILED', '个人空间不能单独删除')
  await withTransaction(db, async (client) => {
    await client.query('UPDATE spaces SET deleted_at=now(),deleted_by=$1,updated_at=now() WHERE id=$2', [user.id, space.id])
    await client.query("UPDATE invites SET status='revoked',revoked_at=now() WHERE space_id=$1 AND status='active'", [space.id])
    await cancelActiveReminders(client, 'space_id=$1', [space.id], 'space_deleted')
  })
  return { deleted: true }
}

async function restoreSpace({ db, user, payload }) {
  const spaceId = requireUuid(payload.spaceId, '空间标识')
  const space = await one(db, "SELECT * FROM spaces WHERE id=$1 AND owner_user_id=$2 AND type='shared' AND deleted_at IS NOT NULL", [spaceId, user.id], '待恢复空间不存在')
  if (Date.now() - new Date(space.deleted_at).getTime() > RETENTION_MS) throw new AppError('NOT_FOUND', '空间已超过可恢复期限')
  const restored = await one(db, 'UPDATE spaces SET deleted_at=NULL,deleted_by=NULL,updated_at=now() WHERE id=$1 RETURNING *', [spaceId])
  return { space: spaceView(restored) }
}

async function proposeReminders({ db, user, payload }) {
  const itemId = requireUuid(payload.itemId, '事项标识')
  const item = await one(db, "SELECT * FROM items WHERE id=$1 AND status='pending' AND deleted_at IS NULL", [itemId], '只有待完成事项可以设置提醒')
  await requireMember(db, item.space_id, user.id)
  const scheduledAt = validateScheduledAt(payload.scheduledAt)
  if (!Array.isArray(payload.recipientUserIds)) throw new AppError('VALIDATION_FAILED', '提醒接收人格式不正确')
  const recipientIds = [...new Set(payload.recipientUserIds.map((id) => requireUuid(id, '成员标识')))]
  if (!recipientIds.length) throw new AppError('VALIDATION_FAILED', '至少选择一位提醒接收人')
  const members = await db.query("SELECT user_id FROM memberships WHERE space_id=$1 AND status='active' AND user_id=ANY($2::uuid[])", [item.space_id, recipientIds])
  if (members.rowCount !== recipientIds.length) throw new AppError('VALIDATION_FAILED', '提醒接收人必须是当前空间成员')
  return withTransaction(db, async (client) => {
    const sending = await client.query("SELECT 1 FROM reminders WHERE item_id=$1 AND recipient_user_id=ANY($2::uuid[]) AND status='sending' FOR UPDATE", [itemId, recipientIds])
    if (sending.rowCount) throw new AppError('CONFLICT', '已有一条提醒正在发送，请稍后再试')
    const reminders = []
    for (const recipientId of recipientIds) {
      await client.query("UPDATE reminders SET status='cancelled',cancelled_reason='replaced',updated_at=now() WHERE item_id=$1 AND recipient_user_id=$2 AND status IN ('pending_confirmation','scheduled')", [itemId, recipientId])
      const created = await one(client, `
        INSERT INTO reminders(space_id,item_id,proposer_user_id,recipient_user_id,scheduled_at,status)
        VALUES($1,$2,$3,$4,$5,'pending_confirmation') RETURNING *
      `, [item.space_id, itemId, user.id, recipientId, scheduledAt])
      reminders.push(reminderView(created))
    }
    return { reminders }
  })
}

async function confirmReminder({ db, user, payload }) {
  const reminderId = requireUuid(payload.reminderId, '提醒标识')
  const accepted = payload.accepted === true
  const reminder = await one(db, 'SELECT * FROM reminders WHERE id=$1', [reminderId], '提醒不存在')
  if (reminder.recipient_user_id !== user.id) throw new AppError('FORBIDDEN', '只有提醒接收人可以确认')
  if (reminder.status !== 'pending_confirmation') throw new AppError('CONFLICT', '提醒已经处理，请刷新查看')
  await requireMember(db, reminder.space_id, user.id)
  const expired = new Date(reminder.scheduled_at).getTime() <= Date.now()
  const status = accepted && !expired ? 'scheduled' : (expired ? 'expired' : 'cancelled')
  const result = await db.query(`
    UPDATE reminders SET status=$1,confirmed_at=$2,cancelled_reason=$3,updated_at=now()
    WHERE id=$4 AND recipient_user_id=$5 AND status='pending_confirmation'
  `, [status, accepted ? new Date() : null, accepted ? '' : optionalText(payload.reason, '取消原因', 40) || 'declined', reminderId, user.id])
  if (!result.rowCount) throw new AppError('CONFLICT', '提醒已经处理，请刷新查看')
  return { status }
}

const REMINDER_ENRICH_SQL = `
  SELECT r.*,i.title item_title,s.name space_name,p.display_name proposer_name,u.display_name recipient_name
  FROM reminders r LEFT JOIN items i ON i.id=r.item_id LEFT JOIN spaces s ON s.id=r.space_id
  LEFT JOIN users p ON p.id=r.proposer_user_id LEFT JOIN users u ON u.id=r.recipient_user_id
`

async function getReminderCenter({ db, user }) {
  const [incoming, outgoing, scheduled] = await Promise.all([
    db.query(`${REMINDER_ENRICH_SQL} WHERE r.recipient_user_id=$1 AND r.status='pending_confirmation' ORDER BY r.created_at DESC LIMIT $2`, [user.id, MAX_QUERY]),
    db.query(`${REMINDER_ENRICH_SQL} WHERE r.proposer_user_id=$1 AND r.recipient_user_id<>$1 AND r.status='pending_confirmation' ORDER BY r.created_at DESC LIMIT $2`, [user.id, MAX_QUERY]),
    db.query(`${REMINDER_ENRICH_SQL} WHERE r.recipient_user_id=$1 AND r.status='scheduled' ORDER BY r.scheduled_at LIMIT $2`, [user.id, MAX_QUERY]),
  ])
  return { incoming: incoming.rows.map(reminderView), outgoing: outgoing.rows.map(reminderView), scheduled: scheduled.rows.map(reminderView) }
}

async function cancelReminder({ db, user, payload }) {
  const reminderId = requireUuid(payload.reminderId, '提醒标识')
  const result = await db.query(`
    UPDATE reminders SET status='cancelled',cancelled_reason='user_cancelled',updated_at=now()
    WHERE id=$1 AND $2=ANY(ARRAY[recipient_user_id,proposer_user_id]) AND status=ANY($3::text[])
  `, [reminderId, user.id, ACTIVE_REMINDER_STATUSES])
  if (!result.rowCount) throw new AppError('CONFLICT', '提醒不存在、无权操作或已经结束')
  return { cancelled: true }
}

async function getProfile({ db, user }) {
  const pending = await one(db, "SELECT COUNT(*) count FROM reminders WHERE recipient_user_id=$1 AND status='pending_confirmation'", [user.id])
  const deleted = await db.query("SELECT * FROM spaces WHERE owner_user_id=$1 AND type='shared' AND deleted_at>=now()-interval '30 days' ORDER BY deleted_at DESC LIMIT 20", [user.id])
  return { user: userView(user), spaces: await getSpacesForUser(db, user.id), deletedSpaces: deleted.rows.map(spaceView), pendingReminderCount: Number(pending.count) }
}

async function updateProfile({ db, user, payload, wechat }) {
  const displayName = requireText(payload.displayName, '称呼', 12)
  await wechat.checkTextSafety(user.openid, [displayName])
  const updated = await one(db, 'UPDATE users SET display_name=$1,updated_at=now() WHERE id=$2 RETURNING *', [displayName, user.id])
  return { user: userView(updated) }
}

async function deleteAccount({ db, user }) {
  const owned = await one(db, "SELECT COUNT(*) count FROM spaces WHERE owner_user_id=$1 AND type='shared' AND deleted_at IS NULL", [user.id])
  if (Number(owned.count)) throw new AppError('CONFLICT', '请先转让或删除你拥有的共享空间')
  return withTransaction(db, async (client) => {
    await client.query('DELETE FROM spaces WHERE personal_user_id=$1', [user.id])
    await client.query("UPDATE memberships SET status='account_deleted',removed_at=now() WHERE user_id=$1 AND status='active'", [user.id])
    await cancelActiveReminders(client, 'recipient_user_id=$1', [user.id], 'account_deleted')
    await client.query("UPDATE activities SET actor_user_id=NULL,actor_name='已注销成员' WHERE actor_user_id=$1", [user.id])
    await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [user.id])
    await client.query("UPDATE users SET openid='deleted:'||id::text,display_name='',status='deleted',updated_at=now() WHERE id=$1", [user.id])
    return { deleted: true }
  })
}

const HANDLERS = {
  bootstrap, getSpaceOverview, getListItems, getItemEditorData, saveItem, getItem, setItemStatus,
  deleteItem, restoreItem, getCalendarItems, getCompletedItems, getActivities, createSpace, getSpaceSettings,
  createInvite, revokeInvite, getInvite, joinSpace, transferOwnership, removeMember, leaveSpace, deleteSpace,
  restoreSpace, proposeReminders, confirmReminder, getReminderCenter, cancelReminder, getProfile, updateProfile, deleteAccount,
}

function createActionService({ db, wechat, reminderTemplateId = process.env.REMINDER_TEMPLATE_ID }) {
  return async function runAction({ action, payload = {}, user }) {
    const handler = HANDLERS[action]
    if (!handler) throw new AppError('UNKNOWN_ACTION', '不支持的操作')
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new AppError('VALIDATION_FAILED', '请求格式不正确')
    return handler({ db, wechat, reminderTemplateId, user, payload })
  }
}

module.exports = { createActionService, ensurePersonalSpace, listView, publicTemplateId, spaceView, userView }
