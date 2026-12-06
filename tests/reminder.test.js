const test = require('node:test')
const assert = require('node:assert/strict')
const {
  buildTemplateData,
  classifyWechatError,
  formatChinaDateTime,
  requiredConfig,
  shouldRetry,
  truncate,
} = require('../cloudfunctions/reminderDispatcher/lib/reminder')

test('提醒模板缺少关键字段时保持未配置状态', () => {
  const missing = requiredConfig({})
  assert.equal(missing.valid, false)
  assert.deepEqual(missing.missing, ['templateId', 'titleKey', 'dateKey'])

  const configured = requiredConfig({
    REMINDER_TEMPLATE_ID: 'template',
    REMINDER_TITLE_KEY: 'thing1',
    REMINDER_DATE_KEY: 'time2',
  })
  assert.equal(configured.valid, true)
  assert.equal(configured.miniprogramState, 'formal')
})

test('模板数据按实际字段映射并控制长度', () => {
  const config = {
    titleKey: 'thing1',
    dateKey: 'time2',
    spaceKey: 'thing3',
  }
  const data = buildTemplateData({
    item: { title: '这是一个非常长非常长非常长非常长的人生清单事项' },
    space: { name: '我们的周末' },
    reminder: { scheduledAt: '2026-08-09T02:30:00.000Z' },
    config,
  })
  assert.equal(data.thing1.value, truncate('这是一个非常长非常长非常长非常长的人生清单事项', 20))
  assert.equal(data.time2.value, '2026-08-09 10:30')
  assert.equal(data.thing3.value, '我们的周末')
})

test('中国时区格式不依赖运行机器所在时区', () => {
  assert.equal(formatChinaDateTime('2026-12-31T16:05:00.000Z'), '2027-01-01 00:05')
})

test('微信永久错误不重试，临时错误只在五分钟与三次内重试', () => {
  assert.deepEqual(classifyWechatError({ errCode: 43101 }), { type: 'permanent', code: 43101 })
  assert.deepEqual(classifyWechatError({ errCode: -1 }), { type: 'transient', code: -1 })
  const now = Date.parse('2026-08-09T10:04:00.000Z')
  assert.equal(shouldRetry({
    error: { errCode: -1 },
    attemptCount: 1,
    scheduledAt: '2026-08-09T10:00:00.000Z',
    now,
  }), true)
  assert.equal(shouldRetry({
    error: { errCode: -1 },
    attemptCount: 3,
    scheduledAt: '2026-08-09T10:00:00.000Z',
    now,
  }), false)
  assert.equal(shouldRetry({
    error: { errCode: -1 },
    attemptCount: 1,
    scheduledAt: '2026-08-09T09:58:00.000Z',
    now,
  }), false)
})

