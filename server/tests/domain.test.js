const test = require('node:test')
const assert = require('node:assert/strict')
const {
  FIXED_LISTS, assertItemStatusTransition, requireUuid, shouldRetry, validateDateOnly,
} = require('../src/domain')
const { publicTemplateId } = require('../src/actions')

test('固定六类清单顺序与文案不可漂移', () => {
  assert.deepEqual(FIXED_LISTS.map((entry) => `${entry.category}:${entry.verb}`), [
    'watch:看', 'go:去', 'eat:吃', 'learn:学', 'play:玩', 'wish:愿',
  ])
  assert.equal(new Set(FIXED_LISTS.map((entry) => entry.category)).size, 6)
})

test('标识、日期和事项状态执行严格验证', () => {
  assert.equal(requireUuid('018f5c9e-7b8d-7a31-8d2a-11dce8f42abc', '标识'), '018f5c9e-7b8d-7a31-8d2a-11dce8f42abc')
  assert.throws(() => requireUuid('not-an-id', '标识'), /格式不正确/)
  assert.equal(validateDateOnly('2026-08-09'), '2026-08-09')
  assert.throws(() => validateDateOnly('2026-02-30'), /无效/)
  assert.doesNotThrow(() => assertItemStatusTransition('pending', 'completed'))
  assert.throws(() => assertItemStatusTransition('completed', 'completed'), /刷新/)
})

test('明确临时错误只在五分钟窗口和三次内重试', () => {
  const scheduledAt = new Date(Date.now() - 30_000)
  assert.equal(shouldRetry({ kind: 'transient', attemptCount: 1, scheduledAt }), true)
  assert.equal(shouldRetry({ kind: 'transient', attemptCount: 3, scheduledAt }), false)
  assert.equal(shouldRetry({ kind: 'ambiguous', attemptCount: 1, scheduledAt }), false)
})

test('客户端只取得格式合法的公开订阅模板 ID', () => {
  assert.equal(publicTemplateId('template_123-abc'), 'template_123-abc')
  assert.equal(publicTemplateId('<fill-on-server>'), '')
  assert.equal(publicTemplateId('bad template'), '')
})
