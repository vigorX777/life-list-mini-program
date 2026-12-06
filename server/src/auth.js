const crypto = require('node:crypto')
const { AppError } = require('./errors')
const { withTransaction } = require('./db')
const { ensurePersonalSpace, userView } = require('./actions')
const { requireText, sha256 } = require('./domain')

const SESSION_DAYS = 30

async function loginWithWechat({ db, wechat, code }) {
  const loginCode = requireText(code, '登录凭证', 128)
  const { openid } = await wechat.code2Session(loginCode)
  const token = crypto.randomBytes(32).toString('base64url')
  const tokenHash = sha256(token)
  const result = await withTransaction(db, async (client) => {
    const userResult = await client.query(`
      INSERT INTO users(openid) VALUES($1)
      ON CONFLICT(openid) DO UPDATE SET status='active',updated_at=now()
      RETURNING *
    `, [openid])
    const user = userResult.rows[0]
    await ensurePersonalSpace(client, user.id)
    const session = await client.query(`
      INSERT INTO sessions(user_id,token_hash,expires_at)
      VALUES($1,decode($2,'hex'),now()+($3||' days')::interval) RETURNING expires_at
    `, [user.id, tokenHash, String(SESSION_DAYS)])
    return { user, expiresAt: session.rows[0].expires_at }
  })
  return { token, user: userView(result.user), expiresAt: result.expiresAt }
}

function bearerToken(header) {
  if (typeof header !== 'string') throw new AppError('UNAUTHENTICATED', '请先登录')
  const match = /^Bearer ([A-Za-z0-9_-]{40,80})$/.exec(header)
  if (!match) throw new AppError('UNAUTHENTICATED', '登录状态无效')
  return match[1]
}

async function authenticate({ db, authorization }) {
  const token = bearerToken(authorization)
  const result = await db.query(`
    SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=decode($1,'hex') AND s.revoked_at IS NULL AND s.expires_at>now() AND u.status='active'
    LIMIT 1
  `, [sha256(token)])
  if (!result.rowCount) throw new AppError('SESSION_EXPIRED', '登录已过期，请重新进入小程序')
  return result.rows[0]
}

module.exports = { authenticate, bearerToken, loginWithWechat }
