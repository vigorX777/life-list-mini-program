const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const required = [
  'AGENTS.md',
  'README.md',
  'project.config.json',
  'miniprogram/app.js',
  'miniprogram/app.json',
  'miniprogram/app.wxss',
  'cloudfunctions/api/index.js',
  'cloudfunctions/reminderDispatcher/index.js',
  'prototype/index.html',
  'server/docker-compose.yml',
  'server/migrations/001_init.sql',
  'server/src/app.js',
  'server/src/worker.js',
]

const failures = []

for (const file of required) {
  if (!fs.existsSync(path.join(root, file))) failures.push(`缺少文件: ${file}`)
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name)
    if (entry.name === 'node_modules' || entry.name === '.git') return []
    return entry.isDirectory() ? walk(absolute) : [absolute]
  })
}

for (const file of walk(root)) {
  if (file.endsWith('.json')) {
    try {
      JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      failures.push(`JSON 无效: ${path.relative(root, file)} (${error.message})`)
    }
  }

  if (file.endsWith('.js')) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (result.status !== 0) {
      failures.push(`JS 语法错误: ${path.relative(root, file)}\n${result.stderr.trim()}`)
    }
  }

  if (/\.(js|json|md)$/.test(file)) {
    const content = fs.readFileSync(file, 'utf8')
    if (/appsecret\s*[:=]\s*['\"][^'\"]+/i.test(content)) {
      failures.push(`疑似提交 AppSecret: ${path.relative(root, file)}`)
    }
  }
}

const appJsonPath = path.join(root, 'miniprogram/app.json')
if (fs.existsSync(appJsonPath)) {
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'))
  for (const page of appJson.pages || []) {
    for (const extension of ['.js', '.json', '.wxml', '.wxss']) {
      const file = path.join(root, 'miniprogram', `${page}${extension}`)
      if (!fs.existsSync(file)) failures.push(`页面文件缺失: ${page}${extension}`)
    }

    const jsPath = path.join(root, 'miniprogram', `${page}.js`)
    const wxmlPath = path.join(root, 'miniprogram', `${page}.wxml`)
    if (fs.existsSync(jsPath) && fs.existsSync(wxmlPath)) {
      const js = fs.readFileSync(jsPath, 'utf8')
      const wxml = fs.readFileSync(wxmlPath, 'utf8')
      const eventPattern = /(?:bind|catch)(?:tap|input|change|longpress|confirm|submit)=["']([A-Za-z_$][\w$]*)["']/g
      for (const match of wxml.matchAll(eventPattern)) {
        const handlerPattern = new RegExp(`\\n\\s*(?:async\\s+)?${match[1]}\\s*\\(`)
        if (!handlerPattern.test(js)) {
          failures.push(`页面事件缺少处理函数: ${page}.wxml -> ${match[1]}`)
        }
      }
      if (/\{\{[^}]*\.(?:indexOf|includes|map|filter)\s*\(/.test(wxml)) {
        failures.push(`WXML 中包含不稳定的方法调用表达式: ${page}.wxml`)
      }
    }
  }
}

const prototypePath = path.join(root, 'prototype/index.html')
if (fs.existsSync(prototypePath)) {
  const html = fs.readFileSync(prototypePath, 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)
  if (!script) {
    failures.push('HTML 原型缺少内嵌交互脚本: prototype/index.html')
  } else {
    try {
      new vm.Script(script[1], { filename: 'prototype/index.html <script>' })
    } catch (error) {
      failures.push(`HTML 原型脚本语法错误: ${error.message}`)
    }
  }
}

if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('项目结构、JSON、JavaScript 与 HTML 原型脚本语法校验通过。')
