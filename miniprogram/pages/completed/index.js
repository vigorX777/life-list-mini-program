const app = getApp()
const { callApi } = require('../../utils/api')
const { formatDateTime } = require('../../utils/date')

Page({
  data: {
    loading: true,
    error: '',
    currentSpace: null,
    groups: [],
    lists: [],
    selectedListId: '',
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
      const result = await callApi('getCompletedItems', {
        spaceId: currentSpace._id,
        listId: this.data.selectedListId,
      })
      const byMonth = new Map()
      result.items.forEach((item) => {
        const completedAt = new Date(item.completedAt)
        const key = `${completedAt.getFullYear()}年${completedAt.getMonth() + 1}月`
        if (!byMonth.has(key)) byMonth.set(key, [])
        byMonth.get(key).push({ ...item, completedAtLabel: formatDateTime(item.completedAt) })
      })
      this.setData({
        loading: false,
        currentSpace,
        lists: result.lists,
        groups: Array.from(byMonth, ([label, items]) => ({ label, items })),
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  async selectList(event) {
    this.setData({ selectedListId: event.currentTarget.dataset.id || '' })
    await this.load()
  },

  openItem(event) {
    wx.navigateTo({ url: `/pages/item-detail/index?id=${event.currentTarget.dataset.id}` })
  },
})

