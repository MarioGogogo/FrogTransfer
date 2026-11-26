<div align="center">
  <img src="./src/assets/Logo.png" alt="FrogTransfer 青蛙快传 Logo" width="128" />
  <h1>青蛙快传 · FrogTransfer (FrogDrop)</h1>
  <p><strong>大文件传输，一跃即达 —— 基于 Cloudflare 全球边缘网络的免注册不限速快传 & 10GB 免费云盘</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20R2%20%2B%20D1%20%2B%20KV-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Stack" />
    <img src="https://img.shields.io/badge/Frontend-React%2019%20%2B%20Vite%20%2B%20Tailwind%20v4-10B981?style=flat-square&logo=react&logoColor=white" alt="Frontend" />
    <img src="https://img.shields.io/badge/Backend-Hono%20%2B%20Drizzle%20ORM-0EA5E9?style=flat-square" alt="Backend" />
    <img src="https://img.shields.io/badge/License-MIT-slate?style=flat-square" alt="License" />
  </p>
</div>

---

## ✨ 核心特性

- **免注册即用，极简高颜值**：打开首页拖入文件即可传输，自动生成 **6 位取件码**、**分享页短链**、**二维码** 与 **高速直链下载地址**。
- **上传下载不限速 & 跨国直连**：依托 **Cloudflare R2（\$0 下行出口流量费）** 与全球 300+ 边缘节点，告别传统云存储天价带宽账单与跨国龟速。
- **高速直链下载 (`/d/*`)**：支持直接浏览器下载、`curl` / `wget` / IDM / Aria2 多线程断点续传（完整支持 HTTP `Range` 请求），并支持 `?inline=1` 内联直链。
- **全媒体免转码在线预览**：支持 **视频（Range 拖拽秒播）**、**音频在线试听**、**图片无损画廊（前端自动生成 WebP 缩略图）**、**PDF** 与 **文本/代码** 在线预览；对 HTML / SVG / 脚本类高危文件自动禁用内联渲染防 XSS。
- **大文件分片直传 & SHA-256 秒传**：支持 S3 Multipart 分片并发直传、浏览器端零服务端内存流式打包 ZIP（`client-zip`），以及同文件哈希秒传去重。
- **10GB 免费云盘 (`/drive`)**：登录后获赠 10GB 个人空间，支持多级文件夹、分类筛选、回收站（软删还原/物理清空）、一键将他人分享毫秒级转存到云盘，以及选中云盘文件一键生成快传码。
- **个人自用级防刷与管理后台 (`/admin`)**：
  - **4 档上传权限总开关**：`全局关闭` / `仅管理员可上传` / `口令免注册上传` / `公开免注册上传` 一键实时切换（Workers KV 同步）。
  - **灵活的单文件体积硬控**：后台支持快捷设置 `10MB / 50MB / 100MB / 500MB / 1GB` 等上限，后端预签名 URL 锁定 `Content-Length` + 落盘真实字节核验，杜绝抓包绕过。
  - **10GB 免费额度熔断线**：默认 9.0 GB 自动熔断停传，防止产生意外超额账单。
  - **5 层文件删除闭环**：支持软下架、单条/批量物理销毁 R2 对象（引用计数归零同步删桶）、每小时 Cron 自动清理过期与僵尸分片、R2 原生 24h Lifecycle 兜底，以及后台 **「一键扫描并清理 R2 孤儿文件」** 空间对账工具。

---

## 🏗️ 技术架构

本项目基于 **Cloudflare Workers + Static Assets** 实现一体化全栈部署，无需独立服务器与 Nginx：

| 层级 | 技术选型 | 作用说明 |
| :--- | :--- | :--- |
| **前端界面** | React 19 + Vite + TypeScript + Tailwind CSS v4 + Lucide Icons | 极简高颜值 SPA、全屏拖拽、分片上传队列、全媒体预览、浏览器端流式 ZIP |
| **边缘后端** | Hono + Drizzle ORM + Zod + `jose` + `aws4fetch` | 边缘 API、权限与限流、S3 V4 预签名直传、HTTP Range 流式传输、Cron 定时清理 |
| **文件存储** | Cloudflare R2 | 存放真实文件与缩略图，下行下载流量永久免费 |
| **业务数据库** | Cloudflare D1 (SQLite) | 存放用户、目录、逻辑文件、物理去重表 (`blobs`)、分享记录、审计日志 |
| **边缘缓存** | Cloudflare Workers KV | 存放全局配置缓存、邮箱验证码（TTL 5 分钟）、IP 频率限制 |

详细架构图、分片时序图与数据库 ER 设计请参阅 [DESIGN.md](./DESIGN.md)。

