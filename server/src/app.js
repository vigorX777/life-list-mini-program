const Fastify = require('fastify')
const cors = require('@fastify/cors')
const rateLimit = require('@fastify/rate-limit')
const { authenticate, loginWithWechat } = require('./auth')
const { createActionService } = require('./actions')
const { AppError, publicError, statusFor } = require('./errors')

function allowedOrigins(value) {
  return new Set(String(value || '').split(',').map((item) => item.trim()).filter(Boolean))
}

async function buildApp({ db, wechat, logger = true, origins = process.env.ALLOWED_ORIGINS } = {}) {
  const app = Fastify({
    logger: logger ? {
      level: process.env.LOG_LEVEL || 'info',
      redact: ['req.headers.authorization', 'req.body.code', 'req.body.payload.token'],
    } : false,
    bodyLimit: 32 * 1024,
    trustProxy: true,
  })
  const allowlist = allowedOrigins(origins)
  await app.register(cors, {
    origin(origin, callback) {
      if (!origin || allowlist.has(origin)) return callback(null, true)
      return callback(new AppError('FORBIDDEN', '请求来源不允许'), false)
    },
    methods: ['GET', 'POST'],
    allowedHeaders: ['content-type', 'authorization'],
  })
  await app.register(rateLimit, { global: true, max: 120, timeWindow: '1 minute' })

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'DENY')
    reply.header('referrer-policy', 'no-referrer')
    reply.header('cache-control', 'no-store')
    return payload
  })

  app.setErrorHandler((error, request, reply) => {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      const appError = new AppError('PAYLOAD_TOO_LARGE', '请求内容过大')
      return reply.code(413).send(publicError(appError))
    }
    if (error.validation) {
      const appError = new AppError('VALIDATION_FAILED', '请求格式不正确')
      return reply.code(400).send(publicError(appError))
    }
    if (error.statusCode === 429) {
      return reply.code(503).send({ ok: false, error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后重试' } })
    }
    if (error.code === '23505') {
      const appError = new AppError('CONFLICT', '数据刚发生变化，请刷新后重试')
      return reply.code(409).send(publicError(appError))
    }
    if (!(error instanceof AppError)) request.log.error({ err: error }, 'request-failed')
    return reply.code(statusFor(error)).send(publicError(error))
  })

  app.get('/healthz', async (request, reply) => {
    try {
      await db.query('SELECT 1')
      return { ok: true }
    } catch (error) {
      return reply.code(503).send({ ok: false })
    }
  })

  app.post('/v1/auth/wechat', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', additionalProperties: false, required: ['code'], properties: { code: { type: 'string', minLength: 1, maxLength: 128 } } } },
  }, async (request) => loginWithWechat({ db, wechat, code: request.body.code }))

  const runAction = createActionService({ db, wechat })
  app.post('/v1/actions', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['action', 'payload'],
        properties: { action: { type: 'string', minLength: 1, maxLength: 64 }, payload: { type: 'object' } },
      },
    },
  }, async (request) => {
    const user = await authenticate({ db, authorization: request.headers.authorization })
    const data = await runAction({ action: request.body.action, payload: request.body.payload, user })
    return { ok: true, data }
  })

  return app
}

module.exports = { allowedOrigins, buildApp }
