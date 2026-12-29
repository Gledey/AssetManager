import { useRef, useState } from "react";
import { Copy } from "lucide-react";
import { SegmentedControl, SettingsSection } from "../ui";
import { cliConfig } from "./cliConfig";

const options = [
  { value: "mcp", label: "只读 MCP 配置" },
  { value: "powershell", label: "PowerShell 命令" },
] as const;

export function CliSettings({ exe, root }: { exe?: string; root: string }) {
  const config = cliConfig(exe, root);
  const [mode, setMode] = useState<"mcp" | "powershell">("mcp");
  const [notice, setNotice] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);

  async function copy() {
    const target = field.current;
    if (!target) return;
    const text = target.value;
    try {
      await navigator.clipboard.writeText(text);
      if (target.value === text) setNotice("已复制");
    } catch {
      if (target.value !== text) return;
      target.select();
      setNotice("已选中文本，请按 Ctrl+C 复制");
    }
  }

  return <SettingsSection title="命令行与 AI">
    {config ? <>
      <SegmentedControl label="接入方式" value={mode} options={options}
        onChange={value => { setMode(value); setNotice(""); }} />
      <p className="mt-2 text-xs muted">{mode === "mcp"
        ? "将配置合并到 AI 客户端，允许查询和预览当前库。切换库或移动程序后需要重新复制。"
        : "在 PowerShell 中运行，查看当前库的资源和商品数量。桌面端关闭后仍可使用。"}</p>
      <textarea className="mt-2 w-full font-mono text-xs" readOnly spellCheck={false}
        ref={field} aria-label="接入内容" rows={mode === "mcp" ? 7 : 3} value={config[mode]} />
      <div className="settings-row">
        <span role="status" className="muted">{notice || "更多用法见程序目录中的 docs/CLI.md"}</span>
        <button type="button" className="outline-btn shrink-0" onClick={copy}>
          <Copy />{mode === "mcp" ? "复制配置" : "复制命令"}
        </button>
      </div>
    </> : <p className="text-sm muted">未找到配套的 assetctl.exe。请完整解压便携包，将它和 AssetManager.exe 放在同一目录，然后刷新。</p>}
  </SettingsSection>;
}
