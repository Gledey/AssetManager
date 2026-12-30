# AssetManager

基于 Windows 原生文件树的轻量本地文件资产管理器，采用 **Tauri 2 (Rust) + React + TypeScript + TOML** 构建。

> **核心理念**：不使用专有数据库作为主存储，**文件系统即唯一真源（Filesystem as Single Source of Truth）**。即使完全不打开本软件，你的全部资源在 Windows 资源管理器中依然目录清晰、封面直观、文本可读、开箱即用。

---

## 下载 Windows x64 便携版

在 GitHub Releases 中按文件名末尾的版本标识选择一个 ZIP，解压到资源库之外的可写目录，运行 `AssetManager.exe`。

| 版本 | ZIP 文件名后缀 | 功能 |
| --- | --- | --- |
| 精简版 | `-lite-portable.zip` | 资源库管理、单件 BOOTH 导入与同步、版本识别、文件夹封面、右键导出 ZIP 压缩包、内置思源黑体全局字体、卡片标题净化、自动分类识别、手填链接与 TOML 映射表批量导入、库内文件与文件夹批量移动纳管 |
| 独立版 | `-standalone-portable.zip` | 在精简版基础上增加本机识别、压缩包线索、目录拆分与批量匹配、纳管识别和历史任务中心，不含远程商品数据库与联网名称补查 |
| 全量版 | `-full-portable.zip` | 在独立版基础上增加远程商品数据库与联网名称补查 |

三个版本获取或同步 BOOTH 商品详情时都需要联网。切换版本前请退出程序，保留原有的 `data/` 目录。

### BOOTH 已购（测试功能）

1. 打开资源库，点击工具栏「已购 → 登录 BOOTH 并读取」，在独立的官方窗口登录并进入下载商品库。只对照可下载商品，不覆盖全部实物订单，也不下载或导入素材。
2. 首屏先显示，后续每隔至少 2.5 秒读取下一页。关闭列表仍会继续，可在本次运行中暂停和继续。退出应用后保留上次完成的缓存。页面限制访问或无法识别时停止。
3. 下次打开列表直接使用本机缓存。点击「增量同步」从最新页开始，连续两页和上次顺序、编号、标题、店铺一致，且前面的旧记录都已找到时，复用后续记录。老商品的修改或下架可能被跳过，请定期「全量复查」。发现原有记录缺失会要求确认。
4. 列表按商品编号去重，对照当前资源库的 BOOTH 链接。「未匹配到本地」只表示未找到对应的已纳管链接。请使用同一账号，换账号前先「清除缓存」。

结束会话会关闭临时窗口。缓存包含商品编号、标题、店铺和同步统计，以明文保存在数据目录的 `booth-library/purchases.json`，请勿分享。默认 MCP 无权读取。页面布局变化、验证方式或空库可能导致读取失败。

三个便携版都包含 `assetctl.exe`。在「设置 → 常规与资源库 → 命令行与 AI」中复制当前库的 PowerShell 命令或只读 MCP 配置。支持命令行和本地 MCP 查询、自动分类、标签追加、BOOTH 识别及批量原地纳管。默认只读，变更需预览和确认，支持按批次撤销。见[CLI 与 AI 调用指南](docs/CLI.md)。

## 核心特性

