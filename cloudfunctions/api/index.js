const crypto = require('node:crypto')
const cloud = require('wx-server-sdk')
const {
  ACTIVE_REMINDER_STATUSES,
  AppError,
  DEFAULT_LISTS,
  activityLabel,
  assertItemStatusTransition,
  canDeleteItem,
  initialForName,
  optionalText,
  reminderStatusLabel,
  requireText,
  validateDateOnly,
  validateScheduledAt,
} = require('./lib/domain')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
const MAX_QUERY = 100
const MAX_PAYLOAD_BYTES = 32 * 1024

function now() {
  return new Date()
}

function ok(data) {
  return { ok: true, data }
}

function fail(error) {
  const known = error instanceof AppError
  return {
    ok: false,
    error: {
      code: known ? error.code : 'INTERNAL_ERROR',
      message: known ? error.message : '服务暂时不可用，请稍后重试',
      details: known ? error.details : undefined,
    },
  }
}

function publicUser(user) {
  return {
    _id: user._id,
    displayName: user.displayName || '',
    initial: initialForName(user.displayName),
    createdAt: user.createdAt,
  }
}

async function getOne(collection, where, message = '记录不存在') {
  const result = await db.collection(collection).where(where).limit(1).get()
  if (!result.data.length) throw new AppError('NOT_FOUND', message)
  return result.data[0]
}

async function getUserByOpenid(openid) {
  const result = await db.collection('users').where({ openid }).limit(1).get()
  if (result.data.length) return result.data[0]

  const createdAt = now()
  try {
    const added = await db.collection('users').add({
      data: {
        openid,
        displayName: '',
        createdAt,
        updatedAt: createdAt,
      },
    })
    return { _id: added._id, openid, displayName: '', createdAt, updatedAt: createdAt }
  } catch (error) {
    const raced = await db.collection('users').where({ openid }).limit(1).get()
    if (raced.data.length) return raced.data[0]
    throw error
  }
}

async function seedDefaultLists(spaceId, createdBy, createdAt = now()) {
  await Promise.all(DEFAULT_LISTS.map((entry, sortOrder) => db.collection('lists').add({
    data: {
      spaceId,
      name: entry.name,
      icon: entry.icon,
      colorIndex: entry.colorIndex,
      sortOrder,
      isPreset: true,
      archivedAt: '',
      createdBy,
      createdAt,
      updatedAt: createdAt,
    },
  })))
}

