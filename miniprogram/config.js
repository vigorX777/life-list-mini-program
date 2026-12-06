const deviceInfo = wx.getDeviceInfo()
const isDevTools = deviceInfo.platform === 'devtools'

module.exports = {
  apiBaseUrl: isDevTools ? 'http://127.0.0.1:3300' : 'https://api.vigorxu.ac.cn',
}
