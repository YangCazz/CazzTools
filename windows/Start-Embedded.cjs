'use strict';

const { spawn } = require('node:child_process');
const { lstatSync, readFileSync, realpathSync, statSync } = require('node:fs');
const { mkdir, rename, unlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { dirname, isAbsolute, join, relative, resolve, sep } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { EmbeddedPipe } = require('./embedded-pipe.cjs');
const { readRateLimits } = require('../src/rate-limits.cjs');

const APP_PAGE = 'app://-/index.html';
const ALIAS_PACKAGE = 'OpenAI.Codex_2p2nqsd0c76g0';
const ALIAS_NAME = 'chatgpt-desktop.exe';
const WORLD_NAME = 'CazzTools.QuotaOverlay';
const ACTION_BINDING = 'cazzToolsQuotaAction';
const STATE_KEY = '__cazzToolsEmbeddedRail';
const USAGE_URL = 'https://chatgpt.com/codex/settings/usage';
const STARTUP_TIMEOUT_MS = 45_000;
const REFRESH_INTERVAL_MS = 60_000;
const POLL_INTERVAL_MS = 2_000;

const state = 'globalThis[' + JSON.stringify(STATE_KEY) + ']';
const allowedOrigin = APP_PAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const trustedPage = new RegExp('^' + allowedOrigin + '(?:[?#].*)?$');
const publicErrors = new Set([
  'CLI_NOT_FOUND', 'CLI_FAILURE', 'AUTH_REQUIRED', 'CONNECTION_FAILED', 'TIMEOUT', 'ABORTED',
]);

function parseArgs(args) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) {
    throw new Error('Embedded mode requires the Windows desktop app.');
  }

  const options = new Map();
  const names = new Set(['--app-executable', '--codex-executable', '--probe-profile']);
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (name === '--verify' && !options.has(name)) {
      options.set(name, true);
      continue;
    }
    if (!names.has(name) || options.has(name) || !args[i + 1] || !isAbsolute(args[i + 1])) {
      throw new Error('Pass absolute paths for the desktop app, Codex CLI, and optional probe profile.');
    }
    options.set(name, resolve(args[++i]));
  }

  const app = options.get('--app-executable');
  const codex = options.get('--codex-executable');
  const alias = join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', ALIAS_PACKAGE, ALIAS_NAME);
  if (!app || !codex || app.toLowerCase() !== alias.toLowerCase()) {
    throw new Error('The registered ChatGPT desktop alias and the bundled Codex executable are required.');
  }
  try {
    const registration = lstatSync(alias);
    if ((!registration.isSymbolicLink() && !registration.isFile()) || !statSync(codex).isFile()) {
      throw new Error();
    }
  } catch {
    throw new Error('The registered desktop app or its Codex executable could not be found.');
  }

  let profile;
  const verify = options.get('--verify') === true;
  const requestedProfile = options.get('--probe-profile');
  if (requestedProfile) {
    try {
      profile = realpathSync(requestedProfile);
      const relativeProfile = relative(realpathSync(tmpdir()), profile);
      if (!relativeProfile || relativeProfile === '..' || relativeProfile.startsWith('..' + sep)
          || isAbsolute(relativeProfile) || !statSync(profile).isDirectory()) {
        throw new Error();
      }
    } catch {
      throw new Error('Use an existing directory inside the Windows temporary folder for the probe profile.');
    }
  }
  if (verify && !profile) throw new Error('Verification requires a temporary probe profile.');

  return { app, codex, profile, verify };
}

function openUsageSettings() {
  if (!process.env.SystemRoot) return;

  const opener = spawn(
    join(process.env.SystemRoot, 'System32', 'rundll32.exe'),
    ['url.dll,FileProtocolHandler', USAGE_URL],
    { windowsHide: true, detached: true, stdio: 'ignore' },
  );
  opener.on('error', () => console.error('Could not open the official Codex usage page.'));
  opener.unref();
}

function createMarker(appPid) {
  if (!Number.isSafeInteger(appPid) || appPid <= 0) {
    return { write: async () => {}, remove: async () => {} };
  }

  const directory = join(process.env.LOCALAPPDATA, 'CazzTools', 'QuotaOverlay', 'embedded');
  const marker = join(directory, String(appPid) + '.json');
  const staging = join(directory, '.' + appPid + '.' + process.pid + '.tmp');

  return {
    async write() {
      try {
        await mkdir(dirname(marker), { recursive: true });
        await writeFile(staging, JSON.stringify({ updatedAt: Date.now() }), 'utf8');
        await rename(staging, marker);
      } catch {
        // An unavailable marker must not stop the embedded UI.
      }
    },
    async remove() {
      await Promise.allSettled([unlink(staging), unlink(marker)]);
    },
  };
}

function trustedTarget(info) {
  return info?.type === 'page' && typeof info.url === 'string' && trustedPage.test(info.url);
}

