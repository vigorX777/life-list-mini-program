const app = getApp()
const { callApi } = require('../../utils/api')

Page({
  data: {
    token: '',
    loading: true,
    error: '',
    invite: null,
    displayName: '',
    joining: false,
  },

  onLoad(options) {
    this.setData({ token: options.token || '' })
    this.load()
  },

  async load() {
    try {
      await app.ensureReady()
      const result = await callApi('getInvite', { token: this.data.token })
      this.setData({
        loading: false,
        invite: result.invite,
        displayName: app.globalData.user.displayName || '',
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  updateName(event) {
    this.setData({ displayName: event.detail.value })
  },

  async join() {
    const displayName = this.data.displayName.trim()
    if (!displayName) {
      wx.showToast({ title: '请先留下你的称呼', icon: 'none' })
      return
    }
    this.setData({ joining: true })
    try {
      const result = await callApi('joinSpace', {
        token: this.data.token,
        displayName,
      })
      await app.refreshBootstrap()
      app.setCurrentSpace(result.space._id)
      wx.showToast({ title: '已经加入', icon: 'success' })
      setTimeout(() => wx.switchTab({ url: '/pages/home/index' }), 600)
    } catch (error) {
      wx.showModal({ title: '没有加入', content: error.message, showCancel: false })
    } finally {
      this.setData({ joining: false })
    }
  },

  cancel() {
    wx.switchTab({ url: '/pages/home/index' })
  },
})

