const app = getApp()
const { callApi } = require('../../utils/api')

Page({
  data: {
    loading: true,
    setupRequired: false,
    error: '',
    user: null,
    spaces: [],
    deletedSpaces: [],
    pendingReminderCount: 0,
    editingName: false,
    displayName: '',
    showCreateSpace: false,
    newSpaceName: '',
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
      const result = await callApi('getProfile')
      this.setData({
        loading: false,
        user: result.user,
        spaces: result.spaces,
        deletedSpaces: result.deletedSpaces || [],
        pendingReminderCount: result.pendingReminderCount,
        displayName: result.user.displayName || '',
      })
    } catch (error) {
      this.setData({
        loading: false,
        setupRequired: error.code === 'CONFIG_REQUIRED',
        error: error.message,
      })
    }
  },

  startEditName() {
    this.setData({ editingName: true })
  },

  cancelEditName() {
    this.setData({ editingName: false, displayName: this.data.user.displayName || '' })
  },

  noop() {},

  updateName(event) {
    this.setData({ displayName: event.detail.value })
  },

  async saveName() {
    const displayName = this.data.displayName.trim()
    if (!displayName) {
      wx.showToast({ title: '称呼不能为空', icon: 'none' })
      return
    }
    try {
      await callApi('updateProfile', { displayName })
      await app.refreshBootstrap()
      this.setData({ editingName: false })
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  openReminders() {
    wx.navigateTo({ url: '/pages/reminders/index' })
  },

  openSpace(event) {
    app.setCurrentSpace(event.currentTarget.dataset.id)
    wx.switchTab({ url: '/pages/home/index' })
  },

  showSpaceDialog() {
    this.setData({ showCreateSpace: true, newSpaceName: '' })
  },

  hideSpaceDialog() {
    this.setData({ showCreateSpace: false })
  },

  updateSpaceName(event) {
    this.setData({ newSpaceName: event.detail.value })
  },

  async createSpace() {
    const name = this.data.newSpaceName.trim()
    if (!name) {
      wx.showToast({ title: '先写一个空间名称', icon: 'none' })
      return
    }
    try {
      wx.showLoading({ title: '正在创建' })
      const result = await callApi('createSpace', { name })
      await app.refreshBootstrap()
      app.setCurrentSpace(result.space._id)
      this.setData({ showCreateSpace: false })
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    } finally {
      wx.hideLoading()
    }
  },

  showPrivacy() {
    wx.showModal({
      title: '你的数据边界',
      content: '个人空间永久私密；共享空间仅有效成员可见；协作变化只在小程序内展示；微信提醒必须由接收人亲自确认。',
      showCancel: false,
    })
  },

  async deleteAccount() {
    const ownedSharedSpaces = this.data.spaces.filter(
      (space) => space.type === 'shared' && space.ownerUserId === this.data.user._id,
    )
    if (ownedSharedSpaces.length) {
      wx.showModal({
        title: '还不能注销',
        content: '请先在空间设置中转让或删除你拥有的共享空间。',
        showCancel: false,
      })
      return
    }
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: '确认注销账号？',
        content: '个人空间和个人资料会被删除；共享空间中的历史操作会匿名保留为“已注销成员”。此操作不可恢复。',
        confirmText: '确认注销',
        confirmColor: '#b8442f',
        success: (result) => resolve(result.confirm),
      })
    })
    if (!confirmed) return
    try {
      await callApi('deleteAccount')
      wx.clearStorageSync()
      wx.showModal({
        title: '账号已注销',
        content: '重新打开小程序时，会创建一个全新的个人空间。',
        showCancel: false,
        success: () => wx.reLaunch({ url: '/pages/home/index' }),
      })
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  async restoreSpace(event) {
    try {
      const result = await callApi('restoreSpace', { spaceId: event.currentTarget.dataset.id })
      await app.refreshBootstrap()
      app.setCurrentSpace(result.space._id)
      await this.load()
      wx.showToast({ title: '空间已恢复', icon: 'success' })
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },
})
