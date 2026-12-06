const app = getApp()
const { callApi } = require('../../utils/api')
const { dateKey, monthCells, monthRange } = require('../../utils/date')

const MONTH_NAMES = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月']

Page({
  data: {
    loading: true,
    error: '',
    currentSpace: null,
    year: 0,
    month: 0,
    monthName: '',
    cells: [],
    items: [],
    selectedDate: '',
    selectedItems: [],
    weekdays: ['一', '二', '三', '四', '五', '六', '日'],
  },

  onLoad() {
    const now = new Date()
    this.setData({
      year: now.getFullYear(),
      month: now.getMonth(),
      selectedDate: dateKey(now),
    })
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
      const range = monthRange(this.data.year, this.data.month)
      const result = await callApi('getCalendarItems', {
        spaceId: currentSpace._id,
        startDate: range.start,
        endDate: range.end,
      })
      const selectedDate = this.data.selectedDate.startsWith(
        `${this.data.year}-${String(this.data.month + 1).padStart(2, '0')}`,
      ) ? this.data.selectedDate : range.start
      this.setData({
        loading: false,
        currentSpace,
        monthName: MONTH_NAMES[this.data.month],
        items: result.items,
        cells: monthCells(this.data.year, this.data.month, result.items),
        selectedDate,
        selectedItems: result.items.filter((item) => item.planDate === selectedDate),
      })
    } catch (error) {
      this.setData({ loading: false, error: error.message })
    }
  },

  async previousMonth() {
    const date = new Date(this.data.year, this.data.month - 1, 1)
    this.setData({ year: date.getFullYear(), month: date.getMonth() })
    await this.load()
  },

  async nextMonth() {
    const date = new Date(this.data.year, this.data.month + 1, 1)
    this.setData({ year: date.getFullYear(), month: date.getMonth() })
    await this.load()
  },

  selectDate(event) {
    const selectedDate = event.currentTarget.dataset.date
    this.setData({
      selectedDate,
      selectedItems: this.data.items.filter((item) => item.planDate === selectedDate),
    })
  },

  openItem(event) {
    wx.navigateTo({ url: `/pages/item-detail/index?id=${event.currentTarget.dataset.id}` })
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/index' })
  },
})

