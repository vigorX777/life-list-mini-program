const PERMANENT_WECHAT_CODES = new Set([40003, 40037, 43101, 43107, 45168, 47003])
const TRANSIENT_WECHAT_CODES = new Set([-1, 45009, 50001])

function requiredConfig(env) {
  const config = {
    templateId: env.REMINDER_TEMPLATE_ID || '',
    titleKey: env.REMINDER_TITLE_KEY || '',
    dateKey: env.REMINDER_DATE_KEY || '',
    spaceKey: env.REMINDER_SPACE_KEY || '',
    miniprogramState: env.MINIPROGRAM_STATE || 'formal',
  }
  const missing = ['templateId', 'titleKey', 'dateKey'].filter((key) => !config[key])
  return { ...config, valid: missing.length === 0, missing }
}

function truncate(value, maxLength) {
  return Array.from(String(value || '')).slice(0, maxLength).join('')
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function formatChinaDateTime(value) {
  const date = new Date(value)
  const china = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  return `${china.getUTCFullYear()}-${pad(china.getUTCMonth() + 1)}-${pad(china.getUTCDate())} ${pad(china.getUTCHours())}:${pad(china.getUTCMinutes())}`
}

function buildTemplateData({ item, space, reminder, config }) {
  const data = {
    [config.titleKey]: { value: truncate(item.title, 20) },
    [config.dateKey]: { value: formatChinaDateTime(reminder.scheduledAt) },
  }
  if (config.spaceKey) data[config.spaceKey] = { value: truncate(space.name, 20) }
  return data
}

function wechatErrorCode(error) {
  return Number(error && (error.errCode ?? error.errcode ?? error.code))
}

function classifyWechatError(error) {
  const code = wechatErrorCode(error)
  if (PERMANENT_WECHAT_CODES.has(code)) return { type: 'permanent', code }
  if (TRANSIENT_WECHAT_CODES.has(code) || !Number.isFinite(code)) return { type: 'transient', code }
  return { type: 'permanent', code }
}

function shouldRetry({ error, attemptCount, scheduledAt, now = Date.now() }) {
  const classification = classifyWechatError(error)
  const withinWindow = now - new Date(scheduledAt).getTime() <= 5 * 60 * 1000
  return classification.type === 'transient' && attemptCount < 3 && withinWindow
}

module.exports = {
  buildTemplateData,
  classifyWechatError,
  formatChinaDateTime,
  requiredConfig,
  shouldRetry,
  truncate,
  wechatErrorCode,
}

