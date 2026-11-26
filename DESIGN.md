# FrogTransfer（青蛙快传）项目设计文档

> **版本**：v1.0  
> **定位**：基于 Cloudflare 全球边缘架构的高颜值、免注册、不限速大文件快传与 10GB 免费云盘系统（对标「奶牛快传 CowTransfer」）。

---

## 1. 项目概述与核心特性

### 1.1 产品愿景
打造一款**打开即用、免注册传大文件、上传下载全程不限速、支持跨国高速传输**的轻量化云传输工具，并为注册用户提供 **10GB 免费云盘**，兼顾“临时快传”的极致便捷与“个人网盘”的长期管理需求。

### 1.2 核心功能矩阵

| 模块 | 核心特性 | 详细说明 |
| :--- | :--- | :--- |
| **免注册快传** | 拖拽即传、即刻分享 | 无需登录即可上传单文件/多文件；自动生成 **6 位取件码**、**分享短链**、**二维码**；可设置有效期（24小时 / 3天 / 7天）、访问密码、最大下载次数（阅后即焚）。 |
| **不限速大文件** | 分片直传 + 断点续传 + 秒传 | 绕过后端带宽瓶颈，客户端直连 Cloudflare R2 全球边缘节点；支持大文件并发分片上传、网络中断续传、同文件哈希秒传。 |
| **跨国高速传输** | 全球 Anycast 边缘加速 | 依托 Cloudflare 全球 300+ 边缘节点，国内/海外收发双方就近接入，天然解决跨国传输慢、掉线问题。 |
| **全媒体在线预览** | 视频 / 音频 / 图片原画预览 | **视频**：原生支持 HTTP Range 拖拽播放，免转码；**音频**：内置播放器在线试听；**图片**：无损画廊预览 + 前端缩略图；**文档**：PDF/文本/代码在线查看。 |
| **10GB 免费云盘** | 账号体系 + 空间管理 | 邮箱验证码/第三方一键登录即可获赠 **10GB 免费空间**；支持多级文件夹、文件移动/重命名、回收站、一键将云盘文件生成快传分享、查看历史传输记录。 |
| **后台管理系统** | 全维度运维与内容风控 | 独立 Admin 后台：数据大盘与存储水位监控、文件检索与违规一键下架、用户与 10GB 配额调整、全局参数配置（单文件上限/保留天数/游客开关/限流）。 |

---

## 2. Cloudflare 存储与数据库深度科普（推荐选型）

你提供的 Cloudflare 控制台截图中，「存储和数据库」菜单下列出了很多产品。对于初次接触 Cloudflare 全栈开发的同学，它们确实容易混淆。下面用**最通俗的比喻**逐一拆解，并给出本项目的**最佳黄金组合方案**。

### 2.1 截图内各产品通俗解释与选型建议

| 控制台产品名称 | 一句话通俗理解 | 核心特性 & 官方免费额度 | 本项目是否采用 |
| :--- | :--- | :--- | :--- |
| **R2 对象存储** | **超大号无底洞仓库**（兼容 AWS S3） | 专门存非结构化大文件（视频、音频、图片、压缩包）。**最杀手级的特性是：下载流量完全免费（\$0 出口流量费）！** 免费额度：10 GB 存储/月、100 万次写、1000 万次读。 | **✅ 核心必用**<br>存放所有用户上传的真实文件与缩略图。 |
| **D1 SQLite 数据库** | **精密账本（关系型数据库）** | 存结构化表格数据（用户账号、文件名称/大小/路径、文件夹层级、6位取件码、下载次数、已用空间核算）。支持标准 SQL、事务、复杂搜索与分页。免费额度：5 GB 存储、500 万次读/天、10 万次写/天。 | **✅ 核心必用**<br>存所有业务元数据、云盘目录、分享记录与后台管理数据。 |
| **Workers KV** | **贴在世界各地的极速便利贴** | 全球分布的键值对（Key-Value）缓存，特点是**读取极快、自带过期时间（TTL）**，但不适合做复杂查询和强一致性扣减。免费额度：1 GB 存储、10 万次读/天、1000 次写/天。 | **✅ 推荐辅助**<br>存邮箱登录验证码（5分钟自动过期）、API 限流计数、取件码热点缓存、全局配置缓存。 |
| **Postgres 和 MySQL 数据库** | **外接传统数据库的加速通道** | 通常指 Hyperdrive，用于给外部托管的 PG/MySQL（如 Neon、Supabase、AWS RDS）做连接池加速，并非 Cloudflare 原生零运维存储。 | **❌ 不推荐**<br>会引入额外云厂商账号与跨网延迟，本项目用原生 D1 更简单、更稳、成本更低。 |
| **Analytics Engine** | **海量访问日志/埋点统计引擎** | 专为高并发写入时序监控数据设计（如每秒数万次下载日志、国家地区分布、带宽趋势图表），不占用 D1 写入配额。 | **🟡 进阶可选**<br>MVP 阶段用 D1 统计即可；未来日活破万后可接入，为后台提供精细化图表。 |
| **Secrets Store (Beta)** | **集中式密钥保险箱** | 跨多个 Worker 统一管理 API Key、数据库密码等敏感变量。 | **🟡 暂不必需**<br>目前为 Beta，单项目直接使用 Workers 原生加密环境变量（`wrangler secret`）即可。 |
| **构建产物 / Basin Catalog / Basin Pipelines / K2 Streams** | **企业级数据湖与大数据流管道** | 面向 TB/PB 级数据仓库（Apache Iceberg）、高吞吐实时数据流清洗与 CI 产物管理，属于重型大数据工程组件。 | **❌ 完全不需要**<br>本项目用不到，直接忽略即可。 |

