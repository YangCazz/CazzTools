'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const DEFAULT_EXECUTABLE = process.platform === 'win32' ? 'codex.exe' : 'codex';
const DEFAULT_TIMEOUT_MS = 15_000;

const ERROR_MESSAGES = {
  CLI_NOT_FOUND: 'The Codex CLI executable was not found.',
  CLI_FAILURE: 'The Codex CLI could not return compatible rate-limit data.',
  AUTH_REQUIRED: 'Codex rate limits require a signed-in ChatGPT account.',
  CONNECTION_FAILED: 'Codex could not fetch account rate limits.',
  TIMEOUT: 'The Codex rate-limit request timed out.',
  ABORTED: 'The Codex rate-limit request was canceled.',
};

function rateLimitError(code) {
  const error = new Error(ERROR_MESSAGES[code]);
  error.code = code;
  return error;
}

function accountErrorCode(error) {
  if (error?.code === -32601) return 'CLI_FAILURE';
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/\b(?:401|403)\b|unauthori[sz]ed|not (?:logged|signed) in|(?:auth(?:entication)?|login) (?:is )?required|(?:requires?|only supports?) (?:an? )?chatgpt|api[- ]key(?:[- ]only)?/i.test(message)) {
    return 'AUTH_REQUIRED';
  }
  return 'CONNECTION_FAILED';
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeWindow(kind, value) {
  if (!isRecord(value)) return null;

  const usedPercent = Number.isFinite(value.usedPercent) && value.usedPercent >= 0
    ? value.usedPercent
    : null;
  const durationMinutes = Number.isSafeInteger(value.windowDurationMins) && value.windowDurationMins > 0
    ? value.windowDurationMins
    : null;
  const resetsAt = Number.isSafeInteger(value.resetsAt) && value.resetsAt > 0
    ? value.resetsAt
    : null;

  return usedPercent === null && durationMinutes === null && resetsAt === null
    ? null
    : { kind, usedPercent, durationMinutes, resetsAt };
}

function normalizeBucket(value, fallbackId) {
  if (!isRecord(value)) return null;

  const windows = [normalizeWindow('primary', value.primary), normalizeWindow('secondary', value.secondary)]
    .filter(Boolean);
  if (!windows.length) return null;

  const id = typeof value.limitId === 'string' && value.limitId.trim() ? value.limitId.trim() : fallbackId;
  const name = typeof value.limitName === 'string' && value.limitName.trim()
    ? value.limitName.trim()
    : id === 'codex' ? 'Codex' : id;
  return { id, name, windows };
}

function normalizeCredits(value) {
  if (typeof value?.hasCredits !== 'boolean' || typeof value.unlimited !== 'boolean') return null;

  return {
    balance: typeof value.balance === 'string' ? value.balance : null,
    unlimited: value.unlimited,
    hasCredits: value.hasCredits,
  };
}

function normalizeResetCreditExpiries(credits, fetchedAt) {
  if (!Array.isArray(credits)) return [];

  const expiries = [];
  for (const credit of credits) {
    const expiry = credit?.expiresAt;
    if (credit?.status === 'available' && Number.isSafeInteger(expiry) && expiry > fetchedAt / 1000) {
      expiries.push(expiry);
    }
  }
  return expiries.sort((first, second) => first - second);
}

function normalizeResponse(result) {
  if (!isRecord(result) || (!isRecord(result.rateLimits) && !isRecord(result.rateLimitsByLimitId))) {
    throw rateLimitError('CLI_FAILURE');
  }

  const buckets = new Map();
  const legacyBucket = normalizeBucket(result.rateLimits, 'codex');
  if (legacyBucket) buckets.set(legacyBucket.id, legacyBucket);

  if (isRecord(result.rateLimitsByLimitId)) {
    for (const [id, value] of Object.entries(result.rateLimitsByLimitId)) {
      const bucket = normalizeBucket(value, id);
      if (bucket) buckets.set(bucket.id, bucket);
    }
  }

  const codexBucket = result.rateLimitsByLimitId?.codex;
  const planType = [codexBucket?.planType, result.rateLimits?.planType]
    .find((value) => typeof value === 'string' && value.trim())?.trim() ?? null;
  const credits = normalizeCredits(codexBucket?.credits) ?? normalizeCredits(result.rateLimits?.credits);
  const resetCredits = result.rateLimitResetCredits;
  const count = resetCredits?.availableCount;
  const availableResetCount = Number.isSafeInteger(count) && count >= 0 ? count : null;
  const fetchedAt = Date.now();
  const resetCreditExpiries = availableResetCount === 0 ? [] : normalizeResetCreditExpiries(resetCredits?.credits, fetchedAt);
  return {
    buckets: [...buckets.values()],
    planType,
    credits,
    availableResetCount,
    nextResetCreditExpiresAt: resetCreditExpiries[0] ?? null,
    resetCreditExpiries,
    fetchedAt,
  };
}

function readRateLimits({ executable = DEFAULT_EXECUTABLE, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (signal?.aborted) return Promise.reject(rateLimitError('ABORTED'));

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      reject(rateLimitError('CLI_FAILURE'));
      return;
    }

    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const timeout = setTimeout(() => finish(rateLimitError('TIMEOUT')), timeoutMs);
    let settled = false;
    let initialized = false;

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      lines.close();
      child.stdin.destroy();
      child.stdout.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill();

      if (error) reject(error);
      else resolve(result);
    }

    function cancel() {
      finish(rateLimitError('ABORTED'));
    }

    function send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }

    child.on('error', (error) => {
      finish(rateLimitError(error.code === 'ENOENT' ? 'CLI_NOT_FOUND' : 'CLI_FAILURE'));
    });
    child.on('close', () => finish(rateLimitError('CLI_FAILURE')));
    child.stdin.on('error', () => finish(rateLimitError('CLI_FAILURE')));
    lines.on('error', () => finish(rateLimitError('CLI_FAILURE')));

    lines.on('line', (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(message) || Object.hasOwn(message, 'method')) return;

      if (message.id === 1 && !initialized) {
        if (message.error || !isRecord(message.result)) {
          finish(rateLimitError('CLI_FAILURE'));
          return;
        }

        initialized = true;
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'account/rateLimits/read' });
      } else if (message.id === 2 && initialized) {
        if (message.error) {
          finish(rateLimitError(accountErrorCode(message.error)));
          return;
        }

        try {
          finish(null, normalizeResponse(message.result));
        } catch (error) {
          finish(error);
        }
      }
    });

    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }

    send({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'cazztools_codex_quota', title: 'CazzTools Codex Quota', version: '0.1.0' },
        capabilities: {},
      },
    });
  });
}

module.exports = { readRateLimits };
