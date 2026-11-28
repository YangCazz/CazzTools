import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Codex Quota', version: '0.1.0' }, { availableDisplayModes: ['inline', 'fullscreen'] });
const refreshEvery = 60_000;
const initialWait = 6_000;
const toolTimeout = 18_000;
const dimBeforeExpiry = 24 * 60 * 60 * 1000;
const settingsUrl = 'https://chatgpt.com/codex/settings/usage';
const dialStyleStorageKey = 'codex-quota.dial-style';
const element = (id) => document.getElementById(id);
const summary = element('summary');
const summaryState = element('summary-state');
const legend = element('summary-legend');
const rings = element('rings');
const gems = element('gems');
const details = element('details');
const refreshButton = element('refresh');
const manageButton = element('manage');
const status = element('status');
const dialStyleControl = element('dial-style');
const bucketList = element('buckets');
const account = element('account');
const resetExpiry = element('reset-expiry');
const updated = element('updated');
const linkStatus = element('link-status');
const windowTemplate = element('window-template');

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const localDate = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const fullDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeStyle: 'long' });
const colorNames = ['--ring-teal', '--ring-lavender', '--ring-blue', '--ring-gold'];
const planNames = new Map([
  ['free', 'ChatGPT Free'], ['go', 'ChatGPT Go'], ['plus', 'ChatGPT Plus'],
  ['pro', 'ChatGPT Pro'], ['prolite', 'ChatGPT Pro Lite'], ['team', 'ChatGPT Business'],
  ['business', 'ChatGPT Business'], ['enterprise', 'ChatGPT Enterprise'], ['edu', 'ChatGPT Edu'],
  ['api', 'OpenAI API'],
]);

let snapshot;
let error = '';
let connected = false;
let waitingForFirstResult = true;
let refreshing = false;
let nextRefresh = Infinity;
let timer;
let resetCount = null;
let dialStyle = 'number';

try {
  if (localStorage.getItem(dialStyleStorageKey) === 'gems') dialStyle = 'gems';
} catch {
  // A host may disable storage for the app frame.
}

function setTime(time, millis) {
  const date = new Date(millis);
  time.dateTime = date.toISOString();
  time.textContent = localDate.format(date);
  time.title = fullDate.format(date);
}

function resetMillis(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 8.64e12) return null;
  return seconds * 1000;
}

function clearTime(time) {
  time.removeAttribute('datetime');
  time.removeAttribute('title');
  time.textContent = '未提供';
}

function setReset(container, seconds) {
  const time = container.querySelector('time');
  const countdown = container.querySelector('.countdown');
  const millis = resetMillis(seconds);
  if (millis === null) {
    clearTime(time);
    delete countdown.dataset.deadline;
    countdown.hidden = true;
    return;
  }
  setTime(time, millis);
  countdown.dataset.deadline = String(millis);
  countdown.hidden = false;
}

function countdownText(millis, now) {
  const seconds = Math.ceil((millis - now) / 1000);
  if (seconds <= 0) return '已到时间';
  if (seconds < 60) return `${seconds} 秒后`;
  const minutes = Math.ceil(seconds / 60);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  if (days) return `${days} 天 ${hours} 小时后`;
  return hours ? `${hours} 小时 ${minutes % 60} 分后` : `${minutes} 分后`;
}

function updateClocks(now) {
  for (const item of document.querySelectorAll('.countdown[data-deadline]')) {
    const value = countdownText(Number(item.dataset.deadline), now);
    if (item.textContent !== value) item.textContent = value;
  }
  for (const item of gems.querySelectorAll('.gem[data-expiry]')) {
    const fraction = Math.max(0, Math.min(1, (Number(item.dataset.expiry) - now) / dimBeforeExpiry));
    item.style.setProperty('--brightness', String(0.48 + 0.52 * fraction));
  }
}

function windowName({ durationMinutes, kind }) {
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    if (kind === 'primary') return '主要额度';
    return kind === 'secondary' ? '次要额度' : '额度';
  }
  if (durationMinutes === 10_080) return '每周额度';
  if (durationMinutes % 1440 === 0) return `${number.format(durationMinutes / 1440)} 天额度`;
  if (durationMinutes % 60 === 0) return `${number.format(durationMinutes / 60)} 小时额度`;
  return `${number.format(durationMinutes)} 分钟额度`;
}

