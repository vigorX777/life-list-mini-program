const app = getApp()
const { callApi } = require('../../utils/api')
const { dateKey, formatDate, formatDateTime, pad } = require('../../utils/date')

function defaultReminderTime(planDate) {
  const base = new Date(Date.now() + 60 * 60 * 1000)
  return {
    date: planDate || dateKey(base),
    time: `${pad(base.getHours())}:${pad(base.getMinutes())}`,
  }
}

Page({
  data: {
    itemId: '',
    loading: true,
    error: '',
    item: null,
    members: [],
    reminders: [],
    showReminderDialog: false,
    reminderDate: '',
    reminderTime: '',
    selectedRecipientIds: [],
  },

  onLoad(options) {
    this.setData({ itemId: options.id || '' })
  },

  async onShow() {
    if (this.data.itemId) await this.load()
  },

  async onPullDownRefresh() {
    await this.load()
    wx.stopPullDownRefresh()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      const result = await callApi('getItem', { itemId: this.data.itemId })
      const item = {
        ...result.item,
        planDateLabel: result.item.planDate ? formatDate(result.item.planDate) : '还没有计划日期',
        createdAtLabel: formatDateTime(result.item.createdAt),
        completedAtLabel: formatDateTime(result.item.completedAt),
      }
      const reminders = (result.reminders || []).map((reminder) => ({
        ...reminder,
        scheduledAtLabel: formatDateTime(reminder.scheduledAt),
      }))
      this.setData({
        loading: false,
        item,
        members: result.members.map((member) => ({ ...member, checked: false })),
        reminders,
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  editItem() {
    wx.navigateTo({ url: `/pages/item-edit/index?id=${this.data.itemId}` })
  },

  async toggleComplete() {
    const nextStatus = this.data.item.status === 'completed' ? 'pending' : 'completed'
    const content = nextStatus === 'completed'
      ? '这件事会进入完成档案，未发送提醒将自动取消。'
      : '重新打开后，它会回到待完成清单。'
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: nextStatus === 'completed' ? '确认已经完成？' : '重新放回清单？',
        content,
        success: (result) => resolve(result.confirm),
      })
    })
    if (!confirmed) return
    try {
      await callApi('setItemStatus', { itemId: this.data.itemId, status: nextStatus })
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  openReminderDialog() {
    const defaults = defaultReminderTime(this.data.item.planDate)
    const ownUserId = app.globalData.user._id
    this.setData({
      showReminderDialog: true,
      reminderDate: defaults.date,
      reminderTime: defaults.time,
      selectedRecipientIds: [ownUserId],
      members: this.data.members.map((member) => ({
        ...member,
        checked: member.userId === ownUserId,
      })),
    })
  },

  closeReminderDialog() {
    this.setData({ showReminderDialog: false })
  },

  noop() {},

  updateReminderDate(event) {
    this.setData({ reminderDate: event.detail.value })
  },

  updateReminderTime(event) {
    this.setData({ reminderTime: event.detail.value })
  },

  updateRecipients(event) {
    const selectedRecipientIds = event.detail.value
    this.setData({
      selectedRecipientIds,
      members: this.data.members.map((member) => ({
        ...member,
        checked: selectedRecipientIds.includes(member.userId),
      })),
    })
  },

  async saveReminder() {
    if (!this.data.selectedRecipientIds.length) {
      wx.showToast({ title: '至少选择一位接收人', icon: 'none' })
      return
    }
    const scheduledAt = new Date(`${this.data.reminderDate}T${this.data.reminderTime}:00`).toISOString()
    if (new Date(scheduledAt).getTime() <= Date.now()) {
      wx.showToast({ title: '提醒时间需要晚于现在', icon: 'none' })
      return
    }
    const ownUserId = app.globalData.user._id
    const includesSelf = this.data.selectedRecipientIds.includes(ownUserId)
    const reminderTemplateId = app.globalData.reminderTemplateId
    if (includesSelf && !reminderTemplateId) {
      wx.showModal({
        title: '微信模板尚未配置',
        content: '自己接收提醒前必须先取得一次性订阅授权，当前还没有可用模板。',
        showCancel: false,
      })
      return
    }
    if (includesSelf) {
      try {
        const subscription = await wx.requestSubscribeMessage({ tmplIds: [reminderTemplateId] })
        if (subscription[reminderTemplateId] !== 'accept') {
          wx.showToast({ title: '未授权，不会保存为已启用提醒', icon: 'none' })
          return
        }
      } catch (error) {
        wx.showToast({ title: '没有取得通知授权', icon: 'none' })
        return
      }
    }
    try {
      wx.showLoading({ title: '正在设置' })
      const result = await callApi('proposeReminders', {
        itemId: this.data.itemId,
        recipientUserIds: this.data.selectedRecipientIds,
        scheduledAt,
      })
      this.setData({ showReminderDialog: false })
      const ownReminder = result.reminders.find(
        (reminder) => reminder.recipientUserId === ownUserId,
      )
      if (ownReminder) await callApi('confirmReminder', { reminderId: ownReminder._id, accepted: true })
      await this.load()
    } catch (error) {
      wx.showModal({ title: '提醒没有保存', content: error.message, showCancel: false })
    } finally {
      wx.hideLoading()
    }
  },

  async deleteItem() {
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: '移到回收站？',
        content: '30 天内空间所有者仍可恢复，未发送提醒会立即取消。',
        confirmColor: '#b8442f',
        success: (result) => resolve(result.confirm),
      })
    })
    if (!confirmed) return
    try {
      await callApi('deleteItem', { itemId: this.data.itemId })
      wx.navigateBack()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },
})
