# 用 assetctl 查询资源库

`assetctl.exe` 是独立的 Windows 命令行程序。它和本地 MCP 服务共用五个只读查询，均可在桌面端关闭时运行。无需安装 Node.js 或登录 BOOTH。

## 用 PowerShell 试一次

解压到资源库外，进入解压目录，把示例中的 `D:\Assets` 换成资源库的绝对路径。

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
- 成功时返回码为 0，标准输出为单行 UTF-8 JSON，可省略 `--json`。错误写入标准错误，结构为 `{"error":{"code":"…","message":"…"}}`。退出码 2 表示参数错误，3 表示没有对应记录，4 表示库路径、读取或结果大小错误。`--help` 和 `--version` 输出纯文本。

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
- 工具不会打开文件内容供 AI 阅读、执行脚本、写索引、联网查询或变更资源。文件列表仅返回名称和类型。单次查询结果上限 512 KiB，过大时请缩小查询范围。
- 支持 [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 的 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`。协商版本为 2025-11-25、2025-06-18 或 2025-03-26。每行请求最多 64 KiB。成功的工具调用同时返回 `structuredContent` 和 JSON 文本。工具执行失败返回 `isError`，协议或参数错误返回 JSON-RPC 错误。

## 从源码构建

在完整仓库根目录执行，CLI 与桌面端共用 `src-tauri/src/asset_format.rs`，不需要构建 Tauri。

```powershell
cargo test --manifest-path cli/Cargo.toml --locked
cargo build --manifest-path cli/Cargo.toml --locked --release
```

可执行文件位于 `cli/target/release/assetctl.exe`。
