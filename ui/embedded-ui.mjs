import panelHtml from './panel.html';
import panelCss from './panel.css';
import { createQuotaPanel } from './panel-controller.mjs';

const embeddedCss = `
:host {
  display: block;
  width: 36px;
  height: 36px;
  flex: none;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
:host-context(html.dark), :host-context(html[data-theme="dark"]) { color-scheme: dark; }
:host-context(html.light), :host-context(html[data-theme="light"]) { color-scheme: light; }
.panel {
  display: block;
  width: 36px;
  height: 36px;
  margin: 0;
  padding: 0;
}
.summary {
  --graphic-size: 30px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  min-height: 0;
  border: none;
  border-radius: 9px;
  padding: 0;
  background: transparent;
}
.summary:focus-visible { outline-offset: -1px; }
.summary-copy, .chevron { display: none; }
.reset-badge { width: 43%; font-size: calc(42px * var(--reset-count-scale, .20)); }
.reset-badge::before { border-width: 1px; }
.details {
  position: fixed;
  inset: auto;
  z-index: 2147483000;
  width: min(352px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  overscroll-behavior: contain;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 8px 28px #0005;
  gap: 10px;
}
.embedded-title { color: var(--text); font-size: 16px; font-weight: 650; }
#buckets { gap: 10px; }
.quota-window { gap: 5px; padding: 9px 10px; }
.remaining { font-size: 18px; }
.remaining[data-unknown] { font-size: 13px; }
.account { padding-inline: 10px; }
.account > div { padding-block: 6px; }
`;

const refreshDeadline = 18_000;
const popupGutter = 8;

export function mountEmbeddedPanel(root, { requestRefresh, openUsageSettings }) {
  const document = root.ownerDocument;
  const window = document.defaultView;
  const lifetime = new AbortController();
  const listener = { signal: lifetime.signal };
  const parsed = new window.DOMParser().parseFromString(panelHtml, 'text/html');
  const style = document.createElement('style');
  style.textContent = panelCss.replace(':root {', ':host {') + embeddedCss;
  const markup = document.importNode(parsed.querySelector('.panel'), true);
  markup.lang = 'zh-CN';
  const windowTemplate = document.importNode(parsed.getElementById('window-template'), true);
  const summary = markup.querySelector('#summary');
  const details = markup.querySelector('#details');
  const heading = document.createElement('h2');
  heading.id = 'embedded-heading';
  heading.className = 'embedded-title';
  heading.textContent = 'Codex 用量';
  details.removeAttribute('aria-label');
  details.setAttribute('aria-labelledby', heading.id);
  details.prepend(heading);
  if (typeof details.showPopover === 'function') details.setAttribute('popover', 'manual');
  root.append(style, markup, windowTemplate);

  let pendingRefresh;

  function finishRefresh(ticket, data, error) {
    if (ticket !== pendingRefresh) return;
    pendingRefresh = undefined;
    window.clearTimeout(ticket.timer);
    if (error) ticket.reject(error);
    else ticket.resolve(data);
  }

  function refreshFromHost() {
    return new Promise((resolve, reject) => {
      const ticket = { resolve, reject };
      pendingRefresh = ticket;
      ticket.timer = window.setTimeout(() => finishRefresh(ticket, undefined, new Error('Quota refresh timed out')), refreshDeadline);
      Promise.resolve().then(requestRefresh).then(
        (data) => {
          if (data !== undefined) finishRefresh(ticket, data);
        },
        (error) => finishRefresh(ticket, undefined, error),
      );
    });
  }

  function positionDetails() {
    if (details.hidden || !summary.isConnected) return;
    const anchor = summary.getBoundingClientRect();
    const width = details.offsetWidth;
    const height = details.offsetHeight;
    const right = window.innerWidth - popupGutter;
    const bottom = window.innerHeight - popupGutter;
    const side = anchor.right + popupGutter + width <= right ? anchor.right + popupGutter : anchor.left - popupGutter - width;
    const left = Math.max(popupGutter, Math.min(right - width, side));
    const top = Math.max(popupGutter, Math.min(bottom - height, anchor.bottom - height));
    details.style.left = `${left}px`;
    details.style.top = `${top}px`;
  }

  function toggleDetails(expanded) {
    if (details.hasAttribute('popover')) {
      if (expanded) {
        try {
          details.showPopover();
        } catch {
          details.removeAttribute('popover');
        }
      } else if (details.matches(':popover-open')) {
        details.hidePopover();
      }
    }
    if (expanded) positionDetails();
  }

  const panel = createQuotaPanel(root, {
    requestRefresh: refreshFromHost,
    async openUsageSettings(url) {
      const opened = await openUsageSettings(url);
      if (opened === false) throw new Error('Link unavailable');
    },
    onExpandedChange: toggleDetails,
  });
  panel.setConnected(true);

  document.addEventListener('pointerdown', (event) => {
    if (!details.hidden && !event.composedPath().includes(root.host)) panel.close();
  }, { ...listener, capture: true });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || details.hidden) return;
    const focusInside = event.composedPath().includes(root.host);
    panel.close();
    if (focusInside) {
      event.preventDefault();
      summary.focus();
    }
  }, { ...listener, capture: true });
  window.addEventListener('resize', positionDetails, listener);
  window.addEventListener('scroll', positionDetails, { ...listener, capture: true, passive: true });
  const observer = new window.ResizeObserver(positionDetails);
  observer.observe(details);
  const tick = () => {
    if (document.hidden) return;
    panel.updateClocks(Date.now());
    if (!details.hidden) positionDetails();
  };
  const clock = window.setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tick, listener);

  return {
    update(snapshot) {
      if (lifetime.signal.aborted) return;
      panel.update(snapshot);
      if (pendingRefresh) finishRefresh(pendingRefresh);
    },
    close: panel.close,
    dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      observer.disconnect();
      window.clearInterval(clock);
      panel.close();
      panel.dispose();
      if (pendingRefresh) finishRefresh(pendingRefresh);
      style.remove();
      markup.remove();
      windowTemplate.remove();
    },
  };
}
