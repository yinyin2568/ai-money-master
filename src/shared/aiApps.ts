export interface DesktopAiApp {
  id: string;
  name: string;
  installPath: string;
  launchPath: string;
  source: '快捷方式' | 'Windows 应用包' | '应用程序' | '手动添加';
}

export type AdaptKind = 'Agent' | '提示词' | 'MCP' | 'Skills';
export interface AdaptItem {
  id: string;
  kind: AdaptKind;
  name: string;
  sourcePath?: string;
  status: '待导入' | '已导入' | '已跳过' | '失败';
  detail: string;
}

export interface AdaptReport {
  project?: string;
  agentDirectory?: string;
  workspace?: string;
  source: string;
  target: string;
  items: AdaptItem[];
}