### 2.2 最终推荐架构组合：「R2 + D1 + KV + Workers」

```text
真实大文件本体 ──────────────────► Cloudflare R2（对象存储，零下载流量费）
用户/云盘目录/分享码/后台数据 ────► Cloudflare D1（SQLite 关系型数据库）
验证码/防刷限流/热点配置缓存 ────► Cloudflare Workers KV（边缘高速缓存）
前端页面 + 后端 API + 定时清理 ───► Cloudflare Workers（Static Assets + Cron Triggers）
免注册防机器人刷流量 ────────────► Cloudflare Turnstile（免费无感人机验证）
```

> **为什么这套方案最适合做「模仿奶牛快传」？**
> 1. **彻底干掉传统网盘最大的死穴——流量费**：阿里云 OSS / 腾讯云 COS 只要有一个 5GB 视频被下载 100 次，就要交近百元下行流量费；而 **Cloudflare R2 下行流量永久 \$0**，这正是你能做到「免费 + 不限速」的底气。
> 2. **全栈一处部署，零服务器运维**：无需买 ECS 服务器、无需配 Nginx、无需操心带宽跑满或跨国线路优化，一套代码 `wrangler deploy` 全球生效。
> 3. **起步零成本，平滑扩容**：前期开发、自用、小规模公测基本完全落在免费额度内；后续用户增长也只需按实际存储量付费（R2 超出 10GB 后仅 **\$0.015 / GB / 月**，1TB 仅约 \$15/月）。

---

## 3. 系统整体架构设计

### 3.1 架构全景图

```mermaid
flowchart TD
    User["用户浏览器 / 移动端（全球访问）"]
    Admin["管理员后台（Admin UI）"]
    Turnstile["Cloudflare Turnstile（人机验证）"]

    subgraph CF["Cloudflare 全球边缘网络"]
        direction TB
        Worker["Cloudflare Worker（全栈统一入口）"]
        Assets["Static Assets（React + Vite 前端页面）"]
        API["Hono API 后端（鉴权 / 签名 / 业务逻辑）"]
        Cron["Cron Triggers（每小时定时清理过期文件）"]

        D1[("Cloudflare D1\nSQLite 业务数据库")]
        KV[("Workers KV\n验证码 / 限流 / 热点缓存")]
        R2[("Cloudflare R2\n大文件对象存储")]
    end

    User -- "1. 访问页面与 API 请求" --> Worker
    Admin -- "后台管理 API" --> Worker
    User -. "免注册防刷校验" .-> Turnstile
    Worker --> Assets
    Worker --> API

    API <--> D1
    API <--> KV
    API -- "2. 签发预签名 URL / 分片初始化" --> R2
    User == "3. 大文件分片直传 & 不限速直下\n（不经过 Worker，绕过 100MB 限制）" ==> R2

    Cron -- "扫描过期记录" --> D1
    Cron -- "物理删除过期对象" --> R2
```

### 3.2 推荐技术栈（全栈 TypeScript 最佳实践）

采用 **Monorepo 或一体化全栈仓库**，基于 Cloudflare 官方最新主推的 **Workers + Static Assets** 模式，将前端 SPA 与后端 API 部署在同一个 Worker 中（告别跨域麻烦、本地一条命令同时启动前后端）。

| 层级 | 推荐选型 | 选型理由 |
| :--- | :--- | :--- |
| **前端框架** | **React 19 + Vite + TypeScript** | 生态最成熟，大文件上传进度条、媒体预览、拖拽交互组件丰富，构建产物极小，适合纯前端静态托管。 |
| **UI 与样式** | **Tailwind CSS v4 + shadcn/ui + Lucide Icons** | 极易复刻奶牛快传的高级感、毛玻璃与流畅微动效；后台管理表格/弹窗开箱即用。 |
| **前端状态与请求** | **TanStack Query + Zustand** | 优雅管理全局上传任务队列（切换页面上传不中断）、文件列表缓存与分页。 |
| **前端多文件打包** | **client-zip / fflate + StreamSaver** | 在用户浏览器端边下载边流式打包 ZIP，彻底避免服务端内存溢出。 |
| **后端框架** | **Hono** | Cloudflare 官方生态首选边缘框架，体积极小、零冷启动、原生支持 TypeScript、中间件与 Zod 参数校验。 |
| **数据库 ORM** | **Drizzle ORM** | 专为无服务器与 Cloudflare D1 打造，类型安全、SQL 性能直观、表结构迁移清晰。 |
| **R2 预签名工具** | **aws4fetch** + **R2 Native Binding** | `aws4fetch` 极轻量（替代臃肿的 AWS SDK），专门用于生成 S3 V4 预签名直传/直下 URL；常规管理删除操作直接用 Worker 原生 `env.BUCKET` Binding。 |
| **认证与邮件** | **JWT (jose) + Resend（邮件验证码）** | 无状态 JWT 存入 `HttpOnly` Cookie 安全防 XSS；Resend 提供每月 3000 封免费发信额度，极简接入邮箱 OTP 登录。 |
| **开发部署工具** | **Wrangler CLI** | 一条命令 `wrangler dev` 本地完美模拟 D1、R2、KV 环境；`wrangler deploy` 一键上线。 |

---

## 4. 核心业务流程与关键技术方案

### 4.1 痛点破解：为什么不能通过后端中转上传大文件？
Cloudflare Workers 免费版有 **单次请求体最大 100MB** 和 **CPU 执行时间限制**。如果让 2GB 视频先传给 Worker 再写入 R2，必定报错失败。

