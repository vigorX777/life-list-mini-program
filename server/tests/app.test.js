const test = require('node:test')
const assert = require('node:assert/strict')
const { buildApp } = require('../src/app')

const user = { id: '018f5c9e-7b8d-7a31-8d2a-11dce8f42abc', openid: 'openid', display_name: '', status: 'active', created_at: new Date() }
const wechat = { code2Session: async () => ({ openid: 'openid' }), checkTextSafety: async () => {} }

test('健康检查不返回版本或配置', async () => {
  const db = { query: async () => ({ rowCount: 1, rows: [{ '?column?': 1 }] }) }
  const app = await buildApp({ db, wechat, logger: false })
  const response = await app.inject({ method: 'GET', url: '/healthz' })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { ok: true })
  await app.close()
})

test('过期会话被拒绝且保持统一错误包络', async () => {
  const db = { query: async () => ({ rowCount: 0, rows: [] }) }
  const app = await buildApp({ db, wechat, logger: false })
  const response = await app.inject({ method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${'a'.repeat(43)}` }, payload: { action: 'bootstrap', payload: {} } })
  assert.equal(response.statusCode, 401)
  assert.equal(response.json().ok, false)
  assert.equal(response.json().error.code, 'SESSION_EXPIRED')
  await app.close()
})

test('整个 action 请求体超过 32 KiB 时返回 413', async () => {
  const db = { query: async () => ({ rowCount: 1, rows: [user] }) }
  const app = await buildApp({ db, wechat, logger: false })
  const response = await app.inject({
    method: 'POST', url: '/v1/actions', headers: { authorization: `Bearer ${'a'.repeat(43)}` },
    payload: { action: 'saveItem', payload: { note: '字'.repeat(33 * 1024) } },
  })
  assert.equal(response.statusCode, 413)
  assert.equal(response.json().error.code, 'PAYLOAD_TOO_LARGE')
  await app.close()
})

test('未列入白名单的浏览器来源被拒绝', async () => {
  const db = { query: async () => ({ rowCount: 1, rows: [] }) }
  const app = await buildApp({ db, wechat, logger: false, origins: 'https://allowed.example' })
  const response = await app.inject({ method: 'GET', url: '/healthz', headers: { origin: 'https://evil.example' } })
  assert.equal(response.statusCode, 403)
  assert.equal(response.json().error.code, 'FORBIDDEN')
  await app.close()
})

test('请求限流保持统一错误包络并映射到约定状态码', async () => {
  const db = { query: async () => ({ rowCount: 1, rows: [{ '?column?': 1 }] }) }
  const app = await buildApp({ db, wechat, logger: false })
  let response
  for (let count = 0; count < 121; count += 1) {
    response = await app.inject({ method: 'GET', url: '/healthz' })
  }
  assert.equal(response.statusCode, 503)
  assert.equal(response.json().ok, false)
  assert.equal(response.json().error.code, 'RATE_LIMITED')
  await app.close()
})
