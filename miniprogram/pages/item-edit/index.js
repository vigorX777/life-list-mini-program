const { callApi } = require('../../utils/api')

Page({
  data: {
    loading: true,
    saving: false,
    itemId: '',
    spaceId: '',
    lists: [],
    listIndex: 0,
    title: '',
    note: '',
    hasPlanDate: false,
    planDate: '',
    version: 0,
  },

  onLoad(options) {
    this.setData({
      itemId: options.id || '',
      spaceId: options.spaceId || '',
      initialListId: options.listId || '',
    })
    this.load()
  },

  async load() {
    try {
      const result = await callApi('getItemEditorData', {
        itemId: this.data.itemId,
        spaceId: this.data.spaceId,
      })
      const item = result.item
      const selectedListId = (item && item.listId) || this.data.initialListId
      const listIndex = Math.max(0, result.lists.findIndex((list) => list._id === selectedListId))
      if (item) wx.setNavigationBarTitle({ title: '编辑这件事' })
      this.setData({
        loading: false,
        spaceId: result.space._id,
        lists: result.lists,
        listIndex,
        title: (item && item.title) || '',
        note: (item && item.note) || '',
        hasPlanDate: Boolean(item && item.planDate),
        planDate: (item && item.planDate) || '',
        version: (item && item.version) || 0,
      })
    } catch (error) {
      wx.showModal({ title: '无法打开', content: error.message, showCancel: false })
    }
  },

  updateTitle(event) {
    this.setData({ title: event.detail.value })
  },

  updateNote(event) {
    this.setData({ note: event.detail.value })
  },

  selectList(event) {
    this.setData({ listIndex: Number(event.currentTarget.dataset.index) })
  },

  selectPlanDate(event) {
    this.setData({ planDate: event.detail.value, hasPlanDate: true })
  },

  clearPlanDate() {
    this.setData({ planDate: '', hasPlanDate: false })
  },

  async save() {
    const title = this.data.title.trim()
    if (!title) {
      wx.showToast({ title: '先写下想做的事', icon: 'none' })
      return
    }
    if (!this.data.lists.length) {
      wx.showToast({ title: '当前空间没有可用清单', icon: 'none' })
      return
    }

    this.setData({ saving: true })
    try {
      wx.showLoading({ title: '正在收好' })
      const result = await callApi('saveItem', {
        itemId: this.data.itemId,
        spaceId: this.data.spaceId,
        listId: this.data.lists[this.data.listIndex]._id,
        title,
        note: this.data.note.trim(),
        planDate: this.data.hasPlanDate ? this.data.planDate : '',
        version: this.data.version,
      })
      wx.showToast({ title: '已经记下', icon: 'success' })
      if (this.data.itemId) {
        wx.navigateBack()
      } else {
        wx.redirectTo({ url: `/pages/item-detail/index?id=${result.item._id}` })
      }
    } catch (error) {
      wx.showModal({ title: '没有保存', content: error.message, showCancel: false })
    } finally {
      wx.hideLoading()
      this.setData({ saving: false })
    }
  },
})
