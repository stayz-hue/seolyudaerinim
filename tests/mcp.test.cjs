'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const source = readFileSync(require.resolve('../netlify/functions/mcp.js'), 'utf8');
const planSource = readFileSync(require.resolve('../netlify/functions/plan.js'), 'utf8');
const current = '2026-07-28';
const client = {
  'io.modelcontextprotocol/protocolVersion': current,
  'io.modelcontextprotocol/clientCapabilities': {},
};
const request = (method, params = {}) => ({ jsonrpc: '2.0', id: 0, method, params });
const call = (args, name = 'estimate_service') => request('tools/call', { name, arguments: args });
const sample = { hospital: 'H001', document: 'record', delivery: 'post' };

// Run without credentials, network or the production data files. Reject other imports.
function setup() {
  const exports = {}, calls = [];
  let now = 1;
  const service = {
    catalog: () => ({ hospitals: [{ id: 'H001', documents: [{ id: 'record' }] }] }),
    quote: args => {
      calls.push({ ...args });
      if (args.hospital === 'H998') throw Error('internal details');
      return args.hospital === 'H001' ? { ok: true, amount: 45000 } : { ok: false, reason: 'unlisted' };
    },
  };
  const api = {};
  runInNewContext(planSource, {
    exports: api, Buffer, TextDecoder,
    require: path => {
      if (path === '../../openapi.json') return require('../openapi.json');
      assert.equal(path, '../../agent/planner.js');
      return {plan: args => {
        calls.push({ ...args });
        if (args.hospital==='H998') throw Error('internal details');
        if (args.hospital==='H999') return {ok:false,message:'unlisted'};
        return {ok:true, selected:args};
      }};
    },
  });
  runInNewContext(source, {
    exports, Buffer, TextDecoder, Date: { now: () => now },
    require: path => {
      if (path === './plan.js') return api;
      assert.equal(path, '../../agent/service.cjs'); return service;
    },
  });
  const post = async (body, headers = {}, event = {}) => {
    const response = await exports.handler({
      httpMethod: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json, text/event-stream', ...headers },
      ...event,
    });
    if (response.body) response.rpc = JSON.parse(response.body);
    return response;
  };
  const modern = (req, headers = {}, meta = client) => post({
    ...req, params: { ...req.params, _meta: meta },
  }, {
    'Mcp-Method': req.method, 'MCP-Protocol-Version': current,
    ...(req.params.name && { 'Mcp-Name': req.params.name }), ...headers,
  });
  return { post, modern, calls, advance: () => { now += 10000; } };
}

