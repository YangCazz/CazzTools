import { mountEmbeddedPanel } from './embedded-ui.mjs';

const railSelector = 'nav[data-app-navigation-rail]';
const hostAttribute = 'data-cazztools-embedded-rail';
const hostSelector = `[${hostAttribute}]`;
const usageLabels = new Set(['usage', 'codex usage', '用量']);

function isVisible(element) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (element.checkVisibility && !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
    return false;
  }
  const bounds = element.getBoundingClientRect();
  return bounds.width > 0 && bounds.height > 0 && bounds.right > 0 && bounds.bottom > 0 &&
    bounds.left < window.innerWidth && bounds.top < window.innerHeight;
}

function findUsageSlot(rail) {
  const buttons = [...rail.querySelectorAll('button[aria-label]')].filter((button) => {
    const label = button.getAttribute('aria-label').trim().toLowerCase().replace(/\s+/g, ' ');
    return usageLabels.has(label) && isVisible(button);
  });
  if (buttons.length !== 1) return null;

  const [usage] = buttons;
  for (let slot = usage; slot !== rail; slot = slot.parentElement) {
    const parent = slot.parentElement;
    const { display, flexDirection } = getComputedStyle(parent);
    const hasOtherItem = [...parent.children].some((child) => child !== slot && !child.hasAttribute(hostAttribute));
    if ((display === 'flex' || display === 'inline-flex') && flexDirection === 'column' && hasOtherItem) {
      return slot;
    }

    // Do not climb past a group that already contains additional native actions.
    const hasOtherButton = [...parent.querySelectorAll('button')].some((button) => button !== usage);
    if (hasOtherButton) return null;
  }
  return null;
}

export function installEmbeddedRail({ requestRefresh, openUsageSettings }) {
  const host = document.createElement('div');
  host.setAttribute(hostAttribute, '');
  Object.assign(host.style, {
    display: 'block', flex: '0 0 auto', alignSelf: 'center', marginInline: 'auto',
    inlineSize: 'max-content', position: 'relative', overflow: 'visible',
  });
  const shadowRoot = host.attachShadow({ mode: 'closed' });
  let panel;
  let latestSnapshot;
  let hasSnapshot = false;
  let activeRail;
  let frame;
  let disposed = false;

  function reconcile() {
    const visibleRails = [...document.querySelectorAll(railSelector)].filter(isVisible);
    activeRail = visibleRails.length === 1 ? visibleRails[0] : undefined;
    const slot = activeRail && findUsageSlot(activeRail);
    const anotherHost = [...document.querySelectorAll(hostSelector)].some((element) => element !== host);
    if (!slot || anotherHost) {
      panel?.close();
      host.remove();
      return;
    }

    if (!panel) {
      panel = mountEmbeddedPanel(shadowRoot, { requestRefresh, openUsageSettings });
      if (hasSnapshot) panel.update(latestSnapshot);
    }
    if (host.parentElement !== slot.parentElement || host.nextElementSibling !== slot) {
      panel.close();
      slot.before(host);
    }
  }

  function scheduleReconcile() {
    if (disposed || frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      reconcile();
    });
  }

  function isRailRelated(element) {
    return element instanceof Element && (element.closest(railSelector) || element.querySelector(railSelector));
  }

  const observer = new MutationObserver((records) => {
    if (records.some((record) => {
      if (record.target === host) return false;
      if (record.type === 'attributes') return isRailRelated(record.target) || record.attributeName === 'data-app-navigation-rail';
      if (!activeRail || activeRail.contains(record.target)) return true;
      return [...record.addedNodes, ...record.removedNodes].some((node) =>
        node === activeRail || node === host || isRailRelated(node) ||
        (node instanceof Element && node.matches(hostSelector)));
    })) scheduleReconcile();
  });

  reconcile();
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-label', 'aria-hidden', 'class', 'data-app-navigation-rail', 'hidden', 'inert', 'style'],
  });
  window.addEventListener('resize', scheduleReconcile);
  document.addEventListener('visibilitychange', scheduleReconcile);

  return {
    update(snapshot) {
      if (disposed) return;
      latestSnapshot = snapshot;
      hasSnapshot = true;
      panel?.update(snapshot);
    },
    mounted() {
      if (!disposed && !host.isConnected) reconcile();
      return host.isConnected;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      window.removeEventListener('resize', scheduleReconcile);
      document.removeEventListener('visibilitychange', scheduleReconcile);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      try {
        panel?.dispose();
      } finally {
        host.remove();
      }
    },
  };
}
