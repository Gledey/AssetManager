import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { FolderOpen, Monitor, Moon, Sun } from "lucide-react";
import { Modal, SegmentedControl, SettingsSection, ToggleRow } from "../ui";
import { settingsPages, type HostProps } from "./extension";
import { registry } from "./registry";
import { CliSettings } from "./CliSettings";

export const modes = [
  { value: "system", label: "跟随系统", Icon: Monitor },
  { value: "light", label: "浅色", Icon: Sun },
  { value: "dark", label: "暗色", Icon: Moon },
] as const;
export const palettes = [
  { value: "forest", label: "森绿", color: "#288669" },
  { value: "teal", label: "青蓝绿", color: "#107e87" },
  { value: "ocean", label: "静蓝", color: "#397bc2" },
  { value: "iris", label: "暮紫", color: "#8061bc" },
  { value: "amber", label: "暖琥珀", color: "#bb782c" },
] as const;
export type Theme = typeof modes[number]["value"];
export type Palette = typeof palettes[number]["value"];

interface Props extends HostProps {
  choose: () => void;
  clearIgnored: () => void;
  theme: Theme;
  setTheme: (value: Theme) => void;
  palette: Palette;
  setPalette: (value: Palette) => void;
  preferAlias: boolean;
  showCardTags: boolean;
  treeLines: boolean;
  setPreferAlias: (value: boolean) => void;
  setShowCardTags: (value: boolean) => void;
  setTreeLines: (value: boolean) => void;
  setDeleteSourceDefault: (value: boolean) => void;
}

function preference(key: string, update: (value: boolean) => void) {
  return (value: boolean) => {
    update(value);
    localStorage.setItem(key, String(value));
  };
}

export function SettingsModal({ host, choose, clearIgnored, theme, setTheme, palette, setPalette,
  preferAlias, setPreferAlias, showCardTags, setShowCardTags, treeLines, setTreeLines, setDeleteSourceDefault }: Props) {
  const { scan, busy, closeModal } = host;
  const prefix = useId();
  const [selected, setSelected] = useState("general");
  const { pages, active } = settingsPages(registry.settingsSections, { host }, selected);
  const [horizontal, setHorizontal] = useState(() => window.matchMedia("(max-width: 640px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px)");
    const resize = () => setHorizontal(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    if (selected !== active.id) setSelected(active.id);
  }, [selected, active.id]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = pages.length - 1;
    let next: number;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = last; break;
      case "ArrowUp": case "ArrowLeft": next = index ? index - 1 : last; break;
      case "ArrowDown": case "ArrowRight": next = index === last ? 0 : index + 1; break;
      default: return;
    }
    event.preventDefault();
    setSelected(pages[next].id);
    document.getElementById(prefix + "-tab-" + next)?.focus();
  }

  if (!scan) return null;
  return <Modal size="wide" title="设置" close={closeModal} busy={busy}>
    <div className="settings-layout">
      <div className="settings-tabs" role="tablist" aria-label="设置分类"
        aria-orientation={horizontal ? "horizontal" : "vertical"}>
        {pages.map((page, i) => <button type="button" key={page.id} role="tab" id={prefix + "-tab-" + i}
          aria-selected={active === page} aria-controls={prefix + "-pane-" + i} tabIndex={active === page ? 0 : -1}
          onClick={() => setSelected(page.id)} onKeyDown={event => navigate(event, i)}>
          {page.title}
        </button>)}
      </div>
      {/* Keep drafts, expanded disclosures and scroll positions while switching tabs. */}
      {pages.map(({ id, sections }, i) => <div key={id} role="tabpanel" className="settings-pane"
        id={prefix + "-pane-" + i} aria-labelledby={prefix + "-tab-" + i} tabIndex={0} hidden={id !== active.id}>
        {id === "general" && <>
          <SettingsSection title="当前资源库">
            <div className="settings-row">
              <p className="break-all">{scan.library_root}</p>
              <button className="outline-btn" disabled={busy} onClick={choose}><FolderOpen />切换库</button>
            </div>
            <div className="settings-row">
              <span>已忽略的未注册项 · {scan.ignored_count}</span>
              <button className="outline-btn" disabled={busy || !scan.ignored_count} onClick={clearIgnored}>清除忽略列表</button>
            </div>
          </SettingsSection>
          <CliSettings key={scan.library_root} exe={scan.cli_path} root={scan.library_root} />
          <SettingsSection title="导入设置">
            <ToggleRow checked={host.deleteSourceDefault} onChange={preference("deleteSourceDefault", setDeleteSourceDefault)}>
              导入后默认删除源资源（移入回收站）
            </ToggleRow>
          </SettingsSection>
        </>}
        {id === "appearance" && <>
          <SettingsSection title="主题模式">
            <SegmentedControl label="主题模式" options={modes.map(({ value, label, Icon }) => ({
              value, label: <><Icon />{label}</>,
            }))} value={theme} onChange={setTheme} />
            <h3 className="mt-5">配色方案</h3>
            <div className="palette-options" role="group" aria-label="配色方案">
              {palettes.map(({ value, label, color }) =>
                <button key={value} aria-pressed={palette === value} onClick={() => setPalette(value)}>
                  <span aria-hidden="true" style={{ backgroundColor: color }} />{label}
                </button>)}
            </div>
          </SettingsSection>
          <SettingsSection title="界面显示">
            <ToggleRow checked={preferAlias} onChange={preference("preferAlias", setPreferAlias)}>卡片优先显示备注名</ToggleRow>
            <ToggleRow checked={showCardTags} onChange={preference("showCardTags", setShowCardTags)}>卡片显示标签</ToggleRow>
            <ToggleRow checked={treeLines} onChange={preference("treeLines", setTreeLines)}>树状指示线</ToggleRow>
          </SettingsSection>
        </>}
        {sections.map(({ id, Component }) => <Component key={id} host={host}/>)}
      </div>)}
    </div>
  </Modal>;
}
