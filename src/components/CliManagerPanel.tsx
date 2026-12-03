import { CircleHelp, Copy, FileCog, FolderOpen, Search, SquareTerminal, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { LocalCliScanResult, LocalCliTool, LocalConfigFile } from '../shared/types';
import { getErrorMessage } from '../shared/uiUtils';

interface CliManagerPanelProps {
  scanResult: LocalCliScanResult;
  loading: boolean;
  onChecked: (scan: LocalCliScanResult) => void;
  setNotice: (message: string) => void;
}

export default function CliManagerPanel(props: CliManagerPanelProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'installed' | 'missing'>('all');
  const [selectedTool, setSelectedTool] = useState<LocalCliTool | null>(null);
  const [configContent, setConfigContent] = useState('');
  const [configLoading, setConfigLoading] = useState(false);
  const [npmHelp, setNpmHelp] = useState(false);
  const [operation, setOperation] = useState('');
  const [feedback, setFeedback] = useState('');
  const busy = props.loading || Boolean(operation);
  const npm = props.scanResult.tools.find(tool => tool.id === 'npm');

  const installedCount = props.scanResult.tools.filter((tool) => tool.installed).length;
  const visibleTools = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return props.scanResult.tools.filter((tool) => {
      if (statusFilter === 'installed' && !tool.installed) return false;
      if (statusFilter === 'missing' && tool.installed) return false;
      if (!normalizedQuery) return true;
      return `${tool.name} ${tool.command} ${tool.version ?? ''} ${tool.executablePath ?? ''}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [props.scanResult.tools, query, statusFilter]);

  async function checkAll() {
    setOperation('正在扫描本机 CLI 并检查版本…');
    setFeedback('');
    try {
      const scan = await getApi().checkLocalCliVersions();
      props.onChecked(scan);
      const checked = scan.tools.filter(tool => tool.installed);
      setFeedback(scan.versionCheckSkipped === 'offline'
        ? `已扫描到 ${checked.length} 个已安装工具。离线模式下仅显示本机版本。`
        : `已检查 ${checked.length} 个已安装工具，${checked.filter(tool => tool.update?.status === 'available').length} 个可升级，${checked.filter(tool => tool.update?.status === 'unknown').length} 个未能确认版本。`);
    } catch (error) {
      setFeedback(getErrorMessage(error));
    } finally { setOperation(''); }
  }

  async function upgrade(tool: LocalCliTool) {
    if (!tool.version || !tool.update?.latest || !tool.executablePath) return;
    setOperation(`正在处理 ${tool.name} 升级…`);
    setFeedback('');
    try {
      const done = await getApi().upgradeLocalCli(tool.id, tool.version, tool.update.latest, tool.executablePath);
      if (done) props.onChecked(await getApi().checkLocalCliVersions());
      setFeedback(done ? `${tool.name} 已升级至 ${tool.update.latest}` : '已取消升级');
    } catch (error) {
      setFeedback(getErrorMessage(error));
    } finally { setOperation(''); }
  }

  async function viewConfigs(tool: LocalCliTool) {
    const files = tool.configFiles.filter((file) => file.exists);
    if (files.length === 0) return;
    setSelectedTool(tool);
    setConfigContent('');
    setConfigLoading(true);
    try {
      const sections = await Promise.all(
        files.map(async (file) => `# ${file.label}\n# ${file.path}\n\n${await getApi().readLocalConfig(file.path)}`)
      );
      setConfigContent(sections.join('\n\n========================================\n\n'));
    } catch (error) {
      setConfigContent(`配置读取失败：${getErrorMessage(error)}`);
    } finally {
      setConfigLoading(false);
    }
  }

  async function revealResource(resourcePath: string, label: string) {
    try {
      await getApi().revealLocalResource(resourcePath);
      props.setNotice(`已在资源管理器中定位：${label}`);
    } catch (error) {
      props.setNotice(`定位失败：${getErrorMessage(error)}`);
    }
  }

  async function copyConfig() {
    if (!selectedTool || !configContent) return;
    await getApi().copyText(configContent);
    props.setNotice(`已复制脱敏配置：${selectedTool.name}`);
  }

  return (
    <div className="stack local-tools-panel">
      <section className="panel">
        <div className="panel-header compact">
          <div>
            <h3>本机工具</h3>
            <p>{props.loading ? '正在读取命令与版本...' : `已安装 ${installedCount} / ${props.scanResult.tools.length} 个`}</p>
          </div>
          <div className="local-tool-actions">
            <button className="button secondary" aria-expanded={npmHelp} onClick={() => setNpmHelp(!npmHelp)}><CircleHelp size={15} />npm 说明</button>
            <button className="button primary" disabled={busy} onClick={() => void checkAll()}>扫描并检查版本</button>
          </div>
        </div>
        {npmHelp && <section className="cli-npm-help" aria-label="npm 说明">
          <h4>本机 npm 版本 · {props.loading ? '读取中…' : npm?.version || (npm?.installed ? '读取失败' : '未发现')}</h4>
          <dl className="cli-command-list">
            <div><dt>查看 npm 版本</dt><dd><code>npm --version</code></dd></div>
            <div><dt>查询 npm 最新版本</dt><dd><code>npm view npm version</code></dd></div>
            <div><dt>列出全局包</dt><dd><code>npm ls --global --depth=0</code></dd></div>
            <div><dt>检查全局包更新</dt><dd><code>npm outdated --global</code></dd></div>
            <div><dt>查询包的最新版本</dt><dd><code>npm view &lt;包名&gt; version</code></dd></div>
            <div><dt>升级到指定版本</dt><dd><code>npm install --global &lt;包名&gt;@&lt;版本&gt;</code></dd></div>
          </dl>
          <h4>在独立 CLI 目录扫描（Windows）</h4>
          <dl className="cli-command-list">
            <div><dt>扫描本机工具</dt><dd><code>.\scan-cli.cmd scan</code></dd></div>
            <div><dt>查询版本并保存结果</dt><dd><code>.\scan-cli.cmd check --format json &gt; cli-versions.json</code></dd></div>
          </dl>
        </section>}
        {(operation || feedback) && <p role="status">{operation || feedback}</p>}
        <div className="local-tools-toolbar">
          <label className="search-box">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索 CLI、版本或路径" />
          </label>
          <div className="local-tools-filters">
            <button className={statusFilter === 'all' ? 'active' : ''} onClick={() => setStatusFilter('all')}>全部</button>
            <button className={statusFilter === 'installed' ? 'active' : ''} onClick={() => setStatusFilter('installed')}>已安装 {installedCount}</button>
            <button className={statusFilter === 'missing' ? 'active' : ''} onClick={() => setStatusFilter('missing')}>未发现</button>
          </div>
        </div>

        <div className="cli-tool-grid">
          {visibleTools.map((tool) => {
            const availableConfigs = tool.configFiles.filter((file) => file.exists);
            return (
              <article className={`cli-tool-card ${tool.installed ? 'installed' : 'missing'}`} key={tool.id}>
                <div className="cli-tool-heading">
                  <span><SquareTerminal size={18} /></span>
                  <div>
                    <strong>{tool.name}</strong>
                    <code>{tool.command}</code>
                  </div>
                  <em>{tool.installed ? '已安装' : '未发现'}</em>
                </div>
                <dl className="local-tool-details">
                  <div><dt>版本</dt><dd>{tool.version ?? '—'}</dd></div>
                  {tool.update && <div><dt>版本检查</dt><dd title={tool.update.message}>
                    {{ current: '已是最新', ahead: '本机版本较新', available: '可升级', unknown: '未能确认' }[tool.update.status]}
                    {tool.update.latest && ` · ${tool.update.latest}`}{tool.update.message && ` · ${tool.update.message}`}
                  </dd></div>}
                  <div><dt>程序路径</dt><dd title={tool.executablePath}>{tool.executablePath ?? '未在 PATH 中发现'}</dd></div>
                  <div><dt>配置文件</dt><dd>{availableConfigs.length > 0 ? availableConfigs.map((file) => file.label).join('、') : '未发现'}</dd></div>
                </dl>
                <div className="local-tool-actions">
                  {tool.update?.status === 'available' && (tool.update.npmPackage
                    ? <button className="button small primary" disabled={busy} onClick={() => void upgrade(tool)}>升级到 {tool.update.latest}</button>
                    : <button className="button small secondary" disabled={busy} onClick={() => void getApi().openExternalUrl(tool.update!.officialUrl).catch(error => setFeedback(getErrorMessage(error)))}>打开官方升级说明</button>)}
                  <button className="button small secondary" disabled={availableConfigs.length === 0} onClick={() => void viewConfigs(tool)}>
                    <FileCog size={14} />查看配置
                  </button>
                  <button className="button small secondary" disabled={!tool.executablePath} onClick={() => tool.executablePath && void revealResource(tool.executablePath, tool.name)}>
                    <FolderOpen size={14} />打开程序位置
                  </button>
                  <button className="button small secondary" disabled={availableConfigs.length === 0} onClick={() => availableConfigs[0] && void revealResource(availableConfigs[0].path, availableConfigs[0].label)}>
                    <FolderOpen size={14} />打开配置位置
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {selectedTool && (
        <div className="dialog-backdrop" onMouseDown={() => setSelectedTool(null)}>
          <section className="module-dialog local-config-dialog" onMouseDown={(event) => event.stopPropagation()}>
            <div className="dialog-header">
              <div><h3>{selectedTool.name} 配置</h3><p>敏感字段已自动脱敏</p></div>
              <button className="icon-button" title="关闭" onClick={() => setSelectedTool(null)}><X size={18} /></button>
            </div>
            <ConfigFileLinks files={selectedTool.configFiles.filter((file) => file.exists)} onReveal={revealResource} />
            <pre className="local-config-content">{configLoading ? '加载中...' : configContent}</pre>
            <div className="dialog-actions">
              <button className="button primary" disabled={configLoading} onClick={() => void copyConfig()}><Copy size={15} />复制脱敏配置</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function ConfigFileLinks(props: { files: LocalConfigFile[]; onReveal: (path: string, label: string) => Promise<void> }) {
  return (
    <div className="config-file-links">
      {props.files.map((file) => (
        <button key={file.id} onClick={() => void props.onReveal(file.path, file.label)}>
          <FolderOpen size={13} /><span>{file.label}</span><code>{file.path}</code>
        </button>
      ))}
    </div>
  );
}

function getApi() {
  if (!window.skillsManager) throw new Error('桌面能力不可用：请在 Electron 应用中使用完整功能');
  return window.skillsManager;
}
