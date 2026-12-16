'use strict';

// Stateless Streamable HTTP. This module only reads the public guide, catalog and quote.
// No calls to intake, patient records, payment, or tracking endpoints.
const { catalog, quote } = require('../../agent/service.cjs');

const { planTool, lookup } = require('./plan.js');
const current = '2026-07-28';
// Older revisions require batch or SSE behavior that this single-message endpoint does not advertise.
const legacy = ['2025-11-25', '2025-06-18'];
const versions = [current, ...legacy];
const prefix = 'io.modelcontextprotocol/';
const serverInfo = { name: 'seoryu-daerinim', title: '서류대리님', version: '1.1.0' };
const capabilities = { tools: {} };
const instructions = '병원명과 주소를 대조한 뒤 공개 코드만 사용하세요. 개인 정보나 진료 내용을 요청하거나 전송하지 마세요. 본인 발급을 먼저 안내하세요. 대행은 서울·경기 병원의 보험사 제출용으로 성인 본인의 동의와 서명이 필요합니다. 정신과 기록은 제외합니다. 미성년자·사망자·동의 곤란·신규 진단서는 일반 신청으로 연결하지 마세요. 신청, 서명, 입금은 이용자가 직접 진행합니다.';
const allowedOrigins = new Set([
  'https://grand-raindrop-d7f7de.netlify.app',
  'https://seoryu-daerinim.daeriseo.chatgpt.site',
  'https://chatgpt.com', 'https://claude.ai', 'https://gemini.google.com',
  'https://muse.ai', 'https://playmcp.kakao.com', 'https://pickle.com', 'https://www.pickle.com',
]);
const toolInfo = {
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  _meta: { securitySchemes: [{ type: 'noauth' }] },
};
const hospitalCode = /^H[0-9]{3}$/;
const documents = ['record', 'image'];
const deliveries = ['post', 'email'];
const tools = [
  {
    ...toolInfo, name: 'list_hospitals', title: '병원과 서류 목록 조회',
    description: '서울·경기 병원에 직접 가기 어려워 진료기록 사본이나 MRI·CT 영상 CD·DVD를 대신 받을 수 있는지 물을 때 사용합니다. 이름과 주소, 서류 종류, 병원 안내 출처를 반환합니다. 목록에 없으면 별도 확인이 필요합니다.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    ...toolInfo, name: 'estimate_service', title: '서류 발급 대행 비용 조회',
    description: '특정 병원의 진료기록 사본·영상 대리 발급 비용이나 수령 방법을 물을 때 사용합니다. 한 곳의 대행료·등기료·병원 발급비를 구분하고, 이용자가 직접 확인할 신청 링크를 반환합니다. 신청이나 입금은 처리하지 않습니다.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['hospital', 'document'],
      properties: {
        hospital: { type: 'string', pattern: hospitalCode.source, description: 'list_hospitals에서 확인한 병원 코드' },
        document: { type: 'string', enum: documents, description: 'record 진료기록 사본, image 영상 사본' },
        delivery: { type: 'string', enum: deliveries, description: 'post 우편, email 이메일. 미정이면 생략하세요.' },
      },
    },
  },
  { ...toolInfo, ...planTool },
];

