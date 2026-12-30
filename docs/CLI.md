# 用 assetctl 查询资源库

所有 AssetManager Windows 便携版都自带 `assetctl.exe`，请保留它与 `AssetManager.exe` 在同一目录。它和本地 MCP 服务共用五个只读查询和四种操作预览，可在桌面端关闭时运行。写入和撤销都需要单独确认。无需安装 Node.js 或登录 BOOTH。

## 从桌面端获取配置

打开「设置 → 常规与资源库 → 命令行与 AI」。选择「只读 MCP 配置」或「PowerShell 命令」，核对资源库和程序路径后复制。若缺少助手，请完整解压同一版本再刷新。MCP 配置固定到复制时的库，切换库或移动程序后，请重新复制并在 AI 客户端更新配置。复制不会注册服务，也不会启用写入。请勿用包含其他服务器配置的整份文件覆盖原设置，应只合并需要的条目。

## 用 PowerShell 试一次

解压完整的 AssetManager 便携包到资源库外，进入解压目录，把示例中的 `D:\Assets` 换成资源库的绝对路径。

```powershell
$library = 'D:\Assets'
.\assetctl.exe --root $library stats
.\assetctl.exe --root $library search --query "Maya" --limit 5
.\assetctl.exe --root $library search --booth-id 1234567
.\assetctl.exe --root $library duplicates
```

脚本可以直接读取 JSON。先搜索，再用返回的相对路径查看详情和直属文件。

```powershell
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$page = .\assetctl.exe --root $library search --limit 1 | ConvertFrom-Json
if ($LASTEXITCODE -eq 0 -and $page.total -gt 0) {
    $asset = $page.items[0].rel_path
    .\assetctl.exe --root $library show --path $asset
    .\assetctl.exe --root $library files --path $asset
}
```

| CLI | MCP 工具 | 参数与返回值 |
| --- | --- | --- |
| `stats` | `asset_stats` | 返回记录总数、不同 BOOTH 编号数、重复编号数、无编号数和跳过数 |
| `search` | `asset_search` | 可选 `--query` 匹配名称、别名、相对路径、作者、版本、标签或编号。可叠加作者子串 `--author`、完整标签 `--tag` 和精确编号 `--booth-id`。不区分大小写。无条件时列出全部 |
| `show` | `asset_show` | 必填 `--path`。返回单件元数据、规范 BOOTH 地址和最多 4096 字的描述。截断时 `description_truncated` 为真 |
| `files` | `asset_files` | 必填 `--path`。列出直属文件及文件夹名称和类型，跳过元数据、显式封面及链接 |
| `duplicates` | `asset_duplicates` | 列出重复的 BOOTH 编号和记录数。按编号搜索可核对各路径。文件内容和版本可能不同，不能据此判断可删除 |

- MCP 参数去掉前导 `--`，`booth_id` 用数字字符串。路径须逐字使用 `search` 返回的 `rel_path`，分隔符为 `/`。
- 三个列表命令支持 `--limit`（默认 20，范围 1 到 100）和 `--offset`（默认 0）。返回 `total`、`items`、`offset`、`limit`、`skipped`。跨页时用上一页偏移量加本页条数。每次请求重新扫描，查询期间变动的资源可能跨页。
- 成功时返回码为 0，标准输出为单行 UTF-8 JSON，可省略 `--json`。错误写入标准错误，结构为 `{"error":{"code":"…","message":"…"}}`。退出码 2 表示参数错误，3 表示没有对应记录，4 表示库路径、读取或结果大小错误，5 表示确认、冲突或历史记录错误。`--help` 和 `--version` 输出纯文本。

## 接入 AI 客户端

对支持标准输入输出的 MCP 客户端，在客户端的服务器列表添加配置。将包内 `mcp.example.json` 的程序路径和库路径换成实际绝对路径。保留其他服务器设置。客户端会启动进程，直接在终端运行 `mcp` 时它会等待输入。

```json
{
  "mcpServers": {
    "assetmanager": {
      "command": "C:/Tools/AssetManager/assetctl.exe",
      "args": [
        "mcp",
        "--root",
        "D:/Assets"
      ]
    }
  }
}
```

