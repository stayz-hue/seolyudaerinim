'use strict';

// The HTTP and MCP transports share this public, read-only contract. No request
// headers, session data, query strings, or unrecognized parameters reach plan().
const operation = require('../../openapi.json').paths['/api/plan'].post;
const inputSchema = operation.requestBody.content['application/json'].schema;
const fields = inputSchema.properties;
const hospital = new RegExp(fields.hospital.pattern);
const invalid = () => ({ok:false, message:'병원·서류·수령 방법 코드와 서로 다른 병원 수(1~10)만 JSON으로 보내세요.'});

function lookup(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const args = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(fields, key)) return invalid();
    if (key === 'hospital') {
      if (typeof value !== 'string' || !hospital.test(value)) return invalid();
    } else if (key === 'count') {
      if (!Number.isInteger(value) || value < fields.count.minimum || value > fields.count.maximum) return invalid();
    } else if (!fields[key].enum.includes(value)) return invalid();
    args[key] = value;
  }
  // Loading a planner or directory on demand keeps the old quote and intake independent.
  return require('../../agent/planner.js').plan(args);
}

exports.planTool = { name:operation.operationId, title:operation.summary, description:operation.description, inputSchema };
exports.lookup = lookup;
let expires = 0, requests = 0;
exports.handler = async event => {
  const headers = {
    'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff', 'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type, Poppy-Version, Poppy-Session',
  };
  const reply = (statusCode, data) => ({statusCode, headers, body:data ? JSON.stringify(data) : ''});
  if (event.httpMethod === 'OPTIONS') return reply(204);
  if (event.httpMethod !== 'POST') {
    headers.Allow = 'POST, OPTIONS';
    return reply(405, {ok:false,message:'POST로 조회하세요.'});
  }
  // Supplemental per-instance guard for direct function requests. No IP or user ID kept.
  const now = Date.now();
  if (now >= expires) { expires = now + 10000; requests = 0; }
  if (++requests > 120) {
    headers['Retry-After'] = '10';
    return reply(429, {ok:false,message:'잠시 후 다시 조회해 주세요.'});
  }
  if (Object.keys(event.queryStringParameters || {}).length) return reply(400, invalid());
  const h = event.headers || {};
  if (!/^application\/json(?:\s*;|$)/i.test(h['content-type'] || h['Content-Type'] || '')) return reply(415, invalid());
  const body = event.body || '';
  if (typeof body !== 'string') return reply(400, invalid());
  if (body.length > 684) return reply(413, invalid());
  const bytes = Buffer.from(body, event.isBase64Encoded ? 'base64' : 'utf8');
  if (bytes.length > 512) return reply(413, invalid());
  let input;
  try { input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { return reply(400, invalid()); }
  try {
    const result = lookup(input);
    return reply(result.ok ? 200 : 400, result);
  } catch {
    return reply(503, {ok:false,message:'지금은 서류별 안내를 조회할 수 없어요. 잠시 후 다시 시도하세요.'});
  }
};