async function repairPersonalSpace(space, user) {
  const [membership, presetLists] = await Promise.all([
    db.collection('memberships').where({
      spaceId: space._id,
      userId: user._id,
      status: 'active',
    }).limit(1).get(),
    db.collection('lists').where({
      spaceId: space._id,
      isPreset: true,
    }).limit(DEFAULT_LISTS.length).get(),
  ])

  if (!membership.data.length) {
    const timestamp = now()
    await db.collection('memberships').add({
      data: {
        spaceId: space._id,
        userId: user._id,
        role: 'owner',
        status: 'active',
        joinedAt: timestamp,
        lastReadActivityAt: timestamp,
      },
    })
  }

  const existingNames = new Set(presetLists.data.map((entry) => entry.name))
  const missing = DEFAULT_LISTS
    .map((entry, sortOrder) => ({ ...entry, sortOrder }))
    .filter((entry) => !existingNames.has(entry.name))
  const timestamp = now()
  await Promise.all(missing.map((entry) => db.collection('lists').add({
    data: {
      spaceId: space._id,
      name: entry.name,
      icon: entry.icon,
      colorIndex: entry.colorIndex,
      sortOrder: entry.sortOrder,
      isPreset: true,
      archivedAt: '',
      createdBy: user._id,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  })))
  return space
}

async function ensurePersonalSpace(user) {
  const existing = await db.collection('spaces').where({
    personalKey: user._id,
    deletedAt: '',
  }).limit(1).get()
  if (existing.data.length) return repairPersonalSpace(existing.data[0], user)

  const createdAt = now()
  let spaceId
  try {
    const added = await db.collection('spaces').add({
      data: {
        type: 'personal',
        name: '我的人生清单',
        ownerUserId: user._id,
        personalKey: user._id,
        deletedAt: '',
        createdAt,
        updatedAt: createdAt,
      },
    })
    spaceId = added._id
  } catch (error) {
    const raced = await db.collection('spaces').where({ personalKey: user._id, deletedAt: '' }).limit(1).get()
    if (!raced.data.length) throw error
    return raced.data[0]
  }

  await db.collection('memberships').add({
    data: {
      spaceId,
      userId: user._id,
      role: 'owner',
      status: 'active',
      joinedAt: createdAt,
      lastReadActivityAt: createdAt,
    },
  })
  await seedDefaultLists(spaceId, user._id, createdAt)
  return getOne('spaces', { _id: spaceId })
}

async function getMembership(spaceId, userId) {
  return getOne('memberships', {
    spaceId,
    userId,
    status: 'active',
  }, '你不是这个空间的有效成员')
}

async function requireMember(spaceId, userId) {
  const [space, membership] = await Promise.all([
    getOne('spaces', { _id: spaceId, deletedAt: '' }, '空间不存在或已删除'),
    getMembership(spaceId, userId),
  ])
  return { space, membership }
}

async function requireOwner(spaceId, userId) {
  const context = await requireMember(spaceId, userId)
  if (context.space.ownerUserId !== userId) {
    throw new AppError('FORBIDDEN', '只有空间所有者可以执行这个操作')
  }
  return context
}

async function queryUsersMap(userIds) {
  const ids = Array.from(new Set(userIds.filter(Boolean)))
  if (!ids.length) return new Map()
  const result = await db.collection('users').where({ _id: _.in(ids) }).limit(MAX_QUERY).get()
  return new Map(result.data.map((user) => [user._id, user]))
}

async function getActiveMembers(spaceId) {
  const memberships = await db.collection('memberships').where({
    spaceId,
    status: 'active',
  }).limit(MAX_QUERY).get()
  const users = await queryUsersMap(memberships.data.map((entry) => entry.userId))
  return memberships.data.map((entry) => {
    const user = users.get(entry.userId)
    const displayName = (user && user.displayName) || '已注销成员'
    return {
      ...entry,
      displayName,
      initial: initialForName(displayName),
    }
  })
}

async function getSpacesForUser(userId) {
  const memberships = await db.collection('memberships').where({
    userId,
    status: 'active',
  }).limit(MAX_QUERY).get()
  if (!memberships.data.length) return []
  const ids = memberships.data.map((entry) => entry.spaceId)
  const spaces = await db.collection('spaces').where({
    _id: _.in(ids),
    deletedAt: '',
  }).limit(MAX_QUERY).get()
  const counts = await Promise.all(spaces.data.map((space) => db.collection('memberships').where({
    spaceId: space._id,
    status: 'active',
  }).count()))
  return spaces.data
    .map((space, index) => ({ ...space, memberCount: counts[index].total }))
    .sort((left, right) => {
      if (left.type !== right.type) return left.type === 'personal' ? -1 : 1
      return new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
    })
}

async function checkTextSafety(openid, fields) {
  const content = fields.filter(Boolean).join('\n').trim()
  if (!content) return
  try {
    const response = await cloud.openapi.security.msgSecCheck({
      openid,
      scene: 4,
      version: 2,
      content,
    })
    const result = response.result || response
    const suggest = (result.result && result.result.suggest) || result.suggest
    if (suggest !== 'pass') {
      throw new AppError('CONTENT_REJECTED', '内容未通过安全检查，请调整后重试')
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('CONTENT_CHECK_UNAVAILABLE', '内容安全检查暂时不可用，请稍后重试')
  }
}

async function addActivity({ spaceId, user, action, targetType, targetId, targetTitle }) {
  const displayName = user.displayName || '一位成员'
  try {
    await db.collection('activities').add({
      data: {
        spaceId,
        actorUserId: user._id,
        actorName: displayName,
        action,
        targetType,
        targetId,
        targetTitle: targetTitle || '',
        createdAt: now(),
      },
    })
  } catch (error) {
    console.error('activity-write-failed', {
      spaceId,
      action,
      targetType,
      targetId,
      errorCode: error && (error.errCode || error.code || ''),
    })
  }
}

async function decorateItems(items, lists = []) {
  const listMap = new Map(lists.map((list) => [list._id, list]))
  const users = await queryUsersMap(items.flatMap((item) => [item.createdBy, item.completedBy]))
  return items.map((item) => ({
    ...item,
    listName: (listMap.get(item.listId) && listMap.get(item.listId).name) || '已归档清单',
    creatorName: (users.get(item.createdBy) && users.get(item.createdBy).displayName) || '已注销成员',
    completerName: item.completedBy
      ? ((users.get(item.completedBy) && users.get(item.completedBy).displayName) || '已注销成员')
      : '',
  }))
}

async function listsWithCounts(spaceId) {
  const result = await db.collection('lists').where({
    spaceId,
    archivedAt: '',
  }).orderBy('sortOrder', 'asc').limit(MAX_QUERY).get()
  const counts = await Promise.all(result.data.map((list) => db.collection('items').where({
    listId: list._id,
    status: 'pending',
    deletedAt: '',
  }).count()))
  return result.data.map((list, index) => ({
    ...list,
    pendingCount: counts[index].total,
  }))
}

async function handleBootstrap({ user }) {
  const personalSpace = await ensurePersonalSpace(user)
  const spaces = await getSpacesForUser(user._id)
  return {
    user: publicUser(user),
    spaces,
    currentSpace: spaces.find((space) => space._id === personalSpace._id) || spaces[0],
  }
}

async function handleGetSpaceOverview({ user, payload }) {
  const { space } = await requireMember(payload.spaceId, user._id)
  const lists = await listsWithCounts(space._id)
  const listIds = lists.map((list) => list._id)
  const listMap = new Map(lists.map((list) => [list._id, list.name]))
  const thirtyDaysLater = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  const today = new Date()
  const currentMonthStart = new Date(today.getFullYear(), today.getMonth(), 1)

  const [recent, pending, completed, upcoming, completedThisMonth, membership] = await Promise.all([
    db.collection('items').where({ spaceId: space._id, deletedAt: '' }).orderBy('createdAt', 'desc').limit(8).get(),
    db.collection('items').where({ spaceId: space._id, status: 'pending', deletedAt: '' }).count(),
    db.collection('items').where({ spaceId: space._id, status: 'completed', deletedAt: '' }).count(),
    db.collection('items').where({
      spaceId: space._id,
      status: 'pending',
      deletedAt: '',
      planDateTimestamp: _.gte(today).and(_.lte(thirtyDaysLater)),
    }).count(),
    db.collection('items').where({
      spaceId: space._id,
      status: 'completed',
      deletedAt: '',
      completedAt: _.gte(currentMonthStart),
    }).count(),
    getMembership(space._id, user._id),
  ])

  const unreadWhere = { spaceId: space._id }
  if (membership.lastReadActivityAt) unreadWhere.createdAt = _.gt(membership.lastReadActivityAt)
  const unread = await db.collection('activities').where(unreadWhere).count()

  return {
    spaceEdition: space._id.slice(-6).toUpperCase(),
    lists,
    recentItems: recent.data.map((item) => ({
      ...item,
      listName: listMap.get(item.listId) || '已归档清单',
    })),
    stats: {
      pending: pending.total,
      completed: completed.total,
      upcoming: upcoming.total,
      completedThisMonth: completedThisMonth.total,
    },
    unreadActivities: unread.total,
    listIds,
  }
}

async function handleGetListItems({ user, payload }) {
  const list = await getOne('lists', { _id: payload.listId, archivedAt: '' }, '清单不存在或已归档')
  await requireMember(list.spaceId, user._id)
  const [pending, completed] = await Promise.all([
    db.collection('items').where({ listId: list._id, status: 'pending', deletedAt: '' }).orderBy('createdAt', 'desc').limit(MAX_QUERY).get(),
    db.collection('items').where({ listId: list._id, status: 'completed', deletedAt: '' }).orderBy('completedAt', 'desc').limit(10).get(),
  ])
  return {
    list,
    pendingItems: pending.data,
    completedItems: completed.data,
  }
}

async function handleGetItemEditorData({ user, payload }) {
  let item = null
  let spaceId = payload.spaceId
  if (payload.itemId) {
    item = await getOne('items', { _id: payload.itemId, deletedAt: '' }, '事项不存在或已删除')
    spaceId = item.spaceId
  }
  const { space } = await requireMember(spaceId, user._id)
  const lists = await db.collection('lists').where({ spaceId, archivedAt: '' }).orderBy('sortOrder', 'asc').limit(MAX_QUERY).get()
  return { item, space, lists: lists.data }
}

async function handleSaveItem({ user, openid, payload }) {
  const title = requireText(payload.title, '事项标题', 40)
  const note = optionalText(payload.note, '简短说明', 500)
  const planDate = validateDateOnly(payload.planDate)
  const list = await getOne('lists', { _id: payload.listId, spaceId: payload.spaceId, archivedAt: '' }, '所选清单不可用')
  await requireMember(list.spaceId, user._id)
  await checkTextSafety(openid, [title, note])
  const updatedAt = now()

  if (payload.itemId) {
    const existing = await getOne('items', { _id: payload.itemId, deletedAt: '' }, '事项不存在或已删除')
    if (existing.spaceId !== list.spaceId) throw new AppError('VALIDATION_FAILED', '不能把事项移动到另一个空间')
    const result = await db.collection('items').where({
      _id: existing._id,
      version: Number(payload.version),
      deletedAt: '',
    }).update({
      data: {
        listId: list._id,
        title,
        note,
        planDate,
        planDateTimestamp: planDate ? new Date(`${planDate}T00:00:00+08:00`) : '',
        updatedBy: user._id,
        updatedAt,
        version: _.inc(1),
      },
    })
    if (!result.stats.updated) throw new AppError('CONFLICT', '这条事项刚被别人修改，请刷新后再编辑')
    await addActivity({ spaceId: list.spaceId, user, action: 'item_updated', targetType: 'item', targetId: existing._id, targetTitle: title })
    return { item: await getOne('items', { _id: existing._id }) }
  }

  const added = await db.collection('items').add({
    data: {
      spaceId: list.spaceId,
      listId: list._id,
      title,
      note,
      planDate,
      planDateTimestamp: planDate ? new Date(`${planDate}T00:00:00+08:00`) : '',
      status: 'pending',
      version: 1,
      createdBy: user._id,
      createdAt: updatedAt,
      updatedBy: user._id,
      updatedAt,
      completedBy: '',
      completedAt: '',
      deletedAt: '',
    },
  })
  await addActivity({ spaceId: list.spaceId, user, action: 'item_created', targetType: 'item', targetId: added._id, targetTitle: title })
  return { item: await getOne('items', { _id: added._id }) }
}

async function handleGetItem({ user, payload }) {
  const item = await getOne('items', { _id: payload.itemId, deletedAt: '' }, '事项不存在或已删除')
  await requireMember(item.spaceId, user._id)
  const [list, members, reminders] = await Promise.all([
    getOne('lists', { _id: item.listId }, '事项所属清单不存在'),
    getActiveMembers(item.spaceId),
    db.collection('reminders').where({ itemId: item._id }).orderBy('createdAt', 'desc').limit(30).get(),
  ])
  const recipientUsers = await queryUsersMap(reminders.data.map((entry) => entry.recipientUserId))
  const decorated = (await decorateItems([item], [list]))[0]
  return {
    item: decorated,
    members,
    reminders: reminders.data.map((reminder) => ({
      ...reminder,
      recipientName: (recipientUsers.get(reminder.recipientUserId) && recipientUsers.get(reminder.recipientUserId).displayName) || '已注销成员',
      statusLabel: reminderStatusLabel(reminder.status),
    })),
  }
}

async function handleSetItemStatus({ user, payload }) {
  const item = await getOne('items', { _id: payload.itemId, deletedAt: '' }, '事项不存在或已删除')
  await requireMember(item.spaceId, user._id)
  assertItemStatusTransition(item.status, payload.status)
  const timestamp = now()
  const completion = payload.status === 'completed'
    ? { completedBy: user._id, completedAt: timestamp }
    : { completedBy: '', completedAt: '' }
  const result = await db.collection('items').where({
    _id: item._id,
    status: item.status,
    deletedAt: '',
  }).update({
    data: {
      status: payload.status,
      ...completion,
      updatedBy: user._id,
      updatedAt: timestamp,
      version: _.inc(1),
    },
  })
  if (!result.stats.updated) throw new AppError('CONFLICT', '事项状态刚被别人修改，请刷新后重试')
  if (payload.status === 'completed') {
    await db.collection('reminders').where({
      itemId: item._id,
      status: _.in(ACTIVE_REMINDER_STATUSES),
    }).update({ data: { status: 'cancelled', cancelledReason: 'item_completed', updatedAt: timestamp } })
  }
  await addActivity({
    spaceId: item.spaceId,
    user,
    action: payload.status === 'completed' ? 'item_completed' : 'item_reopened',
    targetType: 'item',
    targetId: item._id,
    targetTitle: item.title,
  })
  return { item: await getOne('items', { _id: item._id }) }
}

async function handleDeleteItem({ user, payload }) {
  const item = await getOne('items', { _id: payload.itemId, deletedAt: '' }, '事项不存在或已删除')
  const { space } = await requireMember(item.spaceId, user._id)
  if (!canDeleteItem({ item, userId: user._id, ownerUserId: space.ownerUserId })) {
    throw new AppError('FORBIDDEN', '只有事项创建者或空间所有者可以删除')
  }
  const timestamp = now()
  await db.collection('items').doc(item._id).update({
    data: { deletedAt: timestamp, deletedBy: user._id, updatedAt: timestamp, version: _.inc(1) },
  })
  await db.collection('reminders').where({
    itemId: item._id,
    status: _.in(ACTIVE_REMINDER_STATUSES),
  }).update({ data: { status: 'cancelled', cancelledReason: 'item_deleted', updatedAt: timestamp } })
  await addActivity({ spaceId: item.spaceId, user, action: 'item_deleted', targetType: 'item', targetId: item._id, targetTitle: item.title })
  return { deleted: true }
}

async function handleRestoreItem({ user, payload }) {
  const item = await getOne('items', { _id: payload.itemId }, '事项不存在')
  await requireOwner(item.spaceId, user._id)
  if (!item.deletedAt) throw new AppError('CONFLICT', '事项不在回收站中')
  const age = Date.now() - new Date(item.deletedAt).getTime()
  if (age > 30 * 24 * 60 * 60 * 1000) throw new AppError('NOT_FOUND', '事项已超过可恢复期限')
  await db.collection('items').doc(item._id).update({
    data: { deletedAt: '', deletedBy: '', updatedAt: now(), version: _.inc(1) },
  })
  await addActivity({ spaceId: item.spaceId, user, action: 'item_restored', targetType: 'item', targetId: item._id, targetTitle: item.title })
  return { item: await getOne('items', { _id: item._id }) }
}

async function handleGetCalendarItems({ user, payload }) {
  await requireMember(payload.spaceId, user._id)
  validateDateOnly(payload.startDate)
  validateDateOnly(payload.endDate)
  const [items, lists] = await Promise.all([
    db.collection('items').where({
      spaceId: payload.spaceId,
      status: 'pending',
      deletedAt: '',
      planDate: _.gte(payload.startDate).and(_.lt(payload.endDate)),
    }).orderBy('planDate', 'asc').limit(MAX_QUERY).get(),
    db.collection('lists').where({ spaceId: payload.spaceId }).limit(MAX_QUERY).get(),
  ])
  return { items: await decorateItems(items.data, lists.data) }
}

async function handleGetCompletedItems({ user, payload }) {
  await requireMember(payload.spaceId, user._id)
  const where = { spaceId: payload.spaceId, status: 'completed', deletedAt: '' }
  if (payload.listId) where.listId = payload.listId
  const [items, lists] = await Promise.all([
    db.collection('items').where(where).orderBy('completedAt', 'desc').limit(MAX_QUERY).get(),
    db.collection('lists').where({ spaceId: payload.spaceId }).orderBy('sortOrder', 'asc').limit(MAX_QUERY).get(),
  ])
  return {
    items: await decorateItems(items.data, lists.data),
    lists: lists.data.filter((list) => !list.archivedAt),
  }
}

async function handleGetActivities({ user, payload }) {
  const { membership } = await requireMember(payload.spaceId, user._id)
  const result = await db.collection('activities').where({ spaceId: payload.spaceId }).orderBy('createdAt', 'desc').limit(60).get()
  await db.collection('memberships').doc(membership._id).update({ data: { lastReadActivityAt: now() } })
  return {
    activities: result.data.map((entry) => ({ ...entry, actionLabel: activityLabel(entry.action) })),
  }
}

async function handleCreateSpace({ user, openid, payload }) {
  const name = requireText(payload.name, '空间名称', 20)
  await checkTextSafety(openid, [name])
  const createdAt = now()
  const added = await db.collection('spaces').add({
    data: {
      type: 'shared',
      name,
      ownerUserId: user._id,
      personalKey: '',
      deletedAt: '',
      createdAt,
      updatedAt: createdAt,
    },
  })
  try {
    await db.collection('memberships').add({
      data: {
        spaceId: added._id,
        userId: user._id,
        role: 'owner',
        status: 'active',
        joinedAt: createdAt,
        lastReadActivityAt: createdAt,
      },
    })
    await seedDefaultLists(added._id, user._id, createdAt)
  } catch (error) {
    await Promise.all([
      db.collection('lists').where({ spaceId: added._id }).remove(),
      db.collection('memberships').where({ spaceId: added._id }).remove(),
    ])
    await db.collection('spaces').doc(added._id).remove()
    throw error
  }
  await addActivity({ spaceId: added._id, user, action: 'space_created', targetType: 'space', targetId: added._id, targetTitle: name })
  return { space: await getOne('spaces', { _id: added._id }) }
}

async function handleGetSpaceSettings({ user, payload }) {
  const { space } = await requireMember(payload.spaceId, user._id)
  const recycleCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  const [members, lists, recycleItems, cachedInvite] = await Promise.all([
    getActiveMembers(space._id),
    listsWithCounts(space._id),
    space.ownerUserId === user._id
      ? db.collection('items').where({
          spaceId: space._id,
          deletedAt: _.gte(recycleCutoff),
        }).orderBy('deletedAt', 'desc').limit(30).get()
      : Promise.resolve({ data: [] }),
    space.ownerUserId === user._id && payload.inviteId
      ? db.collection('invites').where({
          _id: payload.inviteId,
          spaceId: space._id,
          status: 'active',
          expiresAt: _.gt(now()),
        }).limit(1).get()
      : Promise.resolve({ data: [] }),
  ])
  return {
    space,
    members: members.map((entry) => ({
      ...entry,
      role: entry.userId === space.ownerUserId ? 'owner' : 'member',
    })),
    lists,
    recycleItems: recycleItems.data,
    inviteActive: cachedInvite.data.length === 1,
  }
}

async function handleCreateList({ user, openid, payload }) {
  const name = requireText(payload.name, '清单名称', 20)
  const icon = optionalText(payload.icon, '清单标记', 2) || '○'
  await requireMember(payload.spaceId, user._id)
  await checkTextSafety(openid, [name])
  const existing = await db.collection('lists').where({ spaceId: payload.spaceId, archivedAt: '' }).count()
  const createdAt = now()
  const added = await db.collection('lists').add({
    data: {
      spaceId: payload.spaceId,
      name,
      icon,
      colorIndex: existing.total % 4,
      sortOrder: existing.total,
      isPreset: false,
      archivedAt: '',
      createdBy: user._id,
      createdAt,
      updatedAt: createdAt,
    },
  })
  await addActivity({ spaceId: payload.spaceId, user, action: 'list_created', targetType: 'list', targetId: added._id, targetTitle: name })
  return { list: await getOne('lists', { _id: added._id }) }
}

async function handleArchiveList({ user, payload }) {
  const list = await getOne('lists', { _id: payload.listId, archivedAt: '' }, '清单不存在或已归档')
  await requireMember(list.spaceId, user._id)
  const pending = await db.collection('items').where({ listId: list._id, status: 'pending', deletedAt: '' }).count()
  if (pending.total) throw new AppError('CONFLICT', '清单中还有未完成事项，暂时不能归档')
  await db.collection('lists').doc(list._id).update({ data: { archivedAt: now(), updatedAt: now() } })
  return { archived: true }
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

async function handleCreateInvite({ user, payload }) {
  const { space } = await requireOwner(payload.spaceId, user._id)
  if (space.type !== 'shared') throw new AppError('VALIDATION_FAILED', '个人空间不能邀请成员')
  await db.collection('invites').where({ spaceId: space._id, status: 'active' }).update({
    data: { status: 'revoked', revokedAt: now() },
  })
  const token = crypto.randomBytes(24).toString('base64url')
  const createdAt = now()
  const expiresAt = new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000)
  const added = await db.collection('invites').add({
    data: {
      tokenHash: tokenHash(token),
      spaceId: space._id,
      createdBy: user._id,
      status: 'active',
      createdAt,
      expiresAt,
    },
  })
  return { invite: { _id: added._id, token, expiresAt } }
}

async function handleRevokeInvite({ user, payload }) {
  const invite = await getOne('invites', { _id: payload.inviteId, status: 'active' }, '邀请不存在或已失效')
  await requireOwner(invite.spaceId, user._id)
  await db.collection('invites').doc(invite._id).update({ data: { status: 'revoked', revokedAt: now() } })
  return { revoked: true }
}

async function resolveInvite(token) {
  const value = requireText(token, '邀请凭证', 128)
  const invite = await getOne('invites', {
    tokenHash: tokenHash(value),
    status: 'active',
    expiresAt: _.gt(now()),
  }, '邀请不存在、已撤销或已经过期')
  const space = await getOne('spaces', { _id: invite.spaceId, type: 'shared', deletedAt: '' }, '空间不存在或已删除')
  return { invite, space }
}

async function handleGetInvite({ payload }) {
  const { invite, space } = await resolveInvite(payload.token)
  const owner = await getOne('users', { _id: space.ownerUserId }, '邀请人账号不存在')
  return {
    invite: {
      _id: invite._id,
      spaceName: space.name,
      ownerName: owner.displayName || '一位成员',
      expiresAt: invite.expiresAt,
    },
  }
}

async function handleJoinSpace({ user, openid, payload }) {
  const displayName = requireText(payload.displayName, '称呼', 12)
  await checkTextSafety(openid, [displayName])
  const { space } = await resolveInvite(payload.token)
  const existing = await db.collection('memberships').where({ spaceId: space._id, userId: user._id }).limit(1).get()
  const timestamp = now()
  if (existing.data.length) {
    await db.collection('memberships').doc(existing.data[0]._id).update({
      data: { status: 'active', role: existing.data[0].role === 'owner' ? 'owner' : 'member', joinedAt: timestamp, lastReadActivityAt: timestamp },
    })
  } else {
    await db.collection('memberships').add({
      data: { spaceId: space._id, userId: user._id, role: 'member', status: 'active', joinedAt: timestamp, lastReadActivityAt: timestamp },
    })
  }
  await db.collection('users').doc(user._id).update({ data: { displayName, updatedAt: timestamp } })
  user.displayName = displayName
  await addActivity({ spaceId: space._id, user, action: 'member_joined', targetType: 'space', targetId: space._id, targetTitle: space.name })
  return { space }
}

async function handleTransferOwnership({ user, payload }) {
  const { space } = await requireOwner(payload.spaceId, user._id)
  if (space.type !== 'shared') throw new AppError('VALIDATION_FAILED', '个人空间不能转让')
  if (payload.targetUserId === user._id) throw new AppError('VALIDATION_FAILED', '不能把空间转让给自己')
  const target = await getMembership(space._id, payload.targetUserId)
  const ownerMembership = await getMembership(space._id, user._id)
  const timestamp = now()
  const ownership = await db.collection('spaces').where({
    _id: space._id,
    ownerUserId: user._id,
    deletedAt: '',
  }).update({ data: { ownerUserId: target.userId, updatedAt: timestamp } })
  if (!ownership.stats.updated) {
    throw new AppError('CONFLICT', '空间所有权刚被修改，请刷新后重试')
  }
  await Promise.all([
    db.collection('memberships').doc(ownerMembership._id).update({ data: { role: 'member' } }),
    db.collection('memberships').doc(target._id).update({ data: { role: 'owner' } }),
  ])
  return { transferred: true }
}

async function handleRemoveMember({ user, payload }) {
  const { space } = await requireOwner(payload.spaceId, user._id)
  if (payload.targetUserId === user._id) throw new AppError('VALIDATION_FAILED', '所有者不能把自己移出空间')
  const membership = await getMembership(space._id, payload.targetUserId)
  await db.collection('memberships').doc(membership._id).update({ data: { status: 'removed', removedAt: now() } })
  await db.collection('reminders').where({
    spaceId: space._id,
    recipientUserId: payload.targetUserId,
    status: _.in(ACTIVE_REMINDER_STATUSES),
  }).update({ data: { status: 'cancelled', cancelledReason: 'member_removed', updatedAt: now() } })
  return { removed: true }
}

async function handleLeaveSpace({ user, payload }) {
  const { space, membership } = await requireMember(payload.spaceId, user._id)
  if (space.type === 'personal') throw new AppError('VALIDATION_FAILED', '不能离开个人空间')
  if (space.ownerUserId === user._id) throw new AppError('CONFLICT', '请先转让空间所有权')
  await db.collection('memberships').doc(membership._id).update({ data: { status: 'left', removedAt: now() } })
  await db.collection('reminders').where({
    spaceId: space._id,
    recipientUserId: user._id,
    status: _.in(ACTIVE_REMINDER_STATUSES),
  }).update({ data: { status: 'cancelled', cancelledReason: 'member_left', updatedAt: now() } })
  return { left: true }
}

async function handleDeleteSpace({ user, payload }) {
  const { space } = await requireOwner(payload.spaceId, user._id)
  if (space.type === 'personal') throw new AppError('VALIDATION_FAILED', '个人空间不能单独删除')
  const timestamp = now()
  await Promise.all([
    db.collection('spaces').doc(space._id).update({
      data: { deletedAt: timestamp, deletedBy: user._id, updatedAt: timestamp },
    }),
    db.collection('invites').where({ spaceId: space._id, status: 'active' }).update({
      data: { status: 'revoked', revokedAt: timestamp },
    }),
    db.collection('reminders').where({
      spaceId: space._id,
      status: _.in(ACTIVE_REMINDER_STATUSES),
    }).update({ data: { status: 'cancelled', cancelledReason: 'space_deleted', updatedAt: timestamp } }),
  ])
  return { deleted: true }
}

async function handleRestoreSpace({ user, payload }) {
  const space = await getOne('spaces', {
    _id: payload.spaceId,
    ownerUserId: user._id,
    type: 'shared',
    deletedAt: _.neq(''),
  }, '待恢复空间不存在')
  const age = Date.now() - new Date(space.deletedAt).getTime()
  if (age > 30 * 24 * 60 * 60 * 1000) throw new AppError('NOT_FOUND', '空间已超过可恢复期限')
  await db.collection('spaces').doc(space._id).update({
    data: { deletedAt: '', deletedBy: '', updatedAt: now() },
  })
  return { space: await getOne('spaces', { _id: space._id }) }
}

async function handleProposeReminders({ user, payload }) {
  const item = await getOne('items', { _id: payload.itemId, status: 'pending', deletedAt: '' }, '只有待完成事项可以设置提醒')
  await requireMember(item.spaceId, user._id)
  const scheduledAt = validateScheduledAt(payload.scheduledAt)
  if (!Array.isArray(payload.recipientUserIds)) {
    throw new AppError('VALIDATION_FAILED', '提醒接收人格式不正确')
  }
  const recipientUserIds = Array.from(new Set(payload.recipientUserIds.filter(
    (entry) => typeof entry === 'string' && entry,
  )))
  if (!recipientUserIds.length) throw new AppError('VALIDATION_FAILED', '至少选择一位提醒接收人')
  const members = await getActiveMembers(item.spaceId)
  const activeIds = new Set(members.map((entry) => entry.userId))
  if (recipientUserIds.some((id) => !activeIds.has(id))) {
    throw new AppError('VALIDATION_FAILED', '提醒接收人必须是当前空间成员')
  }
  const sending = await db.collection('reminders').where({
    itemId: item._id,
    recipientUserId: _.in(recipientUserIds),
    status: 'sending',
  }).count()
  if (sending.total) {
    throw new AppError('CONFLICT', '已有一条提醒正在发送，请稍后再试')
  }
  const timestamp = now()
  const reminders = []
  for (const recipientUserId of recipientUserIds) {
    await db.collection('reminders').where({
      itemId: item._id,
      recipientUserId,
      status: _.in(['pending_confirmation', 'scheduled']),
    }).update({ data: { status: 'cancelled', cancelledReason: 'replaced', updatedAt: timestamp } })
    const added = await db.collection('reminders').add({
      data: {
        spaceId: item.spaceId,
        itemId: item._id,
        proposerUserId: user._id,
        recipientUserId,
        scheduledAt,
        status: 'pending_confirmation',
        attemptCount: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    })
    reminders.push({ _id: added._id, recipientUserId, scheduledAt, status: 'pending_confirmation' })
  }
  return { reminders }
}

async function handleConfirmReminder({ user, payload }) {
  const reminder = await getOne('reminders', { _id: payload.reminderId }, '提醒不存在')
  if (reminder.recipientUserId !== user._id) throw new AppError('FORBIDDEN', '只有提醒接收人可以确认')
  if (reminder.status !== 'pending_confirmation') throw new AppError('CONFLICT', '提醒已经处理，请刷新查看')
  await requireMember(reminder.spaceId, user._id)
  const timestamp = now()
  const expired = new Date(reminder.scheduledAt).getTime() <= timestamp.getTime()
  const status = payload.accepted && !expired ? 'scheduled' : (expired ? 'expired' : 'cancelled')
  const result = await db.collection('reminders').where({
    _id: reminder._id,
    recipientUserId: user._id,
    status: 'pending_confirmation',
  }).update({
    data: {
      status,
      confirmedAt: payload.accepted ? timestamp : '',
      cancelledReason: payload.accepted ? '' : (payload.reason || 'declined'),
      updatedAt: timestamp,
    },
  })
  if (!result.stats.updated) throw new AppError('CONFLICT', '提醒已经处理，请刷新查看')
  return { status }
}

async function enrichReminders(reminders) {
  const itemsResult = reminders.length
    ? await db.collection('items').where({ _id: _.in(Array.from(new Set(reminders.map((entry) => entry.itemId)))) }).limit(MAX_QUERY).get()
    : { data: [] }
  const spacesResult = reminders.length
    ? await db.collection('spaces').where({ _id: _.in(Array.from(new Set(reminders.map((entry) => entry.spaceId)))) }).limit(MAX_QUERY).get()
    : { data: [] }
  const users = await queryUsersMap(reminders.flatMap((entry) => [entry.proposerUserId, entry.recipientUserId]))
  const items = new Map(itemsResult.data.map((item) => [item._id, item]))
  const spaces = new Map(spacesResult.data.map((space) => [space._id, space]))
  return reminders.map((entry) => ({
    ...entry,
    itemTitle: (items.get(entry.itemId) && items.get(entry.itemId).title) || '已删除事项',
    spaceName: (spaces.get(entry.spaceId) && spaces.get(entry.spaceId).name) || '已删除空间',
    proposerName: (users.get(entry.proposerUserId) && users.get(entry.proposerUserId).displayName) || '已注销成员',
    recipientName: (users.get(entry.recipientUserId) && users.get(entry.recipientUserId).displayName) || '已注销成员',
    statusLabel: reminderStatusLabel(entry.status),
  }))
}

async function handleGetReminderCenter({ user }) {
  const [incoming, outgoing, scheduled] = await Promise.all([
    db.collection('reminders').where({ recipientUserId: user._id, status: 'pending_confirmation' }).orderBy('createdAt', 'desc').limit(MAX_QUERY).get(),
    db.collection('reminders').where({ proposerUserId: user._id, recipientUserId: _.neq(user._id), status: 'pending_confirmation' }).orderBy('createdAt', 'desc').limit(MAX_QUERY).get(),
    db.collection('reminders').where({ recipientUserId: user._id, status: 'scheduled' }).orderBy('scheduledAt', 'asc').limit(MAX_QUERY).get(),
  ])
  return {
    incoming: await enrichReminders(incoming.data),
    outgoing: await enrichReminders(outgoing.data),
    scheduled: await enrichReminders(scheduled.data),
  }
}

async function handleCancelReminder({ user, payload }) {
  const reminder = await getOne('reminders', { _id: payload.reminderId }, '提醒不存在')
  if (![reminder.recipientUserId, reminder.proposerUserId].includes(user._id)) {
    throw new AppError('FORBIDDEN', '你不能取消这条提醒')
  }
  if (!ACTIVE_REMINDER_STATUSES.includes(reminder.status)) {
    throw new AppError('CONFLICT', '提醒已经结束，不能再取消')
  }
  await db.collection('reminders').doc(reminder._id).update({
    data: { status: 'cancelled', cancelledReason: 'user_cancelled', updatedAt: now() },
  })
  return { cancelled: true }
}

async function handleGetProfile({ user }) {
  const recycleCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  const [spaces, pending, deletedSpaces] = await Promise.all([
    getSpacesForUser(user._id),
    db.collection('reminders').where({ recipientUserId: user._id, status: 'pending_confirmation' }).count(),
    db.collection('spaces').where({
      ownerUserId: user._id,
      type: 'shared',
      deletedAt: _.gte(recycleCutoff),
    }).orderBy('deletedAt', 'desc').limit(20).get(),
  ])
  return { user: publicUser(user), spaces, deletedSpaces: deletedSpaces.data, pendingReminderCount: pending.total }
}

async function handleUpdateProfile({ user, openid, payload }) {
  const displayName = requireText(payload.displayName, '称呼', 12)
  await checkTextSafety(openid, [displayName])
  await db.collection('users').doc(user._id).update({ data: { displayName, updatedAt: now() } })
  return { user: publicUser({ ...user, displayName }) }
}

async function handleDeleteAccount({ user }) {
  const ownedShared = await db.collection('spaces').where({
    ownerUserId: user._id,
    type: 'shared',
    deletedAt: '',
  }).count()
  if (ownedShared.total) throw new AppError('CONFLICT', '请先转让或删除你拥有的共享空间')
  const personal = await db.collection('spaces').where({ personalKey: user._id, deletedAt: '' }).limit(1).get()
  const timestamp = now()
  if (personal.data.length) {
    const spaceId = personal.data[0]._id
    await Promise.all([
      db.collection('memberships').where({ spaceId }).remove(),
      db.collection('lists').where({ spaceId }).remove(),
      db.collection('items').where({ spaceId }).remove(),
      db.collection('reminders').where({ spaceId }).remove(),
      db.collection('activities').where({ spaceId }).remove(),
      db.collection('invites').where({ spaceId }).remove(),
    ])
    await db.collection('spaces').doc(spaceId).remove()
  }
  await Promise.all([
    db.collection('memberships').where({ userId: user._id, status: 'active' }).update({ data: { status: 'account_deleted', removedAt: timestamp } }),
    db.collection('reminders').where({ recipientUserId: user._id, status: _.in(ACTIVE_REMINDER_STATUSES) }).update({ data: { status: 'cancelled', cancelledReason: 'account_deleted', updatedAt: timestamp } }),
    db.collection('activities').where({ actorUserId: user._id }).update({ data: { actorUserId: '', actorName: '已注销成员' } }),
  ])
  await db.collection('users').doc(user._id).remove()
  return { deleted: true }
}

const handlers = {
  bootstrap: handleBootstrap,
  getSpaceOverview: handleGetSpaceOverview,
  getListItems: handleGetListItems,
  getItemEditorData: handleGetItemEditorData,
  saveItem: handleSaveItem,
  getItem: handleGetItem,
  setItemStatus: handleSetItemStatus,
  deleteItem: handleDeleteItem,
  restoreItem: handleRestoreItem,
  getCalendarItems: handleGetCalendarItems,
  getCompletedItems: handleGetCompletedItems,
  getActivities: handleGetActivities,
  createSpace: handleCreateSpace,
  getSpaceSettings: handleGetSpaceSettings,
  createList: handleCreateList,
  archiveList: handleArchiveList,
  createInvite: handleCreateInvite,
  revokeInvite: handleRevokeInvite,
  getInvite: handleGetInvite,
  joinSpace: handleJoinSpace,
  transferOwnership: handleTransferOwnership,
  removeMember: handleRemoveMember,
  leaveSpace: handleLeaveSpace,
  deleteSpace: handleDeleteSpace,
  restoreSpace: handleRestoreSpace,
  proposeReminders: handleProposeReminders,
  confirmReminder: handleConfirmReminder,
  getReminderCenter: handleGetReminderCenter,
  cancelReminder: handleCancelReminder,
  getProfile: handleGetProfile,
  updateProfile: handleUpdateProfile,
  deleteAccount: handleDeleteAccount,
}

exports.main = async (event = {}) => {
  try {
    const action = event.action
    const handler = handlers[action]
    if (!handler) throw new AppError('UNKNOWN_ACTION', '不支持的操作')
    const payload = event.payload || {}
    if (typeof payload !== 'object' || Array.isArray(payload)) {
      throw new AppError('VALIDATION_FAILED', '请求格式不正确')
    }
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
      throw new AppError('PAYLOAD_TOO_LARGE', '请求内容过大')
    }
    const wxContext = cloud.getWXContext()
    if (!wxContext.OPENID) throw new AppError('UNAUTHENTICATED', '无法识别当前微信用户')
    const user = await getUserByOpenid(wxContext.OPENID)
    const data = await handler({
      user,
      openid: wxContext.OPENID,
      payload,
    })
    return ok(data)
  } catch (error) {
    console.error('life-list-api', error)
    return fail(error)
  }
}