### 1. 纯文件系统架构与绿色便携
- **一资源一文件夹，不受资源类型约束**：每个资源目录内最多仅平铺 2 个管理文件——描述文件 `_meta.toml` 与封面缩略图 `_cover.<ext>`，其余任意文件、多文件或任意层级子文件夹一律视为资源本体。
- **分类即存储路径**：左侧多级树状目录直接映射磁盘文件夹层级，采用「遇 `_meta.toml` 即停」规则，资源内部子文件夹绝不会被误判为子分类。移动分类 = 真实移动物理目录，且绝不改写 `_meta.toml`。
- **极简树骨架索引（零内容缓存）**：仅保存目录树骨架与忽略列表用于结构差异比对，启动时由 Rust 并发实读最新 `_meta.toml`，彻底杜绝缓存与文件不同步的脏数据问题。
- **绿色便携（Portable）**：发布版默认在可执行文件同级 `data/` 目录保存 `config.toml` 与 `tree_index.json`（不污染资源库目录；若程序目录只读则自动回退至 `%LOCALAPPDATA%\AssetManager\`；WebView2 运行缓存保留在系统盘默认位置）。
- **Windows 原生文件夹封面**：有封面时自动维护带相对路径 `Logo=.\_cover.<ext>` 的隐藏系统文件 `desktop.ini`，让 Windows 资源管理器大图标直接显示纯净封面，跨分类移动或拷贝硬盘均持续生效。

### 2. Booth 商品一键导入与同步
- **BOOTH 版本检查**在工具栏按商品编号合并已纳管记录，比较本地登记、文件名和公开日志。支持单件检查、全库检查和按版本忽略提醒。自动检查默认关闭，不下载或替换素材。见[版本检查说明](docs/DEVELOPMENT.md#booth-版本检查)。
- **新发现批量纳管**支持文件与文件夹混选、手填或导入 TOML。按原分类和商品编号合组，优先使用推荐分类。确认后会移动原件，单个文件夹按商品名改名，多项移入共用资源目录，已有同商品时合并。新操作不写入历史任务中心，不能用任务撤销。见[移动与冲突规则](docs/BOOTH_BATCH.md#资源库内已有下载目录)。
- **外部文件夹导入**时，每件商品只有一个来源文件夹就直接导入其内容。多个来源保留各自的文件和文件夹。直属 `_meta.toml` 中的 BOOTH 链接优先用于预览。新建时保留原备注、入库时间、简介和附加链接，并用 BOOTH 最新信息与首图更新商品。合并时保留目标资料和封面，跳过任一子项就保留整个来源文件夹。
- **批量导入**支持拖入多个文件或文件夹，逐项填写 BOOTH 链接，或[导出空白 TOML 映射表再导入](docs/BOOTH_BATCH.md#临时-toml-映射表)。同商品按编号合组，确认后保留全部来源。独立版和全量版还支持自动拆分目录与识别候选。
- **数据库识别**支持在「设置 → BOOTH 商品数据库」同步[兼容索引](docs/BOOTH_INDEX.md)。高置信匹配自动预览，其他候选可手选。保留手填链接、本地录入和[文件夹批量导入](docs/BOOTH_BATCH.md)。
- **失焦预拉取与一键入库**：粘贴 Booth 商品链接（支持 `https://booth.pm/<zh-cn|ja|en>/items/<id>` 与 `https://<shop>.booth.pm/items/<id>`）后自动拉取商品 JSON（走 Windows 系统代理），自动填入名称、规范链接、作者、发布时间、R-18 标记、标签，并在提交时下载首张原图作为封面。
- **同商品合并导入**时，新文件直接加入同分类已有 BOOTH 商品的资源目录，共用原有描述和封面。重名可逐项或全部选择保留两者、跳过或覆盖。覆盖会先将旧文件或整个旧文件夹移入系统回收站。[查看合并规则](docs/BOOTH_BATCH.md#同商品合并与同名文件)
- **自动分类识别**可根据 BOOTH 原始分类、商品名、作者、标签、网址或成人分级推荐多级分类，支持中/日/英自适应词边界关键词列表与否定运算，内置「默认脚本」与「VRChat 细分分类」两份预设。手选分类始终优先，关闭推荐后沿用当前分类。新分类在提交时才创建。[查看脚本编写指南](docs/SCRIPTS.md)
- **本地文件名正则提版本**：自动屏蔽 Unity / SDK / 日期 / 分辨率干扰，从导入的本体文件名提取版本号；支持多文件点选切换版本源，详情编辑态也可点击任意本体文件重新识别版本。
- **单条重同步与所见即所得批量同步**：详情编辑态支持重新拉取 Booth 最新信息与封面（所有变更项实时高亮，点击保存才落盘）；卡片视图支持对当前可见 Booth 资源一键批量同步（弹窗二次确认，内容与封面字节无变化自动跳过写盘）。

### 3. 高效浏览、拖放与日常整理
- **双通道 Drag & Drop**：
  - 支持从 Windows 资源管理器直接混拖单个或多个文件/文件夹至新建弹窗或主窗口入库（可选「导入后删除源资源（移入回收站）」，默认值可在设置中配置）；
  - 支持将资源卡片直接拖曳到左侧分类树更改分类（悬停折叠分类自动展开，松手二次确认）。
- **未注册项发现与一键纳管**：自动发现外部拖入分类目录的未注册文件夹与散文件；纳管界面与导入统一，文件夹按名称原地重命名、散文件自动新建资源目录移入，同时支持「忽略全部」与在设置中「清除忽略列表」。
- **检索、筛选与卡片标题优化**：
  - 全局搜索覆盖名称、目录名、作者、版本、标签、备注名（`alias`）、简介与链接；支持按入库时间 / 发布时间 / 名称排序及 R-18 三态筛选；
  - 开启「卡片标题净化」后，自动将花体/全角英数转为标准 ASCII、保留英文间加号（如 `Face+Body+Eye`），过滤促销词、装饰符和中日韩文字。缺少可用的拉丁词时保留原标题。优先显示的备注、详情和磁盘文件不受影响。
  - 在「设置」中可分别开关标题净化和自动分类，支持下拉切换预设、命名并保存多份自定义脚本、二次确认删除及直接拖入 UTF-8 文本文件（≤ 256 KB）载入草稿并试运行。完整语法见[规则脚本编写指南](docs/SCRIPTS.md)。
- **右键导出压缩包**：资源卡片右键支持「导出压缩包」，弹出系统另存为对话框，将资源目录内本体文件、封面与 `_meta.toml` 平铺打包为 ZIP（自动抹去 `_meta.toml` 入库时间并过滤 `desktop.ini` 等系统垃圾，不修改原文件）；后台非阻塞导出，完成后提示 5 秒并可一键打开导出目录并高亮选中文件。
- **轻量桌面细节**：卡片悬停左上/右上分置打开资源管理器与打开主链接按钮；卡片与侧栏均支持右键菜单与剪贴板复制；侧栏支持分类搜索、隐藏空分类与长按名称原地重命名；详情只读态默认清爽浏览，本体列表按文件类型展示专属图标（`.unitypackage`、图片、压缩包、文档、文件夹），双击以系统默认程序打开。
- **外观与字体**：支持 **跟随系统 / 浅色 / 暗色** 三态主题、**5 套双模式配色**（森绿 / 青蓝绿 / 静蓝 / 暮紫 / 暖琥珀）、树状横竖指示线与卡片标签开关；内置开源可变字体思源黑体 SC（`bundled-font` 模块，SIL OFL-1.1，见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)），统一中/日/英混排观感。