---

## 🚀 本地开发（零云端配置开箱即用）

> 本地开发自动使用 Wrangler 模拟的 D1、R2、KV，无需提前申请任何 Cloudflare 密钥即可完整运行全栈功能！

```bash
# 1. 安装依赖
pnpm install

# 2. 复制本地环境变量模板
cp .dev.vars.example .dev.vars

# 3. 初始化本地 D1 数据库表结构
pnpm db:migrate:local

# 4. 启动本地全栈开发服务器（前后端热更新）
pnpm dev
```

默认本地管理员账号（可在 `.dev.vars` 中修改）：
- 邮箱：`admin@frogtransfer.local`
- 密码：`admin123456`

---

## ☁️ 一键部署到 Cloudflare

### 1. 登录 Cloudflare 并创建资源
```bash
# 浏览器 OAuth 授权登录
pnpm exec wrangler login

# 创建生产 D1 数据库、KV 命名空间和 R2 存储桶
pnpm exec wrangler d1 create frog-transfer-db
pnpm exec wrangler kv namespace create frog-transfer-kv
pnpm exec wrangler r2 bucket create frog-transfer-files

# 开启 R2 生命周期规则：24 小时自动清理未完成的僵尸分片
pnpm exec wrangler r2 bucket lifecycle add frog-transfer-files abort-incomplete-1d --abort-multipart-days 1 --force
```

将上述命令输出的 `database_id` 和 KV `id` 替换到 `wrangler.jsonc` 中对应位置。

### 2. 执行远程数据库迁移并部署
```bash
# 应用远程 D1 迁移
pnpm db:migrate:remote

# 构建并发布到 Cloudflare Workers
pnpm deploy
```

### 3. 注入生产加密密钥（Secrets）
```bash
# 必填：JWT 签名密钥（建议 32 位以上随机字符）
pnpm exec wrangler secret put JWT_SECRET

# 必填：你的线上管理员邮箱与密码（首次访问后自动创建管理员）
pnpm exec wrangler secret put ADMIN_EMAIL
pnpm exec wrangler secret put ADMIN_PASSWORD
```

### 4. 可选进阶配置
- **开启 >100MB 超大文件浏览器直传 R2**：在 Cloudflare 控制台 `R2 -> Manage R2 API Tokens` 创建读写该桶的 S3 API Token，并在 R2 存储桶 CORS 中允许 `PUT / GET / HEAD` 且 `ExposeHeaders` 包含 `ETag`，然后注入：
  ```bash
  pnpm exec wrangler secret put R2_ACCOUNT_ID
  pnpm exec wrangler secret put R2_ACCESS_KEY_ID
  pnpm exec wrangler secret put R2_SECRET_ACCESS_KEY
  ```
- **开启无感防刷（Cloudflare Turnstile）**：注入 `TURNSTILE_SITE_KEY` 与 `TURNSTILE_SECRET_KEY`。
- **开启邮箱验证码登录（Resend）**：注入 `RESEND_API_KEY` 与 `RESEND_FROM`。

---

## 📁 目录结构

```text
FrogTransfer/
├── DESIGN.md                # 完整架构与数据库设计文档
├── wrangler.jsonc           # Cloudflare Workers / D1 / R2 / KV / Cron 配置
├── migrations/
│   └── 0001_init.sql        # D1 初始建表迁移脚本
├── public/
│   └── favicon.png          # 站点图标
└── src/
    ├── assets/Logo.png      # 青蛙快传吉祥物 Logo
    ├── shared/types.ts      # 前后端共享类型、配额默认值与工具函数
    ├── server/              # Cloudflare Workers (Hono) 后端
    │   ├── index.ts         # Worker 入口（fetch + scheduled 定时清理）
    │   ├── db/schema.ts     # Drizzle D1 表定义
    │   ├── routes/          # auth / upload / transfers (+ /d/* 直链) / drive / admin
    │   ├── services/        # R2 签名与流传输、5 层删除引擎、配置与缓存
    │   └── middleware/      # 鉴权、限流与 Turnstile 校验
    └── client/              # React 19 + Vite + Tailwind CSS v4 前端
        ├── App.tsx          # 极简顶栏、快捷取件框与路由容器
        ├── lib/api.ts       # 分片并发上传引擎、SHA-256 秒传与流式 ZIP 打包
        ├── components/      # 全媒体在线预览弹窗、登录/注册弹窗
        └── pages/           # HomePage / SharePage / DrivePage / AdminPage
```

---

## 📄 开源协议

本项目基于 [MIT License](https://opensource.org/licenses/MIT) 开源，欢迎自建部署与二次开发。
