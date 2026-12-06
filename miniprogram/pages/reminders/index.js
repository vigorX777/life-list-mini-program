const app = getApp()
const { callApi } = require('../../utils/api')
const { formatDateTime } = require('../../utils/date')

Page({
  data: {
    loading: true,
    error: '',
    incoming: [],
    outgoing: [],
    scheduled: [],
  },

  onLoad(options) {
    this.targetReminderId = options.reminderId || ''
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
      const result = await callApi('getReminderCenter')
      const decorate = (reminder) => ({
        ...reminder,
        scheduledAtLabel: formatDateTime(reminder.scheduledAt),
        targeted: reminder._id === this.targetReminderId,
      })
      this.setData({
        loading: false,
        incoming: result.incoming.map(decorate),
        outgoing: result.outgoing.map(decorate),
        scheduled: result.scheduled.map(decorate),
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  async confirm(event) {
    const reminderId = event.currentTarget.dataset.id
    const reminderTemplateId = app.globalData.reminderTemplateId
    if (!reminderTemplateId) {
      wx.showModal({
        title: '模板尚未配置',
        content: '提醒邀请仍会保留，但当前工程无法申请真实微信通知。',
        showCancel: false,
      })
      return
    }
    try {
      const result = await wx.requestSubscribeMessage({ tmplIds: [reminderTemplateId] })
      const accepted = result[reminderTemplateId] === 'accept'
      await callApi('confirmReminder', { reminderId, accepted })
      wx.showToast({ title: accepted ? '提醒已启用' : '你没有启用提醒', icon: 'none' })
      await this.load()
    } catch (error) {
      wx.showToast({ title: '没有取得通知授权', icon: 'none' })
    }
  },

  async decline(event) {
    try {
      await callApi('confirmReminder', {
        reminderId: event.currentTarget.dataset.id,
        accepted: false,
        reason: 'declined',
      })
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  async cancel(event) {
    try {
      await callApi('cancelReminder', { reminderId: event.currentTarget.dataset.id })
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  openItem(event) {
    wx.navigateTo({ url: `/pages/item-detail/index?id=${event.currentTarget.dataset.id}` })
  },

  onShareAppMessage(event) {
    const reminderId = event && event.target && event.target.dataset
      ? event.target.dataset.reminderId
      : ''
    const reminder = this.data.outgoing.find((entry) => entry._id === reminderId)
    if (!reminder) return { title: '人生清单', path: '/pages/home/index' }
    return {
      title: `${reminder.proposerName} 请你确认「${reminder.itemTitle}」的提醒`,
      path: `/pages/reminders/index?reminderId=${reminder._id}`,
    }
  },
})