**标准解法：Presigned URL（预签名直传）+ S3 Multipart Upload（分片上传）**。
- **小文件（`< 50MB`）**：后端签发一个 15 分钟有效的 `PUT` 预签名 URL，前端直接 `PUT` 到 R2。
- **大文件（`>= 50MB`，最高支持单文件 5TB）**：前端将文件切分为固定大小分片（如每片 `10MB` ~ `20MB`），并发 3~5 路直传 R2，支持暂停、断点续传、单分片自动重试。

#### 大文件分片直传 + 秒传时序图

```mermaid
sequenceDiagram
    actor User as 用户浏览器
    participant API as Worker API (Hono)
    participant D1 as D1 数据库
    participant R2 as Cloudflare R2

    User->>User: 1. 选文件，Web Worker 计算抽样/完整 SHA-256
    User->>API: 2. POST /api/upload/init (文件名、大小、Hash、Turnstile Token)
    API->>D1: 3. 校验用户配额/游客限制 & 检查 blobs 表是否已有同 Hash

    alt 命中文件秒传（物理文件已存在）
        API->>D1: 增加 blobs.ref_count，直接关联新文件记录
        API-->>User: 返回 { instant: true, fileId }（0秒完成！）
    else 需要上传新文件
        API->>R2: 调用 CreateMultipartUpload 获取 uploadId
        API->>D1: 写入 upload_sessions (状态 pending)
        API-->>User: 返回 { uploadId, partSize, sessionId }

        loop 并发上传各分片（每次批量申请 5~10 个分片签名）
            User->>API: POST /api/upload/sign-parts (sessionId, partNumbers)
            API-->>User: 返回对应分片的 Presigned PUT URLs
            User->>R2: 直接 PUT 分片二进制数据到 R2（显示实时进度与网速）
            R2-->>User: 返回响应头 ETag（必须配置 R2 CORS 暴露 ETag！）
        end

        User->>API: 4. POST /api/upload/complete (sessionId, parts: [{partNumber, etag}])
        API->>R2: 调用 CompleteMultipartUpload 合并分片
        API->>D1: 事务更新：写入 blobs & files，扣减云盘空间，标记 session 完成
        API-->>User: 返回最终取件码 / 分享链接 / 二维码
    end
```

> **开发避坑提示（非常重要）**：  
> R2 存储桶必须配置 CORS 规则，明确允许 `PUT`, `GET`, `HEAD` 方法，且 **`ExposeHeaders` 必须包含 `ETag`**，否则前端拿不到分片的 `ETag` 会导致合并分片失败！

### 4.2 不限速下载与全媒体在线预览方案

1. **防盗链 + 不限速直下**：
   - 用户访问分享链接时，前端先请求 `GET /api/transfers/:code` 获取文件清单（校验是否过期、是否需要密码）。
   - 点击下载或预览时，前端请求 `GET /api/files/:id/url?mode=preview|download`。
   - Worker 校验权限后，使用 `aws4fetch` 生成一个 **短期有效（如 1 小时）的 R2 预签名 GET URL**（挂载在你的自定义 R2 域名上，如 `dl.frogtransfer.com`）。
   - `mode=download` 时在预签名参数中注入 `response-content-disposition=attachment; filename*=UTF-8''...`，强制浏览器弹出原文件名下载；`mode=preview` 时设为 `inline`。
2. **视频与音频在线播放（零转码成本）**：
   - Cloudflare R2 原生完整支持 HTTP `Range` 请求头。
   - 前端将预签名预览 URL 直接交给 `<video>`（可搭配 Plyr / Artplayer 等高颜值播放器）或 `<audio>`，用户拖动 2GB 视频的任意进度条都能毫秒级缓冲播放。
3. **图片优化与相册体验**：
   - 上传图片时，前端使用 `Canvas` / `OffscreenCanvas` 在浏览器端顺手生成一张 `< 50KB` 的 WebP 缩略图，随主文件一并上传至 R2 的 `thumbs/` 目录。
   - 云盘列表与分享画廊先秒加载缩略图，点击后再拉取无损原图，既省流量体验又丝滑。
4. **多文件打包下载（零服务端内存）**：
   - 当一个快传包含 20 张图片或整个文件夹时，浏览器端并发拉取每个文件的预签名流，利用 `client-zip` 实时拼接成标准 `.zip` 字节流直接写入用户本地磁盘，无需后端压缩，完美适配边缘无服务器架构。

### 4.3 游客快传 vs 10GB 免费云盘的融合设计

| 维度 | 游客免注册模式 | 注册用户（10GB 免费云盘） |
| :--- | :--- | :--- |
| **使用门槛** | 零门槛，打开即传（需通过无感 Turnstile 校验） | 邮箱验证码 / OAuth 一键登录 |
| **空间配额** | 不计入个人空间，但受单次传输上限约束（如单次上限 2GB，可在后台配置） | **10 GB 永久云盘空间**（支持全局与单用户后台调整） |
| **文件有效期** | 强制短期（默认 24h / 3天 / 7天可选），到期自动彻底删除 | 云盘内文件**永久有效**（除非手动删除）；发出的快传分享可设长期或自定义过期 |
| **特色能力** | 仅支持“发完即走”、复制取件码/链接、本机 LocalStorage 记录最近发送历史 | 文件夹管理、回收站（保留 7 天）、已发/已收历史云同步、**一键把别人分享的快传“转存到我的 10GB 云盘”** |

