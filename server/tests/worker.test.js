const test = require('node:test')
const assert = require('node:assert/strict')
const { dispatchOne, requiredReminderConfig, templateData } = require('../src/worker')

const reminder = {
  id: '018f5c9e-7b8d-7a31-8d2a-11dce8f42abc',
  item_id: '018f5c9e-7b8d-7a31-8d2a-11dce8f42abd',
  attempt_count: 0,
  scheduled_at: new Date(Date.now() - 1000),
}
const context = {
  ...reminder, item_title: '去看一场展览', item_status: 'pending', item_deleted_at: null,
  space_name: '我们的周末', space_deleted_at: null, openid: 'openid', member_active: true,
}
const config = { templateId: 'tpl', titleKey: 'thing1', dateKey: 'time2', spaceKey: 'thing3', miniprogramState: 'developer' }

function dbForDispatch() {
  const updates = []
  return {
    updates,
    async query(sql, params) {
      if (/SELECT r\.\*,i\.title/.test(sql)) return { rowCount: 1, rows: [context] }
      updates.push({ sql, params })
      return { rowCount: 1, rows: [] }
    },
  }
}

test('模板缺失时 worker 只清理不发送', () => {
  const result = requiredReminderConfig({})
  assert.equal(result.valid, false)
  assert.deepEqual(result.missing, ['templateId', 'titleKey', 'dateKey'])
})

test('发送结果不确定时进入 delivery_unknown 且不安排重试', async () => {
  const db = dbForDispatch()
  const wechat = { sendReminder: async () => ({ ok: false, kind: 'ambiguous', code: 'transport_unknown' }) }
  const result = await dispatchOne(db, wechat, config, reminder)
  assert.equal(result.status, 'delivery_unknown')
  assert.match(db.updates[0].sql, /delivery_unknown/)
})

test('明确临时错误安排五分钟后的有限重试', async () => {
  const db = dbForDispatch()
  const wechat = { sendReminder: async () => ({ ok: false, kind: 'transient', code: '45009' }) }
  const before = Date.now()
  const result = await dispatchOne(db, wechat, config, reminder)
  assert.equal(result.status, 'retry_scheduled')
  assert.equal(db.updates[0].params[0], 'scheduled')
  assert.ok(new Date(db.updates[0].params[2]).getTime() >= before + 4 * 60 * 1000)
})

test('模板内容限制长度并使用中国时区', () => {
  const data = templateData({ ...context, item_title: '很长'.repeat(30) }, config)
  assert.equal(Array.from(data.thing1.value).length, 20)
  assert.match(data.time2.value, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})
