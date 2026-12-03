import { useEffect, useState } from 'react';
import { AppWindow, ArrowRight, FolderOpen, Import, Play, Plus, ScanLine } from 'lucide-react';
import type { AdaptKind, AdaptReport, DesktopAiApp } from '../shared/aiApps';
import { getErrorMessage } from '../shared/uiUtils';

const kinds: AdaptKind[] = ['Agent', '提示词', 'MCP', 'Skills'];

export default function AiAppsPanel() {
  const api = window.skillsManager;
  const [apps, setApps] = useState<DesktopAiApp[]>([]);
  const [busy, setBusy] = useState(api ? '正在读取应用列表…' : '');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [report, setReport] = useState<AdaptReport | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [completed, setCompleted] = useState(false);
  useEffect(() => {
    let active = true;
    if (api) api.listAiApps().then(list => { if (active) setApps(list); })
      .catch(e => { if (active) setError(getErrorMessage(e)); })
      .finally(() => { if (active) setBusy(''); });
    return () => { active = false; };
  }, [api]);

  async function run(label: string, operation: () => Promise<void>) {
    if (!api || busy) return;
    setBusy(label); setMessage(''); setError('');
    try { await operation(); }
    catch (e) { setError(getErrorMessage(e)); }
    finally { setBusy(''); }
  }
  function preview(choose: boolean | 'user' = false, destination?: 'global' | 'workspace' | 'choose-workspace') {
    return run('正在预览可导入资源…', async () => {
      const next = await api!.previewWorkBuddy(choose, destination ?? (report ? report.workspace ? 'workspace' : 'global' : undefined)).catch(e => {
        setReport(null); setSelected([]); throw e;
      });
      if (!next) return;
      setReport(next); setCompleted(false);
      setSelected(next.items.filter(item => item.status === '待导入').map(item => item.id));
    });
  }
  function apply() {
    if (!report) return;
    return run(report.workspace ? '正在复制到工作目录…' : '正在导入所选资源…', async () => {
      const next = await api!.importWorkBuddy(selected, report.target, report.source);
      setReport(next); setCompleted(true); setSelected([]);
    });
  }
  const disabled = !api || Boolean(busy);
  return <div className="stack ai-apps-panel">
    <section className="panel">
      <div className="panel-header">
        <div><h3>应用列表 <small>{apps.length}</small></h3><p>扫描本机已安装的 AI 工具，也可以手动选择应用。</p></div>
        <div className="ai-app-actions">
          <button className="button ghost" disabled={disabled} onClick={() => void run('正在选择应用…', async () => {
            const next = await api!.addAiApp();
            if (next) { setApps(next); setMessage('应用已加入列表'); }
          })}><Plus size={16}/>手动添加</button>
          <button className="button primary" disabled={disabled} onClick={() => void run('正在扫描本机应用…', async () => {
            const next = await api!.scanAiApps(); setApps(next.apps);
            setMessage(next.warning ?? `扫描完成，列表中有 ${next.apps.length} 个应用`);
          })}><ScanLine size={16}/>一键扫描</button>
        </div>
      </div>
      {apps.length ? <div className="ai-app-table"><table><thead><tr><th>工具</th><th>安装路径</th><th>操作</th></tr></thead>
        <tbody>{apps.map(app => <tr key={app.id}><td><strong>{app.name}</strong><small>{app.source}</small></td>
          <td><code>{app.installPath}</code></td><td><div className="ai-app-actions">
            <button className="button small secondary" disabled={disabled} aria-label={'启动 ' + app.name} onClick={() => void run('正在启动应用…', async () => {
              await api!.openAiApp(app.id, 'launch'); setMessage('已请求启动 ' + app.name);
            })}><Play size={14}/>启动</button>
            <button className="button small ghost" disabled={disabled} aria-label={'定位 ' + app.name} onClick={() => void run('正在打开目录…', async () => {
              await api!.openAiApp(app.id, 'reveal');
            })}><FolderOpen size={14}/>打开目录</button>
          </div></td></tr>)}</tbody></table></div>
        : <div className="ai-app-empty"><AppWindow size={25}/><strong>{busy || '暂无已添加的应用'}</strong>
          <span>{api ? '可扫描 Codex、WorkBuddy 和 Cockpit Tools，其他应用可手动添加。' : '请在桌面版中扫描和启动本机应用。'}</span></div>}
    </section>
    <section className="panel">
      <div className="panel-header"><div><h3>一键适配</h3><p>选择要迁移的资源，已有同名项会自动跳过。</p></div>
        <div className="ai-app-actions">
          <button className="button secondary" disabled={disabled} onClick={() => void preview(true)}><FolderOpen size={15}/>选择来源项目</button>
          <button className="button ghost" disabled={disabled} onClick={() => void preview('user')}>使用用户级配置</button>
        </div></div>
      <div className="ai-app-route"><strong>Codex</strong><ArrowRight size={18}/><strong>WorkBuddy</strong></div>
      <div className="ai-app-actions ai-import-submit" role="group" aria-label="适配目标">
        <span>目标位置</span>
        <button className={'button small ' + (report && !report.workspace ? 'secondary' : 'ghost')} aria-pressed={Boolean(report && !report.workspace)} disabled={disabled} onClick={() => void preview(false, 'global')}>WorkBuddy 全局</button>
        <button className={'button small ' + (report?.workspace ? 'secondary' : 'ghost')} aria-pressed={Boolean(report?.workspace)} disabled={disabled} onClick={() => void preview(false, 'workspace')}>复制到工作目录</button>
        <button className="button small ghost" disabled={disabled} onClick={() => void preview(false, 'choose-workspace')}><FolderOpen size={14}/>选择其他目录</button>
      </div>
      <p className="ai-import-note">{report && !report.project ? '当前读取 Codex 用户配置和用户共享技能。' : '选择项目根目录后，仅扫描该项目中的 Agent、提示词、MCP 和 Skills。'} MCP 配置中的环境变量值和请求头随所选服务写入目标目录。</p>
      {report && <>
        <dl className="ai-import-paths"><dt>{report.project ? '来源项目' : '用户配置'}</dt><dd>{report.source}</dd><dt>资源目标目录</dt><dd>{report.target}</dd>
          {report.items.some(row => row.kind === 'Agent') && <><dt>Agent 目标目录</dt><dd>{report.agentDirectory}</dd></>}</dl>
        {report.items.length === 0 && <p>当前目录没有发现可适配的资源，请核对来源项目。</p>}
        {kinds.map(kind => {
          const rows = report.items.filter(item => item.kind === kind);
          if (!rows.length) return null;
          const ready = rows.filter(item => item.status === '待导入');
          const chosen = ready.filter(item => selected.includes(item.id));
          return <details key={kind} className="ai-import-group"><summary>{kind}<span>{completed
            ? `已导入 ${rows.filter(row => row.status === '已导入').length} / ${rows.length}`
            : `已选 ${chosen.length} / ${rows.length}`}</span></summary>
            <div className="ai-import-items">
              {!completed && ready.length > 0 && <label><input type="checkbox" disabled={disabled} checked={chosen.length === ready.length}
                onChange={e => setSelected(old => [...old.filter(id => !ready.some(row => row.id === id)), ...(e.target.checked ? ready.map(row => row.id) : [])])}/>选择本组可导入项</label>}
              {rows.map(row => <label key={row.id}>
                {!completed && <input type="checkbox" disabled={disabled || row.status !== '待导入'} checked={selected.includes(row.id)}
                  onChange={e => setSelected(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))}/>}
                <strong>{row.name}</strong><span>{completed && row.status === '待导入' ? '未导入' : row.status} · {row.detail}</span>
                {row.sourcePath && <small>来源 {row.sourcePath}</small>}
              </label>)}
            </div></details>;
        })}
      </>}
      <div className="ai-app-actions ai-import-submit">
        <button className={'button ' + (report && !completed ? 'ghost' : 'secondary')} disabled={disabled} onClick={() => void preview()}>{report ? '重新预览' : '预览可导入资源'}</button>
        {report && !completed && <button className="button primary" disabled={disabled || !selected.length} onClick={() => void apply()}><Import size={15}/>{report.workspace ? '一键复制' : '一键导入'}（{selected.length}）</button>}
      </div>
      {completed && report && <p className="ai-import-note" role="status">本次{report.workspace ? '已复制' : '已导入'} {report.items.filter(i => i.status === '已导入').length} 项，跳过 {report.items.filter(i => i.status === '已跳过').length} 项，失败 {report.items.filter(i => i.status === '失败').length} 项。{report.workspace ? '在 WorkBuddy 中打开该工作目录后可核对项目资源。' : '可在 WorkBuddy 的技能和连接器页面核对。'}</p>}
    </section>
    {(error || busy || message) && <p className={'ai-app-feedback' + (error ? ' error' : '')} role={error ? 'alert' : 'status'}>{error || busy || message}</p>}
  </div>;
}