### 4.4 个人自用防刷控额体系（上传开关 + 体积强制锁死 + 免费额度熔断）

针对个人使用场景，最怕两件事：**陌生人恶意刷满 10GB 免费额度产生扣费**、**有人绕过前端限制硬传超大文件**。系统从协议层和业务层双重锁死：

#### 1. 后台 4 档「上传权限总开关」
管理员可在后台随时一键切换，变更实时生效（通过 Workers KV 同步，无需重新部署）：

| 模式 | 枚举值 | 适用场景 | 行为说明 |
| :--- | :--- | :--- | :--- |
| **完全关闭上传** | `closed` | 暂停服务 / 额度紧张 | 全站禁止所有上传（包括游客与普通用户），**已分享的文件仍可正常下载**。 |
| **仅管理员可传（个人自用推荐）** | `admin_only` | **个人专属发文件工具** | 只有你自己登录管理员账号可以上传，发给别人的链接/取件码**无需登录即可不限速下载**，陌生人 0 入口可刷！ |
| **口令免注册上传（小圈子推荐）** | `passcode_required` | **朋友/同事互传** | 依然无需注册账号，但在首页上传前需输入你设定的「上传口令」（如 `frog2026`，后台随时可改），防路人与爬虫白嫖。 |
| **公开免注册上传** | `public` | 对外公测 | 开放免注册上传，强制叠加 Turnstile 人机校验 + IP 限流 + 单日游客总上传量上限。 |

#### 2. 灵活的单文件体积上限（如 10MB / 100MB）与「防绕过」硬校验
后台可自由配置不同角色的单文件/单次上限（例如把游客设为 `10MB` 或 `100MB`，把管理员设为 `2GB`）。为防止恶意用户抓包篡改前端参数，后端采取**三道硬防线**：
1. **初始化拦截**：`/api/upload/init` 读取最新配置，声明体积超过上限直接返回 `413 Payload Too Large`。
2. **预签名 URL 锁死字节数**：
   - 小文件单次直传（如 `<= 100MB`）：生成 S3 V4 预签名 URL 时**将 `Content-Length` 写入签名头（SignedHeaders）**。如果攻击者申报 `1MB` 却试图往 R2 塞 `500MB`，R2 边缘节点会在接收瞬间直接返回 `403 SignatureDoesNotMatch` 拒收！
   - 大文件分片直传：严格限制最大分片号 `maxParts`，且每一片的预签名 URL 同样锁定单片大小上限。
3. **合并后二次核验**：调用 `CompleteMultipartUpload` 后，立即校验 R2 返回的真实对象大小 `head.size`；若与声明不符或超过上限，后端**当场调用 R2 `delete()` 销毁文件**并作废该记录。

#### 3. 10GB 免费额度「自动熔断保护」
- 后台可配置**全站存储安全水位线**（默认设为 `9.0 GB`，留出 1GB 缓冲余量，绝对不超 10GB 免费线）。
- 每次上传初始化前检查 `SUM(blobs.size_bytes) + 当前文件大小 > 9.0 GB`：一旦触发，立即自动熔断拒绝新上传，并在后台首页标红预警，让你**永远不会收到意外账单**。

---

### 4.5 后端文件删除全生命周期管理

很多初学者做网盘最容易踩的坑是：**只删了数据库记录，忘了删 R2 真实文件**（导致空间永远释放不出来），或者**误删了还在被别人引用的物理文件**。本系统采用「**逻辑删除 + 引用计数 + 物理销毁 + 定时兜底 + 孤儿对账**」五层闭环管理：

```mermaid
flowchart TD
    A["触发删除动作\n(管理员强制删 / 用户删 / 定时任务过期)"] --> B{"删除类型？"}

    B -- "软删除 / 软下架" --> C["D1 更新状态\nfiles.is_deleted = 1 或 transfers.status = 'banned'\n(分享页立即失效，R2 暂保留)"]
    B -- "彻底删除 / 物理销毁" --> D["D1 开启事务：\n1. 删除 transfer_items 与 files 记录\n2. 退还用户 used_bytes 配额\n3. 对应 blobs.ref_count 减 1"]

    C -. "回收站超过 N 天\n或管理员点彻底销毁" .-> D

    D --> E{"检查 blobs.ref_count <= 0 ?"}
    E -- "否（仍有其他用户/分享在引用）" --> F["仅完成逻辑解绑\n保留 R2 物理文件"]
    E -- "是（已无任何引用）" --> G["调用 R2 Binding：\nenv.BUCKET.delete([r2_key, thumb_r2_key])"]

    G --> H{"R2 删除是否成功？"}
    H -- "成功" --> I["从 D1 删除 blobs 记录\n记录 audit_logs，空间实时释放！"]
    H -- "网络抖动失败" --> J["标记 blobs.status = 'pending_delete'\n交由每小时 Cron 自动重试补删"]
```

#### 后端 4 大删除场景详解

1. **管理员后台删除（立竿见影，最高权限）**：
   - **仅禁用分享（软下架）**：点击「下架」，毫秒级把 `transfers.status` 改为 `banned`，取件链接立刻提示“已失效”，适合临时冻结核查。
   - **彻底物理删除（单条 / 批量 / 一键清空过期）**：点击「彻底删除」，后端先在 D1 解除关联并扣减引用计数；如果勾选「**强制物理销毁（核按钮）**」，即使有多人转存也会把所有关联记录一并清除，**同步调用 `env.BUCKET.delete()` 从 R2 彻底抹除原文件与缩略图**，后台存储占用进度条立即下降！
