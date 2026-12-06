const test = require('node:test')
const assert = require('node:assert/strict')
const {
  AppError,
  assertItemStatusTransition,
  canDeleteItem,
  initialForName,
  reminderStatusLabel,
  requireText,
  validateDateOnly,
  validateScheduledAt,
} = require('../cloudfunctions/api/lib/domain')

test('轻量事项标题会清理空白并限制长度', () => {
  assert.equal(requireText('  去海边看日出  ', '事项标题', 40), '去海边看日出')
  assert.throws(
    () => requireText('   ', '事项标题', 40),
    (error) => error instanceof AppError && error.code === 'VALIDATION_FAILED',
  )
  assert.throws(() => requireText('12345', '标题', 4), /不能超过 4/)
})

test('日期字段只接受日期字符串，提醒必须晚于当前时间', () => {
  assert.equal(validateDateOnly('2026-08-09'), '2026-08-09')
  assert.equal(validateDateOnly(''), '')
  assert.throws(() => validateDateOnly('2026/08/09'), /格式不正确/)
  assert.throws(() => validateDateOnly('2026-02-31'), /日期无效/)
  const future = validateScheduledAt('2026-08-10T12:00:00.000Z', Date.parse('2026-08-09T00:00:00.000Z'))
  assert.equal(future.toISOString(), '2026-08-10T12:00:00.000Z')
  assert.throws(
    () => validateScheduledAt('2026-08-08T12:00:00.000Z', Date.parse('2026-08-09T00:00:00.000Z')),
    /需要晚于现在/,
  )
})

test('事项只允许待完成与已完成之间切换', () => {
  assert.doesNotThrow(() => assertItemStatusTransition('pending', 'completed'))
  assert.doesNotThrow(() => assertItemStatusTransition('completed', 'pending'))
  assert.throws(
    () => assertItemStatusTransition('pending', 'pending'),
    (error) => error.code === 'CONFLICT',
  )
})

test('事项仅创建者或空间所有者可以删除', () => {
  const item = { createdBy: 'creator' }
  assert.equal(canDeleteItem({ item, userId: 'creator', ownerUserId: 'owner' }), true)
  assert.equal(canDeleteItem({ item, userId: 'owner', ownerUserId: 'owner' }), true)
  assert.equal(canDeleteItem({ item, userId: 'member', ownerUserId: 'owner' }), false)
})

test('成员称呼和提醒状态生成稳定展示值', () => {
  assert.equal(initialForName(' 小满 '), '小')
  assert.equal(initialForName(''), '我')
  assert.equal(reminderStatusLabel('pending_confirmation'), '等待确认')
  assert.equal(reminderStatusLabel('sent'), '已发送')
})
