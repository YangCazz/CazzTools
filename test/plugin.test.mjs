import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const pluginSource = fileURLToPath(new URL('../plugins/codex-quota/', import.meta.url));
const fakeCodex = `
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
assert.deepEqual(process.argv.slice(2), ['--listen', 'stdio://']);

const fixture = JSON.parse(process.env.CAZZTOOLS_TEST_RATE_LIMITS);
let initialized = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ id: request.id, result }) + '\\n');
  switch (request.method) {
    case 'initialize':
      assert.equal(typeof request.params.clientInfo.name, 'string');
      reply({});
      break;
    case 'initialized':
      initialized = true;
      break;
    case 'account/rateLimits/read':
      assert.equal(initialized, true);
      reply(fixture);
      break;
    default:
      assert.fail('Unexpected Codex call: ' + request.method);
  }
});
`;

async function connectPlugin(context, quotaResponse) {
  const pluginRoot = await mkdtemp(join(tmpdir(), 'cazztools-plugin-'));
  const client = new Client({ name: 'cazztools-test', version: '1.0.0' });
  context.after(async () => {
    try {
      await client.close();
    } finally {
      await rm(pluginRoot, { recursive: true, force: true });
    }
  });

  await cp(pluginSource, pluginRoot, { recursive: true });
  const manifest = JSON.parse(await readFile(join(pluginRoot, '.codex-plugin', 'plugin.json'), 'utf8'));
  const config = JSON.parse(await readFile(resolve(pluginRoot, manifest.mcpServers), 'utf8'));
  const server = config.mcpServers['codex-quota'];
  assert.equal(server.command, 'node');
  assert(server.env_vars.includes('CODEX_QUOTA_EXECUTABLE'));

  const cwd = resolve(pluginRoot, server.cwd);
  await writeFile(join(cwd, 'app-server'), fakeCodex, 'utf8');
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: server.args,
    cwd,
    env: {
      CODEX_QUOTA_EXECUTABLE: process.execPath,
      CAZZTOOLS_TEST_RATE_LIMITS: JSON.stringify(quotaResponse),
    },
  }));
  return client;
}

test('packaged plugin discovers both sidebar entrypoints and reads quota through Codex', async (context) => {
  const earlierExpiry = 4_000_000_000;
  const laterExpiry = 4_000_000_500;
  const client = await connectPlugin(context, {
    rateLimits: { limitId: 'codex', primary: { usedPercent: 5 } },
    rateLimitsByLimitId: {
      codex: {
        planType: 'plus',
        credits: { balance: '12.50', hasCredits: true, unlimited: false },
        primary: { usedPercent: 25.5, windowDurationMins: 300, resetsAt: earlierExpiry },
        secondary: { usedPercent: 80, windowDurationMins: 10_080 },
      },
      extra: { limitName: 'Extra limit', primary: { usedPercent: 0, windowDurationMins: 60 } },
    },
    rateLimitResetCredits: {
      availableCount: 3,
      credits: [
        { id: 'unused-later', status: 'available', expiresAt: laterExpiry },
        { id: 'redeemed', status: 'consumed', expiresAt: earlierExpiry - 1 },
        { id: 'expired', status: 'available', expiresAt: 1 },
        { id: 'unused-earlier', status: 'available', expiresAt: earlierExpiry },
      ],
    },
  });

  const { tools } = await client.listTools();
  const { resources } = await client.listResources();
  const entrypoints = [
    { name: 'open_codex_quota', type: 'thread', view: 'thread', uri: 'ui://codex-quota/panel' },
    { name: 'open_codex_quota_sidebar', type: 'global', view: 'sidebar', uri: 'ui://codex-quota/sidebar' },
  ];
  assert.deepEqual(tools.map(({ name }) => name).sort(), [...entrypoints.map(({ name }) => name), 'refresh_codex_quota']);
  for (const { name, type, view, uri } of entrypoints) {
    const tool = tools.find((entry) => entry.name === name);
    assert.deepEqual(tool._meta['openai/ui'].entrypoints, [{ type }]);
    assert.equal(tool._meta.ui.resourceUri, uri);
    assert(resources.some((resource) => resource.uri === uri));

    const { contents } = await client.readResource({ uri });
    assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
    assert(contents[0].text.includes(`<body data-initial-view="${view}">`));
    assert(!contents[0].text.includes('/* PANEL_SCRIPT */'));
  }

  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.deepEqual(tool._meta.ui.visibility, ['app']);
    const before = Date.now();
    const result = await client.callTool({ name: tool.name, arguments: {} });
    assert.notEqual(result.isError, true);
    const { fetchedAt, ...quota } = result.structuredContent;
    assert(fetchedAt >= before && fetchedAt <= Date.now());
    assert.deepEqual(quota, {
      buckets: [
        { id: 'codex', name: 'Codex', windows: [
          { kind: 'primary', usedPercent: 25.5, durationMinutes: 300, resetsAt: earlierExpiry },
          { kind: 'secondary', usedPercent: 80, durationMinutes: 10_080, resetsAt: null },
        ] },
        { id: 'extra', name: 'Extra limit', windows: [
          { kind: 'primary', usedPercent: 0, durationMinutes: 60, resetsAt: null },
        ] },
      ],
      planType: 'plus',
      credits: { balance: '12.50', hasCredits: true, unlimited: false },
      availableResetCount: 3,
      nextResetCreditExpiresAt: earlierExpiry,
      resetCreditExpiries: [earlierExpiry, laterExpiry],
    });
  }
});

test('legacy Codex quota preserves zero and distinguishes an unknown reset count', async (context) => {
  for (const { label, resetCredits, expected } of [
    { label: 'zero resets', resetCredits: { availableCount: 0, credits: [] }, expected: 0 },
    { label: 'unknown resets', resetCredits: null, expected: null },
  ]) {
    await context.test(label, async (scenario) => {
      const client = await connectPlugin(scenario, {
        rateLimits: { primary: { usedPercent: 0, windowDurationMins: 300 } },
        rateLimitResetCredits: resetCredits,
      });
      const { structuredContent: quota } = await client.callTool({ name: 'refresh_codex_quota', arguments: {} });
      assert.deepEqual(quota.buckets, [{ id: 'codex', name: 'Codex', windows: [
        { kind: 'primary', usedPercent: 0, durationMinutes: 300, resetsAt: null },
      ] }]);
      assert.equal(quota.availableResetCount, expected);
      assert.equal(quota.nextResetCreditExpiresAt, null);
      assert.deepEqual(quota.resetCreditExpiries, []);
    });
  }
});