2. **用户侧删除（安全防误删）**：
   - 游客传的临时文件不支持用户自删（到期自动删，或由管理员删）；
   - 注册用户删除云盘文件时，先进入「回收站」（软删除，保留 3~7 天，后台可配），用户在回收站点击「彻底删除」时立刻触发引用计数扣减与 R2 物理删除，同时恢复其 10GB 配额。
3. **Cron Trigger 自动化定时清理（每小时整点无人值守）**：
   - 扫描 `transfers` 中 `expires_at < NOW()` 的过期快传 -> 解绑并删除孤立临时文件 -> 物理删除 R2 对象；
   - 扫描回收站超过保留天数的云盘文件 -> 物理删除 R2 对象；
   - 扫描状态为 `pending_delete`（之前删除时偶发失败）的 `blobs` -> 自动重试 `BUCKET.delete()`；
   - 扫描超过 24 小时未完成的 `upload_sessions` -> 调用 R2 `AbortMultipartUpload` 终止分片上传。
4. **底层双重兜底（杜绝“幽灵文件”偷吃 10GB 额度）**：
   - **R2 原生 Lifecycle Rules**：在 Cloudflare 控制台配置 24 小时自动清理未完成的分片上传（Abort incomplete multipart uploads），零代码防僵尸分片。
   - **后台「空间对账 & 孤儿文件扫描」工具**：管理员可在后台点击「扫描 R2 孤儿文件」，后端调用 `env.BUCKET.list()` 遍历 R2 真实文件清单，与 D1 `blobs` 表做差集比对——把任何“R2 里有、但数据库里已不存在”的残留文件全部列出来，支持一键批量物理清空，确保 10GB 免费额度 **100% 透明不浪费**。

---

## 5. 前端页面与交互设计

整体视觉风格对标**奶牛快传的极简高级感**：大留白、清晰排版、柔和渐变背景（可融入“青蛙快传”清新翠绿/薄荷绿 + 深空灰点缀，支持浅色/暗黑模式切换）。

### 5.1 核心页面规划

1. **首页 — 极速快传工作台 (`/`)**
   - **视觉核心**：居中悬浮式传输卡片（左侧/中央）+ 动态氛围背景（右侧/底层）。
   - **操作区**：
     - 超大拖拽区（支持整个浏览器窗口任意位置拖入文件/文件夹）。
     - 顶部 Tab 切换：「发送文件」 / 「输入 6 位取件码接收」。
     - 极简配置折叠栏：有效期（1天/3天/7天）、提取密码（可选）、限制下载次数（可选）、留言备注。
   - **传输中状态**：平滑切换为进度视图，展示总进度环、实时上传速度（MB/s）、剩余时间、分片并发状态、暂停/取消按钮。
   - **传输完成页**：大字号 **6 位取件码**（如 `849 201` 一键复制）、分享短链、自动生成的精致二维码卡片。
2. **取件与在线预览页 (`/s/:code`)**
   - 若设置了提取密码，先展示简洁的毛玻璃解锁弹窗。
   - 展示发送者留言、文件总大小、剩余有效倒计时、已下载次数。
   - **文件列表与预览**：
     - 支持“列表视图 / 网格相册视图”切换。
     - 点击视频/音频/图片/PDF 直接弹出沉浸式全屏预览 Lightbox（支持左右切换、原图缩放、视频倍速）。
     - 顶部提供「全部打包下载 (ZIP)」与「一键转存到我的 10GB 云盘」按钮。
3. **10GB 免费云盘工作台 (`/drive`)**
   - **左侧栏**：全部文件、最近快传、按类型筛选（视频/音频/图片/文档）、我的分享管理、回收站；底部固定 **10GB 空间进度条**（如 `已用 2.34 GB / 10 GB`）。
   - **主区域**：面包屑导航、新建文件夹、拖拽上传、批量选中（移动、删除、一键创建快传分享）。
   - **全局悬浮传输抽屉**：右下角可折叠的任务列表，切换页面继续后台上传/下载不中断。
4. **登录 / 注册弹窗 (`/login`)**
   - 极简无密码体验：输入邮箱 -> 点击获取 6 位验证码 -> 登录即自动开通 10GB 免费云盘（可选接入 Google / GitHub OAuth）。

---

## 6. 后台管理系统设计（Admin Dashboard）

独立路由 `/admin`，仅 `role = 'admin'` 的管理员账号可访问，提供完整的运营、风控与监控能力。

### 6.1 功能模块拆解

1. **运营概览大盘 (`/admin/dashboard`)**
   - 核心指标卡片：总存储占用（对比 R2 10GB 免费水位线预警）、今日上传量 / 下载次数、活跃快传批次、注册用户总数。
   - 趋势图表：近 7 天 / 30 天每日上传文件数与存储增长曲线、文件类型分布饼图（视频/图片/音频/其他）。
2. **文件与快传审核管理 (`/admin/transfers` & `/admin/files`)**
   - 支持按取件码、文件名、MIME 类型、文件体积排序（快速揪出最占空间的大文件）、上传者邮箱、IP、状态多条件检索。
   - **在线审查**：管理员可直接在线预览疑似违规的图片/视频。
   - **精细化删除工具箱**：
     - 单条/批量「仅下架分享（软禁用）」；
     - 单条/批量「彻底物理删除（同步清 R2 释放空间）」；
     - 「一键清理所有已过期文件」与「一键扫描并清理 R2 孤儿文件（空间对账）」。
   - 支持人工修改某个分享的有效期或解封。