async function evaluate(pipe, session, expression, reportProbe) {
  const reply = await pipe.send('Runtime.evaluate', {
    expression: trustedPage.toString() + '.test(location.href) ? (' + expression + ') : false',
    contextId: session.context,
    returnByValue: true,
  }, session.id);
  if (reply.exceptionDetails) {
    const exceptionType = reply.exceptionDetails.exception?.className;
    if (reportProbe) {
      const knownTypes = ['TypeError', 'ReferenceError', 'DOMException', 'SyntaxError'];
      reportProbe('renderer-exception-' + (knownTypes.includes(exceptionType) ? exceptionType : 'other'));
    }
    throw new Error('The embedded quota view could not be loaded.');
  }
  return reply.result?.value;
}

function startExpression(renderer) {
  return [
    '(() => {',
    renderer,
    'const rail = typeof CazzToolsEmbeddedRail === "undefined" ? globalThis.CazzToolsEmbeddedRail : CazzToolsEmbeddedRail;',
    state + ' = rail.installEmbeddedRail({',
    '  requestRefresh: () => ' + ACTION_BINDING + '("refresh"),',
    '  openUsageSettings: () => ' + ACTION_BINDING + '("manage")',
    '});',
    'return true;',
    '})()',
  ].join('\n');
}

async function detach(pipe, session) {
  if (pipe.closed) return;
  if (session.context) await evaluate(pipe, session, 'Boolean(' + state + '?.dispose())').catch(() => {});
  await pipe.send('Target.detachFromTarget', { sessionId: session.id }).catch(() => {});
}

async function findFrame(pipe, session, installation, reportProbe) {
  const { frameTree } = await pipe.send('Page.getFrameTree', {}, session.id);
  const { id, loaderId, url } = frameTree?.frame ?? {};
  if (typeof url !== 'string' || !trustedPage.test(url) || !id) return false;
  reportProbe('trusted-main-frame');

  if (!session.context || session.frame !== id || session.loader !== loaderId) {
    const world = await pipe.send('Page.createIsolatedWorld', {
      frameId: id,
      worldName: WORLD_NAME,
    }, session.id);
    session.context = world.executionContextId;
    session.frame = id;
    session.loader = loaderId;
    session.mounted = false;
    session.revision = 0;
    if (!session.context) return false;
    reportProbe('isolated-world-created');
    if (!await evaluate(pipe, session, installation, reportProbe)) return false;
    reportProbe('renderer-installed');
  }

  session.mounted = await evaluate(pipe, session, 'Boolean(' + state + '?.mounted())', reportProbe);
  if (!session.mounted) reportProbe('waiting-for-visible-rail');
  return true;
}

