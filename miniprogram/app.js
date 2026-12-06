const config = require('./config')
const { callApi } = require('./utils/api')

App({
  globalData: {
    configured: Boolean(config.apiBaseUrl),
    user: null,
    spaces: [],
    currentSpaceId: '',
    reminderTemplateId: '',
  },

  onLaunch() {
    if (!config.apiBaseUrl) {
      this.readyPromise = Promise.reject({
        code: 'CONFIG_REQUIRED',
        message: '请先配置自建 API 地址',
      })
      this.readyPromise.catch(() => {})
      return
    }
    this.readyPromise = this.bootstrap()
  },

  async bootstrap() {
    const result = await callApi('bootstrap')
    const spaces = result.spaces || []
    const savedSpaceId = wx.getStorageSync('currentSpaceId')
    const savedSpace = spaces.find((space) => space._id === savedSpaceId)

    this.globalData.user = result.user
    this.globalData.spaces = spaces
    this.globalData.reminderTemplateId = result.reminderTemplateId || ''
    this.globalData.currentSpaceId = savedSpace
      ? savedSpace._id
      : (result.currentSpace && result.currentSpace._id) || (spaces[0] && spaces[0]._id) || ''

    if (this.globalData.currentSpaceId) {
      wx.setStorageSync('currentSpaceId', this.globalData.currentSpaceId)
    }
    return this.globalData
  },

  async ensureReady() {
    if (!this.readyPromise) {
      this.readyPromise = this.bootstrap()
    }
    return this.readyPromise
  },

  setCurrentSpace(spaceId) {
    const exists = this.globalData.spaces.some((space) => space._id === spaceId)
    if (!exists) return false
    this.globalData.currentSpaceId = spaceId
    wx.setStorageSync('currentSpaceId', spaceId)
    return true
  },

  getCurrentSpace() {
    return this.globalData.spaces.find(
      (space) => space._id === this.globalData.currentSpaceId,
    ) || null
  },

  async refreshBootstrap() {
    this.readyPromise = this.bootstrap()
    return this.readyPromise
  },
})