function percent(value) {
  return `${number.format(value)}%`;
}

function usageOf(window) {
  return Number.isFinite(window.usedPercent) && window.usedPercent >= 0 ? window.usedPercent : null;
}

function remainingOf(used) {
  return used === null ? null : Math.max(0, 100 - used);
}

function renderWindow(window, color) {
  const fragment = windowTemplate.content.cloneNode(true);
  const card = fragment.querySelector('.quota-window');
  card.style.setProperty('--ring-color', color);
  const name = windowName(window);
  card.querySelector('.window-name').textContent = name;
  const used = usageOf(window);
  const remaining = remainingOf(used);
  card.querySelector('.used').textContent = used === null ? '消耗未提供' : `已用 ${percent(used)}`;
  const remainingLabel = card.querySelector('.remaining');
  remainingLabel.textContent = remaining === null ? '剩余额度未提供' : `剩余 ${percent(remaining)}`;
  remainingLabel.toggleAttribute('data-unknown', remaining === null);
  if (remaining !== null) {
    const progress = card.querySelector('progress');
    progress.value = remaining;
    progress.setAttribute('aria-label', `${name}剩余`);
    progress.hidden = false;
  }
  setReset(card, window.resetsAt);
  return fragment;
}

function renderRing(index, total, color, remaining) {
  const ring = document.createElement('span');
  const step = 29 / total;
  ring.className = 'ring';
  ring.style.setProperty('--inset', `${index * step}%`);
  ring.style.setProperty('--stroke-scale', String(Math.min(0.045, step * 0.006)));
  ring.style.setProperty('--ring-color', color);
  if (remaining !== null) ring.style.setProperty('--fill', `${remaining}%`);
  return ring;
}

function legendItem(color, label, remaining) {
  const item = document.createElement('span');
  const dot = document.createElement('span');
  const name = document.createElement('span');
  const value = document.createElement('strong');
  item.className = 'legend-item';
  dot.className = 'legend-dot';
  dot.style.setProperty('--ring-color', color);
  dot.setAttribute('aria-hidden', 'true');
  name.textContent = label;
  value.textContent = remaining === null ? '未提供' : percent(remaining);
  item.append(dot, name, value);
  return item;
}

function countLabel(value) {
  const label = document.createElement('span');
  label.className = 'gem-count';
  label.textContent = value;
  return label;
}

function renderGems(count) {
  const gemsOnly = dialStyle === 'gems';
  gems.replaceChildren();
  gems.toggleAttribute('data-has-gems', !gemsOnly && count !== null && count > 0);
  if (count === null || count === 0) {
    if (!gemsOnly) gems.append(countLabel(count === null ? '—' : '0'));
    return;
  }

  const expiries = Array.isArray(snapshot.resetCreditExpiries)
    ? snapshot.resetCreditExpiries.map(resetMillis).filter((value) => value !== null).sort((a, b) => a - b)
    : [];
  const nextExpiry = resetMillis(snapshot.nextResetCreditExpiresAt);
  if (!expiries.length && nextExpiry !== null) expiries.push(nextExpiry);

  const visible = Math.min(count, gemsOnly ? 36 : 5);
  const fanAngle = Math.min(150, (visible - 1) * 50) * (Math.PI / 180);
  const radius = 16.5;
  const spacingAngle = gemsOnly ? 2 * Math.PI / visible : fanAngle / Math.max(1, visible - 1);
  const gemSize = 0.82 * (2 * radius / 100) * Math.sin(spacingAngle / 2);
  for (let index = 0; index < visible; index++) {
    const bead = document.createElement('span');
    bead.className = 'gem';
    const angle = gemsOnly
      ? (index / visible) * 2 * Math.PI
      : (index / Math.max(1, visible - 1) - 0.5) * fanAngle;
    bead.style.setProperty('--gem-x', `${radius * Math.sin(angle)}%`);
    bead.style.setProperty('--gem-y', `${-radius * Math.cos(angle)}%`);
    if (visible > 1) {
      bead.style.setProperty('--gem-size', `calc(var(--graphic-size) * ${gemSize})`);
    }
    const expiry = expiries[index];
    if (expiry !== undefined) bead.dataset.expiry = String(expiry);
    gems.append(bead);
  }
  if (!gemsOnly) {
    const total = countLabel(number.format(count));
    total.toggleAttribute('data-overflow', count > visible);
    gems.append(total);
  }
}