test('legacy initialize negotiates compatible versions, no session or side effects', async () => {
  const { post, calls } = setup();
  for (const v of ['2025-11-25', '2025-06-18', '2025-03-26', '2099-01-01']) {
    const r = await post(request('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'test', version: '1' } }));
    assert.equal(r.statusCode, 200);
    assert.equal(r.rpc.id, 0);
    assert.equal(r.rpc.result.protocolVersion, v === '2025-06-18' ? v : '2025-11-25');
    assert.deepEqual(r.rpc.result.capabilities, { tools: {} });
    assert.equal(r.headers['Mcp-Session-Id'], undefined);
  }
  const ready = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(ready.statusCode, 202);
  assert.equal(ready.body, '');
  assert.deepEqual((await post(request('ping'))).rpc.result, {});
  assert.equal(calls.length, 0);
});

test('modern discovery and deterministic read-only tools work without a handshake', async () => {
  const { post, modern } = setup();
  const info = (await modern(request('server/discover'))).rpc.result;
  assert.equal(info.resultType, 'complete');
  assert.equal(info.supportedVersions[0], current);
  assert.ok(info._meta['io.modelcontextprotocol/serverInfo'].version);
  const tools = (await modern(request('tools/list'))).rpc.result.tools;
  assert.deepEqual(tools, (await post(request('tools/list'))).rpc.result.tools);
  assert.deepEqual(tools.map(t => t.name), ['list_hospitals', 'estimate_service', 'plan_documents']);
  for (const t of tools) {
    assert.equal(t.inputSchema.additionalProperties, false);
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.annotations.destructiveHint, false);
  }
  const r = await modern(request('tools/call', { name: 'list_hospitals' }));
  assert.equal(r.rpc.result.structuredContent.hospitals[0].id, sample.hospital);
  assert.equal(r.rpc.result.isError, false);
});

test('quote returns matching structured and text results and never forwards metadata', async () => {
  const { post, modern, calls } = setup();
  const encodedName = '=?base64?' + Buffer.from('estimate_service').toString('base64') + '?=';
  const r = await modern(call(sample), { 'Mcp-Name': encodedName }, { ...client, 'test/opaque': 'private' });
  assert.equal(r.rpc.result.structuredContent.amount, 45000);
  assert.deepEqual(JSON.parse(r.rpc.result.content[0].text), r.rpc.result.structuredContent);
  assert.doesNotMatch(r.body, /private/);
  const noDelivery = { hospital: 'H001', document: 'image' };
  const encoded = Buffer.from(JSON.stringify(call(noDelivery))).toString('base64');
  assert.equal((await post(encoded, {}, { isBase64Encoded: true })).rpc.result.isError, false);
  assert.deepEqual(calls, [sample, noDelivery]);
  assert.equal((await post(call({ ...sample, hospital: 'H999' }))).rpc.result.isError, true);
  const failure = await post(call({ ...sample, hospital: 'H998' }));
  assert.equal(failure.rpc.error.code, -32603);
  assert.doesNotMatch(failure.body, /internal details/);
});

test('header and metadata errors fail before dispatch', async () => {
  const { post, modern, calls } = setup();
  for (const headers of [{ 'Mcp-Name': undefined }, { 'Mcp-Method': 'tools/list' }, { 'Mcp-Name': 'list_hospitals' },
    { 'Mcp-Name': '=?base64?####?=' }, { 'MCP-Protocol-Version': undefined }, { 'MCP-Protocol-Version': '2025-06-18' }]) {
    const r = await modern(call(sample), headers);
    assert.equal(r.statusCode, 400);
    assert.equal(r.rpc.error.code, -32020);
  }
  assert.equal((await modern(call(sample), {}, { 'io.modelcontextprotocol/protocolVersion': current })).rpc.error.code, -32602);
  const future = await post(call(sample), { 'MCP-Protocol-Version': '2099-01-01' });
  assert.equal(future.rpc.error.code, -32022);
  assert.equal(future.rpc.error.data.supported[0], current);
  const unsupported = await modern(request('payments/submit'));
  assert.equal(unsupported.statusCode, 404);
  assert.equal(unsupported.rpc.error.code, -32601);
  assert.equal(calls.length, 0);
});

test('free text, extra fields, unknown tools and malformed inputs fail closed without echo', async () => {
  const { post, calls } = setup();
  for (const args of [{}, { ...sample, name: 'private' }, { ...sample, amount: 1 }, { ...sample, ['__proto__']: {} },
    { ...sample, hospital: ['H001'] }, { ...sample, hospital: 'private' }, { ...sample, document: null },
    { ...sample, document: 'private' }, { ...sample, delivery: 'private' }, { ...sample, delivery: null }]) {
    const r = await post(call(args));
    assert.equal(r.rpc.result.isError, true);
    assert.doesNotMatch(r.body, /private/);
  }
  assert.equal((await post(call({ name: 'private' }, 'list_hospitals'))).rpc.result.isError, true);
  for (const req of [call(sample, 'submit'), call({}, 'constructor'), call(null), call([sample]),
    request('tools/call', { name: 'estimate_service', arguments: sample, nameExtra: 'private' })]) {
    assert.equal((await post(req)).rpc.error.code, -32602);
  }
  assert.equal(calls.length, 0);
});

test('origin, content type, encoding, size, query and envelope checks', async () => {
  const { post, calls } = setup();
  for (const origin of ['null', '', 'http://chatgpt.com', 'https://chatgpt.com.example.org']) {
    assert.equal((await post(call(sample), { Origin: origin })).statusCode, 403);
  }
  const duplicate = await post(call(sample), { Origin: 'https://chatgpt.com' },
    { multiValueHeaders: { origin: ['https://chatgpt.com', 'null'] } });
  assert.equal(duplicate.statusCode, 403);
  const allowed = await post('', { Origin: 'https://chatgpt.com' }, { httpMethod: 'OPTIONS' });
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.headers['Access-Control-Allow-Origin'], 'https://chatgpt.com');
  for (const httpMethod of ['GET', 'PUT', 'DELETE']) assert.equal((await post('', {}, { httpMethod })).statusCode, 405);
  assert.equal((await post(call(sample), { 'Content-Type': 'text/plain' })).statusCode, 415);
  assert.equal((await post(call(sample), { Accept: 'text/html' })).statusCode, 406);
  assert.equal((await post(call(sample), {}, { queryStringParameters: { q: 'private' } })).statusCode, 400);
  assert.equal((await post('가'.repeat(6000))).statusCode, 413);
  assert.equal((await post('{')).rpc.error.code, -32700);
  for (const req of [null, [call(sample)], { ...call(sample), id: null }, { ...call(sample), id: {} }, { ...call(sample), id: 0.5 }]) {
    assert.equal((await post(req)).rpc.error.code, -32600);
  }
  assert.equal((await post({ ...call(sample), id: undefined })).statusCode, 400);
  assert.equal(calls.length, 0);
});

test('burst guard on the direct function resets without keeping user identifiers', async () => {
  const { post, advance } = setup();
  for (let i = 0; i < 120; i++) assert.equal((await post(request('ping'))).statusCode, 200);
  assert.equal((await post(request('ping'))).statusCode, 429);
  advance();
  assert.equal((await post(request('ping'))).statusCode, 200);
});

test('plan_documents validates optional codes and submits no request metadata to the planner', async () => {
  const { modern, post, calls } = setup();
  const name = 'plan_documents';
  const args = { hospital:'H044', document:'detail', count:10, delivery:'email' };
  for (const input of [{}, {hospital:'H044'}, args]) {
    const req = call(input, name);
    const result = await modern(req, {}, { ...client, 'test/info':'private' });
    assert.equal(result.rpc.result.isError, false);
    assert.deepEqual(result.rpc.result.structuredContent, {ok:true, selected:input});
    assert.doesNotMatch(result.body, /private/);
  }
  assert.deepEqual(calls, [{}, {hospital:'H044'}, args]);
  for (const bad of [{ count:0 }, { count:'1' }, { count:1.1 }, { count:11 }, { document:'private' },
    { hospital:'private' }, { name:'private' }, { delivery:'private' }, { hospital:['H001'] }, { ['__proto__']:{} }]) {
    const response = await post(call(bad, name));
    assert.equal(response.rpc.result.isError, true);
    assert.doesNotMatch(response.body, /private/);
  }
  assert.equal(calls.length, 3);
  assert.equal((await post(call({hospital:'H999'},name))).rpc.result.isError, true);
  const failed = await modern(call({hospital:'H998'}, name));
  assert.equal(failed.rpc.error.code, -32603);
  assert.doesNotMatch(failed.body, /internal details/);
});
