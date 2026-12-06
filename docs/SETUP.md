# 自建后端配置与部署

## 本地开发

后端位于 `server/`，使用 Node.js、Fastify、PostgreSQL 和版本化 SQL migration。Compose 包含 `caddy`、`api`、`worker`、`postgres` 四个服务；API 与数据库默认只在容器网络暴露。

复制 `server/.env.example` 为本地 `.env`，只填写本地测试值。真实 AppSecret、AppID 和订阅模板配置只允许在服务器受限环境文件中维护，不进入仓库或聊天。

## 数据库

后端固定建立九张表：`users`、`sessions`、`spaces`、`memberships`、`lists`、`items`、`reminders`、`invites`、`activities`。新用户首次登录时，在事务中幂等创建个人空间、个人成员关系和“看、去、吃、学、玩、愿”六类清单。

CloudBase 没有生产数据，因此不执行数据迁移、不双写，也不允许客户端直接访问 PostgreSQL。

## 隔离联调

服务器部署目录固定为 `/opt/life-list`。隔离环境只把 API 绑定到 `127.0.0.1:3000`，开发机通过 SSH 隧道访问；PostgreSQL 不映射宿主机端口。

部署前后必须比较 `hermes-gateway.service`、`hermes-feishu-card-sidecar.service` 和监听端口，禁止停止、修改或读取 `/home/ubuntu/.hermes*`。

当前服务器已经安装 Docker Engine 与 Compose，并已将四个容器部署到 `/opt/life-list`。Docker Hub 直连在该服务器超时，因此 Docker daemon 使用腾讯云官方镜像加速地址 `https://mirror.ccs.tencentyun.com`；不得改用来源不明的镜像站。

用户在 SSH 终端中直接录入微信运行时配置，不要把值发到聊天或写进仓库：

```bash
ssh ubuntu@<YOUR_SERVER_IP>
/opt/life-list/scripts/configure-wechat.sh
```

脚本只更新权限为 `600` 的 `/opt/life-list/.env`，随后重启 API 与 worker。隔离联调隧道：

```bash
ssh -N -L 3300:127.0.0.1:3000 ubuntu@<YOUR_SERVER_IP>
curl http://127.0.0.1:3300/healthz
```

预期只返回 `{"ok":true}`。PostgreSQL 不得出现宿主机端口映射。

当前验证证据：migration 可重复执行；API、worker、PostgreSQL 重启后健康检查与数据正常；备份已恢复到临时数据库；Hermes 两个用户服务 PID 与既有 `127.0.0.1:8765` 监听未变化。

## 正式发布

1. 在腾讯云备案控制台确认 ICP 有效。
2. 创建仅 DNS 的 A 记录：`api.vigorxu.ac.cn → <YOUR_SERVER_IP>`。
3. 由 Caddy 自动签发 HTTPS 证书。
4. 在微信公众平台配置 `https://api.vigorxu.ac.cn` 为 request 合法域名。
5. 安全组只开放 `22/80/443`，不得开放 `3000/5432`，不自动启用 UFW。

确认上述条件后才从隔离配置切换到生产配置：

```bash
cd /opt/life-list
docker compose -f docker-compose.yml -f docker-compose.production.yml up -d
```

切换后再次检查 `https://api.vigorxu.ac.cn/healthz`、宿主机监听端口、Hermes 服务和外网 `3000/5432`。正式环境不得同时加载 `docker-compose.staging.yml`。

每日 03:20 执行压缩备份，保留 7 份日备和 4 份周备，并定期做恢复测试。磁盘可用空间低于 10 GiB 时停止部署并清理或扩容。
