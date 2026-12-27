# AssetManager 模块化架构标准与扩展开发规范

本文档面向参与 `AssetManager` 功能扩展与维护的开发者，定义**编译期模块化架构边界、Core 能力宿主（`CoreHost`）、前端声明式扩展协议（`defineExtension`）、统一 UI 原语规范、Rust 后端特性门控以及新增模块的验收清单**。

> 本文中所有源码路径均相对 `AssetManager/` 仓库根目录，命令默认在仓库根目录的 PowerShell 下执行。

---

## 1. 核心架构原则与不可妥协红线

### 1.1 分层职责与渐进式拆分
- **Core（核心层）**：承担基础资源库运行闭环与统一宿主职责（扫描与索引、分类与资源 CRUD、`_meta.toml` 创建与无损写回、双通道拖放与桌面边界、基础导入与同步流程、核心能力与 UI 槽位暴露）。Core 并非固定不变的整体，后续可按需要在内部进一步拆分为更细粒度的模块（例如将特定外部平台的单件导入/同步抽离为独立来源模块）。
- **Extensions（扩展层）**：所有增强能力以独立模块实现，经编译期开关按需组合；扩展层内部同样支持按职责继续拆分。未启用的模块在构建产物中**不得残留**其 JS、CSS、Worker、IPC 命令名或独占 Rust 依赖。

### 1.2 文件结构标准由 Core 唯一维护（所见即所得与双向兼容）
- **Core 唯一维护磁盘与元数据标准**：资源库的文件布局（「一资源一目录一 `_meta.toml`」、分类即目录层级）、`_meta.toml` 字段与写回规范、以及 `tree_index.json` 索引骨架均由 Core 统一定义和维护。**任何扩展模块严禁绕过 Core 自行更改或另立文件结构标准**——所有资产创建、元数据写入、分类调整与文件移动必须经由 Core 暴露的标准接口完成，确保经过任意扩展操作过的资源库在纯 Core 或其他模块组合下依然 100% 可读、兼容。
- **所见即所得**：磁盘上每 1 个含 `_meta.toml` 的目录即 1 项独立资源，侧栏计数与卡片网格必须如实一一对应。同一商品的不同版本应放在同一资源目录内共享同一份 `_meta.toml`，由用户点击本体文件指定最有代表性的版本源；禁止引入破坏所见即所得的多目录卡片折叠或非标准嵌套归组。
- **无损切换构建组合**：不同模块组合共用同一数据目录（开发态 `.dev-data/`、发布态 `data/` 或 `%LOCALAPPDATA%\AssetManager\`）。关闭某扩展时必须保留已有 `tree_index.json`（含 `explicit` 标记）、扩展私有任务数据、IndexedDB 缓存与 `localStorage` 本地记录，不得破坏或删除用户数据。

### 1.3 单向依赖与 Core 零扩展名铁律
```text
src/ui/（纯视觉原语，零业务依赖）
   ▲
src/core/（核心宿主与通用槽位，仅 registry.ts 读取 virtual:modules）
   ▲