function creditLabel(credits) {
  if (credits?.unlimited === true) return '不限量';
  if (typeof credits?.balance === 'string' && credits.balance.trim()) return credits.balance;
  return credits?.hasCredits === false ? '0' : null;
}

function setAccountValue(id, value) {
  const row = element(id);
  row.textContent = value ?? '未提供';
  row.toggleAttribute('data-unknown', value === null);
}

function renderSnapshot() {
  bucketList.replaceChildren();
  legend.replaceChildren();
  rings.replaceChildren();
  const buckets = snapshot.buckets.filter((bucket) => Array.isArray(bucket?.windows) && bucket.windows.length);
  const sortedWindows = buckets.flatMap((bucket) => bucket.windows.map((window) => ({ bucket, window })));
  sortedWindows.sort((a, b) => (b.window.durationMinutes ?? 0) - (a.window.durationMinutes ?? 0));
  const ringCount = Math.max(2, sortedWindows.length);
  const colorsByWindow = new Map();
  const ariaSummary = [];
  for (const [index, { bucket, window }] of sortedWindows.entries()) {
    const color = `var(${colorNames[index % colorNames.length]})`;
    const remaining = remainingOf(usageOf(window));
    colorsByWindow.set(window, color);
    rings.append(renderRing(index, ringCount, color, remaining));
    if (index < 3) {
      const name = windowName(window);
      const label = buckets.length > 1 ? `${bucket.name || bucket.id || 'Codex'} · ${name}` : name;
      legend.append(legendItem(color, label, remaining));
      ariaSummary.push(`${label}剩余${remaining === null ? '未提供' : percent(remaining)}`);
    }
  }
  for (let index = sortedWindows.length; index < ringCount; index++) {
    rings.append(renderRing(index, ringCount, 'var(--ring-teal)', null));
  }
  if (sortedWindows.length > 3) ariaSummary.push(`另有 ${sortedWindows.length - 3} 个窗口`);

  for (const bucket of buckets) {
    const group = document.createElement('section');
    const heading = document.createElement('h2');
    group.className = 'bucket';
    heading.textContent = bucket.name || bucket.id || 'Codex';
    group.append(heading);
    for (const window of bucket.windows) {
      group.append(renderWindow(window, colorsByWindow.get(window)));
    }
    bucketList.append(group);
  }

  resetCount = Number.isSafeInteger(snapshot.availableResetCount) && snapshot.availableResetCount >= 0
    ? snapshot.availableResetCount
    : null;
  const planKey = typeof snapshot.planType === 'string' ? snapshot.planType.toLowerCase().replace(/[^a-z]/g, '') : '';
  setAccountValue('plan', planNames.get(planKey) ?? 'ChatGPT');
  setAccountValue('credits', creditLabel(snapshot.credits));
  setAccountValue('reset-count', resetCount === null ? null : `${number.format(resetCount)} 次`);
  resetExpiry.hidden = resetMillis(snapshot.nextResetCreditExpiresAt) === null;
  setReset(resetExpiry, snapshot.nextResetCreditExpiresAt);
  account.hidden = false;
  renderGems(resetCount);
  ariaSummary.push(resetCount === null ? '可用重置次数未提供' : `可用重置次数 ${number.format(resetCount)} 次`);
  summary.dataset.metrics = ariaSummary.join('，');

  const fetchedAt = snapshot.fetchedAt;
  if (Number.isFinite(fetchedAt) && fetchedAt > 0 && fetchedAt < 8.64e15) {
    setTime(updated, fetchedAt);
    updated.textContent = `更新于 ${updated.textContent}`;
    updated.hidden = false;
  }
  updateClocks(Date.now());
}

