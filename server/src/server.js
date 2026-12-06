const { buildApp } = require('./app')
const { createPool } = require('./db')
const { createWechatClient } = require('./wechat')

async function start() {
  const db = createPool()
  const app = await buildApp({ db, wechat: createWechatClient() })
  const port = Number(process.env.PORT || 3000)
  await app.listen({ host: '0.0.0.0', port })
  const close = async () => {
    await app.close()
    await db.end()
  }
  process.on('SIGTERM', close)
  process.on('SIGINT', close)
}

start().catch((error) => {
  console.error('server-start-failed', { message: error.message })
  process.exitCode = 1
})
