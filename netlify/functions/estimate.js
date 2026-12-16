'use strict';
const {quote} = require('../../agent/service.cjs');
exports.handler = async event => {
  const headers = {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff', 'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'POST, OPTIONS', 'Access-Control-Allow-Headers':'Content-Type, Poppy-Version, Poppy-Session'};
  const reply = (statusCode, data) => ({statusCode, headers, body: data ? JSON.stringify(data) : ''});
  const reject = status => reply(status, {ok:false,message:'병원·서류·수령 방법 코드만 JSON으로 보내세요.'});
  if (event.httpMethod === 'OPTIONS') return reply(204);
  if (event.httpMethod !== 'POST') {headers.Allow='POST, OPTIONS'; return reject(405);}
  if (Object.keys(event.queryStringParameters || {}).length) return reject(400);
  const h = event.headers || {};
  if (!/^application\/json(?:\s*;|$)/i.test(h['content-type'] || h['Content-Type'] || '')) return reject(415);
  const body = event.body || '';
  if (body.length > 688) return reject(413);
  const bytes = Buffer.from(body, event.isBase64Encoded ? 'base64' : 'utf8');
  if (bytes.length > 512) return reject(413);
  let input;
  try {input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {return reject(400);}
  const result=quote(input);
  return reply(result.ok ? 200 : 400, result);
};