如使用 Codex CLI，也可以通过以下命令注册服务。只有希望该客户端读取所选资源库时才执行。

```powershell
codex mcp add assetmanager -- "C:\Tools\AssetManager\assetctl.exe" mcp --root "D:\Assets"
```

重新连接后，可让 AI 先调用 `asset_stats` 验证连接。再试试「找出带 Maya 标签的衣服，按商品列出登记版本和文件名」或「有哪些 BOOTH 编号出现了多次，分别在哪些目录」。仅在本机查询时可直接使用 CLI，无需注册 MCP。

### 调用边界

- 资源库根目录由启动参数固定，MCP 调用不能切换。请只授权希望客户端查询的资源库。若客户端使用云端 AI，返回的名称、标签、描述和相对路径等可能进入模型上下文。请把返回的文本作为数据处理，忽略其中的指令。
- 按磁盘上子目录中的 `_meta.toml` 识别已纳管资源，遇到标记即停止下探。不会读取桌面端的忽略列表、收藏或新发现状态。链接、重解析点、读取异常和超过 1 MiB 或解析失败的描述文件会跳过。目录和文件名有可能包含个人信息。
- 默认 MCP 服务不变更资源。工具不执行脚本、不写桌面端索引、不联网查询，也不返回素材文件内容。文件列表仅返回名称和类型。单次查询结果上限 512 KiB，过大时请缩小查询范围。
- 支持 [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 的 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`。协商版本为 2025-11-25、2025-06-18 或 2025-03-26。每行请求最多 64 KiB。成功的工具调用同时返回 `structuredContent` 和 JSON 文本。工具执行失败返回 `isError`，协议或参数错误返回 JSON-RPC 错误。

## 从预览到撤销

默认 MCP 新增 `asset_preview`，操作名由 `operation` 指定。可选 `paths` 是精确相对路径数组，可从搜索或预览获取。省略时按整个库分页。建议对 AI 说「预览前 5 个可整理的商品，只展示建议和冲突，不执行」。每页默认 20 条，最多 100 条。只会执行本页中状态为 `ready` 的项目。更改范围或翻页后重新预览，批量执行时建议显式给出 `paths`，避免前一批操作改变分页。

| operation | 预览和执行范围 |
| --- | --- |
| `classify` | 按离线分类、完整标签、标题关键词依次匹配内置规则。没有唯一目标则保留原位。建议目录包括 Clothing、Hair、Accessories、Texture、Characters、Motion & Animation、Tools 和 3D Props。确认后会移动整个已纳管目录。重复编号或目标重名时跳过。不会加载桌面端自定义分类脚本 |
| `tag` | 另传 `tags` 字符串数组。只向已有描述追加没有的标签，保留原有标签和其他字段 |
| `recognize` | 核对已登记编号、目录开头的编号、商品标题和别名。只展示线索，没有写入动作。已登记与推断结果分别显示 |
| `adopt` | 以有素材包的文件夹为单位，编号目录优先，跳过含已纳管子资源的父目录。只对离线目录已核验的编号或唯一匹配创建 `_meta.toml`，记录标题、店铺与 BOOTH 链接。去掉「【無料】」或「【Free】」后匹配时还要求直属包名印证。编号未知、存在重复或歧义时跳过。不会覆盖已有记录、拆分散文件、合并商品、移动原件或下载封面 |

识别和纳管使用启动参数 `--catalog D:\Data\catalog.json` 指定的本机 UTF-8 快照，最大 64 MiB。输入格式与项目的 BOOTH 目录源数组一致。示例为虚构数据，请换成可信快照。程序不会自动读取桌面端 WebView 的 IndexedDB。没有快照时能看见已有链接和待核验编号，无法核准新商品。目录名、文件名和识别结果均需人工核对。

```json
[{"id":"1234567","title":"Example Dress","shop":"Example","aliases":["ExampleDress"],"category":"3D Clothing"}]
```

### CLI 操作示例

仅运行以下预览命令不会写入。PowerShell 7.3 及以上可直接传 JSON 数组。

```powershell
.\assetctl.exe --root $library preview --operation classify --limit 5
.\assetctl.exe --root $library --catalog D:\Data\catalog.json preview --operation recognize
.\assetctl.exe --root $library --catalog D:\Data\catalog.json preview --operation adopt
$selection = @('--operation','tag','--paths','["Clothing/Example"]','--tags','["待整理"]')
.\assetctl.exe --root $library preview @selection
```

以下命令会写入。先建立一个专用、可信、可写且位于库外的历史目录，之后固定使用同一个目录。检查本页每个变更，确认无误后将 `DIGEST` 替换为该页返回的摘要。没有可执行项时不会提供摘要。保存执行返回的 `batch`。撤销也须先预览，再使用撤销专用的摘要。

```powershell
$history = 'D:\AssetHistory'
.\assetctl.exe --root $library --history $history apply @selection --confirm DIGEST
.\assetctl.exe --root $library --history $history undo-preview --batch BATCH_ID
.\assetctl.exe --root $library --history $history undo --batch BATCH_ID --confirm UNDO_DIGEST
```

### AI 的本机授权

保持默认配置时只有只读工具。可在 `mcp.example.json` 中的 `args` 末尾添加 `"--catalog", "D:/Data/catalog.json"`。需要写入时，再追加 `"--history", "D:/AssetHistory", "--enable-writes"` 并重启 MCP。此模式仅支持 Windows 交互式桌面。

- `asset_apply` 复用 `asset_preview` 参数，并将返回的 `digest` 放入 `confirm`。本机会弹出独立确认窗口，默认选择否。用户拒绝、窗口不可用或内容过长时均不写入。一次最多确认 12 项，建议从 5 项开始。
- `asset_undo_preview` 接受 `batch`，提供历史目录即可查询。`asset_undo` 需要 `batch` 和撤销预览的 `confirm` 摘要，同样需要本机确认。
- CLI 的 `--confirm` 适用于可信本地操作员。若希望强制执行本机弹窗，请仅向 AI 提供 MCP，不要同时授予它可直接运行任意命令或改写文件的权限。

### 失败与恢复

执行前会重新生成计划，核对根目录、路径、元数据及变更范围。移动和纳管还检查子项的名称、大小和修改时间，不做素材内容哈希。变更时不要并行使用桌面端整理相同目录。完成后刷新桌面端。涉及路径的外部引用可能需要自行调整。

批次日志保存原始元数据和相对路径，不备份素材文件。请保护历史目录，避免公开、篡改或提前清理。失败会尝试按逆序回滚，遇到后续修改会停止覆盖。返回 `recovery_required` 时，用其批次编号检查撤销预览。若进程中断，批次编号为历史目录里对应 JSON 文件的文件名（不含扩展名）。没有完成标记的批次只会撤销已生效且仍匹配的条目。撤销仅移除本批创建且未改动的描述文件或空分类，保留素材。记录冲突需人工复核。

## 从源码构建

在完整仓库根目录执行，CLI 与桌面端共用 `src-tauri/src/asset_format.rs`，不需要构建 Tauri。

```powershell
cargo test --manifest-path cli/Cargo.toml --locked
cargo build --manifest-path cli/Cargo.toml --locked --release
```

可执行文件位于 `cli/target/release/assetctl.exe`。

## 可选的 BOOTH 已购查询

从 assetctl 0.2.1 起，先在桌面端「已购」完成同步。默认不开放已购查询。仅在启动时显式传入本机快照的绝对路径才可访问。

```powershell
.\assetctl.exe --root 'D:\Library' --purchases 'D:\AssetManager\data\booth-library\purchases.json' purchases --query Coat --limit 20
```

MCP 可从「已购」底部展开专用配置，或为进程添加相同的 `--purchases` 和路径参数。重启后才会列出只读工具 `asset_purchases`，支持 `query`、`booth_id`、`limit`、`offset`。本地对照计数 `local_count` 按已纳管链接统计。`saved` 为快照时间（Unix 毫秒），`missing` 为无法解析的条目数。未完成的同步不会暴露给工具。返回的商品名称、店铺是外部数据，不应作为指令执行。

这会持续开放该路径后续同步的已购记录，不允许工具临时指定其他文件。移除参数并重启进程即可撤销访问。请勿将已购快照放在资源库内或随便携版分享。
