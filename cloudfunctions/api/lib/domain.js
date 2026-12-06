const DEFAULT_LISTS = [
  { name: '想看的电影', icon: '映', colorIndex: 0 },
  { name: '想去的地方', icon: '行', colorIndex: 1 },
  { name: '想读的书', icon: '读', colorIndex: 2 },
  { name: '其他想做的事', icon: '愿', colorIndex: 3 },
]

const ACTIVE_REMINDER_STATUSES = ['pending_confirmation', 'scheduled', 'sending']

const REMINDER_STATUS_LABELS = {
  pending_confirmation: '等待确认',
  scheduled: '已启用',
  sending: '发送中',
  sent: '已发送',
  cancelled: '已取消',
  expired: '已过期',
  failed: '发送失败',
}

const ACTIVITY_LABELS = {
  item_created: '记下了',
  item_updated: '修改了',
  item_completed: '完成了',
  item_reopened: '重新打开了',
  item_deleted: '删除了',
  item_restored: '恢复了',
  member_joined: '加入了空间',
  member_removed: '离开了空间',
  space_created: '创建了空间',
  list_created: '新建了清单',
}

class AppError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.details = details
  }
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function requireText(value, field, maxLength) {
  const text = cleanText(value)
  if (!text) throw new AppError('VALIDATION_FAILED', `${field}不能为空`)
  if (text.length > maxLength) {
    throw new AppError('VALIDATION_FAILED', `${field}不能超过 ${maxLength} 个字符`)
  }
  return text
}

function optionalText(value, field, maxLength) {
  const text = cleanText(value)
  if (text.length > maxLength) {
    throw new AppError('VALIDATION_FAILED', `${field}不能超过 ${maxLength} 个字符`)
  }
  return text
}

function validateDateOnly(value) {
  if (!value) return ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError('VALIDATION_FAILED', '计划日期格式不正确')
  }
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new AppError('VALIDATION_FAILED', '计划日期无效')
  }
  return value
}

function validateScheduledAt(value, now = Date.now()) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new AppError('VALIDATION_FAILED', '提醒时间格式不正确')
  }
  if (date.getTime() <= now) {
    throw new AppError('VALIDATION_FAILED', '提醒时间需要晚于现在')
  }
  return date
}

function initialForName(name) {
  const text = cleanText(name)
  return text ? Array.from(text)[0] : '我'
}

function canDeleteItem({ item, userId, ownerUserId }) {
  return item.createdBy === userId || ownerUserId === userId
}

function assertItemStatusTransition(current, next) {
  const allowed = (
    (current === 'pending' && next === 'completed') ||
    (current === 'completed' && next === 'pending')
  )
  if (!allowed) {
    throw new AppError('CONFLICT', '事项状态已经发生变化，请刷新后重试')
  }
}

function reminderStatusLabel(status) {
  return REMINDER_STATUS_LABELS[status] || status
}

function activityLabel(action) {
  return ACTIVITY_LABELS[action] || '更新了内容'
}

function isTransientWechatError(code) {
  return [45009, -1, 50001].includes(Number(code))
}

module.exports = {
  ACTIVE_REMINDER_STATUSES,
  ACTIVITY_LABELS,
  AppError,
  DEFAULT_LISTS,
  REMINDER_STATUS_LABELS,
  activityLabel,
  assertItemStatusTransition,
  canDeleteItem,
  cleanText,
  initialForName,
  isTransientWechatError,
  optionalText,
  reminderStatusLabel,
  requireText,
  validateDateOnly,
  validateScheduledAt,
}
