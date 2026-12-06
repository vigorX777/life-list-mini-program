const DAY_MS = 24 * 60 * 60 * 1000

function pad(value) {
  return String(value).padStart(2, '0')
}

function dateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function monthRange(year, month) {
  const start = new Date(year, month, 1)
  const end = new Date(year, month + 1, 1)
  return {
    start: dateKey(start),
    end: dateKey(end),
  }
}

function monthCells(year, month, items = []) {
  const first = new Date(year, month, 1)
  const mondayOffset = (first.getDay() + 6) % 7
  const gridStart = new Date(year, month, 1 - mondayOffset)
  const countByDate = items.reduce((result, item) => {
    if (item.planDate) result[item.planDate] = (result[item.planDate] || 0) + 1
    return result
  }, {})
  const today = dateKey(new Date())

  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart.getTime() + index * DAY_MS)
    const key = dateKey(date)
    return {
      key,
      day: date.getDate(),
      currentMonth: date.getMonth() === month,
      today: key === today,
      count: countByDate[key] || 0,
    }
  })
}

function formatDate(value) {
  if (!value) return '未安排日期'
  const parts = value.split('-')
  return `${Number(parts[1])}月${Number(parts[2])}日`
}

function formatDateTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

module.exports = {
  dateKey,
  formatDate,
  formatDateTime,
  monthCells,
  monthRange,
  pad,
}

