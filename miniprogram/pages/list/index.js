const { callApi } = require('../../utils/api')
const { formatDate } = require('../../utils/date')

Page({
  data: {
    listId: '',
    loading: true,
    error: '',
    list: null,
    pendingItems: [],
    completedItems: [],
  },

  onLoad(options) {
    this.setData({ listId: options.id || '' })
  },

  async onShow() {
    if (this.data.listId) await this.load()
  },

  async onPullDownRefresh() {
    await this.load()
    wx.stopPullDownRefresh()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      const result = await callApi('getListItems', { listId: this.data.listId })
      const decorate = (item) => ({
        ...item,
        planDateLabel: item.planDate ? formatDate(item.planDate) : '',
      })
      wx.setNavigationBarTitle({ title: result.list.name })
      this.setData({
        loading: false,
        list: result.list,
        pendingItems: result.pendingItems.map(decorate),
        completedItems: result.completedItems.map(decorate),
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  createItem() {
    wx.navigateTo({
      url: `/pages/item-edit/index?spaceId=${this.data.list.spaceId}&listId=${this.data.listId}`,
    })
  },

  openItem(event) {
    wx.navigateTo({
      url: `/pages/item-detail/index?id=${event.currentTarget.dataset.id}`,
    })
  },
})

