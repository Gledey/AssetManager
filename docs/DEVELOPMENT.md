# AssetManager 架构与开发维护指南
本文以包含 `package.json` 和 `src-tauri/` 的目录为仓库根目录。所有源码路径相对此目录，命令默认从仓库根目录的 PowerShell 执行。示例使用虚构资产，尖括号中的占位符需要替换，程序不会自动展开它们。

## 阅读路线
- 初次接手，先读[运行模型](#运行模型)、[文件地图](#文件地图)和[磁盘契约](#磁盘契约)。
- 开发新功能或扩展模块，先读[模块化架构标准与扩展开发规范](MODULARIZATION.md)与[扩展模块开发指南](#扩展模块开发指南)，再按[模块组合](#按模块构建)验证。
- 排查资源缺失，读[扫描和发现](#扫描和发现)与[文件系统提交](#文件系统提交)。
- 修改字段，交叉核对[接口数据](#接口数据)、[命令清单](#命令清单)与[编辑和同步](#编辑和同步)。
- 修改导入，重点读[商品预览状态机](#商品预览状态机)和[三种创建方式](#三种创建方式)。
- 排查 Windows 行为，读[桌面边界](#桌面边界)和[排障索引](#排障索引)。
- 准备发布，读[开发与发布](#开发与发布)。

## 运行模型
AssetManager 是面向 Windows 11 的本地文件资产管理器。React 在 WebView2 中维护视图和草稿，Rust 负责磁盘、网络与系统调用。分类就是目录层级。一个带 `_meta.toml` 的目录代表一项资源。
资源键是相对库根的路径，移动或重命名会改变键。没有持久 UUID。任何本体格式均可存放。扫描遇到资源标记就停止向下递归。元数据和本体以磁盘为准，索引只保存目录骨架和忽略决定。应用启动及刷新时重新扫描，没有后台文件监听或元数据数据库。

```text
React 视图 → 核心或扩展的 api.ts → Tauri invoke → main.rs
                                         ├─ Mutex<Store> → Library → 目录和索引
                                         ├─ Pending → Booth JSON 和临时图片
                                         └─ AppHandle → 封面文件访问授权
扫描结果 → App → 分类树、过滤网格 → 单项详情 → 编辑草稿
```
### 状态所有权
| 状态 | 所有者 | 有效期 |
| --- | --- | --- |
| 资源数据 | 资源目录 | 随物理文件移动 |
| 当前库和骨架 | `Store` 数据目录 | 跨启动，单库 |
| 商品缓存 | Rust `Pending` | 当前进程，按商品 ID |
| 视图、弹窗、已选详情 | `App` | 当前窗口 |
| 分类候选路径、版本源、编辑覆盖值 | 对应 React 组件 | 当前操作 |
| 界面及回收偏好 | WebView `localStorage` | 当前 WebView 存储环境 |

`host.rs::run_store` 持有 `Mutex<Store>`，将内部错误链格式化为字符串。多数命令通过 `Store::library` 重新读取根路径和索引。同一进程内通过该锁串行执行库操作，外部文件管理器不受此锁约束。
商品请求及涉及下载的写入使用 `spawn_blocking`，避免直接阻塞界面线程。预览先请求商品再访问库。单项同步会在持有库锁期间联网。排查命令排队时同时查看网络延迟、磁盘复制和锁作用域。

## 文件地图
### 前端
下表默认位于 `src/core/`。`main.tsx`、`styles.css` 和 `virtual-modules.d.ts` 位于 `src/`，入口 HTML 位于仓库根目录。

| 文件 | 职责与主要协作者 |
| --- | --- |
| `main.tsx` | 创建 React 根，加载样式并渲染 App |
| `App.tsx` | 启动读取、切库、扫描、筛选状态、主题、弹窗、移动确认及错误反馈 |
| `api.ts` | TypeScript 数据契约、命令封装、文件对话框、路径拆分与分类扁平化 |
| `shared.tsx` | 封面、共享字段及标签解析 |
| `itemId.ts` | 单件 BOOTH 链接解析，供核心与识别功能复用 |
| `host.ts` | `CoreHost` 只读状态、核心操作、文件选择及 React 上下文 |
| `extension.ts` | `defineExtension`、各槽位类型及排序、过滤、分组、拖放分流的纯函数 |
| `registry.ts` | 核心唯一的 `virtual:modules` 入口，聚合启用的扩展，选择展示策略并渲染组件 |
| `src/ui/` | 通用对话框、上下文菜单、剪贴板、分段选择、开关、折叠卡片、进度与状态 |
| `src/extensions/<id>/` | 每个扩展的静态入口、专属 IPC 和功能组件，模块清单见下方构建说明 |
| `SidebarTree.tsx` | 子树计数、隐藏空分类、独立搜索、折叠、行内改名及拖动目标 |
| `CategoryTreePicker.tsx` | 从真实路径和虚路径生成可搜索树，管理浮层和原分类标识 |
| `AssetGrid.tsx` | 计算可见集合、排序、标题选择、卡片快捷操作、右键菜单与同步入口 |
| `AssetDetail.tsx` | 只读与编辑切换、本体图标、版本重识别、差异补丁、封面及删除确认 |
| `CreateAssetModal.tsx` | 通用导入外壳，组合导入方式、增强组件、来源区、版本源、分类和提交反馈 |
| `importMethods.tsx` | 「手填链接」「本地录入」的标准声明、BOOTH 共用提交及冲突复核 |
| `UntrackedDrawer.tsx` | 区分缺标记目录、待定目录与散文件，分派纳管、确认和忽略 |
| `BoothSyncModal.tsx` | 固定同步范围、确认、串行进度、错误汇总及完成后刷新 |
| `useBoothPreview.ts` | 失焦请求、Promise 复用与过期结果隔离 |
| `useFileDrop.ts` | WebView 外部拖放订阅、接收目标判断、路径合并及解绑 |
| `useCardDrag.ts` | 指针捕获、阈值、命中检测、幽灵标签及取消清理 |
| `src/extensions/title-cleaner/` | 卡片标题分词、过滤脚本与原名回退 |
| `src/extensions/auto-category/` | BOOTH 分类推荐脚本、路径清洗与已有分类匹配 |
| `styles.css` | Tailwind 入口、主题变量、层级、拖放反馈、变更高亮和响应式布局 |

### Rust
下表文件均在 `src-tauri/src/`。

| 文件 | 职责与主要协作者 |
| --- | --- |
| `main.rs` | 构建 Tauri、挂载 dialog、按特性注册命令、管理共享状态与文件授权 |
| `host.rs` | Rust CoreHost 统一入口。`run_store`、`with_store` 和 `with_library` 管理库锁、切库校验与错误转换，详见[后端扩展规范](MODULARIZATION.md#7-rust-后端扩展规范src-taurisrc) |
| `extensions/` | `mod.rs` 按特性加载扩展，通过 `configure` 注册状态，通过 `scan_policy` 组合扫描策略。`scan.rs` 注入商品扫描策略，`commands.rs` 协调纳管与任务，其他模块负责线索、拆分、目录服务及任务持久化 |
| `index_store.rs` | `Store::library_for` 校验当前库，`extension_data_dir` 和 `scoped_data_dir` 隔离数据目录，管理配置、Tree/Index、原子写入与路径校验 |
| `scanner.rs` | 组合 `ScanPolicy`、遍历分类、与旧骨架比较、并行读取资源、回写新骨架 |
| `library.rs` | 分类与资源 CRUD、打开本体。`check_adoptable_dir` 校验目录，`adopt_dir_in_place` 和 `unadopt_dir_in_place` 负责原地纳管、撤销和回滚 |
| `metadata.rs` | 字段模型、TOML 解析和排序、有效封面、本体清单及更新 |
| `folder_cover.rs` | Windows 专用文件属性、INI、Shell 通知与回滚快照 |
| `merge.rs` | 外部来源快照与回收、同名预检、暂存、合并落位与版本更新 |
| `booth.rs` | HTTP、商品缓存、原始分类、首图验证、导入、同步及来源回收 |
| `version.rs` | 版本候选生成、噪声屏蔽、前缀与末尾规则 |
| `tests.rs` | 仅测试构建引入，使用临时目录、商品样例和可替换的图片加载函数 |

### 工程配置
- `index.html` 在 React 挂载前解析主题和配色，避免首次绘制闪烁。
- `package.json` 提供 `dev`、`build`、`tauri` 和[按模块构建](#按模块构建)的三个入口。
- `scripts/modules.mjs` 计算模块依赖、前端入口与样式来源。`scripts/build-modules.mjs` 调用 Vite 或 Tauri，`scripts/audit-modules.mjs` 检查构建产物。
- `pnpm-lock.yaml` 锁定前端依赖，`pnpm-workspace.yaml` 声明构建脚本许可。
- `tsconfig.json` 启用严格类型检查，覆盖前端源码与 Vite 配置。
- `vite.config.ts` 加载 React 和 Tailwind，生成 `virtual:modules`、动态样式来源和 `dist/modules.txt`。开发服务使用固定端口，忽略 Rust 和开发数据目录。
- `src-tauri/Cargo.toml` 和 `Cargo.lock` 定义并锁定桌面程序依赖。
- `src-tauri/build.rs` 校验名称补查依赖，嵌入前端前比对模块清单与 Cargo 特性，再调用 `tauri_build::build()`。
- `src-tauri/tauri.conf.json` 定义窗口、前端构建、拖放、CSP 和打包策略。
- `src-tauri/capabilities/default.json` 规定主窗口可用权限。
- `src-tauri/icons/icon.ico` 是 Windows 程序图标，需随源码保留。

## 磁盘契约
### 目录示例
```text
<LIBRARY_ROOT>/
├─ Clothing/
│  ├─ Jackets/
│  │  └─ Raincoat/
│  │     ├─ _meta.toml
│  │     ├─ _cover.png
│  │     ├─ desktop.ini
│  │     ├─ Raincoat_v1.02.zip
│  │     └─ Textures/
│  └─ Common/
│     └─ _meta.toml
├─ Loose.zip
└─ Inbox/
```
`Clothing/Jackets` 是分类，`Clothing/Jackets/Raincoat` 是资源键。`Textures` 是资源本体。即使内部还有标记文件，也不会成为分类或独立资源。同一层可以混放子分类、资源和未注册条目。
根目录的相对路径为 `""`。IPC 中的库内路径统一以 `/` 分段。

### 资源描述文件
`_meta.toml` 是唯一扫描标记。下面同时展示 12 个标准键和可选附加链接。

```toml
# 可保留手写备注
name = "Raincoat"
url = "https://example.com/catalog/raincoat"
author = "Example Studio"
published_at = "2025-04-10T09:30:00+09:00"
version = "1.02"
cover = "_cover.png"
is_adult = false
created_at = "2025-05-01T14:20:00.000+08:00"
tags = ["Clothing", "Rain"]
alias = "雨衣"
description = """
包含服装与贴图。
使用说明见附加链接。
"""
schema_version = 1

[[extra_urls]]
label = "说明文档"
url = "https://example.com/docs/raincoat"
```
标准键顺序由 `metadata.rs::FIELD_ORDER` 决定。表内序号也是写回顺序。

| 序号 | 键 | 类型 | 缺省与写入规则 |
| ---: | --- | --- | --- |
| 1 | `name` | string | 缺失或空白回退目录名，显式提交名称不能为空 |
| 2 | `url` | string | 默认空，仅有非空主链接时展示链接操作 |
| 3 | `author` | string | 默认空，Booth 取店铺名 |
| 4 | `published_at` | string | 默认空，保存带时区的 ISO 8601 文本 |
| 5 | `version` | string | 默认空，保留前导零、点号和字母后缀 |
| 6 | `cover` | string | 仅顶层文件名，缺键与空字符串含义不同 |
| 7 | `is_adult` | bool | 默认 false |
| 8 | `created_at` | string | 创建时写本地 RFC 3339 毫秒时间，缺省回退目录创建时间 |
| 9 | `tags` | string[] | 默认空数组，数组顺序参与比较 |
| 10 | `alias` | string | 单值备注名，默认空，允许用户手写 |
| 11 | `description` | string | 默认空，Booth 导入留空 |
| 12 | `schema_version` | integer | 新建写 1，详情读取缺省为 1 |

时间字段应保留引号。原生 TOML 日期类型不走字符串读取分支。读文件允许 UTF-8 BOM，解析错误会带文件路径返回。手写文件可以缺键，编辑不会无条件补齐所有旧键。写回时使用 `toml_edit::DocumentMut`，替换值继承原有装饰信息。
已知字段按规范重排，未知字段保留。不要依赖旧键的绝对行号。`aliases` 与 `updated_at` 属于可能存在的旧字段，应用不主动生成或刷新。`[[extra_urls]]` 由详情读取，当前表单不提供编辑入口。不要通过重新序列化前端对象覆盖整份文件，否则会丢失未知内容。
更新名称只改显示元数据。已有资源的目录名不会随编辑名称自动改变。移动分类不写任何分类字段，也不改动描述文件的字节和修改时间。

### 封面和本体
1. `cover = ""` 明确禁止自动探测。
2. 非空配置指向有效顶层图片时直接使用。
3. 缺键或指定图片不可用时，先找 `_cover.*`，再找 `cover.*`。
4. 每组按 `jpg、png、webp、jpeg、gif、bmp` 顺序探测。
5. 找不到图片时前端显示占位图。新建无图一般省略 `cover`。

本体计数只看直接子项，排除标记、当前有效封面与系统杂项。自定义封面解除引用后可能重新成为普通本体文件。本体列表按目录优先、名称升序排列，双击交由系统默认程序打开。

### 配置与骨架
`config.toml` 只记录当前库。占位符表示实际选择后保存的规范化路径。

```toml
library_root = "<LIBRARY_ROOT>"
```
`tree_index.json` 示例与上面的目录示例对应，假设已忽略 Inbox。

```json
{
  "schema_version": 1,
  "library_root": "<LIBRARY_ROOT>",
  "tree": {
    "categories": {
      "Clothing": {
        "categories": {
          "Jackets": { "assets": ["Raincoat"] }
        },
        "assets": ["Common"]
      }
    }
  },
  "ignored": ["Inbox"]
}
```
- `categories` 是分类名到下一层 Tree 的映射，`assets` 只存当前层资源目录名。
- 两者为空时允许省略，空分类可表示为 `{}`。
- 用户创建或确认的分类带 `explicit: true`，旧索引缺省为 false。Core 读写时保留该标记，启用 `booth-adopt` 后重新识别也会保留明确指定的分类。
- `ignored` 存放库内相对路径，文件和目录均可加入，缺省为空。
- Rust 使用 `BTreeMap` 和 `BTreeSet` 保持可预测的排序与去重。
- 索引不包含描述内容、封面字节、资源版本或绝对本体路径。
- 配置与索引根路径字符串相同时才复用骨架，当前索引版本为 1。
- 索引损坏会停止覆盖并报错。先备份，再决定是否重新初始化。
- 切库后的首次成功扫描会覆盖单份索引。切回原库不保证找回旧忽略决定。

同一库切换编译组合时沿用原数据目录。`booth-adopt` 把任务写入与索引同级的 `tasks/<库路径摘要>/`。Core 扫描不会清理任务。切换组合也不需要清空 WebView 的 IndexedDB 商品目录或 localStorage 本机反馈。迁移库路径会改变任务查找位置。

### 界面偏好
`localStorage` 值都是字符串。布尔偏好由组件显式转换。

| 键 | 默认 | 生效位置 |
| --- | --- | --- |
| `theme` | `system` | 跟随系统，或固定 `light` / `dark`，无效值按系统处理 |
| `palette` | `forest` | 森绿、青蓝绿、静蓝、暮紫、暖琥珀 |
| `treeLines` | `true` | 侧栏和选择器共同的层级线开关 |
| `hideEmpty` | `false` | 仅隐藏侧栏中整棵子树无资源的分类 |
| `preferAlias` | `true` | 卡片优先显示非空备注名 |
| `cleanTitle` | `true` | 以原名显示卡片时启用净化 |
| `autoCategoryEnabled` | `true` | 单件和批量 BOOTH 导入时推荐分类 |
| `titleCleanerScript`、`autoCategoryScript` | 内置脚本 | 仅保存通过校验的自定义规则 |
| `deleteSourceDefault` | `false` | 每次外部创建表单的回收复选框初值 |

配色枚举依次为 `forest`、`teal`、`ocean`、`iris`、`amber`。新增配色需同时更新首屏白名单、App 选项和 CSS 的浅暗变量。`system` 监听 `prefers-color-scheme: dark`，切换固定模式时移除监听。
搜索、排序、折叠集合、弹窗与当前详情属于内存状态。

## 接口数据
`src/core/api.ts` 是前端入口。下列类型描述传输结构，`?` 表示可省略。返回的 Rust `Option::None` 通常为 JSON null。相对路径、时间和计数以磁盘读取结果为准。

```ts
type Fields = {
  name: string, author: string, version: string, published_at: string
  is_adult: boolean, tags: string[], url: string, alias: string, description: string
}
type Asset = Fields & {
  rel_path: string, created_at: string, cover_path: string | null, item_count: number
}
type Entry = { name: string, rel_path: string, is_dir: boolean }
type Detail = Asset & {
  items: Entry[], schema_version: number, cover: string | null
  extra_urls: { label: string, url: string }[]
}
type Tree = { explicit?: boolean, categories?: Record<string, Tree>, assets?: string[] }
type Discovery = { rel_path: string, is_dir: boolean, has_direct_files: boolean, folder_id: string | null }
type Scan = {
  library_root: string, tree: Tree, assets: Asset[], untracked_dirs: Discovery[]
  missing_toml_dirs: string[], ignored_count: number
}
type Patch = Partial<Fields> & { cover_path?: string, clear_cover?: boolean }
type Origin = {
  sources: string[], existing_rel_path?: string, existing_is_dir?: boolean, delete_sources?: boolean
}
type Create = Fields & Origin & {
  category_rel_path: string, booth_item_id?: string, cover_path?: string
}
type Import = Origin & { item_id: string, category: string, version_source?: string }
type CreateResult = { rel_path: string, source_delete_failures: string[] }
type BoothPreview = Pick<Fields, "name" | "url" | "author" | "published_at" | "is_adult" | "tags"> & {
  item_id: string, booth_category: string, has_cover: boolean
}
```
Rust 的 `AssetDetail.asset` 使用 Serde 展平，前端直接访问 `detail.name`。上面的 Detail 包含后端完整返回值，前端接口只声明目前实际使用的子集。`cover` 是配置值，`cover_path` 是解析后的本机文件路径，两者可能不同。
`untracked_dirs` 沿用历史名称，判断文件类型必须读取 `is_dir`。创建字段展平到 `input`。编辑时省略键表示保持原值，空字符串、空数组和 false 都可表达显式修改。
`sources` 存外部本体路径，`existing_rel_path` 存库内待纳管路径，两种来源互斥。`booth_item_id` 指向缓存商品，客户端不能直接指定用于下载的图片 URL。`CreateResult.rel_path` 是最终路径，不能拿原始商品名自行拼接。

## 命令清单
`main.rs` 的 `generate_handler!` 注册 **26 个核心命令 + 按特性启用的 14 个扩展命令**，全量共 40 条。下表列出核心命令，扩展清单详见下方[按模块构建](#按模块构建)。参数列采用前端 `invoke` 外层键名。对象内部保留 Rust 的 snake_case。`AppHandle` 和 `State` 由 Tauri 注入，前端不传。
表中为 Promise 成功值，`void` 表示无业务返回。失败通常拒绝为字符串。

| 命令 | 参数 | 成功值 | 职责 |
| --- | --- | --- | --- |
| `get_library_root` | 无 | string 或 null | 读取当前库配置 |
| `set_library_root` | path | void | 校验并保存库路径，前端另行扫描 |
| `scan_library` | regroup? | Scan | 实读元数据，保存骨架并授权封面。只有 `booth-adopt` 处理重新归组请求 |
| `get_asset_detail` | relPath | Detail | 读取单项与本体清单，授权实际封面 |
| `confirm_as_category` | relPath | void | 将待定目录或缺标记目录确认为分类 |
| `get_unregistered_items` | relPath | Entry[] | 返回待纳管目录的顶层版本候选 |
| `ignore_dirs` | relPaths | void | 校验全组后一次保存忽略集合，单项也传数组 |
| `clear_ignored` | 无 | void | 清空当前索引忽略集合 |
| `create_category` | parentRelPath, name | string | 创建分类并返回实际路径 |
| `rename_category` | relPath, newName | string | 改目录名、子树键和忽略前缀 |
| `delete_category` | relPath | void | 仅删除物理空目录 |
| `read_meta_info` | paths | (ImportedMeta 或 null)[] | 逐项读取外部文件夹的直属描述，保留输入顺序 |
| `detect_version` | sources, existing? | string | 识别本地版本，无结果为空字符串 |
| `fetch_booth_preview` | url, fresh? | BoothPreview | 拉取或复用商品，返回原始分类 |
| `adopt_booth_group` | root, itemId, relPaths, categoryRelPath, versionSource? | Asset | 将一组库内来源移入商品目录，单文件夹直接改名 |
| `check_merge_conflicts` | assetRelPath, sources, root, itemId, inLibrary? | MergeConflict[] 或 { conflicts, source_stamps } | 外部返回冲突数组，库内另返回来源快照 |
| `merge_into_asset` | request: MergeRequest | MergeResult | 复核冲突决议，暂存、合并、更新非空版本并按需回收来源 |
| `import_booth` | request: Import | CreateResult | 使用缓存商品和版本源完成导入或纳管 |
| `create_asset` | input: Create | CreateResult | 手动创建或纳管，可引用 Booth 首图 |
| `update_asset` | relPath, patch, boothItemId? | void | 应用差异字段和封面，保持位置 |
| `sync_booth_asset` | relPath | updated 或 unchanged | 联网同步单项并按差异提交 |
| `move_asset` | relPath, targetCategoryRelPath | string | 物理移动并返回新路径 |
| `delete_asset` | relPath | void | 将整个资源目录移至回收站 |
| `open_in_explorer` | relPath | void | 通过系统打开已校验目录 |
| `open_path` | relPath | void | 打开顶层本体文件或目录 |
| `open_url` | url | void | 仅接受带主机的 HTTP 或 HTTPS 链接 |

```ts
await invoke("ignore_dirs", { relPaths: ["Inbox", "Loose.zip"] })
await invoke("update_asset", {
  relPath: "Clothing/Jackets/Raincoat",
  patch: { alias: "短款雨衣", tags: ["Rain", "Jacket"] }
})
```
新增命令时同步检查注册、参数命名、返回序列化、前端封装和错误展示。系统文件选择由 dialog 插件承担，不计入上述应用命令。

## 扫描和发现
以下为 Core 的扫描规则。`Library::scan_with` 负责文件访问，Core 使用空策略 `()`。启用 `booth-adopt` 时，`extensions/scan.rs` 通过 `ScanPolicy` 探测编号和目录边界、识别单包目录，并按 `regroup` 请求重新识别历史分类。若子目录已有 `_meta.toml` 或存在待恢复的标记，扫描会保留这些记录，父目录不会成为待纳管项。其他散文件也进入「新发现」统一工作台，详见[移动纳管](BOOTH_BATCH.md#资源库内已有下载目录)。

1. `App` 先读当前库配置，空配置进入选择库界面。
2. 选库时校验目录存在、可读、没有资源标记且不包含程序数据目录。
3. `Library::walk` 在每层分类读取直接子项，排除系统杂项、忽略路径和链接。
4. 收集资源路径后，Rayon 并行调用 `metadata::read`，最后按相对路径排序。
5. 生成视图树和持久化树。缺标记条目只补回持久化树，避免混入正常资源计数。
6. 保存骨架后，命令逐项授权有效封面路径并返回视图。

| 磁盘与旧索引 | 行为 |
| --- | --- |
| 首次扫描、普通目录 | 当作已有分类继续递归，不预建任何目录 |
| 根或分类下的普通散文件 | 即使首次扫描也报告，`has_direct_files=true` |
| 发现 `_meta.toml` | 收为资源，不继续向下遍历 |
| 已知资源丢失标记 | 保留旧身份，持续提示补建或转为分类 |
| 已知分类 | 继续递归 |
| 新出现的无标记目录 | 只列最外层，探测直属文件作为建议依据 |
| 节点已从磁盘消失 | 重建时从树中移除 |

外部移动到已知分类的资源按旧路径消失、新路径出现处理。放入新裸目录深处的资源，要等外层目录被确认为分类后才能被扫描。散文件不能确认为分类。忽略全部只处理当前未注册列表，跳过缺标记资源。清除忽略后需重新扫描。忽略数量来自集合长度，可能包含已不存在的路径。
`junk` 忽略 ASCII 大小写，过滤 `.git`、`Thumbs.db`、`desktop.ini`、`$RECYCLE.BIN` 和 `System Volume Information`。扫描错误会中断本次收集，不要把读取错误当成空库并覆盖已有索引。

## 商品预览状态机
### URL、字段和缓存
- 主站链接形如 `https://booth.pm/<locale>/items/<id>`，店铺链接形如 `https://<shop>.booth.pm/items/<id>`。
- 主站与店铺的语言段均可省略，例如 `https://booth.pm/items/1234567`。允许查询串、锚点和结尾斜杠。
- `itemId` 与 `item_id` 分别校验前后端输入。后端要求 ID 为 ASCII 数字。
- 仅用 ID 构建 `https://booth.pm/en/items/<id>.json`，保持英文分类名。
- 客户端使用 HTTPS、系统代理和 15 秒超时。商品请求携带 `adult=confirmed`，不提供账户登录能力。
- 官方 `url` 去除首尾空格，缺失时回退至 `https://booth.pm/zh-cn/items/<id>`。
- `shop.name` 映射作者。`tags[].name` 去空、去重并保序，也容忍字符串元素。
- 首图来自 `images[0].original`。预览仅回传 `has_cover`，不传下载地址。
- `Pending` 用商品 ID 找到独立的互斥槽，保存共享 Product。
- 普通命中复用缓存，`fresh=true` 强制请求。不同商品不共用单个网络锁。
- 缓存没有磁盘持久化或定时失效。预览无需加载或锁定资源库。前端在显示和提交时调用 `host.suggestCategory(preview)`。

### 前端转换
| 状态 | 携带内容 | 进入条件 |
| --- | --- | --- |
| `idle` | 无 | 刚打开或输入变成另一 ID |
| `loading` | id, promise | 有效链接失焦或直接提交 |
| `ready` | id, preview | 当前请求成功 |
| `error` | id, message | 当前请求失败，可再次触发 |

`publish` 同步更新 ref 和 React 状态，避免下次渲染前再次发请求。`requests` 按 ID 共享飞行中的 Promise，完成后移除。每次请求取得序号，切换 ID 或卸载使旧序号失效。成功和失败都比较序号，旧响应不能覆盖新输入或报出过时错误。

- 失焦后立即点导入，提交逻辑等待同一 Promise，并使用实际返回的数据。
- 拉取中选择分类，显式 `chosen` 优先，空字符串也代表明确选择根目录。
- 拉取中切手动，用户改动覆盖异步默认值，显式清空也要保留。
- 本地封面路径优先，`null` 表示主动清除，`undefined` 才允许自动带入首图。
- 修改链接校验时同时维护预览、批量筛选和后端解析。

## 三种创建方式
| 模式 | 数据来源 | 本体处理 | 默认分类 |
| --- | --- | --- | --- |
| Booth 导入 | 缓存的商品与本地版本 | 复制选择列表 | 推荐目标或当前分类，手选优先 |
| 手动新建 | 用户表单，可带入预览和首图 | 复制选择列表 | 当前分类或已选推荐 |
| 原地纳管 | 上述任一表单加 existing | 移动库内原件 | 原件当前父分类 |

`CreateAssetModal` 默认提供「手填链接」和「本地录入」。启用 `booth-picker` 后增加「数据库识别」，选定商品后复用 BOOTH 预览。单件纳管也可使用这些方式。两个创建命令最终经过 `Pending::create`，返回最终资源键和来源回收失败列表。成功后关闭弹窗、清除搜索、恢复全部成人筛选并打开新详情。库外批量导入与库内批量纳管的流程见[批量导入](BOOTH_BATCH.md)。

### 外部来源的直属描述

Core 先调用 `read_meta_info`。每个绝对路径只检查当前目录的 `_meta.toml`，目录和描述都必须为普通非链接项。描述限 256 KiB，允许 UTF-8 BOM。不存在、不可读或解析失败时返回对应的 null。前端在请求结束前暂停识别和拆分，手改链接及重新选择优先于异步回填。

新建时 Rust 重读描述。唯一一份或同一 BOOTH ID 的多份描述由 `version_source` 优先确定主文档。用 `DocumentMut` 保留主文档注释与未知字段，补齐空备注及简介，保留较早的 RFC3339 入库时间，按 URL 去重追加附加链接。不同商品编号不混用。未识别到新版本时保留主文档版本。BOOTH 导入刷新商品资料与首图，显式手选或清除封面优先。没有新封面时沿用本地封面。

### 分类决策
以下映射由 `auto-category` 的默认脚本提供。[规则脚本](MODULARIZATION.md#规则脚本)可自定义。

- `3D Props` 原样保留，`3D Models (Other)` 和空分类映射为 `Other`。
- `3D Environments / World` 映射为 `Environments & World`。
- 其他分类去掉可选前缀 `3D `，斜杠分段以 ` & ` 连接，再清洗目录名。
- 在完整分类树中忽略大小写匹配整个路径并保留已有拼写。手选优先（含根目录），单件纳管默认保留父目录。关闭推荐、未编译或无命中时沿用当前分类。
- 点击节点即时选择。虚分类用内存路径表示，关闭浮层后已选路径仍生效。
- 未选中的临时分支随浮层关闭丢弃。保存前不会为虚分类建立目录。
- 详情编辑时 `original` 指向磁盘上的原分类，改选后原分类淡化。
- 侧栏隐藏空分类和分类搜索只影响侧栏。选择器仍收到完整分类列表。

### 版本源与本体列表
1. 外部浏览和拖入统一进入 `sources`。文件名按钮选择版本源，叉号单独移除。
2. 纳管目录通过 `get_unregistered_items` 列出直属普通文件和子目录，不提供删除。
3. 纳管散文件用自身名称。缺标记目录也能进入纳管流程。
4. 未指定版本源时自动识别。指定后只传该项给检测函数，刷新预览及手动默认值。
5. 重新点选会撤销前一次手填版本覆盖，之后仍可手动修改。
6. 删除当前版本源时恢复自动识别，过期检测结果不能覆盖新选择。
7. Booth 提交校验 `version_source` 属于选择列表或纳管候选，再重新检测。
8. 名称用于版本判断。不会为此解包、读取商品 HTML 或搜索任意深层目录。

## 文件系统提交
`atomic_write` 在目标旁创建临时文件，写入、`sync_all` 后用 `persist` 替换目标。这只保护单个文件。目录、描述文件、封面、INI 与索引之间依靠操作顺序和失败补偿。

### 外部新建与 place_asset
1. `create_asset` 清洗资源名，在库根创建同卷暂存目录。
2. 单一普通目录展开一层，跳过顶层标记和系统杂项，替换或清除封面时跳过旧的 `_cover.*` 文件。版本检测包括目录名和直接子项。单文件和多来源保留各自的名称与层次。`copy_entry` 递归复制本体并拒绝重名、嵌套链接和目录自复制。
3. 写入新标记和可选封面。新标记用 `persist_noclobber` 防止覆盖已有文件。
4. `place_asset` 克隆旧树。移动已纳管资源时先从副本移除旧键。
5. 逐段验证目标分类。已有节点必须是可访问分类，缺失段必须可安全创建。
6. 拒绝已忽略路径、资源内部路径、目标树重名和磁盘同名占用。
7. 自上而下创建缺失目录，记录本次创建数量。
8. 需要时重命名来源至目标，交换内存树，只有新建或纳管才同步文件夹封面。
9. 原子保存索引。成功后返回最终相对路径，外部导入解除暂存目录的自动清理。
10. 提交失败时换回旧树，尝试把目标移回来源，并倒序删除本次新增的空目录。

目录已被占用、出现同名文件或外部程序写入子项时，撤回可能失败。不能用递归删除解决此类冲突。保留报错路径，先核实哪一处持有完整原件。

### 合并导入

「新发现」使用 `importBatch` 的 adopt 模式。原父分类和商品编号组成分组键，推荐分类优先，未命中时回退各组原分类。新建通过 `adopt_booth_group` 在锁内检查来源，锁外获取缓存商品及缺失首图，再锁内复核。单文件夹复用 `adopt_existing`，散文件或多来源先在库根保留暂存目录，依次移动后复用同一发布事务。失败时逆序移回并恢复索引占位。

库内合并预检用 `inLibrary: true`，提交携带 `in_library: true`、`source_stamps` 和 `delete_sources: false`。相对路径必须经过 pending 校验，文件夹额外检查嵌套标记、链接和忽略后代。复核来源、冲突与决议后逐项同卷移动；跳过留原位。移动合并没有整组回滚，历史任务撤销仅适用于旧版原地纳管。以下复制与来源回收规则针对外部导入。

- **目标选择**。外部 BOOTH 导入按商品编号和忽略大小写的完整父路径匹配已有资产。若同分类有多个匹配，取扫描列表中的第一项并显示完整路径。合并至少需要一项来源。仅其他分类有匹配时提示并允许正常新建。单件纳管不能走外部合并，同分类冲突时必须改选分类或本地录入。失焦请求尚未完成时点击导入，若随后识别到合并目标，需看到路径后再次点击合并。
- **单目录解包**。仅外部单文件夹按直接子项完整路径生成冲突键，排除标记、系统项、`_cover.*` 和目标封面同名项。版本只看目录名与成功落位的子项。勾选回收后，任一子项跳过即保留整个来源目录，全部成功才复核并回收原目录。
- **预检**。`Library::asset` 验证目录，读取标记核对商品编号。来源必须为绝对路径的普通外部文件或目录，拒绝链接、库内及库上级路径、系统项、`_meta.toml`、`_cover.*` 和当前封面。同名按顶层名称忽略大小写比较，覆盖范围为整个条目。预留磁盘项和同批原名，保留两者时文件仅拆最后的扩展名，点文件和文件夹在全名后加序号。
- **决议**。`MergeRequest` 携带 `root`、`item_id`、`asset_rel_path`、`sources`、原始 `conflicts`、按来源路径索引的 `resolutions`（`overwrite`、`skip`、`rename`）、可选 `version_source` 和 `delete_sources`。锁内重验，缺少决议或冲突快照变化时拒绝写入。允许自动回收时拒绝相互包含的来源。
- **落位**。先完整复制全部非跳过项到库根同卷临时目录，再次预检后才按顺序移动。覆盖前按真实文件名检查重解析点和旧项快照，调用 `trash::delete` 回收旧文件或整个文件夹。Windows 通过 `MoveFileW` 移入，目标被占用时失败，绝不替换抢占路径的新项。暂存失败不触碰原件。逐项提交并非整批原子事务，落位或版本写入中途失败会保留所有来源，已落位的项目和已回收的旧项需分别核对。
- **元数据与回收**。任一外部来源目录直接包含 `_meta.toml` 时，整组合并跳过目标描述写入，版本和封面均保持不变。其他情况只用仍然落位的来源识别版本。指定版本源被跳过、被后项取代或未识别出版本时保留原版本。仅以 `DocumentMut` 更新非空版本，不改动备注、标签、描述或封面。成功后才回收勾选的实际入库来源，跳过项始终保留。`MergeResult` 返回 `rel_path`、`added`、`overwritten`、`renamed`、`skipped` 与 `source_delete_failures`。

### adopt_existing
- `pending` 复核父分类、末段、忽略状态、文件类型、重解析点和标记冲突。
- 若传入 `existing_is_dir`，必须与实际类型相符。纳管拒绝额外来源和删除源选项。
- 同一路径保留现有目录。不同路径按清洗后的名称移动，禁止目标落入自身。
- 文件夹在原目录写入管理文件，再交给 `place_asset` 完成改名或搬移。
- 散文件先用同卷 rename 移入独立包装目录，保留原文件名，再将目录提交至最终位置。
- 包装目录使用 `keep` 脱离自动析构，避免清理临时目录时误删唯一原件。
- 对缺标记资源先移除旧索引占位，改名时同步更新忽略前缀。
- Windows 下记录原 INI 字节、属性和目录属性。记录预计新增的封面，避免清掉原有文件。
- 失败时恢复索引占位和忽略集合，散文件移回原位，清理新标记及新增封面，恢复 Shell 设置。
- 回滚结束后只删除空包装目录。强制结束进程可能绕过补偿，处理前先备份残留。

### 外部来源回收
`delete_sources` 默认关闭。每次新建可覆盖设置初值，纳管界面不显示此项。`Pending::create` 与 `Library::merge_into_asset` 共用 `Source::external` 和 `recycle_sources`。

| 阶段 | 防护 |
| --- | --- |
| 复制前 | 检查绝对路径、来源重解析点、规范路径及其与库根的包含关系 |
| 暂存 | 已记录来源路径、修改时间和长度，复制失败直接返回 |
| 提交后 | 再核对路径、重解析点、修改时间和长度，匹配才交给 `trash::delete` |
| 回收失败 | 已提交的资源保留，失败路径与原因放入 `source_delete_failures` |

库内来源及包含资源库的上级目录不能作为回收目标。目录的长度和修改时间无法覆盖所有后代变化。来源持续被写入时应关闭自动回收。收到创建成功和回收警告时，不要重复导入。先检查返回的资源路径和剩余源文件。

## 编辑和同步
### 详情草稿
- `ReadInfo` 展示原名、备注、标签、时间、分类路径和本体。链图标复制，网址文字打开。
- `EditInfo` 用最新详情叠加本地 overrides，未修改字段可跟随批量刷新。
- 标签输入保留打字中的分隔符，差异判断按数组长度、顺序和每个元素严格比较。
- 单击本体调用 `detect_version`。只有最新请求的非空结果可以更新草稿。
- 未识别时提示并保留版本号，手动输入会使之前的请求失效。
- 分类、封面和字段分别判断变化。还原原值取消高亮，取消编辑丢弃草稿。
- 无变化直接退出。只有分类变化时仅调用 `move_asset`。
- 两类均变化时先 `update_asset` 再 `move_asset`。移动失败不会撤销已保存的字段。

### 两条同步路径
| 行为 | 详情重新同步 | 卡片批量同步 |
| --- | --- | --- |
| 请求 | `fetch_booth_preview` 强制刷新 | 按资源逐条 `sync_booth_asset` |
| 生效时机 | 仅写入草稿，确认保存后更新 | 确认整批后，每项独立写回 |
| 有远端首图 | 标记待保存，可还原 | 下载后比较字节和扩展名 |
| 无远端首图 | 不自动清除已有本地封面 | 保留本地封面 |
| 失败 | 保留草稿并显示错误 | 记录失败，继续下一项 |

同步的六个字段为 `name`、`url`、`author`、`published_at`、`is_adult`、`tags`。本地 `version`、`alias`、`description`、`created_at` 和分类由用户控制。
详情待用首图绑定商品 ID，改成另一商品链接后旧首图不再生效。保存时校验提交链接和缓存 ID 一致，禁止 Booth 首图与本地换图或清除同时提交。

### 可见范围和批处理
1. `AssetGrid` 先按直接父路径或包含子分类的路径前缀筛选。
2. 应用 R-18 三态条件以及名称、备注、目录名、简介、URL、作者、版本、标签子串匹配。
3. 按名称、发布时间或入库时间排序。无法解析的发布时间双向置后。
4. 由 `visible` 筛出有效 Booth 链接，冻结可见总数与本次列表，包括滚动区外的匹配卡片。
5. `BoothSyncModal` 显示确认信息，确认后顺序处理，相邻请求之间间隔 650 毫秒。
6. Rust 从磁盘读 URL，刷新商品后重读本地详情，核对商品 ID 未被外部改变。
7. 有首图时下载到临时文件，校验格式。现有封面主干须为 `_cover`，扩展名及文件字节均一致才算相同。
8. 无远端首图时视为无需更新图片。六字段也相同则返回 `unchanged`，跳过资源写回。
9. 否则只构造发生变化的字段，并按需附上下载文件，成功后返回 `updated`。
10. 完成后重新扫描并刷新已打开详情，展示更新、跳过和失败数量与失败明细。

无变化仍可能发生网络访问、临时文件写入与最终的骨架刷新。图片比较会读取两个文件的完整内容。评估大图内存时应考虑两份字节缓冲。单项失败不会回滚此前已成功的项目。视图刷新失败也不代表提交失败。

## 桌面边界
### 两种拖放
- Windows 主窗口保持 `dragDropEnabled: true`，用 `getCurrentWebview().onDragDropEvent` 接收真实来源路径。
- `enter` 含路径，`over` 只有位置，`drop` 提供最终列表，`leave` 清除高亮。
- 监听注册是异步的。组件提前卸载时也要在注册完成后释放监听。
- 先交给 `fileDropHandlers`。无人接管时，空闲主窗口打开创建弹窗，已打开的创建弹窗合并路径并触发版本识别。启用批量导入时，主窗口拖入 2 至 10000 个去重后的来源直接进入批量预览。
- 原地纳管、忙碌状态、编辑和其他弹窗不接收快捷导入。
- 去重仅规范化比较键的斜杠、末尾分隔符与大小写，提交仍用原始路径。
- 原生浏览分别选择文件和文件夹。混合来源可多次添加或一次拖入。
- WebView2 原生拖放可能截获 HTML5 拖放。内部卡片使用 Pointer Events，禁用封面图片原生拖动。
- 主鼠标左键按下捕获指针，位移超过 6 像素才拖动。快捷按钮与卡片主体分离。
- 指针捕获期间通过 `elementsFromPoint` 找到 `data-drop-category`，幽灵标签不参与命中。
- `""` 表示根目录，`undefined` 表示未命中。原分类不接受投放，折叠分支悬停约 500 毫秒展开。
- 松手重新命中后弹窗确认。Esc、失焦、丢失捕获、指针取消和卸载均需清理事件。
- 侧栏名称另有 450 毫秒长按改名，输入法组字期间不要把回车当成提交。

### Windows 文件夹图片
Windows 专用逻辑位于 `folder_cover.rs`。示例内容实际使用 CRLF 换行。

```ini
[ViewState]
Mode=
Vid=
FolderType=Generic
Logo=.\_cover.png
```
- Logo 只使用相对文件名，移动资源无需修改 INI。非 ASCII 名称使用带 BOM 的 UTF-16LE。
- 覆盖前验证 INI 为普通文件并解除隐藏、系统和只读属性。新内容使用原子替换。
- 写入后为 INI 设置隐藏与系统属性，为目录添加只读属性，再调用 `SHChangeNotify` 通知 Shell。
- 无有效封面时移除 INI、清除目录只读标志。既有自定义 INI 设置不会自动合并。
- `snapshot` 为纳管回滚保存原内容和属性。`prepare_removal` 在回收前解除属性，回收失败尝试恢复。
- 移动资源保留 INI 与标记原样。仅浏览扫描不会主动为旧资源补建 INI。
- 封面更新先准备临时图片，标记提交后发布图片。图片发布失败时尝试恢复标记。
- 旧的异扩展名托管封面通过回收站处理。若后续回收或 Shell 更新失败，前面的写入可能已完成。

### 路径与权限
- 使用 `canonicalize` 解析真实根目录。普通路径便于展示，长路径与 UNC 可能保留 `\\?\` 前缀。
- 不要对 Windows 扩展路径做全局斜杠替换。展示用 `dunce::simplified`，磁盘操作使用 Path。
- `component` 拦截空段、尾点、尾空格、分隔符、冒号和空字符。库内路径逐层解析。
- `clean` 清洗控制字符和非法文件名字符，拒绝空名、过长组件、标记名及系统杂项，处理设备保留名。
- 库内路径不能穿过资源标记或目录联接。Windows 按重解析点属性拦截，扫描和打开本体分别校验。
- 外部来源复制前会规范化路径。复制递归和可选回收另有链接检查，不要假定所有入口的解引用行为相同。
- 纳管同父目录纯 ASCII 大小写改名会比较规范路径，排除独立同名对象和链接后才重命名。
- 改名同步更新树键及忽略前缀。此例外不应扩大为允许覆盖任意重名目标。
- 分类删除以磁盘实际为空为准，隐藏文件也会阻止删除。资源删除走系统回收站，不降级为永久删除。
- Asset Protocol 初始 scope 为空。扫描和详情按解析出的有效图片调用 `allow_file`。
- `Cover` 使用 `convertFileSrc` 和刷新版本参数显示图片，图片加载失败显示占位图。
- 不要把整个库加入授权。当前命令未在切库时显式撤销旧授权，应按进程内可能保留授权评估。
- 主窗口权限为 `core:default` 与 `dialog:allow-open`。修改网络或图片加载方式时同时检查 CSP。
- 图片文件头校验覆盖 JPEG、PNG、WebP、GIF 和 BMP，只验证签名，不做完整解码。
- 打开本体会启动系统关联程序。路径检查不代表文件内容可信。

## 显示与识别算法
### 卡片标题净化
若优先显示备注且备注非空，卡片直接显示备注。其他情况由 `cardTitleTransforms` 按序转换原名。`title-cleaner` 先将花体与全角英数定点折为标准 ASCII，再按符号与文字边界分词（保留英文间 `+` 及常见词内连接符），递归处理成对括号，只保留含拉丁字母的词并过滤促销词。缺少连续两个拉丁字母、或原文含中日韩文字且仅剩括号时回退原名。详情、排序和磁盘不变。具体格式与示例见[规则脚本编写指南](SCRIPTS.md)。

### version.rs
从候选路径提取末段，跳过没有可用名称的路径。目录保留原名。文件只剥离已知扩展名，避免把纯数字版本最后一段误当成扩展名。优先包为 `unitypackage zip 7z rar`。目录与优先包同级，稳定排序保持组内输入顺序。
其他可剥离后缀包括 `fbx blend vrm obj png jpg jpeg webp psd pdf txt json gz tar exe dll mp4 wav mp3`。目录判断调用 `Path::is_dir`，仅传文件名时上下文可能不同于传入实际路径。

下列三行依次为噪声、显式前缀、末尾数字正则。噪声先替换为空格并 trim。

```regex
(?i)unity\s*20\d\d\.\d+(?:\.\d+[a-z0-9]*)?|sdk\s*\d+(?:\.\d+)*|20\d{2}[-_.]\d{1,2}[-_.]\d{1,2}|\b(?:2k|4k|8k|1024|2048|4096)\b
(?i)(?:^|[\s_\-(\[【「])(?:ver\.?|version|v)[_\-\s]*(\d+(?:\.\d+){0,3}(?:[-_.]?(?:alpha|beta|rc)\d*|[a-z])?)
[\s_\-](\d+\.\d+(?:\.\d+)?)$
```
- 第一轮遍历所有候选，返回首个显式前缀的捕获组 1，可含一至四段数字和末尾字母，也支持 `alpha`、`beta`、`rc` 等预发布后缀。
- 第一轮全部未命中才进入第二轮，要求末尾两至三段数字且主版本小于 100。
- 两轮都失败返回空字符串。保持捕获文本，不做浮点转换。
- 例如 `Coat_1.02.zip` 与 `Hair_Ver_2.0a.7z` 同时出现时，显式前缀 `2.0a` 优先。
- 标准导入、纳管和详情重识别都复用这两个阶段。详情遇空结果保留原草稿版本。

## 开发与发布
### 环境与启动
准备 Windows 11、支持项目锁文件的 pnpm、兼容 Vite 7 的 Node.js、Rust stable MSVC 工具链、Visual Studio C++ 桌面开发工具、Windows SDK 和 WebView2 Runtime。先在仓库根安装锁定依赖，再启动桌面开发窗口。

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev
```
Tauri 启动前运行 `pnpm dev`，开发服务使用固定端口 1420。只运行 Vite 可以查看部分前端，原生 IPC、文件对话框和拖放需要桌面宿主。改变窗口、原生拖放或权限配置后重新启动桌面应用。迁移检出目录后重新安装依赖，避免旧目录联接和命令脚本继续引用原位置。

### 按模块构建

Core 保留单件 BOOTH 流程、文件夹封面、版本检测、同名合并与直属 `_meta.toml` 读取等核心能力；12 项扩展在编译期按需选择。`pnpm build`、`pnpm tauri dev` 和 `pnpm tauri build` 默认全量。需要指定模块时从仓库根使用以下入口，逗号列表在 PowerShell 中加引号。

```powershell
pnpm build:modules core
node scripts/audit-modules.mjs --web
pnpm desktop:dev 'booth-batch,name-search'
pnpm desktop:build lite
pnpm desktop:build standalone
pnpm desktop:build full
node scripts/audit-modules.mjs full
```

`build:modules` 只构建前端，`desktop:dev` 和 `desktop:build` 同步传入 Vite 与 Cargo。省略参数时读取进程变量 `VITE_MODULES`，未设置时默认全量。预设支持 `core` / 空字符串（不启用扩展）、`lite`（`archive-export,auto-category,batch-import,bundled-font,title-cleaner`）、`standalone`（独立版，在精简版基础上增加 `archive-clues,booth-adopt,booth-batch,booth-picker,disk-analysis`，不含远程数据库与联网补查）、`full` / `extensions`（全部 12 项）。自定义列表自动补齐依赖，但不可与预设混拼。比如 `booth-batch,name-search` 同时启用 `batch-import`、`booth-picker` 和 `booth-catalog`。名称补查至少需要 `booth-batch` 或 `booth-adopt` 之一。切换组合后重启开发服务。

Rust 按特性注册 16 个扩展命令。前端核心只调用 `src/core/api.ts` 中的 27 条命令，扩展命令封装在各模块的 `api.ts`。Core 和 UI 不能直接导入扩展。运行时通过 `virtual:modules` 使用构建时选中的静态入口。没有目录服务时，识别使用当前库的已有商品和别名，单件导入、同步和原地纳管仍会访问 BOOTH。

扩展专属 CSS 由其入口导入，Tailwind 只扫描 core、ui 和启用的前端扩展目录。请让 `main.tsx` 先加载全局样式，以固定 Tailwind 的层叠顺序。

嵌入前端时 `build.rs` 会从 `dist/modules.txt` 取出 Rust 模块，按排序去重后与 Cargo 实际启用的九个扩展特性比对，普通 `cargo check` 和测试无需先生成 dist。前端构建后用 `node scripts/audit-modules.mjs --web` 检查 JS、Worker、字体分片和样式。Windows 桌面构建后省略 `--web`（可选传入预期预设名如 `lite` / `standalone` / `full`），同时核对 Release EXE 的命令名、版本匹配及资源标记。静态审计无法代替原生交互测试。

#### Rust 扩展接口

| 特性 | 作用与命令 |
|---|---|
| 无扩展 | 保留 27 个核心命令，含单件 BOOTH、版本检测、文件夹封面、同名合并、直属 `_meta.toml` 读取与拖放脚本读取 `read_script_file`。扫描忽略 `regroup`，保留分类的 `explicit`，发现项的 `folder_id` 为 `null`。 |
| `disk-analysis` | `analyze_disk` 在后台只读核对当前库，支持按请求取消、进度通道和可选的 ZIP 校验。 |
| `archive-export` | 依赖可选 `zip` crate，提供 `export_asset_archive`（原生另存为、流式平铺打包并内存中移除 `_meta.toml` 的 `created_at`、过滤系统垃圾与链接）与 `reveal_exported_archive`（凭会话 `request_id` 在资源管理器定位选中刚导出的文件）。 |
| `booth-picker` | 提供 `booth_clues` 与共享的 `batch_clues`。 |
| `archive-clues` | 为 picker 提供只读压缩包文件名和说明文档，不增加命令。 |
| `batch-import` | `export_batch_mapping` 接收文件标识数组 `items`，返回保存路径。`import_batch_mapping` 无参数，返回 `{file, url}[]`。取消均返回 `null`。由 Rust 阻塞线程调原生对话框选择文件，前端不能指定读写路径。见 [TOML 格式和匹配规则](BOOTH_BATCH.md#临时-toml-映射表)。 |
| `booth-batch` | 另依赖 `batch-import`，提供 `split_booth_folder`。 |
| `booth-catalog` | 提供 `fetch_catalog_part`、`resolve_catalog_ids`、`catalog_has_token`、`save_catalog_token`。 |
| `name-search` | 提供 `search_catalog_names`。 |
| `booth-adopt` | 另依赖 `batch-import`，通过 `adoptMatcher` 增强同一个新发现工作台。注入 `extensions/scan.rs` 的扫描策略，提供 `adopt_products`、`stop_adoption`、`list_tasks`、`undo_task`。关闭 catalog 时，新任务与续作均传 `source: ""`、`details: {}`、`demand: false`，详情回退至 BOOTH 联网请求。 |

`archive-clues`、`booth-batch` 和 `booth-adopt` 各自依赖 `booth-picker`。`booth-catalog` 与 `booth-picker` 可分别使用。仅启用目录时，前端会移除未使用的 `resolve_catalog_ids`。未启用 `booth-batch` 和 `booth-adopt` 时，前端会移除 `batch_clues`。这些组合的前端调用数可能少于后端注册数。

`batch_clues` 每次最多 128 项。外部来源传 `{paths}`（绝对路径）。库内待纳管项传 `{root, paths}`，其中 root 为扫描返回的 library_root，paths 为以 `/` 分段的库内相对路径。后端核对当前库和父分类，拒绝链接、越界、已注册或已忽略的目标。不要自行拼接 Windows 绝对路径。

每批共用 30 秒协作式预算。可选传入唯一的 `requestId`，取消时通过 Tauri event API 调用 `emit("cancel-batch-clues", requestId)`。取消、超时或校验失败会拒绝整批，成功结果仍按输入顺序返回 `[Clues, string][]`。普通文件 I/O 结束后才能检查取消，前端仍需丢弃过期响应。

### 扩展模块开发指南

完整的架构红线、槽位速查表、代码示例、统一 UI 规范与新增模块 Checklist 见独立专题文档：[模块化架构标准与扩展开发规范](MODULARIZATION.md)。以下为开发速览：

#### 注册与依赖

在 `src/extensions/<id>/index.ts` 默认导出 `defineExtension({...})`。在已有模块中增加界面时，只需修改该模块的声明和组件。新增独立编译开关时，还需在 `scripts/modules.mjs` 声明 `requires` 和 `entry: true`，同时更新测试与产物审计。纯前端模块声明 `rust: false`，其余模块同步 Cargo 特性和 `build.rs` 白名单。只含 Rust 代码的开关省略 `entry`。

核心只在 `registry.ts` 导入 `virtual:modules` 的 `extensions` 数组。必需依赖按 `requires` 直接导入。可选服务在模块的 `service.ts` 导出，在清单中指定 `service` 名并同步 `src/virtual-modules.d.ts`。例如 `catalogService` 和 `searchService` 仅在扩展内使用。关闭提供方时该导出为 `undefined`。避免先导入全部模块再通过运行时条件隐藏。

同一槽位内的 `id` 要唯一。建议加模块前缀。`order` 从小到大排列，默认 100，同值保留声明顺序。`when(ctx)` 在渲染或分流前判断，应保持纯函数。下面的示例只用核心 API，在资源右键菜单中添加操作。

```ts
import { defineExtension } from "../../core/extension";

export default defineExtension({
  id: "example",
  assetContextMenu: [{
    id: "example:inspect", group: "extension", order: 20, label: "查看资源路径",
    when: ({ host }) => !host.busy,
    action: ({ host, asset }) => host.notify(asset.rel_path, { kind: "modal", title: "资源路径" }),
  }],
});
```

#### 宿主与界面

组件从参数 `{ host }` 或 `useCoreHost()` 取得当前 `CoreHost`。读取 `scan`、`root`、`activeCategory`、`selectedAsset`、`busy`、`revision` 和 `deleteSourceDefault`。首次选库前 `scan` 为空。通过 `host.api` 调用核心命令，`pickFiles` 始终返回路径数组，取消时为空数组。`pickCover` 返回封面路径或空值。扩展自己的 IPC 保留在所属模块的 `api.ts`。

- 用 `host.run(async () => {...})` 串行处理库操作。忙时不重复执行，避免嵌套调用。变更后按需 `await host.refresh(category, selection, regroup)`。导航使用 `selectCategory`、`selectAsset`、`openCreate` 和 `openDiscover`。`notify` 默认显示短提示，也能指定 `modal` 或 `error`。
- `effects[].start(current)` 可返回清理函数，长期回调用 `current()` 取得最新宿主。`toolbarActions` 和 `settingsSections` 接收 `{ host }`。用 `host.openModal(id, payload)` 打开对应 `modals` 组件，组件接收 `{ host, payload }`，关闭时调用 `host.closeModal()`。
- `assetContextMenu` 和 `categoryContextMenu` 分别提供 `asset` 或 `path, empty`。分组顺序为 `open → copy → edit → extension → danger`。组内按 `order` 排序，只在相邻非空组之间绘制分隔线。上面的「查看资源路径」示例使用当前卡片的 `asset.rel_path`。
- `gridActions` 取得当前可见资源，内置「同步 Booth」也走此槽位。`detailSections` 使用 `top` 或 `bottom`，`detailActions` 使用 `read` 或 `edit-toolbar`。
- 每个带 `_meta.toml` 的资源目录对应一张卡片。分类计数累加子树内的资源目录数，网格按筛选结果逐项展示。即使 BOOTH ID 相同，也按各自的 `rel_path` 选中、编辑、移动和同步。`cardBadges` 只接收 `{ host, asset }`，为当前卡片添加角标。
- `discoverySummary` 与满足 `canHandle(scan)` 的 `discoveryWorkbenches` 均取第一个匹配项，缺省使用核心视图。

#### 自定义导入与文件拖放

新增导入方式时提供 `ImportMethodSpec`，包括 `id`、`label`、`order`、`title`、`submitLabel`、`supportsAdopt`、`Component`、`ready` 和 `submit`。参照 `importMethods.tsx` 中的两个内置方式。外壳筛掉不支持单件原地纳管的方式，按剩余数量布局。组件使用共享来源、分类、版本源和预览状态。`submit` 返回 `CreateResult` 或 `MergeResult`，取消时返回 `undefined`。成功后外壳负责关闭、刷新和选中资源。

`importEnhancers` 通过子渲染函数提供附加控件、提交前校验与成功回调。数据库识别和手填链接共用 `submitBooth`，即使失焦预览尚未完成也会在提交前按最终商品和分类复核重复项。只有提交成功后才确认别名。`importSourceControls` 负责来源区下方的操作，首个匹配的 `probe` 可异步探测来源。切换方式、来源或关闭时丢弃旧结果。

`useFileDrop.ts` 维护唯一 WebView2 外部拖放监听。处理器通过 `when({ destination, paths, host })` 选择 `main` 或 `create`，可提供 `hint`。`handle(ctx)` 同步返回 true 表示已接管，返回 false 继续下一个，全部放行时执行核心默认行为。批量预览用 `host.openModal("batch-import:modal", payload)`，返回单件时调用 `host.openCreate({ sources, category, forceSingle: true })` 防止再次自动进入批量。卡片移动继续使用 Pointer Events 和 `data-drop-category`。

### 最小检查
推荐使用 Node.js 24 LTS 运行原生 TypeScript 测试。以下命令检查全量前端以及默认和纯 Core 两种 Rust 构建。

```powershell
pnpm exec tsc --noEmit
node --test tests/*.test.mjs
pnpm build
node scripts/audit-modules.mjs --web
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
逐项确认退出码。Vite 构建与 TypeScript 类型检查分别运行。Rust 用例使用临时库和模拟商品数据，不需要真实商品、个人资源库或登录信息。

| Rust 用例 | 覆盖重点 |
| --- | --- |
| `merges::*` | 冲突与来源校验、暂存失败保护、版本与元数据、同批重名、跳过与回收失败 |
| `booth_links_and_local_versions` | 主站与店铺链接、错误域名、两级版本规则及干扰过滤 |
| `preview_cache_virtual_import_and_manual_cover` | 缓存复用、指定第二个版本源、虚分类、索引锁定回滚、字段顺序、首图与 INI 属性 |
| `legacy_fields_and_move_preserve_metadata` | 旧字段与注释、同步差异、封面字节变化和跳过、移动失败恢复、时间及清除封面 |
| `scan_stops_at_assets_and_keeps_decisions` | 停止递归、散文件、忽略清空、纳管冲突与回滚、子目录候选和大小写改名 |
| `core_roundtrip_preserves_explicit_and_legacy_numbered_categories` | Core 读写含显式分类和旧编号分类的索引 |
| `store_scopes_data_and_rejects_stale_libraries` | 扩展目录隔离、保留名、切库拦截 |
| `in_place_*` | 拒绝嵌套资源和忽略项、保护本地封面、版本选择、校验失败及 Windows 索引和封面占用时的回滚 |
| `scan_policies_compose_in_declaration_order` | 策略优先级、探测深度和布尔条件合并 |
| `full_core_full_preserves_categories_and_task_files` | 启用纳管时，在同一临时库切换扫描策略，核对分类、忽略、资源编辑及两种状态的任务文件 |

Windows 专用断言依赖本机文件属性与共享模式。上述测试不验证真实网络、界面手势或资源管理器的缩略图显示。

### 绿色打包与数据目录
```powershell
pnpm tauri build
```
`beforeBuildCommand` 先生成 `dist/`，再由 Tauri 编译并嵌入前端。`bundle.active=false` 关闭安装包生成。默认目标为 `src-tauri/target/release/asset-manager.exe`。
运行机器仍需满足 WebView2 等运行条件。不要把整个编译缓存当作发行包。

| 场景 | 配置和索引位置 |
| --- | --- |
| 启用 debug assertions | 仓库根 `.dev-data/`，由编译时 manifest 目录的父目录定位 |
| 发布程序目录可写 | 可执行文件同级 `data/` |
| 发布目录不可写 | `%LOCALAPPDATA%` 下的 `AssetManager` 目录 |

可写性通过创建目录并尝试建立临时文件探测。开发态目录不可写会报错。迁移时复制实际生效的数据目录。库路径改变后重新选库，资源本体需要另行迁移。WebView2 配置和偏好沿用系统存储，复制可执行文件及 data 不能保证复制界面偏好。
发布源码保留两个锁文件，排除本地库、运行配置、签名材料、依赖和生成目录。

## 排障索引
| 现象 | 首先检查 |
| --- | --- |
| 资源突然消失 | 库根、忽略集合、上级标记、缺失标记和未确认的外层文件夹 |
| 目录能看到但不能删除 | 磁盘隐藏文件、未注册条目、文件占用与目录权限 |
| 封面空白 | 空字符串禁用、扩展名、实际图片、协议授权、CSP 与刷新版本 |
| 应用有图但文件夹无图 | 相对 Logo、INI 属性、目录只读标志及 Shell 缓存 |
| 商品资料过期 | 请求是否强制刷新、商品 ID、代理、HTTP 状态与响应结构 |
| 版本不符合预期 | 显式版本源、候选顺序、目录判断和噪声屏蔽 |
| 保存后仍显示原分类 | 是否仅改了名称、移动是否失败、索引是否被占用 |
| 个别偏好未迁移 | 当前 WebView 存储环境与首屏配色白名单 |

## 磁盘分析

独立版和全量版从工具栏打开「磁盘分析」。当前库的已纳管文件、未纳管和已忽略目录都会纳入统计。跳过目录链接、重解析点、系统垃圾目录和不可访问项目。请在素材库空闲时运行，扫描期间可以取消。分析不会创建、替换、移动或删除库内文件，不联网。关闭窗口后清除报告及核对标记。

- **重复文件**　按卷与文件标识折叠硬链接。非空、等长的独立文件经 SHA-256 分组后逐字节复核，忽略无法完成核验或发生变化的候选。空文件只计数。每组保留一份时，其余是多余副本。每组均可展开核对相对路径、复制路径或打开所属资源目录。
- **估算空间**　逻辑大小为文件内容长度，磁盘分配包含分配单元的影响。封面、描述文件、Unity 元数据、系统文件和多链接文件不计节省。无保护项的组按保留分配空间最大的一份估算。不同路径可能各有引用，文件系统压缩、共享块和回收站也会影响实际释放量。
- **关联线索**　按 BOOTH 编号、同目录版本命名或压缩包与目录同名提示。仅凭这些线索无法判断版本是否过时或依赖是否可移除。
- **深度核验**　手动勾选后流式读取同名 ZIP 的可见文件成员，允许剥去一层共同根目录，检查相对路径、大小和完整内容。目录可有额外文件。每包限读 4 MiB 目录数据、8192 个成员及 16 GiB 解码内容。加密、异常、解码失败或超限时不确认。不会展开嵌套包，不保证压缩包的时间戳、目录属性、空目录或备份价值可复原。
- **备份方案估算**　只在可放弃已核验 ZIP 备份时参考。保留其同名解压目录、受保护项和多链接文件，跳过涉及这些 ZIP 的整组常规副本，再统计其余重复组。此方案与常规估算互斥，不能相加。
- **空间分布与大文件**　按文件名和扩展名归类。依赖类型为线索，仍应核对项目引用。按分配大小由高到低显示。

本机复测可设置 `ASSET_BENCH_ROOT` 后运行 `cargo test --manifest-path src-tauri/Cargo.toml benchmark_disk -- --ignored --nocapture`。该测试包含深度核验，原始输出含相对路径及商品编号，请仅在本机保存。
