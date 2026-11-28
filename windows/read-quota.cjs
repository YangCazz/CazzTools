'use strict';

const { isAbsolute } = require('node:path');
const { readRateLimits } = require('../src/rate-limits.cjs');

const EXECUTABLE_OPTION = '--codex-executable';
const READER_ERROR_CODES = new Set([
  'CLI_NOT_FOUND',
  'CLI_FAILURE',
  'AUTH_REQUIRED',
  'CONNECTION_FAILED',
  'TIMEOUT',
  'ABORTED',
]);

async function readQuota(args) {
  const [option, fallback] = args;
  if (args.length !== 0 && (args.length !== 2 || option !== EXECUTABLE_OPTION || !isAbsolute(fallback))) {
    return {
      error: {
        code: 'INVALID_ARGUMENTS',
        message: 'Use --codex-executable followed by an absolute executable path.',
      },
    };
  }

  try {
    return await readRateLimits({
      executable: process.env.CODEX_QUOTA_EXECUTABLE?.trim() || fallback,
    });
  } catch (error) {
    if (READER_ERROR_CODES.has(error?.code)) {
      return { error: { code: error.code, message: error.message } };
    }
    return {
      error: { code: 'UNAVAILABLE', message: 'Codex quota data could not be read.' },
    };
  }
}

readQuota(process.argv.slice(2)).then((result) => {
  process.stdout.write(`${JSON.stringify(result)}\n`);
});
