import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { createQuotaPanel } from './panel-controller.mjs';

const app = new App({ name: 'Codex Quota', version: '0.1.0' }, { availableDisplayModes: ['inline', 'fullscreen'] });
const refreshEvery = 60_000;
const initialWait = 6_000;
const toolTimeout = 18_000;

let connected = false;
let waitingForFirstResult = true;
let nextRefresh = Infinity;
let timer;

function quotaData(result) {
  const data = result?.structuredContent ?? null;
  return result?.isError && !data?.error ? null : data;
}

const panel = createQuotaPanel(document, {
  initiallyExpanded: document.body.dataset.initialView === 'sidebar',
  async requestRefresh() {
    waitingForFirstResult = false;
    try {
      const result = await app.callServerTool({ name: 'refresh_codex_quota', arguments: {} }, { timeout: toolTimeout });
      return quotaData(result);
    } finally {
      nextRefresh = Date.now() + refreshEvery;
    }
  },
  async openUsageSettings(url) {
    const result = await app.openLink({ url }, { timeout: 10_000 });
    if (result.isError) throw new Error('Link unavailable');
  },
});

function tick() {
  if (document.hidden || !connected) return;
  const now = Date.now();
  panel.updateClocks(now);
  if (now >= nextRefresh) void panel.refresh();
}

function handleVisibility() {
  clearInterval(timer);
  if (!document.hidden && connected) {
    tick();
    timer = setInterval(tick, 1000);
  }
}

function applyHostContext(context) {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
}

app.ontoolinput = () => {
  if (waitingForFirstResult) nextRefresh = Date.now() + toolTimeout;
};
app.ontoolresult = (result) => {
  const isInitial = waitingForFirstResult;
  waitingForFirstResult = false;
  if (isInitial || !panel.hasSnapshot || !result?.isError) panel.update(quotaData(result));
  nextRefresh = Date.now() + refreshEvery;
};
app.onhostcontextchanged = applyHostContext;
app.onteardown = async () => {
  connected = false;
  handleVisibility();
  document.removeEventListener('visibilitychange', handleVisibility);
  panel.dispose();
  return {};
};

async function connect() {
  try {
    await app.connect();
    connected = true;
    panel.setConnected(true);
    applyHostContext(app.getHostContext());
    if (waitingForFirstResult && nextRefresh === Infinity) nextRefresh = Date.now() + initialWait;
    document.addEventListener('visibilitychange', handleVisibility);
    handleVisibility();
  } catch {
    waitingForFirstResult = false;
    panel.setError('无法连接 Codex 用量面板。');
  }
}

void connect();
