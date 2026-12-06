const { AppError } = require('./errors')

const TRANSIENT_CODES = new Set([-1, 45009, 50001])

function createWechatClient({ appId = process.env.WECHAT_APP_ID, appSecret = process.env.WECHAT_APP_SECRET } = {}) {
  let cachedToken = null
  let tokenExpiresAt = 0

  function requireCredentials() {
    if (!appId || !appSecret || appId.startsWith('<') || appSecret.startsWith('<')) {
      throw new AppError('CONTENT_CHECK_UNAVAILABLE', '微信服务配置尚未完成')
    }
  }

  async function requestJson(url, options) {
    let response
    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000) })
    } catch (error) {
      return { transportError: true }
    }
    let data
    try {
      data = await response.json()
    } catch (error) {
      return { transportError: true }
    }
    return { response, data }
  }

  async function code2Session(code) {
    requireCredentials()
    const url = new URL('https://api.weixin.qq.com/sns/jscode2session')
    url.searchParams.set('appid', appId)
    url.searchParams.set('secret', appSecret)
    url.searchParams.set('js_code', code)
    url.searchParams.set('grant_type', 'authorization_code')
    const result = await requestJson(url)
    if (result.transportError) throw new AppError('WECHAT_UPSTREAM_FAILED', '微信登录服务暂时不可用')
    if (!result.response.ok || result.data.errcode || !result.data.openid) {
      throw new AppError('UNAUTHENTICATED', '微信登录凭证无效或已过期')
    }
    return { openid: result.data.openid }
  }

  async function accessToken() {
    requireCredentials()
    if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken
    const url = new URL('https://api.weixin.qq.com/cgi-bin/token')
    url.searchParams.set('grant_type', 'client_credential')
    url.searchParams.set('appid', appId)
    url.searchParams.set('secret', appSecret)
    const result = await requestJson(url)
    if (result.transportError || !result.response.ok || result.data.errcode || !result.data.access_token) {
      throw new AppError('CONTENT_CHECK_UNAVAILABLE', '微信安全服务暂时不可用')
    }
    cachedToken = result.data.access_token
    tokenExpiresAt = Date.now() + Math.max(60, Number(result.data.expires_in || 7200) - 300) * 1000
    return cachedToken
  }

  async function checkTextSafety(openid, fields) {
    const content = fields.filter(Boolean).join('\n').trim()
    if (!content) return
    const token = await accessToken()
    const result = await requestJson(`https://api.weixin.qq.com/wxa/msg_sec_check?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ openid, scene: 4, version: 2, content }),
    })
    if (result.transportError || !result.response.ok) {
      throw new AppError('CONTENT_CHECK_UNAVAILABLE', '内容安全检查暂时不可用，请稍后重试')
    }
    if (result.data.errcode && result.data.errcode !== 0) {
      throw new AppError('CONTENT_CHECK_UNAVAILABLE', '内容安全检查暂时不可用，请稍后重试')
    }
    if (!result.data.result || result.data.result.suggest !== 'pass') {
      throw new AppError('CONTENT_REJECTED', '内容未通过安全检查，请调整后重试')
    }
  }

  async function sendReminder({ openid, templateId, page, miniprogramState, data }) {
    let token
    try {
      token = await accessToken()
    } catch (error) {
      return { ok: false, kind: 'transient', code: 'access_token_unavailable' }
    }
    const result = await requestJson(`https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ touser: openid, template_id: templateId, page, miniprogram_state: miniprogramState, lang: 'zh_CN', data }),
    })
    if (result.transportError) return { ok: false, kind: 'ambiguous', code: 'transport_unknown' }
    const code = Number(result.data.errcode || 0)
    if (result.response.ok && code === 0) return { ok: true, messageId: result.data.msgid || '' }
    return { ok: false, kind: TRANSIENT_CODES.has(code) ? 'transient' : 'permanent', code: String(code || result.response.status) }
  }

  return { checkTextSafety, code2Session, sendReminder }
}

module.exports = { createWechatClient }
