const dimBeforeExpiry = 24 * 60 * 60 * 1000;
const settingsUrl = 'https://chatgpt.com/codex/settings/usage';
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

export function createQuotaPanel(root, { initiallyExpanded = false, requestRefresh, openUsageSettings, onExpandedChange }) {
  const document = root.ownerDocument ?? root;
  const lifetime = new AbortController();
  const listener = { signal: lifetime.signal };
  const element = (id) => root.getElementById(id);
  const summary = element('summary');
  const summaryState = element('summary-state');
  const legend = element('summary-legend');
  const rings = element('rings');
  const resetBadge = element('reset-badge');
  const details = element('details');
  const refreshButton = element('refresh');
  const manageButton = element('manage');
  const status = element('status');
  const bucketList = element('buckets');
  const account = element('account');
  const resetExpiry = element('reset-expiry');
  const updated = element('updated');
  const linkStatus = element('link-status');
  const windowTemplate = element('window-template');


  let snapshot;
  let error = '';
  let connected = false;
  let refreshing = false;
  let openingLink = false;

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
    for (const item of root.querySelectorAll('.countdown[data-deadline]')) {
      const value = countdownText(Number(item.dataset.deadline), now);
      if (item.textContent !== value) item.textContent = value;
    }
    const expiry = resetMillis(snapshot?.nextResetCreditExpiresAt);
    if (resetBadge.hasAttribute('data-available') && expiry !== null) {
      const fraction = Math.max(0, Math.min(1, (expiry - now) / dimBeforeExpiry));
      resetBadge.style.setProperty('--reset-rim-opacity', String(0.42 + 0.58 * fraction));
    } else {
      resetBadge.style.removeProperty('--reset-rim-opacity');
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

    const resetCount = Number.isSafeInteger(snapshot.availableResetCount) && snapshot.availableResetCount >= 0
      ? snapshot.availableResetCount
      : null;
    const countLabel = resetCount === null ? null : number.format(resetCount);
    resetBadge.textContent = countLabel ?? '—';
    resetBadge.toggleAttribute('data-available', resetCount > 0);
    const countScale = Math.min(0.20, 0.52 / (countLabel?.length ?? 1));
    resetBadge.style.setProperty('--reset-count-scale', String(countScale));
    const planKey = typeof snapshot.planType === 'string' ? snapshot.planType.toLowerCase().replace(/[^a-z]/g, '') : '';
    setAccountValue('plan', planNames.get(planKey) ?? 'ChatGPT');
    setAccountValue('credits', creditLabel(snapshot.credits));
    setAccountValue('reset-count', countLabel === null ? null : `${countLabel} 次`);
    resetExpiry.hidden = resetMillis(snapshot.nextResetCreditExpiresAt) === null;
    setReset(resetExpiry, snapshot.nextResetCreditExpiresAt);
    account.hidden = false;
    ariaSummary.push(countLabel === null ? '可用重置次数未提供' : `可用重置次数 ${countLabel} 次`);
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
    const empty = snapshot && !bucketList.childElementCount;
    const message = error
      ? snapshot ? `${error} 当前显示上次读取的数据。` : error
      : empty ? '当前账户暂无可显示的额度窗口。' : snapshot ? '' : '正在读取 Codex 用量…';
    refreshButton.disabled = !connected || refreshing;
    refreshButton.textContent = refreshing ? '刷新中…' : '刷新';
    manageButton.disabled = !connected || openingLink;
    status.hidden = !message;
    status.textContent = message;
    status.toggleAttribute('data-error', Boolean(error));
    if (error) summaryState.textContent = snapshot ? '刷新失败 · 上次数据' : '用量暂不可用';
    else if (!snapshot) summaryState.textContent = '正在读取用量…';
    else if (empty) summaryState.textContent = '暂无额度窗口';
    else summaryState.textContent = '';
    const action = summary.getAttribute('aria-expanded') === 'true' ? '收起' : '展开';
    const metrics = summary.dataset.metrics ?? summaryState.textContent;
    summary.setAttribute('aria-label', `${action} Codex 用量详情${metrics ? `。${metrics}` : ''}`);
  }


  function setError(message) {
    if (lifetime.signal.aborted) return;
    error = message;
    renderState();
  }

  function update(data) {
    if (lifetime.signal.aborted) return;
    if (typeof data?.error?.message === 'string' && data.error.message.trim()) {
      setError(data.error.message);
      return;
    }
    if (!Array.isArray(data?.buckets)) {
      setError('未能读取 Codex 用量。');
      return;
    }
    if (!snapshot || data.fetchedAt >= snapshot.fetchedAt) {
      snapshot = data;
      renderSnapshot();
    }
    error = '';
    renderState();
  }

  async function refresh() {
    if (!connected || refreshing || lifetime.signal.aborted) return;
    refreshing = true;
    renderState();
    try {
      const data = await requestRefresh();
      if (data !== undefined) update(data);
    } catch {
      setError('未能刷新 Codex 用量。');
    } finally {
      refreshing = false;
      if (!lifetime.signal.aborted) renderState();
    }
  }

  function setExpanded(expanded) {
    details.hidden = !expanded;
    summary.setAttribute('aria-expanded', String(expanded));
    renderState();
    onExpandedChange?.(expanded);
  }

  summary.addEventListener('click', () => setExpanded(details.hidden), listener);
  refreshButton.addEventListener('click', refresh, listener);
  manageButton.addEventListener('click', async () => {
    openingLink = true;
    linkStatus.hidden = true;
    renderState();
    try {
      await openUsageSettings(settingsUrl);
    } catch {
      linkStatus.textContent = `请在浏览器打开 ${settingsUrl}`;
      linkStatus.hidden = false;
    } finally {
      openingLink = false;
      if (!lifetime.signal.aborted) renderState();
    }
  }, listener);

  setExpanded(initiallyExpanded);
  return {
    get hasSnapshot() { return snapshot !== undefined; },
    setConnected(value) {
      connected = value;
      renderState();
    },
    update,
    setError,
    refresh,
    updateClocks,
    close: () => setExpanded(false),
    dispose: () => lifetime.abort(),
  };
}