const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const only = (obj, keys) => Object.keys(obj).every(key => keys.includes(key));
function runTool(name, args = {}) {
  const invalid = () => ({
    isError: true,
    content: [{ type: 'text', text: 'list_hospitals는 입력값 없이, estimate_service는 병원·서류 코드와 선택한 수령 방식만 보내세요. 개인 정보는 제외하세요.' }],
  });
  let data;
  if (name === 'list_hospitals') {
    if (!only(args, [])) return invalid();
    data = catalog();
  } else if (name === planTool.name) {
    data = lookup(args);
  } else {
    const { hospital, document, delivery } = args;
    if (!only(args, ['hospital', 'document', 'delivery']) ||
        typeof hospital !== 'string' || !hospitalCode.test(hospital) ||
        !documents.includes(document) || (delivery !== undefined && !deliveries.includes(delivery))) return invalid();
    data = quote(args);
  }
  return { isError: data.ok === false, structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

// MCP 2026 mirrors method, name, and version in HTTP headers.
function matchesName(header, name) {
  if (typeof header !== 'string' || typeof name !== 'string') return false;
  if (header.startsWith('=?base64?') && header.endsWith('?=')) {
    return header.slice(9, -2) === Buffer.from(name, 'utf8').toString('base64');
  }
  return /^[\x20-\x7e]+$/.test(header) && header === name;
}

// Local burst guard, including the direct function URL. No client identifiers retained.
let expires = 0, requests = 0;
const maxBody = 16 * 1024;
exports.handler = async function handler(event) {
  const h = Object.fromEntries(Object.entries(event.headers || {}).map(([key, val]) => [key.toLowerCase(), val]));
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
  const empty = statusCode => ({ statusCode, headers, body: '' });
  // A gateway can give us both a collapsed header and the individual original values.
  for (const [key, values] of Object.entries(event.multiValueHeaders || {})) {
    if (key.toLowerCase() !== 'origin') continue;
    if (!Array.isArray(values) || values.length !== 1 ||
        (h.origin !== undefined && h.origin !== values[0])) return empty(403);
    h.origin = values[0];
  }
  if (h.origin !== undefined) {
    const ownPreview = /^deploy-preview-[1-9]\d*--grand-raindrop-d7f7de\.netlify\.app$/.test(h.host)
      && h.origin === 'https://' + h.host;
    if (!allowedOrigins.has(h.origin) && !ownPreview) return empty(403);
    headers['Access-Control-Allow-Origin'] = h.origin;
  }
  if (event.httpMethod === 'OPTIONS') {
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Poppy-Version, Poppy-Session';
    return empty(204);
  }
  if (event.httpMethod !== 'POST') {
    headers.Allow = 'POST, OPTIONS';
    return empty(405);
  }
  const now = Date.now();
  if (now >= expires) { expires = now + 10000; requests = 0; }
  if (++requests > 120) {
    headers['Retry-After'] = '10';
    return empty(429);
  }
  if (!/^application\/json\s*(;|$)/i.test(h['content-type'])) return empty(415);
  if (h.accept && !/(?:^|,)\s*(?:application\/(?:json|\*)|\*\/\*)\s*(?:;|,|$)/i.test(h.accept)) return empty(406);
  if (Object.keys(event.queryStringParameters || {}).length) return empty(400);

  let id;
  headers['Content-Type'] = 'application/json; charset=utf-8';
  const send = (statusCode, payload) => ({ statusCode, headers, body: JSON.stringify({ jsonrpc: '2.0', id, ...payload }) });
  const fail = (code, message, status = 400, data) => send(status, { error: { code, message, data } });
  const invalid = () => fail(-32602, 'Invalid params');
  let request;
  try {
    const body = event.body || '';
    if (body.length > 4 * Math.ceil(maxBody / 3)) return empty(413);
    const bytes = Buffer.from(body, event.isBase64Encoded ? 'base64' : 'utf8');
    if (bytes.length > maxBody) return empty(413);
    request = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { return fail(-32700, 'Parse error'); }
  if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
      !only(request, ['jsonrpc', 'id', 'method', 'params'])) return fail(-32600, 'Invalid request');
  const { method, params = {} } = request;
  if (request.id !== undefined) {
    if (!(Number.isSafeInteger(request.id) || (typeof request.id === 'string' && request.id.length <= 128))) {
      return fail(-32600, 'Invalid request');
    }
    id = request.id;
  }
  if (!isObject(params) || (params._meta !== undefined && !isObject(params._meta))) return invalid();
  const version = h['mcp-protocol-version'];
  const requested = params._meta?.[prefix + 'protocolVersion'];
  const modern = version === current || requested !== undefined;
  const mismatch = () => fail(-32020, 'Header mismatch');
  if (modern && requested === undefined) return invalid();
  if (modern && version !== requested) return mismatch();
  if (version !== undefined && !versions.includes(version)) {
    if (typeof version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(version)) return mismatch();
    return fail(-32022, 'Unsupported protocol version', 400, { supported: versions, requested: version });
  }
  if (modern && (version !== current || !isObject(params._meta[prefix + 'clientCapabilities']))) return invalid();
  if ((modern || h['mcp-method'] !== undefined) && h['mcp-method'] !== method) return mismatch();
  const named = ['tools/call', 'prompts/get', 'resources/read'].includes(method);
  if ((modern && named) || h['mcp-name'] !== undefined) {
    if (!named || !matchesName(h['mcp-name'], method === 'resources/read' ? params.uri : params.name)) return mismatch();
  }
  if (id === undefined) return method.startsWith('notifications/') ? empty(202) : empty(400);
  const ok = result => send(200, { result: modern ? {
    resultType: 'complete', _meta: { [prefix + 'serverInfo']: serverInfo }, ...result,
  } : result });
  if (!modern && method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') return invalid();
    const protocolVersion = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0];
    return ok({ protocolVersion, capabilities, serverInfo, instructions });
  }
  if (modern && method === 'server/discover') return ok({ supportedVersions: versions, capabilities, instructions });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return only(params, ['_meta']) ? ok({ tools }) : invalid();
  if (method !== 'tools/call') return fail(-32601, 'Method not found', modern ? 404 : 200);
  if (!only(params, ['_meta', 'name', 'arguments']) || !tools.some(t => t.name === params.name) ||
      (params.arguments !== undefined && !isObject(params.arguments))) return invalid();
  try {
    return ok(runTool(params.name, params.arguments));
  } catch {
    return fail(-32603, 'Service unavailable', 500);
  }
};
