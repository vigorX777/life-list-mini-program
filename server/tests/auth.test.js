const test = require('node:test')
const assert = require('node:assert/strict')
const { loginWithWechat } = require('../src/auth')
const { sha256 } = require('../src/domain')

function fakePool() {
  const calls = []
  const user = { id: '018f5c9e-7b8d-7a31-8d2a-11dce8f42abc', openid: 'openid-test', display_name: '', created_at: new Date(), updated_at: new Date() }
  const space = { id: '018f5c9e-7b8d-7a31-8d2a-11dce8f42abd', type: 'personal', name: '我的人生清单', owner_user_id: user.id, created_at: new Date(), updated_at: new Date() }
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params })
      if (/INSERT INTO users/.test(sql)) return { rowCount: 1, rows: [user] }
      if (/INSERT INTO spaces/.test(sql)) return { rowCount: 1, rows: [space] }
      if (/INSERT INTO sessions/.test(sql)) return { rowCount: 1, rows: [{ expires_at: new Date(Date.now() + 1000) }] }
      return { rowCount: 1, rows: [] }
    },
    release() {},
  }
  return { calls, connect: async () => client }
}

test('登录只把随机令牌哈希写入会话表并幂等建立六类清单', async () => {
  const db = fakePool()
  const wechat = { code2Session: async () => ({ openid: 'openid-test' }) }
  const result = await loginWithWechat({ db, wechat, code: 'single-use-code' })
  const sessionCall = db.calls.find((entry) => /INSERT INTO sessions/.test(entry.sql))
  assert.ok(result.token.length >= 40)
  assert.equal(sessionCall.params[1], sha256(result.token))
  assert.notEqual(sessionCall.params[1], result.token)
  assert.equal(db.calls.filter((entry) => /INSERT INTO lists/.test(entry.sql)).length, 6)
  assert.equal(db.calls.some((entry) => JSON.stringify(entry.params).includes('single-use-code')), false)
})