3. **用户与空间配额管理 (`/admin/users`)**
   - 列表展示所有注册用户、已用空间 / 配额上限、上传文件数、注册时间、账号状态。
   - **配额微调**：可单独给某用户调整配额（例如游客关闭注册后，只给自己留 10GB，或给朋友分配 500MB）。
   - **账号风控**：一键禁用违规账号并冻结其名下所有公开分享。
4. **系统配置与防刷风控 (`/admin/settings`)**
   - **上传权限总开关（一键切换）**：`关闭上传 (closed)` / `仅管理员可传 (admin_only)` / `口令免注册上传 (passcode_required)` / `公开免注册上传 (public)`，并支持随时修改「上传口令」。
   - **体积与额度硬控**：
     - 游客单文件最大体积（可任意配置，如 `10MB` / `50MB` / `100MB`）；
     - 注册用户 / 管理员单文件最大体积（如 `100MB` / `1GB` / `5GB`）；
     - 全站存储熔断上限（默认 `9.0GB`，触顶自动暂停新上传防扣费）；
     - 每日全站/游客最大上传总量限制（如 `500MB/天`）、默认保留天数（如 1天/3天/7天）。
   - **注册与安全规则**：是否开放新用户注册、单 IP 每小时最大上传次数、禁止上传的文件扩展名黑名单（如 `.exe`, `.bat`, `.html`）、IP 黑名单管理。
5. **审计与清理日志 (`/admin/logs`)**
   - 记录管理员下架操作、定时任务 Cron 清理释放的空间统计、异常拦截日志。

---

## 7. 数据库设计（Cloudflare D1 / SQLite）

### 7.1 核心实体关系图（ER Diagram）

```mermaid
erDiagram
    users ||--o{ folders : "owns"
    users ||--o{ files : "owns"
    users ||--o{ transfers : "creates"
    blobs ||--o{ files : "referenced by"
    folders ||--o{ folders : "parent of"
    folders ||--o{ files : "contains"
    transfers ||--o{ transfer_items : "includes"
    files ||--o{ transfer_items : "shared via"
    users ||--o{ upload_sessions : "initiates"

    users {
        text id PK
        text email UK
        text nickname
        text role "user | admin"
        integer quota_bytes "默认 10737418240 (10GB)"
        integer used_bytes
        text status "active | banned"
        integer created_at
    }

    blobs {
        text id PK
        text sha256 UK "文件哈希，用于秒传去重"
        text r2_key UK "R2 对象路径"
        text thumb_r2_key "缩略图路径(可选)"
        integer size_bytes
        text mime_type
        integer ref_count "引用计数，归0即删R2"
        text status "active | pending_delete"
        integer created_at
    }

    folders {
        text id PK
        text user_id FK
        text parent_id FK
        text name
        integer is_deleted
        integer created_at
    }

    files {
        text id PK
        text user_id FK "游客上传时为 NULL"
        text folder_id FK "云盘目录，快传临时文件为 NULL"
        text blob_id FK
        text name "用户原始文件名"
        integer size_bytes
        text mime_type
        text scope "drive | temp_transfer"
        integer is_deleted "软删除/回收站标记"
        integer deleted_at
        integer created_at
    }

    transfers {
        text id PK
        text code UK "6位数字取件码或短码"
        text user_id FK "游客为 NULL"
        text title "分享标题/留言"
        text password_hash "提取密码哈希(可选)"
        integer max_downloads "NULL表示不限"
        integer download_count
        integer total_size_bytes
        text status "active | expired | banned"
        text creator_ip
        integer expires_at "NULL表示永久"
        integer created_at
    }

    transfer_items {
        text id PK
        text transfer_id FK
        text file_id FK
        integer sort_order
    }

    upload_sessions {
        text id PK
        text user_id FK
        text r2_key
        text r2_upload_id "R2 Multipart UploadId"
        text file_name
        integer size_bytes
        text sha256
        text status "pending | completed | aborted"
        integer expires_at
        integer created_at
    }
```

### 7.2 补充系统表
- **`system_settings`**：`key (PK)`, `value (JSON)`, `updated_at` — 存储后台可动态修改的全局参数（游客上限、注册配额、公告等），读取时优先走 KV 缓存。
- **`audit_logs`**：`id (PK)`, `actor_id`, `action`, `target_type`, `target_id`, `detail (JSON)`, `ip`, `created_at` — 记录管理员审核删除、系统清理等关键行为。

> **设计亮点说明**：  
> 将**物理存储（`blobs`）**与**逻辑文件（`files`）**拆分是经典网盘设计精髓：
> 1. **天然支持秒传与全局去重**：100 个人上传同一份 1GB 电影，R2 只占 1GB，数据库通过 `ref_count` 精准追踪。
> 2. **一键“转存到我的云盘”毫秒完成**：不需要在 R2 里复制大文件，只需在 `files` 表插入一条指向同一 `blob_id` 的记录，把 `ref_count + 1` 并增加该用户的 `used_bytes` 即可！

---

## 8. 核心 API 接口设计概览