function renderState() {
  const waiting = waitingForFirstResult || refreshing;
  const empty = snapshot && !bucketList.childElementCount;
  const message = error
    ? snapshot ? `${error} 当前显示上次读取的数据。` : error
    : empty ? '当前账户暂无可显示的额度窗口。' : snapshot ? '' : '正在读取 Codex 用量…';
  refreshButton.disabled = !connected || refreshing;
  refreshButton.textContent = refreshing ? '刷新中…' : '刷新';
  status.hidden = !message;
  status.textContent = message;
  status.toggleAttribute('data-error', Boolean(error));
  summary.toggleAttribute('data-gems-only', dialStyle === 'gems');
  if (error) summaryState.textContent = snapshot ? '刷新失败 · 上次数据' : '用量暂不可用';
  else if (waiting && !snapshot) summaryState.textContent = '正在读取用量…';
  else if (empty) summaryState.textContent = '暂无额度窗口';
  else if (dialStyle === 'gems' && resetCount === null) summaryState.textContent = '重置次数未提供';
  else if (dialStyle === 'gems' && resetCount === 0) summaryState.textContent = '无可用重置次数';
  else summaryState.textContent = '';
  const action = summary.getAttribute('aria-expanded') === 'true' ? '收起' : '展开';
  const metrics = summary.dataset.metrics ?? summaryState.textContent;
  summary.setAttribute('aria-label', `${action} Codex 用量详情${metrics ? `。${metrics}` : ''}`);
}

function useResult(result) {
  const data = result?.structuredContent;
  if (typeof data?.error?.message === 'string' && data.error.message.trim()) {
    error = data.error.message;
  } else if (!result?.isError && Array.isArray(data?.buckets)) {
    if (!snapshot || data.fetchedAt >= snapshot.fetchedAt) {
      snapshot = data;
      renderSnapshot();
    }
    error = '';
  } else {
    error = '未能读取 Codex 用量。';
  }
  renderState();
}

async function refresh() {
  if (!connected || refreshing) return;
  waitingForFirstResult = false;
  refreshing = true;
  renderState();
  try {
    useResult(await app.callServerTool({ name: 'refresh_codex_quota', arguments: {} }, { timeout: toolTimeout }));
  } catch {
    error = '未能刷新 Codex 用量。';
  } finally {
    nextRefresh = Date.now() + refreshEvery;
    refreshing = false;
    renderState();
  }
}

function tick() {
  if (document.hidden || !connected) return;
  const now = Date.now();
  updateClocks(now);
  if (now >= nextRefresh) void refresh();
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

summary.addEventListener('click', () => {
  details.hidden = !details.hidden;
  summary.setAttribute('aria-expanded', String(!details.hidden));
  renderState();
});
dialStyleControl.querySelector(`input[value="${dialStyle}"]`).checked = true;
renderGems(resetCount);
dialStyleControl.addEventListener('change', (event) => {
  dialStyle = event.target.value;
  try {
    localStorage.setItem(dialStyleStorageKey, dialStyle);
  } catch {
    // The current app can still switch styles without storing a preference.
  }
  renderGems(resetCount);
  updateClocks(Date.now());
  renderState();
});
refreshButton.addEventListener('click', refresh);
manageButton.addEventListener('click', async () => {
  manageButton.disabled = true;
  linkStatus.hidden = true;
  try {
    const result = await app.openLink({ url: settingsUrl }, { timeout: 10_000 });
    if (result.isError) throw new Error('Link unavailable');
  } catch {
    linkStatus.textContent = `请在浏览器打开 ${settingsUrl}`;
    linkStatus.hidden = false;
  } finally {
    manageButton.disabled = false;
  }
});

app.ontoolinput = () => {
  if (waitingForFirstResult) nextRefresh = Date.now() + toolTimeout;
};
app.ontoolresult = (result) => {
  const isInitial = waitingForFirstResult;
  waitingForFirstResult = false;
  if (isInitial || !snapshot || !result?.isError) useResult(result);
  nextRefresh = Date.now() + refreshEvery;
};
app.onhostcontextchanged = applyHostContext;
app.onteardown = async () => {
  connected = false;
  handleVisibility();
  document.removeEventListener('visibilitychange', handleVisibility);
  return {};
};

async function connect() {
  try {
    await app.connect();
    connected = true;
    manageButton.disabled = false;
    applyHostContext(app.getHostContext());
    if (waitingForFirstResult && nextRefresh === Infinity) nextRefresh = Date.now() + initialWait;
    document.addEventListener('visibilitychange', handleVisibility);
    handleVisibility();
  } catch {
    waitingForFirstResult = false;
    error = '无法连接 Codex 用量面板。';
  }
  renderState();
}

void connect();