---

## 目录与元数据规范

### 典型资源库目录树

```text
MyLibrary/
├── Characters/                        # 分类目录（普通文件夹，无多余文件）
│   └── ExampleAvatar/                 # 资源目录（含 _meta.toml 即停止分类递归）
│       ├── _cover.jpg                 # 封面缩略图（兼容 png / webp / jpg）
│       ├── _meta.toml                 # 资源元数据（UTF-8，手写注释回写保留）
│       ├── Avatar_v1.02.unitypackage  # 资源本体文件
│       └── Textures/                  # 资源本体子文件夹（随资源整体移动）
└── Clothing/
    └── CyberJacket/
        ├── _cover.png
        ├── _meta.toml
        └── CyberJacket_v1.1.zip
```

### `_meta.toml` 示例（严格 12 键顺序）

写入采用 Rust `toml_edit` 定点无损回写，保留用户手写的 `# 注释` 与末尾可选 `[[extra_urls]]`：

```toml
name = "Example 3D Model"
url = "https://example.booth.pm/items/123456"
author = "Example Studio"
published_at = "2026-01-15T12:00:00.000+09:00"
version = "1.02"
cover = "_cover.jpg"
is_adult = false
created_at = "2026-02-01T20:30:00.000+08:00"
tags = ["3DModel", "VRChat"]
alias = "示例素体"
description = """
多行简介，脱离软件用记事本直接打开同样清晰易读。
"""
schema_version = 1
```

> 所有字段均对人工手写宽容缺省；删除资源默认移入 Windows 回收站，删除分类仅允许删除空分类。

---

## 技术栈