src/extensions/<id>/（可插拔扩展，按 DAG 依赖其他扩展或通过 service.ts 协作）
```
- `src/ui/` 只能引用 `src/ui/` 内部文件与第三方图标/React，严禁引用 `src/core/` 或 `src/extensions/`。
- `src/core/` 与 `src/ui/` **严禁出现任何具体扩展 ID、扩展文件路径或扩展服务名**；`src/core/registry.ts` 是核心层唯一允许从 `virtual:modules` 导入 `extensions` 数组的文件。
- 扩展之间只允许按 `scripts/modules.mjs` 声明的依赖 DAG 静态导入；可选依赖（对方可能未编译）必须通过 `virtual:modules` 导出的具名静态服务常量（未启用时为 `undefined`）访问，确保 Vite/Rollup 100% 死代码消除。
- 上述全部边界由 `tests/extensionBoundaries.test.mjs` 的 TypeScript AST 测试强制校验。

---

## 2. 目录分层与模块清单

### 2.1 物理目录约定
| 目录 | 职责 | 约束 |
| :--- | :--- | :--- |
| `src/ui/` | 跨模块共享基础 UI 原语与 `primitives.css` | 绑定 5 套亮/暗配色 Token，零业务逻辑 |
| `src/core/` | 核心宿主 `host.ts`、扩展契约 `extension.ts`、装配层 `registry.ts`、26 条核心 `api.ts`、主视图与内置导入方式 | 零具体扩展名硬编码 |
| `src/extensions/<id>/` | 单个前端扩展的完整代码目录 | 必须包含 `index.ts`（默认导出 `defineExtension(...)`）；如有 IPC 必须收口在 `api.ts`；如有被其他扩展可选消费的能力放在 `service.ts`；纯逻辑保留在 `.ts` 供 Node 原生单测直接运行 |
| `src/extensions/rules.ts` | 规则脚本共用的逐行解析、正则校验与本机存储 | 仅供扩展使用，不注册入口 |
| `src/extensions/product.ts` | 跨扩展共享的纯类型定义 | 不含运行时代码或 IPC |
| `src-tauri/src/` | Rust Core（`main.rs`、`host.rs`、`index_store.rs`、`scanner.rs`、`library.rs`、`merge.rs`、`metadata.rs`、`booth.rs`、`version.rs`、`folder_cover.rs`） | 仅 `main.rs` 接入 `extensions`，具体特性名只出现在命令注册表中 |
| `src-tauri/src/extensions/` | Rust 扩展实现、`scan.rs`、`commands.rs`、`tests.rs` | `mod.rs` 按 `#[cfg(feature = "...")]` 条件加载 |

### 2.2 现有扩展拓扑（单源定义：`scripts/modules.mjs` & `src-tauri/Cargo.toml`）
`Cargo.toml` 默认启用 `default = ["extensions"]`（日常 `pnpm tauri dev` / `cargo check` 默认全量）。

| 模块 ID | 依赖（`requires`） | 前端入口 | 可选服务导出 | 可选 Rust 依赖 | 职责与扩展命令 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `title-cleaner` | 无 | 是 | — | 纯前端 | 卡片标题净化、脚本与试运行 |
| `auto-category` | 无 | 是 | — | 纯前端 | 单件及批量导入分类推荐、脚本与试运行 |
| `booth-catalog` | 无 | 是 | `catalogService` | `windows-sys`、`flate2`、`sha2` | 离线目录同步、凭据、编号核验、详情补取（4 命令） |
| `booth-picker` | 无 | 是 | — | — | 本机商品线索、Worker 匹配、别名与反馈（`booth_clues`、`batch_clues`） |
| `archive-clues` | `booth-picker` | 否（纯 Rust） | — | `flate2` | 只读压缩包与 UnityPackage 线索提取（0 新增命令） |
| `batch-import` | 无 | 是 | — | — | 手动批量导入、版本分组、合并、移动纳管与 TOML 映射表（`export_batch_mapping`、`import_batch_mapping`） |
| `booth-batch` | `batch-import`、`booth-picker` | 是 | `batchMatcher` | — | 自动匹配、下载目录拆分（`split_booth_folder`） |
| `booth-adopt` | `batch-import`、`booth-picker` | 是 | `adoptMatcher` | `sha2` | 目录边界扫描策略、新发现识别、历史任务中心与撤销（4 命令） |
| `name-search` | `booth-picker`、`booth-catalog`（且需至少启用 `booth-batch` 或 `booth-adopt`） | 是 | `searchService` | — | 联网补查商品名（`search_catalog_names`） |

---

## 3. 编译期裁剪与双端同步机制

1. **单源依赖闭包（`scripts/modules.mjs`）**：
   - `resolveModules(input)` 展开预设或自定义列表，补齐依赖、去重并排序。`core` 和空串仅启用核心。`lite` 启用 `auto-category,batch-import,title-cleaner`。`standalone` 在 `lite` 基础上增加 `archive-clues,booth-adopt,booth-batch,booth-picker`。省略输入、`full` 和 `extensions` 启用全部 9 项。预设不能与扩展名混拼，未知名称、空列表项和缺少消费端的 `name-search` 均会报错。
   - `buildPlan(input)` 的 `enabled` 和 `selection` 含全部选中模块。`rustModules(enabled)` 排除标记为 `rust: false` 的纯前端扩展，得到 `cargoFeatures`。`cargoArgs` 仅根据这些特性组装。`core` 只传 `--no-default-features`，`lite` 还传 `--features batch-import`，纯前端模块无需在 Cargo 中占位。
   - `registrySource(enabled)` 为 Vite 虚拟模块 `virtual:modules` 生成**纯静态导入**（严禁动态 `import()` 遗留独立 chunk）：
     - `extensions`：仅包含已启用前端扩展的 `ExtensionDefinition` 冻结数组；
     - `enabledExtensions` / `hasExtension(id)`；
     - 可选服务常量（如 `batchMatcher`、`catalogService`、`searchService`）：启用时 `export * as <service> from ".../service.ts"`，未启用时 `export const <service> = undefined;`。
   - `styleSources(enabled)` 替换 `src/styles.css` 中的 `/* module sources */`，仅生成 `core`、`ui` 与已启用前端扩展目录的 Tailwind v4 `@source`，彻底杜绝未启用模块的样式泄漏。
