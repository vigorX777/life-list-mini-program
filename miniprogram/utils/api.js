const config = require('../config')

const TOKEN_KEY = 'life-list-session-token'
let loginPromise = null

function normalizeError(error) {
  if (error && error.code && error.message) return error
  return { code: 'NETWORK_ERROR', message: (error && error.message) || '暂时无法连接，请稍后重试' }
}

function request(options) {
  return new Promise((resolve, reject) => {
    wx.request({ ...options, success: resolve, fail: reject })
  })
}

function wxLogin() {
  return new Promise((resolve, reject) => {
    wx.login({ timeout: 8000, success: resolve, fail: reject })
  })
}

async function authenticate() {
  if (loginPromise) return loginPromise
  loginPromise = (async () => {
    if (!config.apiBaseUrl) throw { code: 'CONFIG_REQUIRED', message: '自建 API 地址尚未配置' }
    const login = await wxLogin()
    if (!login.code) throw { code: 'UNAUTHENTICATED', message: '没有取得微信登录凭证' }
    const response = await request({
      url: `${config.apiBaseUrl}/v1/auth/wechat`, method: 'POST',
      header: { 'content-type': 'application/json' }, data: { code: login.code },
    })
    if (response.statusCode < 200 || response.statusCode >= 300 || !response.data || !response.data.token) {
      throw (response.data && response.data.error) || { code: 'UNAUTHENTICATED', message: '微信登录失败，请稍后重试' }
    }
    wx.setStorageSync(TOKEN_KEY, response.data.token)
    return response.data.token
  })()
  try {
    return await loginPromise
  } finally {
    loginPromise = null
  }
}

async function callApi(action, payload = {}, retried = false) {
  try {
    let token = wx.getStorageSync(TOKEN_KEY)
    if (!token) token = await authenticate()
    const response = await request({
      url: `${config.apiBaseUrl}/v1/actions`, method: 'POST',
      header: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      data: { action, payload },
    })
    const envelope = response.data || {}
    if (response.statusCode === 401 && !retried) {
      wx.removeStorageSync(TOKEN_KEY)
      await authenticate()
      return callApi(action, payload, true)
    }
    if (response.statusCode < 200 || response.statusCode >= 300 || !envelope.ok) {
      throw envelope.error || { code: 'UNKNOWN_ERROR', message: '服务返回了未知错误' }
    }
    return envelope.data
  } catch (error) {
    throw normalizeError(error)
  }
}

module.exports = { TOKEN_KEY, authenticate, callApi, normalizeError }