- **桌面容器与后端**：[Tauri 2](https://v2.tauri.app/) (Rust) — `toml_edit`、`reqwest`、`rayon`、`regex`、`trash`、`open`、`chrono`
- **前端**：React 19 + TypeScript + Vite 7 + Tailwind CSS v4 + Lucide Icons

---

## 开发与绿色打包（Windows 11）

### 环境要求
- Windows 10 / 11（自带或已安装 WebView2 Runtime）
- 推荐 Node.js 24 LTS 与 `pnpm`，测试使用 Node 原生 TypeScript 支持
- Rust 工具链（`rustc` / `cargo`）与 Visual Studio C++ 生成工具

### 安装依赖与启动开发模式

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev
```

*(开发模式下便携数据写入项目目录 `.dev-data/`，已被 `.gitignore` 忽略。)*

### 模块化构建

`pnpm tauri dev` 和 `pnpm tauri build` 默认启用全部扩展。Core 保留资源库管理、分类树、单件 BOOTH 预览/导入/同步、版本识别和文件夹封面。卡片标题净化、自动分类识别、本机识别、压缩包线索、手动批量导入、批量自动匹配、库内批量移动纳管、商品目录与联网名称补查均作为独立扩展模块在编译期按需选配。

```powershell
pnpm build:modules core                       # 仅构建核心前端
pnpm desktop:dev 'booth-picker,booth-batch'  # 启动带本机识别和批量导入的桌面版
pnpm desktop:build lite                      # 精简版，核心加两项前端规则扩展、手动批量导入和移动纳管
pnpm desktop:build standalone                # 独立版
pnpm desktop:build full                      # 全量版，等价于 extensions
```

桌面脚本会补齐依赖并同步前后端开关。每次构建会覆盖同一输出位置。推送 `v*` 标签时，Release 工作流会依次测试、构建、审计并发布这三个便携包。详见[模块化架构标准与扩展开发规范](docs/MODULARIZATION.md)与[按模块构建](docs/DEVELOPMENT.md#按模块构建)。

### 类型检查与测试

```powershell
# 前端检查与构建
pnpm exec tsc --noEmit
node --test tests/*.test.mjs
pnpm build
node scripts/audit-modules.mjs --web

# Rust 编译检查与磁盘单元测试
Push-Location src-tauri
try {
    cargo check --locked
    cargo check --no-default-features --locked
    cargo test --locked
    cargo test --no-default-features --locked
} finally {
    Pop-Location
}
```

### 构建绿色便携发布版

```powershell
pnpm tauri build
```

配置已关闭安装包生成，构建产物为单文件可执行程序：

```text
src-tauri\target\release\asset-manager.exe
```

将 `asset-manager.exe` 复制到任意独立可写目录（请勿直接放入资源库内部）双击即可运行；迁移时将 `asset-manager.exe` 与其同级自动生成的 `data\` 目录一并复制即可。

---

## 模块化架构与扩展开发

本项目采用 **Core 核心层 + 编译期可插拔扩展层（Extensions）** 的模块化架构：

- **编译期按需裁剪**：前后端通过单源清单同步特性开关（内置 `lite` 精简版、`standalone` 独立版、`full` 全量版三种发行预设，也支持自定义模块组合），未启用的扩展在构建产物中零代码、样式、Worker 与后端命令残留。
- **文件标准由 Core 唯一维护**：磁盘目录结构（「一资源一目录一 `_meta.toml`」严格所见即所得）、`_meta.toml` 无损写回与索引读写均统一收口在 Core，扩展模块不得绕过 Core 自行修改文件标准，确保不同版本构建共用同一份 `data/` 数据目录无损切换。
- **统一扩展协议与 UI 规范**：前端通过 `CoreHost` 与 `defineExtension` 声明式注册导入方式、右键菜单、顶栏、设置页、详情与拖放分流等扩展槽，共享 `src/ui/` 视觉原语与零空槽自愈布局；Rust 后端通过 `host.rs` CoreHost、可组合 `ScanPolicy` 与安全隔离数据目录接入扩展。

如需了解完整架构红线、槽位速查表与新增扩展模块 Checklist，请参阅：
- [规则脚本编写指南（docs/SCRIPTS.md）](docs/SCRIPTS.md)
- [模块化架构标准与扩展开发规范（docs/MODULARIZATION.md）](docs/MODULARIZATION.md)
- [开发与架构说明（docs/DEVELOPMENT.md）](docs/DEVELOPMENT.md)
- [第三方开源许可证（THIRD_PARTY_LICENSES.md）](THIRD_PARTY_LICENSES.md)