2. **前后端构建一致性门禁（`src-tauri/build.rs`）**：
   - Vite 构建产出 `dist/modules.txt`；非开发态嵌入前端资源时，`build.rs` 按 7 项 Rust 白名单提取、去重并排序，再与 Cargo 实际启用的特性比对，不一致直接中止编译。
3. **常用构建与审计命令**：
   ```powershell
   pnpm build:modules core                                       # 仅构建纯 Core 前端
   node scripts/audit-modules.mjs --web                          # 审计前端 JS / CSS / Worker / 命令名
   pnpm desktop:dev 'booth-picker,booth-batch'                   # 启动自定义组合桌面开发态
   pnpm desktop:build lite                                       # 精简版
   pnpm desktop:build standalone                                 # 独立版
   pnpm desktop:build full                                       # 全量版
   node scripts/audit-modules.mjs full                           # 对照预设审计当前前端与 Release EXE
   ```

### Windows x64 便携版发布

`.github/workflows/release.yml` 在单个 Windows 作业中先运行类型检查、Node 测试和四组 Rust 锁定测试（含零扩展 Core）。随后依次构建 `lite`（28 条命令）、`standalone`（35 条）和 `full`（40 条）。每次构建后立即核对预设、审计并打包，避免下一次构建覆盖当前 EXE。独立版包含本机识别、压缩包线索、批量导入、移动纳管和历史任务中心，去掉远程商品数据库和联网名称补查。三个版本获取 BOOTH 商品详情时都需要联网。

推送 `v*` 标签或手动触发均生成三份 Actions 构件。仅在 `v*` 标签上发布 GitHub Release。文件名为 `AssetManager-<ref>-windows-x64-<variant>-portable.zip`，分支名中的 `/` 会替换为 `-`。包内只放 `AssetManager.exe` 和仓库中存在的 `README.md`、`LICENSE`。

---

## 4. Core 能力宿主规范（`CoreHost`）

扩展组件通过 Props 中的 `{ host }` 或 React Hook `useCoreHost()`（定义于 `src/core/host.ts`）访问全部核心状态与用户行为，**不要绕过 `CoreHost` 自行维护库状态、文件选择框或重复的刷新锁**。

### 4.1 `CoreHost` 暴露清单
| 类别 | 成员 | 说明 |
| :--- | :--- | :--- |
| **只读实时状态** | `scan`、`root`、`activeCategory`、`selectedAsset`、`busy`、`revision`、`deleteSourceDefault` | 首次选库前 `scan` 为 `undefined`，`root` 为 `""` |
| **核心文件操作** | `api`（26 条核心命令）、`pickFiles(opts)`、`pickCover()` | `pickFiles` 恒返回 `string[]`（取消为空数组）；扩展自有命令必须收口在各自 `api.ts` |
| **同名冲突** | `resolveMergeConflicts(plans)` | 按目标资源汇总决议。无冲突直接放行，取消返回 `null`，调用方必须停止写入。 |
| **分类推荐** | `suggestCategory(preview)` | 按顺序询问可用的分类解析器，未命中返回 `undefined`。单件和批量导入共用此入口 |
| **事务与刷新** | `run(action)`、`refresh(category?, selection?, regroup?)` | `run` 保证进程内串行互斥与统一错误提示，避免嵌套调用；变更磁盘后按需调用 `refresh` |
| **导航与视图** | `selectCategory(path)`、`selectAsset(relPath)`、`openCreate(opts?)`、`openDiscover()` | `openCreate` 支持 `{ sources, existing, forceSingle, category }` |
| **弹窗与反馈** | `openModal(id, payload?)`、`closeModal()`、`notify(msg, opts?)`、`finishImport(cat, rel, notice?)` | `notify` 支持 `kind: "toast" | "modal" | "error"`；导入完成后统一调用 `finishImport` 防止刷新报错导致重复提交 |

