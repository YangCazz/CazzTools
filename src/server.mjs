import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { readRateLimits } from './rate-limits.cjs';

const panelUri = 'ui://codex-quota/panel';
const sidebarUri = 'ui://codex-quota/sidebar';
const server = new McpServer({ name: 'codex-quota', version: '0.1.0' });
const errorMessages = new Map([
  ['CLI_NOT_FOUND', '找不到 Codex CLI。请检查 Codex 是否可从 PATH 启动。'],
  ['CLI_FAILURE', 'Codex CLI 未能返回用量。请更新 Codex 后重试。'],
  ['AUTH_REQUIRED', '请先在本机用 ChatGPT 账号登录 Codex，然后刷新。'],
  ['CONNECTION_FAILED', '无法连接 Codex 用量服务。请检查网络后重试。'],
  ['TIMEOUT', '读取用量超时，请稍后刷新。'],
  ['ABORTED', '用量查询已取消。'],
]);

async function getQuota(_args, { signal }) {
  try {
    const quota = await readRateLimits({
      executable: process.env.CODEX_QUOTA_EXECUTABLE || undefined,
      signal,
    });
    return { content: [], structuredContent: quota };
  } catch (error) {
    const code = errorMessages.has(error?.code) ? error.code : 'UNAVAILABLE';
    const message = errorMessages.get(code) ?? '暂时无法读取 Codex 用量。';
    return { content: [], structuredContent: { error: { code, message } } };
  }
}

function registerQuotaResource(name, uri, html) {
  registerAppResource(server, name, uri, { title: 'Codex 用量' }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
  }));
}

registerQuotaResource('codex-quota-panel', panelUri, PANEL_HTML);
registerQuotaResource('codex-quota-sidebar', sidebarUri, PANEL_HTML.replace('data-initial-view="thread"', 'data-initial-view="sidebar"'));

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

registerAppTool(server, 'open_codex_quota', {
  title: 'Codex 用量',
  description: '在会话侧栏显示 Codex 套餐、额度、积分和可用重置次数。',
  inputSchema: {},
  annotations: readOnly,
  _meta: {
    ui: { resourceUri: panelUri, visibility: ['app'] },
    'openai/ui': { entrypoints: [{ type: 'thread' }] },
  },
}, getQuota);

registerAppTool(server, 'open_codex_quota_sidebar', {
  title: 'Codex 用量',
  description: '从左侧栏直接打开完整的 Codex 用量面板。',
  inputSchema: {},
  annotations: readOnly,
  _meta: {
    ui: { resourceUri: sidebarUri, visibility: ['app'] },
    'openai/ui': { entrypoints: [{ type: 'global' }] },
  },
}, getQuota);

registerAppTool(server, 'refresh_codex_quota', {
  title: '刷新 Codex 用量',
  description: '读取当前 Codex 用量。',
  inputSchema: {},
  annotations: readOnly,
  _meta: { ui: { resourceUri: panelUri, visibility: ['app'] } },
}, getQuota);

server.connect(new StdioServerTransport()).catch(() => {
  process.stderr.write('Codex quota MCP transport could not start.\n');
  process.exitCode = 1;
});
