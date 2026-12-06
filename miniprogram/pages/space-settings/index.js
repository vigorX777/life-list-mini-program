const app = getApp()
const { callApi } = require('../../utils/api')

function inviteStorageKey(spaceId) {
  return `life-list-invite:${spaceId}`
}

function readCachedInvite(spaceId) {
  const invite = wx.getStorageSync(inviteStorageKey(spaceId))
  if (!invite || !invite._id || !invite.token || Number(invite.expiresAtTimestamp) <= Date.now()) {
    wx.removeStorageSync(inviteStorageKey(spaceId))
    return null
  }
  return invite
}

Page({
  data: {
    loading: true,
    error: '',
    space: null,
    members: [],
    lists: [],
    recycleItems: [],
    invite: null,
    isOwner: false,
    currentUserId: '',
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
      const cachedInvite = readCachedInvite(currentSpace._id)
      const result = await callApi('getSpaceSettings', {
        spaceId: currentSpace._id,
        inviteId: cachedInvite ? cachedInvite._id : '',
      })
      const invite = result.inviteActive ? cachedInvite : null
      if (cachedInvite && !result.inviteActive) {
        wx.removeStorageSync(inviteStorageKey(currentSpace._id))
      }
      this.setData({
        loading: false,
        ...result,
        invite,
        currentUserId: app.globalData.user._id,
        isOwner: result.space.ownerUserId === app.globalData.user._id,
      })
      if (result.space.type === 'shared' && result.space.ownerUserId === app.globalData.user._id && !invite) {
        await this.prepareInvite()
      }
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  async prepareInvite() {
    try {
      const result = await callApi('createInvite', { spaceId: this.data.space._id })
      const invite = {
        ...result.invite,
        expiresAtTimestamp: new Date(result.invite.expiresAt).getTime(),
      }
      wx.setStorageSync(inviteStorageKey(this.data.space._id), invite)
      this.setData({ invite })
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  async revokeInvite() {
    if (!this.data.invite) return
    try {
      await callApi('revokeInvite', { inviteId: this.data.invite._id })
      wx.removeStorageSync(inviteStorageKey(this.data.space._id))
      this.setData({ invite: null })
      await this.prepareInvite()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  onShareAppMessage() {
    if (!this.data.invite) {
      return { title: '来看看我的人生清单', path: '/pages/home/index' }
    }
    return {
      title: `${this.data.space.name}：邀请你一起记录想做的事`,
      path: `/pages/invite/index?token=${this.data.invite.token}`,
    }
  },

  manageMember(event) {
    const userId = event.currentTarget.dataset.id
    const member = this.data.members.find((entry) => entry.userId === userId)
    if (!this.data.isOwner || member.role === 'owner') return
    wx.showActionSheet({
      itemList: ['转让空间所有权', '移出空间'],
      success: async ({ tapIndex }) => {
        if (tapIndex === 0) await this.transferOwnership(member)
        if (tapIndex === 1) await this.removeMember(member)
      },
    })
  },

  async transferOwnership(member) {
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: `转让给 ${member.displayName}？`,
        content: '转让后，你将成为普通成员，新的所有者负责成员和空间治理。',
        success: (result) => resolve(result.confirm),
      })
    })
    if (!confirmed) return
    try {
      await callApi('transferOwnership', {
        spaceId: this.data.space._id,
        targetUserId: member.userId,
      })
      await app.refreshBootstrap()
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  async removeMember(member) {
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: `移出 ${member.displayName}？`,
        content: '对方会立即失去空间访问权限，历史记录仍保留为共同档案。',
        confirmColor: '#b8442f',
        success: (result) => resolve(result.confirm),
      })
    })
    if (!confirmed) return
    try {
      await callApi('removeMember', {
        spaceId: this.data.space._id,
        targetUserId: member.userId,
      })
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  async restoreItem(event) {
    try {
      await callApi('restoreItem', { itemId: event.currentTarget.dataset.id })
      await this.load()
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  async leaveSpace() {
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: '离开这个空间？',
        content: '离开后将无法查看其中的清单和动态，除非所有者再次邀请你。',
        confirmColor: '#b8442f',
        success: (result) => resolve(result.confirm),
      })
    })
    if (!confirmed) return
    try {
      await callApi('leaveSpace', { spaceId: this.data.space._id })
      await app.refreshBootstrap()
      wx.switchTab({ url: '/pages/home/index' })
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },

  async deleteSpace() {
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: '删除整个共享空间？',
        content: '所有成员会立即失去访问入口。你可以在“我的”页面中于 30 天内恢复。',
        confirmText: '删除空间',
        confirmColor: '#b8442f',
        success: (result) => resolve(result.confirm),
      })
    })
    if (!confirmed) return
    try {
      await callApi('deleteSpace', { spaceId: this.data.space._id })
      await app.refreshBootstrap()
      wx.switchTab({ url: '/pages/home/index' })
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' })
    }
  },
})
