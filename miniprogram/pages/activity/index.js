const app = getApp()
const { callApi } = require('../../utils/api')
const { formatDateTime } = require('../../utils/date')

Page({
  data: {
    loading: true,
    error: '',
    currentSpace: null,
    activities: [],
  },

  async onShow() {
    await this.load()
  },

  async onPullDownRefresh() {
    await this.load()
    wx.stopPullDownRefresh()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      await app.ensureReady()
      const currentSpace = app.getCurrentSpace()
      const result = await callApi('getActivities', { spaceId: currentSpace._id })
      this.setData({
        loading: false,
        currentSpace,
        activities: result.activities.map((activity) => ({
          ...activity,
          createdAtLabel: formatDateTime(activity.createdAt),
        })),
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  openTarget(event) {
    const { targetType, targetId } = event.currentTarget.dataset
    if (targetType === 'item' && targetId) {
      wx.navigateTo({ url: `/pages/item-detail/index?id=${targetId}` })
    }
  },
})

