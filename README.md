# 人生清单小程序

一个面向个人、情侣和家庭的私密人生清单。用户可以用“看、去、吃、学、玩、愿”六类固定清单快速记录期待，也可以创建共享空间共同编辑、完成、在日历与动态中回顾，并配置合规的微信订阅定时提醒。

## 核心功能与架构

- **技术栈**：微信原生小程序（WXML / WXSS / JS，11 个完整页面 + 纸艺贴图体系）+ 自建后端（Node.js 24 + Fastify 5 + PostgreSQL 16 + Caddy HTTPS + Docker Compose）。
- **个人与共享空间**：首次 `wx.login` 登录在事务中幂等创建唯一个人空间及六类固定清单；支持创建多人共享空间、邀请加入与成员权限治理（会话令牌与邀请令牌在库中仅存 SHA-256 哈希）。
- **协同编辑与日历回顾**：事项支持乐观锁 `version`、30 天软删除、计划日期日历映射与共享空间站内动态。
- **接收人确认制微信订阅提醒**：他人发起提醒需经接收人亲自确认授权后才进入 `scheduled`；独立 `worker` 通过 `FOR UPDATE SKIP LOCKED` 抢占到期任务并二次校验事项与成员有效性，细化 `pending_confirmation / scheduled / sending / sent / cancelled / expired / failed / delivery_unknown` 状态机防盲目重发。

## 目录结构

```text
.
├── miniprogram/        # 微信原生小程序源码（11 个页面与纸艺视觉资产）
├── server/             # 自建后端（Fastify API、提醒 Worker、PostgreSQL 迁移、Docker/Caddy 配置）
├── prototype/          # 零依赖离线冻结 HTML 原型（全 11 页可交互）
├── cloudfunctions/     # 早期微信云开发实现（仅留作领域规则参考，不部署）
├── docs/               # MVP 设计、后端部署、安全基线与真机验收文档
├── scripts/            # 项目结构校验脚本 (validate-project.js)
└── tests/              # 自动化校验测试
```

## 当前状态

- 已冻结 MVP 产品边界与微信通知约束。
- 已完成并冻结覆盖 11 个页面的 HTML 交互原型与六类纸艺贴图。
- 已实现自建 Node.js API、提醒 worker、PostgreSQL migration、Docker Compose 与备份脚本，并在服务器完成隔离联调、容器重启和临时数据库恢复验证。
- 冻结稿已同步到微信原生小程序，客户端已由 `wx.cloud.callFunction` 切换为 `wx.login + wx.request + Bearer Token`，会话失效只重试一次。
- 真实 `project.config.json` 仅留在本机且已忽略；服务器 AppSecret 和订阅模板仍待用户通过受限脚本直接填写。
- ICP、DNS、HTTPS、微信合法域名和双账号真机闭环未验收，因此尚未开放公网 API，也未上传体验版。

## HTML 原型验收

在 macOS 直接打开：

```bash
open prototype/index.html
```

原型不依赖网络或构建工具。11 个页面可通过真实流程进入；桌面右侧也提供页面直达和“重置演示数据”。首页固定展示六类差异化清单卡，新增事项通过可视化卡片选择分类。新增、编辑、完成、提醒与空间操作只保存在当前浏览器的 `localStorage`，不会读写小程序或服务器数据。

## 本地验证与后端开发

```bash
# 根目录小程序与规则校验
npm test
npm run validate

# 自建后端（server/，需 Node.js >= 24；复制 server/.env.example 为本地测试 .env）
cd server
npm install
npm run migrate   # 执行版本化 PostgreSQL SQL 迁移
npm test          # 运行后端单元测试
npm start         # 启动 Fastify API（另有 npm run worker 启动提醒调度器）
```

## 下一步

1. SSH 登录服务器，运行 `/opt/life-list/scripts/configure-wechat.sh`，直接填写 AppID、AppSecret 和订阅模板 ID。
2. 在腾讯云备案控制台确认 ICP 有效；确认前保持当前 SSH 隧道隔离环境。
3. 创建 `api.vigorxu.ac.cn` 的仅 DNS A 记录，切换生产 Compose，让 Caddy签发 HTTPS。
4. 在微信公众平台添加 request 合法域名，并在开发者工具与两个真机账号完成验收。

现有 `cloudfunctions/` 仅保留为领域规则参考，不部署、不迁移数据，也不与自建后端双写。

## 文档入口

- `docs/design/2026-08-09-life-list-mvp.md`：需求、设计边界与验收标准。
- `docs/SETUP.md`：自建后端、服务器隔离联调与发布清单。
- `docs/SECURITY.md`：权限、密钥与正式上线门槛。
- `docs/ACCEPTANCE.md`：开发者工具与双人真机验收清单。