### 4.2 IPC 命令单一归属铁律
- 全部 `invoke(...)` 调用只允许写在所属模块的 `api.ts`（Core 的 26 条位于 `src/core/api.ts`，扩展的 14 条位于各自 `src/extensions/<id>/api.ts`）。
- 禁止在组件或工具文件中裸调 `invoke`；`tests/extensionBoundaries.test.mjs` 会校验全部前端 `invoke` 归属与 `src-tauri/src/main.rs` 的 `generate_handler![]` 1:1 严格一致。

### 4.3 同商品合并导入

全量共 40 条命令。`read_meta_info` 属于 Core。单件与批量共用 `src/core/metaLinks.ts` 的链接选择与路径映射。扩展须尊重 `ctx.probing`，优先使用来源直属描述的 BOOTH 链接。目录拆分遇到直属标记就停止。外部单目录的解包、版本检测、个人字段继承与合并回收均由 Rust Core 实现。

`adopt_booth_group`、`check_merge_conflicts` 与 `merge_into_asset` 是所有版本常驻的 Core 命令。`src/core/itemId.ts` 提供 `findDuplicateInCategory` 和 `findOtherDuplicates`，按 BOOTH 编号和完整父路径查找。`CreateAssetModal` 统一显示单件重复提示，识别扩展仅提供候选与别名。手填链接和数据库识别复用 `submitBooth`，手动录入可改名独立新建。

