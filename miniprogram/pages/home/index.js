const app = getApp()
const { callApi } = require('../../utils/api')
const { formatDate } = require('../../utils/date')

Page({
  data: {
    loading: true,
    setupRequired: false,
    error: '',
    spaces: [],
    currentSpace: null,
    overview: null,
  },

  async onShow() {
    await this.load()
  },

  async onPullDownRefresh() {
    await this.load()
    wx.stopPullDownRefresh()
  },

  async load() {
    this.setData({ loading: true, error: '', setupRequired: false })
    try {
      await app.ensureReady()
      const currentSpace = app.getCurrentSpace()
      const overview = await callApi('getSpaceOverview', {
        spaceId: currentSpace._id,
      })
      overview.recentItems = (overview.recentItems || []).map((item) => ({
        ...item,
        planDateLabel: item.planDate ? formatDate(item.planDate) : '',
      }))
      this.setData({
        loading: false,
        spaces: app.globalData.spaces,
        currentSpace,
        overview,
      })
    } catch (error) {
      this.setData({
        loading: false,
        setupRequired: error.code === 'CONFIG_REQUIRED',
        error: error.message,
      })
    }
  },

  async selectSpace(event) {
    const spaceId = event.currentTarget.dataset.id
    if (app.setCurrentSpace(spaceId)) await this.load()
  },

  openList(event) {
    wx.navigateTo({
      url: `/pages/list/index?id=${event.currentTarget.dataset.id}`,
    })
  },

  openItem(event) {
    wx.navigateTo({
      url: `/pages/item-detail/index?id=${event.currentTarget.dataset.id}`,
    })
  },

  createItem() {
    if (!this.data.currentSpace) return
    wx.navigateTo({
      url: `/pages/item-edit/index?spaceId=${this.data.currentSpace._id}`,
    })
  },

  openCompleted() {
    wx.navigateTo({ url: '/pages/completed/index' })
  },

  openActivity() {
    wx.navigateTo({ url: '/pages/activity/index' })
  },

  openSettings() {
    wx.navigateTo({ url: '/pages/space-settings/index' })
  },

})
