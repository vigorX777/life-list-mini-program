const { AppError } = require('./errors')

const FIXED_LISTS = [
  { category: 'watch', verb: '看', name: '想看的作品', hint: '书籍 · 电影 · 剧集 · 演出' },
  { category: 'go', verb: '去', name: '想去的地方', hint: '城市 · 小店 · 风景' },
  { category: 'eat', verb: '吃', name: '想吃的东西', hint: '餐厅 · 菜式 · 食谱' },
  { category: 'learn', verb: '学', name: '想学的技能', hint: '课程 · 手艺 · 知识' },
  { category: 'play', verb: '玩', name: '想体验的项目', hint: '活动 · 游戏 · 新鲜事' },
  { category: 'wish', verb: '愿', name: '想实现的愿望', hint: '生活 · 心愿 · 重要的事' },
]

const ACTIVE_REMINDER_STATUSES = ['pending_confirmation', 'scheduled', 'sending']
const REMINDER_STATUS_LABELS = {
  pending_confirmation: '等待确认', scheduled: '已启用', sending: '发送中', sent: '已发送',
  cancelled: '已取消', expired: '已过期', failed: '发送失败', delivery_unknown: '发送结果待确认',
}
const ACTIVITY_LABELS = {
  item_created: '记下了', item_updated: '修改了', item_completed: '完成了', item_reopened: '重新打开了',
  item_deleted: '删除了', item_restored: '恢复了', member_joined: '加入了空间', member_removed: '离开了空间',
  space_created: '创建了空间',
}

function cleanText(value) { return typeof value === 'string' ? value.trim() : '' }
function requireText(value, field, maxLength) {
  const text = cleanText(value)
  if (!text) throw new AppError('VALIDATION_FAILED', `${field}不能为空`)
  if (Array.from(text).length > maxLength) throw new AppError('VALIDATION_FAILED', `${field}不能超过 ${maxLength} 个字符`)
  return text
}
function optionalText(value, field, maxLength) {
  const text = cleanText(value)
  if (Array.from(text).length > maxLength) throw new AppError('VALIDATION_FAILED', `${field}不能超过 ${maxLength} 个字符`)
  return text
}
function validateDateOnly(value) {
  if (!value) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AppError('VALIDATION_FAILED', '计划日期格式不正确')
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new AppError('VALIDATION_FAILED', '计划日期无效')
  }
  return value
}
function validateScheduledAt(value, now = Date.now()) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new AppError('VALIDATION_FAILED', '提醒时间格式不正确')
  if (date.getTime() <= now) throw new AppError('VALIDATION_FAILED', '提醒时间需要晚于现在')
  return date
}
function requireUuid(value, field = '记录标识') {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new AppError('VALIDATION_FAILED', `${field}格式不正确`)
  }
  return value
}
function initialForName(name) { return Array.from(cleanText(name))[0] || '我' }
function assertItemStatusTransition(current, next) {
  if (!((current === 'pending' && next === 'completed') || (current === 'completed' && next === 'pending'))) {
    throw new AppError('CONFLICT', '事项状态已经发生变化，请刷新后重试')
  }
}
function reminderStatusLabel(status) { return REMINDER_STATUS_LABELS[status] || status }
function activityLabel(action) { return ACTIVITY_LABELS[action] || '更新了内容' }
function sha256(value) { return require('node:crypto').createHash('sha256').update(value).digest('hex') }
function shouldRetry({ kind, attemptCount, scheduledAt, now = Date.now() }) {
  return kind === 'transient' && attemptCount < 3 && now - new Date(scheduledAt).getTime() <= 5 * 60 * 1000
}

module.exports = {
  ACTIVE_REMINDER_STATUSES, FIXED_LISTS, activityLabel, assertItemStatusTransition, cleanText, initialForName,
  optionalText, reminderStatusLabel, requireText, requireUuid, sha256, shouldRetry, validateDateOnly, validateScheduledAt,
}
