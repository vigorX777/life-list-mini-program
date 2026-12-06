const test = require('node:test')
const assert = require('node:assert/strict')
const {
  dateKey,
  formatDate,
  monthCells,
  monthRange,
} = require('../miniprogram/utils/date')

test('月份范围使用右开区间', () => {
  assert.deepEqual(monthRange(2026, 7), {
    start: '2026-08-01',
    end: '2026-09-01',
  })
})

test('月历固定生成六周并从周一开始', () => {
  const cells = monthCells(2026, 7, [
    { planDate: '2026-08-09' },
    { planDate: '2026-08-09' },
  ])
  assert.equal(cells.length, 42)
  assert.equal(cells[0].key, '2026-07-27')
  assert.equal(cells.find((cell) => cell.key === '2026-08-09').count, 2)
})

test('日期展示保持轻量中文格式', () => {
  assert.equal(formatDate('2026-08-09'), '8月9日')
  assert.equal(formatDate(''), '未安排日期')
  assert.match(dateKey(new Date(2026, 7, 9)), /^2026-08-09$/)
})