`batch-import` 注册唯一的 `batch-import:modal`、多项拖放和来源控件。它还注册唯一的目录纳管工作台。两种模式复用 `BatchTable` 的映射表、筛选、分页和行编辑，以及 `BatchProgress` 的进度与停止控件。`virtual:modules` 提供可选的 `batchMatcher` 与 `adoptMatcher`，在装配时再解析控件。未启用 `booth-batch` 时直接手填链接，启用后由服务提供目录探测、Worker 匹配与反馈。外部导入两条路径共用 [TOML 映射表](BOOTH_BATCH.md#临时-toml-映射表)、版本分组与 `importBatch`。

「新发现」把文件和文件夹交给 `importBatch` 的移动模式。`groupVersions` 以原分类和商品编号合组，优先推荐分类，未命中回退原分类。Core 用 `adopt_booth_group` 进行移动新建，或以 `in_library: true` 移入已有资源。`adoptMatcher` 仅增加识别、补查与反馈。历史任务中心继续使用 `adopt_products`、暂停和指纹撤销。

`src/core/merge.ts` 提供 `prepareMerge` 和 `commitMerge`，复用 `CoreHost.resolveMergeConflicts` 及 `MergeConflictModal`。默认保留两者，可逐项或整批改选。批量扩展先逐组预检，一次收集全部决议，再按组执行。预检和弹窗期间不持有跨请求的库锁。提交时 Rust 重新核对库、商品、来源和冲突。详见[合并写入顺序](DEVELOPMENT.md#合并导入)。

---

## 5. 前端扩展声明协议（`defineExtension`）

在 `src/extensions/<id>/index.ts` 中默认导出 `defineExtension({ id: "<id>", ... })`（定义于 `src/core/extension.ts`）。

### 5.1 通用槽位规则
- **唯一 `id`**：同一类槽位跨所有模块必须唯一（重复会在装配期立即抛错），推荐命名格式 `<module>:<slot>`（如 `booth-adopt:tasks`）。
- **稳定排序 `order`**：数值越小越靠前，缺省为 `100`，相同 `order` 保持模块加载顺序。
- **纯条件裁剪 `when(ctx)`**：返回 `false` 时连同外层包装/分隔线整体不渲染，做到零空槽、零失效文案；`when` 必须为无副作用纯函数。

### 5.2 全量槽位速查表
| 槽位字段 | 上下文 / 参数 | 生效位置与规则 |
| :--- | :--- | :--- |
| `effects` | `start(current: () => CoreHost)` | 根组件生命周期副作用，可返回清理函数；异步回调通过 `current()` 取最新宿主 |
| `toolbarActions` | `{ host }` | 顶栏「刷新」与「新发现」之间，支持多模块并排共存 |
| `modals` | `{ host, payload }` | 按 `id` 路由的独立弹窗，通过 `host.openModal(id, payload)` 打开、组件内调用 `host.closeModal()` 关闭 |
| `settingsSections` | `{ host }` | `SettingsSectionSpec` 可提供 `title`。通过 `when` 的有标题条目按 `order` 在「常规与资源库」「外观与显示」之后各占一个子菜单。未提供标题或标题为空白时，内容按顺序追加到常规页底部。当前页失配时回到常规页 |
| `assetContextMenu` | `{ host, asset }` | 资产卡片右键菜单；支持 `group: "open" \| "copy" \| "edit" \| "extension" \| "danger"`，相邻非空组自动插入分隔线 |
| `categoryContextMenu` | `{ host, path, empty }` | 左侧分类树节点右键菜单，分组与分隔线规则同上 |
| `gridActions` | `{ host, visible, sync }` | 资产网格顶部工具条（Core 内置「同步 Booth」同样走此协议） |
| `detailSections` | `{ host, asset, editing }` + `placement: "top" \| "bottom"` | 详情页顶部或底部扩展区 |
| `detailActions` | `{ host, asset, editing }` + `placement: "read" \| "edit-toolbar"` | 详情只读态或编辑态顶部工具条按钮 |
| `cardBadges` | `{ host, asset }` | 资产卡片封面角标扩展槽（纯视觉标记，不得改变卡片数量） |
| `importMethods` | `ImportContext`（`ImportMethodSpec`） | 新建/纳管弹窗的导入方式选项；Core 内置 `booth-link`（20）与 `manual`（30）；按 `supportsAdopt` 自动过滤原地纳管态 |
| `importEnhancers` | `ImportContext` + render prop `children(extras)` | 非侵入增强已有导入方式（附加控件、提交前校验 `validate`、提交成功回调 `confirmed`） |
| `importSourceControls` | `ImportContext` + 可选 `probe` | 共享来源拖放区正下方的扩展控件；首个匹配的 `probe` 可异步探测来源（如自动拆分多商品目录） |
| `cardTitleTransforms` | `transform(title, asset)` | 优先显示的非空备注直接返回。其他标题按顺序传给各个匹配的转换器 |
| `categoryResolvers` | `resolve(input)` | 接受原始商品分类、名称、作者、标签、分级、网址、商品编号和完整分类路径列表。采用第一个非空结果 |
| `fileDropHandlers` | `{ host, destination, paths }` + 可选 `hint` | 统一外部文件拖放路由器；`handle` 同步返回 `true` 表示接管，`false` 交给下一个，全部放行则走 Core 默认新建/追加 |
| `discoverySummary` | `format(scan)` | 顶栏「新发现」徽章摘要文案（取首个匹配项） |
| `discoveryWorkbenches` | `WorkbenchProps & HostProps` + `canHandle(scan)` | 「新发现」抽屉工作台（取首个 `canHandle(scan)` 为真的实现，否则回退 Core 默认列表） |

### 规则脚本

两个扩展都通过 `settingsSections` 提供独立开关和直接展开的 `RuleScriptEditor`。`cardTitleTransforms` 与 `categoryResolvers` 可提供 `subscribe(listener)`，返回取消订阅函数。保存时通知已挂载的消费者。未编译时不显示对应设置，也不清除本机偏好。

脚本按行解析，空行与以 `#` 开头的注释行跳过。正则标志仅支持 `i`、`u`。试运行仅使用编辑区草稿和示例数据，不发网络请求、不创建目录。语法错误会显示行号并阻止应用，已保存的无效脚本在读取时回退内置默认值。「恢复默认」先重置草稿，再点「应用」保存。

**标题净化**沿用 `cleanTitle` 开关，脚本保存在 `titleCleanerScript`。默认脚本见 `src/extensions/title-cleaner/cleaner.ts`。空白、符号和中日韩文字与拉丁字母或数字的交界处分词，保留词内连字符、撇号、小数点、& 和紧贴的百分号。成对括号递归分词，未闭合的开括号只分隔正文。`drop non-latin` 删除不含拉丁字母的词。`exact:` 和 `contains:` 忽略大小写。`bracket:` 匹配已经清洗过的整组括号内容。无连续两个拉丁字母或含中日韩文字的原名清洗后仅剩括号时回退原名。

在默认脚本后追加下列规则，可过滤指定促销词和括号说明。

~~~text
drop exact:promo
drop contains:discount
drop bracket:/^limited edition$/i
~~~

**自动分类**通过 `autoCategoryEnabled` 和 `autoCategoryScript` 保存偏好。默认脚本见 `src/extensions/auto-category/resolver.ts`。支持 `category`、`name`、`author`、`tag`（任一标签）、`url`、`adult`（true/false）。`=` 和 `~` 分别表示忽略大小写的精确匹配和包含匹配。正则直接跟在字段后。多条件用 `&&` 连接，首条匹配生效，建议把自定义规则放在默认规则之前。

~~~text
tag = "Hair" && name /luna/i => Clothing/Hair
author ~ Studio && adult = false => Studio/{category}
* => {category_no_3d}
~~~

目标用 `/` 划分子目录。`{category}` 保留原分类名，`{category_no_3d}` 先去掉 `3D ` 前缀。原分类中的斜杠转为 ` & `，无效分类值回退 `Other`。每段替换 Windows 非法字符，拒绝空段、点目录、设备名和保留文件名。优先复用库中大小写无关的完整路径。手选分类（含根目录）始终优先，单件纳管默认留在原父目录，新发现批量纳管优先推荐分类，其他导入无推荐时沿用当前分类。

### 5.3 典型扩展开发示例

#### 示例 A：向资产卡片与分类右键菜单添加操作
```ts
import { FileJson, FolderCheck } from "lucide-react";
import { defineExtension } from "../../core/extension";

export default defineExtension({
  id: "meta-tools",
  assetContextMenu: [{
    id: "meta-tools:copy-rel",
    group: "extension",
    order: 20,
    label: "查看相对路径",
    Icon: FileJson,
    when: ({ host }) => !host.busy,
    action: ({ host, asset }) => host.notify(asset.rel_path, { kind: "toast" }),
  }],
  categoryContextMenu: [{
    id: "meta-tools:inspect-cat",
    group: "extension",
    order: 20,
    label: "检查该分类",
    Icon: FolderCheck,
    when: ({ empty }) => !empty,
    action: ({ host, path }) => host.openModal("meta-tools:report", { path }),
  }],
});
```

#### 示例 B：新增第 N 种自定义导入方式（`ImportMethodSpec`）
`CreateAssetModal` 自动托管顶部自适应 `SegmentedControl`、文件拖放与浏览来源区、版本源点选与 `api.version()` 检测、回收源文件开关、目标分类选择器与底部提交栏。新方式只需关注自身输入区与提交逻辑：

```tsx
import { useState } from "react";
import { defineExtension, type ImportContext } from "../../core/extension";

function CustomUrlInput({ host }: ImportContext) {
  const [link, setLink] = useState("");
  return <label className="field">外部来源链接
    <input value={link} onChange={e => setLink(e.target.value)} disabled={host.busy} placeholder="https://..." />
  </label>;
}

export default defineExtension({
  id: "custom-source",
  importMethods: [{
    id: "custom-source:link",
    order: 25,               // 排在内置 booth-link(20) 与 manual(30) 之间
    label: "自定义来源",
    title: "自定义来源导入",
    submitLabel: "导入",
    supportsAdopt: false,    // 仅外部导入显示；原地纳管时自动隐藏
    Component: CustomUrlInput,
    ready: ctx => !ctx.detecting && ctx.sources.length > 0,
    async submit(ctx) {
      return ctx.host.api.create({
        name: "示例资源",
        author: "", version: ctx.defaults.version ?? "", published_at: "",
        is_adult: false, tags: [], url: "", alias: "", description: "",
        category_rel_path: ctx.target,
        sources: ctx.sources,
        delete_sources: !ctx.existing && ctx.deleteSources,
      });
    },
  }],
});
```

#### 示例 C：接入外部文件拖放分流（`FileDropHandler`）
```ts
import { defineExtension } from "../../core/extension";

export default defineExtension({
  id: "batch-drop",
  fileDropHandlers: [{
    id: "batch-drop:multi",
    order: 10,
    hint: "松开以进入自定义批量处理",
    when: ({ destination, paths }) => destination === "main" && paths.length >= 2,
    handle({ host, paths }) {
      host.openModal("batch-drop:modal", { paths });
      return true;
    },
  }],
});
```
> 若从批量弹窗提供「返回单件导入」，务必调用 `host.openCreate({ sources, category, forceSingle: true })`，以抑制新建弹窗内 `importSourceControls` 的自动二次升级。

---

## 6. 统一 UI 模块化规范（`src/ui/`）

为保证在任意模块开关组合下界面风格、间距、暗黑模式与响应式布局高度一致，扩展 UI 必须遵循以下规范：

1. **优先复用 `src/ui/` 原语**（`src/ui/index.tsx`）：
   - 对话框：`Modal`（支持 `size="default" | "wide"`，底层统一原生 `<dialog>.showModal()`）；
   - 右键菜单：`ContextMenu` + `MenuGroups`（自动边界防溢出与分组分隔线）；
   - 模式切换：`SegmentedControl`（基于 `grid-auto-flow: column` 自动均分任意项数，少于 2 项自动隐藏）；
   - 设置与折叠：`SettingsSection`、`ToggleRow`、`DisclosureCard`；
   - 脚本编辑器 `RuleScriptEditor` 直接展示标题、说明、等宽编辑区、校验提示、预览与操作栏，由调用方提供 `parse`、`preview`、`save` 和默认文本。
   - 状态与进度：`StatusBanner`（支持 `error` 态）、`ProgressPanel`、`EmptyState`、`ActionBar`、`useClipboard`。
2. **禁止裸写非规范样式与硬编码色值**：
   - 所有颜色、圆角、边框与阴影必须绑定 `src/styles.css` 与 `src/ui/primitives.css` 的 CSS 变量，确保 **5 套双模式配色**（`forest`、`teal`、`ocean`、`iris`、`amber`）在浅色/暗色下文字对比度均达标（`> 4.5:1`）。
   - 扩展专属样式文件放于 `src/extensions/<id>/*.css` 并由该扩展的 `index.ts` 直接导入，严禁写入 `src/styles.css`；`src/main.tsx` 保持先加载全局样式再渲染 `App`，锁定 Tailwind v4 层叠顺序。
3. **零空槽与无死文案**：
   - 扩展关闭或条件不满足时，不得留下空白容器、多余分隔线或“请开启某模块后使用”的失效引导文案。
4. **桌面原生红线**：
   - 不得新增第二个 `getCurrentWebview().onDragDropEvent` 监听（统一走 `fileDropHandlers`）；
   - 不得破坏内部卡片 Pointer Events + `data-drop-category` 拖放机制。

---

## 7. Rust 后端扩展规范（`src-tauri/src/`）

### 7.1 注册与启动

在 `src-tauri/Cargo.toml` 的 `[features]` 中声明新特性和依赖关系，加入默认集合 `extensions`。扩展专用 crate 标记为 `optional = true`，用 `dep:<crate>` 绑定到需要它的特性。

- `extensions/mod.rs` 按特性加载子模块。通过 `extensions::configure(builder)` 注册共享状态，例如批量任务的 `BatchControl`。关闭全部扩展时原样返回 builder。
- 在 `main.rs` 的 `tauri::generate_handler![]` 中逐条用 `#[cfg(feature = "<id>")]` 注册扩展命令。保留已有命令名、参数和返回结构。其余启动和扫描代码通过统一入口调用扩展，无需判断具体特性。

### 7.2 Rust CoreHost 与库锁

`host.rs` 以函数提供统一入口。`Backend<'_>` 是 Tauri 注入的共享状态，统一入口将错误链格式化为字符串，返回 `Reply<T>`。

| 入口 | 适用场景 |
| --- | --- |
| `run_store(state, f)` | 命令已经取得 `Backend`，在锁内执行 `f(&Store)` |
| `with_store(&app, f)` | 从 `AppHandle` 获取同一把锁。需要带出库快照时用 `store.library_for(expected_root)` |
| `with_library(&app, expected_root, f)` | 在锁内重新加载当前库并校验根路径，匹配后执行 `f(&Store, &mut Library)` |

不要在回调里重复获取库锁。批量操作先在锁内预扫，再释放锁请求商品和图片，逐项提交时用 `with_library` 复核库与目标。批量纳管还会核对规范化根路径。库内相对路径统一用 `/` 分段，交给 Core 逐段校验。保留 Windows 扩展路径原有分隔符。批量读取应设置超时和协作式取消，例如 `batch_clues` 共用 30 秒预算并响应 `cancel-batch-clues`。

### 7.3 数据与历史原地纳管

- 新扩展通过 `Store::extension_data_dir(id)` 获取 `<data>/extensions/<id>`，按需创建。ID 长度为 1 至 64，仅用 ASCII 小写字母、数字、连字符和下划线，首字符不能为连字符，避开 Windows 保留名。历史目录用 `Store::scoped_data_dir(name)` 校验单段名称，禁止占用 `config.toml`、`tree_index.json` 或 `extensions`。旧任务继续使用 `<data>/tasks/<sha256>/<id>.json`。
- `Library::check_adoptable_dir(rel)` 校验待纳管目录、忽略项、链接和嵌套标记。扩展再检查商品编号等业务条件。`adopt_dir_in_place(rel, fields)` 在提交时重新校验，保护已有封面，未指定版本时自动识别。Core 统一通过 `metadata::write` 写入，编辑已有 TOML 时用 `DocumentMut` 保留注释和未知字段。下次扫描将新资源纳入索引。
- `InPlaceAsset` 返回目录、描述文件及本次新增的封面名和路径，任务据此记录指纹。撤销用 `unadopt_dir_in_place(rel, cover_name, verify)`。Core 验证路径并调用扩展提供的指纹回调，通过后才更新索引并删除任务创建的文件。删除封面失败时按原字节恢复描述文件并尝试恢复索引。扩展不得直接改写资源、索引或访问 Store 内部路径。

### 7.4 组合扫描策略

`extensions::scan_policy(regroup)` 为刷新和批量纳管预扫提供同一套策略。`Library::scan_with` 负责磁盘访问和遍历预算，`ScanPolicy` 回调只查看路径和内存数据。纯 Core 使用空策略 `()`。多个策略按优先级组成 `(A, B)`，也可继续嵌套。`PROBE_DEPTH` 取最大值，`folder_id` 取从左到右第一个有效结果，`boundary`、`regroup` 和 `single_package` 只需任一策略命中。

---

## 8. 新增一个完整扩展模块的 Checklist

按以下 8 步核对，缺一不可：

- [ ] **1. 确认边界与依赖**：确认模块仅依赖 Core 或已有扩展的合法 DAG，所有磁盘/元数据变更均经由 Core 标准接口完成，不绕过 Core 更改文件结构标准，严守所见即所得与纯 Core 双向兼容。
- [ ] **2. 创建前端扩展目录**：新增 `src/extensions/<id>/index.ts`（默认导出 `defineExtension(...)`）、`api.ts`（如有 IPC）、`service.ts`（如对外提供可选服务）及扩展样式。
- [ ] **3. 登记构建清单与类型**：更新 `scripts/modules.mjs` 的 `modules` 表（`requires`、`entry`、可选 `rust: false` 与 `service`）与 `src/virtual-modules.d.ts`。
- [ ] **4. 接入 Rust 后端（如需要）**：在 `src-tauri/src/extensions/` 实现逻辑与命令，更新 `src-tauri/Cargo.toml` `[features]`、`src-tauri/src/main.rs` 的 `generate_handler![]` 与 `src-tauri/build.rs` 扩展白名单。
- [ ] **5. 遵守 UI 与无损规范**：复用 `src/ui/` 原语与主题 Token，确认关闭扩展时无空槽、无残留数据损坏。
- [ ] **6. 补齐边界与功能单测**：更新 `tests/modules.test.mjs`、`tests/extensionBoundaries.test.mjs`、模块纯逻辑单测及 Rust 单元测试。
- [ ] **7. 更新产物审计**：在 `scripts/audit-modules.mjs` 中补充新模块的专属标记断言，验证关闭时零泄漏、开启时全命中。
- [ ] **8. 执行全套最小检查并同步文档**：
  ```powershell
  pnpm exec tsc --noEmit
  node --test tests/*.test.mjs
  foreach ($preset in "core","lite","standalone","full") {
      pnpm build:modules $preset
      node scripts/audit-modules.mjs --web $preset
  }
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
  如涉及桌面构建或新增特性，补跑对应组合的 `pnpm desktop:build <组合>` 与 `node scripts/audit-modules.mjs`，最后恢复 `full` 构建并在 `docs/DEVELOPMENT.md` 同步架构说明。