| 分组 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **认证** | `POST /api/auth/send-code` | 发送邮箱 6 位验证码（写入 KV，TTL 5 分钟，含频率限制） |
| | `POST /api/auth/verify` | 校验验证码并登录/自动注册，下发 HttpOnly JWT Cookie |
| | `GET /api/auth/me` | 获取当前用户信息与 10GB 空间使用详情 |
| **上传引擎** | `POST /api/upload/init` | 初始化上传（校验 Turnstile/配额、秒传探测、创建 R2 Multipart 或单传签名） |
| | `POST /api/upload/sign-parts` | 批量签发指定分片号的 R2 Presigned PUT URL |
| | `POST /api/upload/complete` | 提交分片 ETag 列表完成合并，写入 `blobs`/`files` 并更新配额 |
| | `POST /api/upload/abort` | 取消上传并通知 R2 销毁未完成分片 |
| **快传分享** | `POST /api/transfers` | 将一批已上传的 `fileIds` 打包生成取件码与分享链接 |
| | `GET /api/transfers/:code` | 通过取件码获取分享元数据（未解锁时仅返回标题与是否加密） |
| | `POST /api/transfers/:code/unlock` | 验证提取密码，返回临时访问凭证 |
| | `GET /api/files/:id/url` | 获取文件直下或在线预览的短期 R2 预签名 URL（记录下载次数） |
| | `POST /api/transfers/:code/save-to-drive` | 将当前快传文件毫秒级转存至登录用户的 10GB 云盘 |
| **10GB 云盘** | `GET /api/drive/items` | 获取指定目录下的文件夹与文件列表（支持搜索/类型筛选/排序） |
| | `POST /api/drive/folders` | 新建文件夹 |
| | `PATCH /api/drive/items/:id` | 重命名或移动文件/文件夹 |
| | `DELETE /api/drive/items/:id` | 移入回收站或彻底删除（彻底删除同步释放配额） |
| | `POST /api/drive/trash/restore` | 从回收站还原文件 |
| **后台管理** | `GET /api/admin/stats` | 获取存储占用（含 10GB 水位预警）、流量趋势、用户与传输统计大盘 |
| | `GET /api/admin/transfers` | 分页筛选全站快传与文件列表（支持按体积倒序找大文件） |
| | `POST /api/admin/transfers/:id/ban` | 软下架/禁用分享（保留文件，链接立即失效） |
| | `DELETE /api/admin/files` | 批量物理删除指定文件/分享（事务扣减 `ref_count` 并同步删 R2） |
| | `POST /api/admin/storage/cleanup-expired` | 手动立即触发一次过期文件清理（不等整点 Cron） |
| | `POST /api/admin/storage/reconcile` | 扫描并一键清理 R2 与 D1 不一致的“孤儿文件” |
| | `PATCH /api/admin/users/:id` | 调整用户空间配额或封禁/解封账号 |
| | `GET/PUT /api/admin/settings` | 读取与更新上传总开关、口令、单文件上限（10MB/100MB等）、9GB 熔断线（实时刷新 KV） |

---

## 9. 安全、防刷与成本核算

### 9.1 安全与防滥用策略（免注册产品生命线）
免注册快传最容易被黑产当成“免费图床/恶意软件分发站”，上线前必须落实以下防线：
1. **Cloudflare Turnstile 无感验证**：游客每次发起上传初始化（`/api/upload/init`）必须携带有效的 Turnstile Token，有效拦截自动化脚本刷爆存储。
2. **边缘限流（Rate Limiting）**：利用 Workers KV 或 Cloudflare WAF 规则，限制单 IP 每小时上传请求数与最大并发会话数。
3. **域隔离防 XSS 攻击**：
   - 前端主站使用 `frogtransfer.com`，R2 文件下载自定义域名使用独立子域或独立域（如 `dl.frogtransfer-cdn.com`）。
   - 对 `.html`, `.htm`, `.svg`, `.js`, `.xml` 等可执行脚本的高危文件，**禁止 `inline` 预览**，强制以 `Content-Disposition: attachment` 下载，杜绝利用你的域名进行 XSS 钓鱼攻击。
4. **提取码防爆破**：6 位数字取件码接口做 IP 频次限制；提取密码采用 PBKDF2/SHA-256 加盐存储，连续输错 5 次锁定 10 分钟。
5. **举报入口与快速处置**：分享页底部放置「举报违规文件」按钮，后台支持一键封禁并物理清空。

### 9.2 成本核算与商业化空间评估

| 阶段 | 预估规模 | Cloudflare 资源消耗 | 预估月账单 |
| :--- | :--- | :--- | :--- |
| **阶段 1：开发与个人/小圈子使用** | 存储 < 10GB，日请求 < 5万 | 全部落在 Workers / R2 / D1 / KV 免费额度内 | **\$0 / 月** |
| **阶段 2：公开小火（数百活跃用户）** | 实际总存储 100GB，月下载流量 5TB | Workers 免费/\$5 基础版 + R2 超额 90GB（`90 × $0.015 = $1.35`）+ 下行流量 `\$0` | **约 \$1.35 ~ \$6.5 / 月** |
| **阶段 3：中型站点（数千活跃用户）** | 实际总存储 1TB，月下载流量 50TB | Workers \$5 + R2 存储 1TB（`\$15`）+ D1/KV 轻微用量 + 下行流量 `\$0` | **约 \$20 ~ \$25 / 月** |

> **关键说明**：虽然向注册用户承诺「10GB 免费云盘」，但基于云盘行业的**超售规律**（普通用户平均占用往往只有 5%~15%）以及本架构内置的 **SHA-256 秒传去重** 和 **游客文件自动过期销毁**，100GB 实际物理存储通常能轻松支撑上百名注册用户与海量临时快传！

---

## 10. 推荐项目目录结构与开发路线图

### 10.1 推荐目录结构（一体化全栈 Workers 项目）