async function observeApp(pipe, child, options, renderer) {
  const lifecycle = new AbortController();
  const readerSignal = new AbortController();
  const sessions = new Map();
  const installation = startExpression(renderer);
  const marker = createMarker(child.pid);
  const startupDeadline = Date.now() + STARTUP_TIMEOUT_MS;
  let latest;
  let revision = 0;
  let announceReady = true;
  let seenAppPage = false;
  let refreshInFlight;
  let nextRefresh = 0;
  let nextManage = 0;
  let expectedClose = false;
  const probeStages = new Set();
  const reportProbe = (stage) => {
    if (!options.verify || probeStages.has(stage)) return;
    probeStages.add(stage);
    console.log('Embedded probe: ' + stage);
  };

  const anyMounted = () => [...sessions.values()].some((session) => session.mounted);
  const stop = () => {
    lifecycle.abort();
    readerSignal.abort();
  };
  const shutDown = () => {
    expectedClose = true;
    stop();
  };
  const refresh = () => {
    if (refreshInFlight || !anyMounted() || lifecycle.signal.aborted) return;

    nextRefresh = Date.now() + REFRESH_INTERVAL_MS;
    refreshInFlight = readRateLimits({
      executable: process.env.CODEX_QUOTA_EXECUTABLE?.trim() || options.codex,
      signal: readerSignal.signal,
    }).catch((error) => ({
      error: publicErrors.has(error?.code)
        ? { code: error.code, message: error.message }
        : { code: 'UNAVAILABLE', message: 'Codex quota data could not be read.' },
    })).then((result) => {
      latest = result;
      reportProbe(result.error ? 'quota-reader-error' : 'quota-result-read');
      revision++;
      refreshInFlight = undefined;
    });
  };
  const notification = (message) => {
    const session = [...sessions.values()].find((item) => item.id === message.sessionId);
    if (!session) return;

    if (message.method === 'Runtime.executionContextsCleared' ||
        (message.method === 'Runtime.executionContextDestroyed' &&
         message.params?.executionContextId === session.context)) {
      session.context = undefined;
      session.mounted = false;
      return;
    }

    if (message.method !== 'Runtime.bindingCalled' || message.params?.name !== ACTION_BINDING ||
        !session.mounted || session.context !== message.params.executionContextId) return;

    if (message.params.payload === 'refresh') refresh();
    if (message.params.payload === 'manage' && Date.now() >= nextManage) {
      nextManage = Date.now() + 2_000;
      openUsageSettings();
    }
  };

  child.on('error', stop);
  child.on('exit', stop);
  pipe.on('close', stop);
  pipe.on('notification', notification);
  process.on('SIGINT', shutDown);
  process.on('SIGTERM', shutDown);
  if (pipe.closed || child.exitCode !== null || child.signalCode !== null) stop();

  try {
    while (!lifecycle.signal.aborted) {
      let targets;
      try {
        const { targetInfos } = await pipe.send('Target.getTargets');
        reportProbe('pipe-ready');
        targets = new Set(targetInfos.filter(trustedTarget).map((target) => target.targetId));
        if (targets.size) {
          seenAppPage = true;
          reportProbe('trusted-target-discovered');
        }
      } catch {
        reportProbe('target-discovery-unavailable');
        targets = new Set();
      }

      for (const [target, session] of sessions) {
        if (!targets.has(target)) {
          sessions.delete(target);
          await detach(pipe, session);
        }
      }

      for (const target of targets) {
        if (lifecycle.signal.aborted) break;
        let session = sessions.get(target);
        try {
          if (!session) {
            const { sessionId } = await pipe.send('Target.attachToTarget', { targetId: target, flatten: true });
            session = { id: sessionId, mounted: false };
            sessions.set(target, session);
            reportProbe('target-attached');
            await pipe.send('Runtime.enable', {}, session.id);
            await pipe.send('Runtime.addBinding', { name: ACTION_BINDING, executionContextName: WORLD_NAME }, session.id);
            reportProbe('binding-registered');
          }

          if (!await findFrame(pipe, session, installation, reportProbe)) throw new Error();
          if (session.mounted && latest && session.revision !== revision) {
            const applied = await evaluate(pipe, session, '(' + state + '.update(' + JSON.stringify(latest) + '), true)', reportProbe);
            if (applied) {
              session.revision = revision;
              reportProbe('quota-result-applied');
            }
          }
        } catch {
          reportProbe('session-unavailable');
          sessions.delete(target);
          if (session) await detach(pipe, session);
        }
      }

      if (anyMounted()) {
        reportProbe('rail-mounted');
        await marker.write();
        if (announceReady) {
          announceReady = false;
          if (!options.verify) console.log('The embedded Codex quota panel is ready.');
        }
        if (Date.now() >= nextRefresh) refresh();
        if (options.verify && latest) {
          if (latest.error) throw new Error('The embedded view mounted, but live quota could not be read (' + latest.error.code + ').');
          if ([...sessions.values()].some((session) => session.mounted && session.revision === revision)) {
            console.log('Verified the embedded Codex quota panel and live quota read.');
            return;
          }
        }
      } else {
        await marker.remove();
      }

      if (options.verify && Date.now() >= startupDeadline) {
        throw new Error('The embedded Codex quota panel could not be verified. Close existing desktop windows before launching again.');
      }
      await delay(POLL_INTERVAL_MS, undefined, { signal: lifecycle.signal }).catch(() => {});
    }

    if (!expectedClose && (!seenAppPage || options.verify)) {
      throw new Error('The desktop app closed before the panel mounted. Close the existing desktop app and try again.');
    }
  } finally {
    stop();
    await Promise.allSettled([...sessions.values()].map((session) => detach(pipe, session)));
    await marker.remove();
    if (options.verify && !pipe.closed) await pipe.send('Browser.close').catch(() => {});
    pipe.close();
    child.unref();
    process.removeListener('SIGINT', shutDown);
    process.removeListener('SIGTERM', shutDown);
    await refreshInFlight;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  let renderer;
  try {
    renderer = readFileSync(join(__dirname, 'dist', 'embedded-rail.js'), 'utf8');
  } catch {
    throw new Error('The embedded panel is missing. Run npm run build before launching.');
  }

  const args = ['--remote-debugging-pipe'];
  if (options.profile) args.unshift('--user-data-dir=' + options.profile);
  const child = spawn(options.app, args, {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  });
  if (process.env.CAZZTOOLS_REPORT_DESKTOP_PID === '1') {
    child.once('spawn', () => {
      if (Number.isSafeInteger(child.pid) && child.pid > 0) {
        console.log('CazzTools desktop PID: ' + child.pid);
      }
    });
  }

  const pipe = new EmbeddedPipe(child.stdio[3], child.stdio[4]);
  await observeApp(pipe, child, options, renderer);
}

main().catch((error) => {
  console.error(error?.message || 'The embedded Codex quota panel could not start.');
  process.exitCode = 1;
});