```text
FrogTransfer/
├── DESIGN.md                  # 本项目设计文档
├── package.json
├── wrangler.jsonc             # Cloudflare Workers / D1 / R2 / KV / Cron 核心配置
├── drizzle.config.ts          # D1 数据库迁移配置
├── drizzle/                   # 自动生成的 SQL 迁移文件
├── src/
│   ├── client/                # 前端应用 (React + Vite + Tailwind)
│   │   ├── main.tsx
│   │   ├── pages/
│   │   │   ├── Home.tsx       # 首页：免注册拖拽快传 + 取件码入口
│   │   │   ├── Share.tsx      # 取件页：密码解锁、全媒体预览、ZIP打包下载
│   │   │   ├── Drive.tsx      # 10GB 个人云盘工作台
│   │   │   └── admin/         # 后台管理系统页面集合
│   │   ├── components/
│   │   │   ├── Uploader/      # 分片上传引擎、拖拽浮层、并发队列管理
│   │   │   ├── Previewer/     # 视频/音频/图片/PDF 在线预览器
│   │   │   └── Layout/
│   │   └── lib/
│   │       ├── hash.ts        # Web Worker 文件哈希计算
│   │       ├── zip-stream.ts  # 浏览器端流式多文件打包
│   │       └── api.ts         # 类型安全的 API 客户端
│   ├── server/                # 后端边缘 API (Hono on Cloudflare Workers)
│   │   ├── index.ts           # Worker 入口（fetch + scheduled 定时任务）
│   │   ├── db/
│   │   │   └── schema.ts      # Drizzle D1 表结构定义
│   │   ├── routes/
│   │   │   ├── auth.ts        # 邮箱 OTP 登录与 JWT
│   │   │   ├── upload.ts      # 预签名直传 & 分片管理
│   │   │   ├── transfers.ts   # 快传创建、取件、转存
│   │   │   ├── drive.ts       # 10GB 云盘目录与配额管理
│   │   │   └── admin.ts       # 后台管理与风控接口
│   │   ├── services/
│   │   │   ├── r2-signer.ts   # 基于 aws4fetch 的 S3 预签名封装
│   │   │   └── cleanup.ts     # Cron 定时清理过期文件逻辑
│   │   └── middleware/
│   │       ├── auth.ts        # 鉴权与 Admin 校验中间件
│   │       └── rate-limit.ts  # KV 限流与 Turnstile 校验
│   └── shared/                # 前后端共享的 TypeScript 类型与校验 Schema (Zod)
│       └── types.ts
└── vite.config.ts             # 集成 @cloudflare/vite-plugin，前后端一键热更新
```

### 10.2 分阶段实施路线图（Roadmap）

- **Phase 1：MVP 核心快传跑通（第 1 周）**
  - 初始化 `Vite + React + Hono + Cloudflare Workers` 项目骨架，绑定本地/云端 D1、R2、KV。
  - 实现首页高颜值拖拽 UI + 小文件直传与大文件分片直传（含进度条与速度显示）。
  - 实现 6 位取件码生成、分享链接页、文件不限速下载。
  - 配置 R2 CORS 与 Lifecycle 自动清理僵尸分片。
- **Phase 2：全媒体预览 + 10GB 免费云盘（第 2 周）**
  - 接入邮箱验证码登录（Resend）+ JWT 会话。
  - 开发 10GB 云盘工作台（文件夹、容量条、回收站、一键转存快传、云盘文件一键分享）。
  - 上线视频 Range 播放器、音频播放器、图片画廊（含前端缩略图生成）、浏览器端多文件 ZIP 流式下载。
  - 增加 SHA-256 文件秒传去重逻辑与 Cron 定时过期清理。
- **Phase 3：后台管理与安全风控（第 3 周）**
  - 开发 Admin 后台（大盘统计、文件在线审查与一键下架、用户配额管理、全局参数配置）。
  - 接入 Cloudflare Turnstile 无感人机验证、IP 限流、高危文件防 XSS 策略与举报入口。
- **Phase 4：上线发布与极致打磨（第 4 周）**
  - 绑定正式自定义域名（主站域 + R2 下载域分离）、暗黑模式、移动端响应式适配、SEO 与分享卡片优化。

---

## 11. Cloudflare 部署配置避坑清单

在真正动手部署到 Cloudflare 前，请按以下清单准备好相关资源：

1. **开通 R2 并创建存储桶**（如 `frog-transfer-files`）：
   - 注：开通 R2 需要先在 Cloudflare 绑定一张信用卡或 PayPal（免费额度内扣费为 \$0）。
   - 在存储桶 **Settings -> Custom Domains** 绑定你自己的下载域名（不要长期依赖自带的 `r2.dev` 测试域，会有官方限速）。
   - 在 **Settings -> CORS Policy** 中配置允许主站域名的 `PUT`, `GET`, `HEAD` 请求，且 `ExposeHeaders` 务必包含 `["ETag"]`。
   - 在 **Settings -> Object lifecycle rules** 中添加规则：清理超过 1 天未完成的分片上传。
   - 在 **R2 -> Manage R2 API Tokens** 创建一个读写该桶的 S3 API Token（获取 `Access Key ID` 和 `Secret Access Key`，用于后端 `aws4fetch` 生成预签名直传链接）。
2. **创建 D1 数据库与 KV 命名空间**：
   - 使用 CLI 一键创建：
     ```bash
     npx wrangler d1 create frog-transfer-db
     npx wrangler kv namespace create FROG_KV
     ```
   - 将生成的 ID 填入 `wrangler.jsonc`。
3. **配置加密密钥（Secrets）**：
   - 使用 `npx wrangler secret put <KEY>` 安全注入：`JWT_SECRET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`TURNSTILE_SECRET_KEY`、`RESEND_API_KEY`。
