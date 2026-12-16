'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const { handler: api } = require('../netlify/functions/plan.js');
const { handler: mcp } = require('../netlify/functions/mcp.js');
const schema = require('../openapi.json');
const op = schema.paths['/api/plan'].post;
const inputSchema = op.requestBody.content['application/json'].schema;
const live = schema.servers[0].url;
const post = data => ({httpMethod:'POST', headers:{'content-type':'application/json'},body:JSON.stringify(data)});

test('read-only planner shares its MCP, OpenAPI and Poppy contract', async () => {
  const rpc = await mcp(post({jsonrpc:'2.0', id:1, method:'tools/list'}));
  const tool = JSON.parse(rpc.body).result.tools.find(t => t.name === 'plan_documents');
  assert.equal(op.operationId, tool.name);
  assert.equal(op['x-openai-isConsequential'], false);
  assert.deepEqual(tool.inputSchema, inputSchema);
  assert.deepEqual(inputSchema.properties.document.enum, ['record','first','progress','summary','operation','test',
    'pathology','report','image','receipt','detail','diagnosis','discharge','visit','surgery']);
  assert.equal(inputSchema.properties.count.maximum, 10);
  assert.equal(inputSchema.additionalProperties, false);
  const { apis, web } = require('../.well-known/poppy.json');
  const refs = require('../poppy-tasks.json').excluded_tasks[0].alternative.references;
  assert.equal(web.disabled, true);
  for (const {type, url} of apis) {
    assert.ok(refs.some(r => r.type === type && r.url === url && (type === 'mcp' ? r.tool : r.operation_id) === tool.name));
  }
});

test('HTTP plan rejects unsafe inputs without echoing fields, free text or malformed bytes', async () => {
  for (const x of [null, [], false, 'PRIVATE', {hospital:'PRIVATE'}, {document:'PRIVATE'}, {delivery:'PRIVATE'},
    {count:'1'}, {count:0}, {count:11}, {count:1.2}, {name:'PRIVATE'}, {price:1}, {['__proto__']:'PRIVATE'}]) {
    const r=await api(post(x));
    assert.equal(r.statusCode,400);
    assert.equal(JSON.parse(r.body).ok,false);
    assert.doesNotMatch(r.body,/PRIVATE/);
  }
  assert.equal((await api({...post({}), queryStringParameters:{q:'PRIVATE'}})).statusCode,400);
  assert.equal((await api({...post({}), body:'{' })).statusCode,400);
  assert.equal((await api({...post({}), body:'/w==', isBase64Encoded:true })).statusCode,400);
  assert.equal((await api(post('x'.repeat(513)))).statusCode,413);
  assert.equal((await api({...post({}), headers:{'content-type':'text/plain'}})).statusCode,415);
  assert.equal((await api({httpMethod:'GET'})).statusCode,405);
  assert.equal((await api({httpMethod:'OPTIONS'})).statusCode,204);
});

test('WebMCP only posts public codes on demand and preserves the two existing tools during outage', async () => {
  const calls=[], tools={};
  const registry={registerTool: tool => { tools[tool.name] = tool; }};
  const origin='https://preview.example';
  const hospitalLink='https://hospital.example/info';
  const fetch=async (path,req) => {
    if (path==='/agent/hospitals.json') return {json:async()=>require('../agent/hospitals.json')};
    if (path==='/openapi.json') return {json:async()=>schema};
    calls.push({path,req});
    if (calls.length>1) throw Error('mock outage');
    return {ok:true,json:async()=>({ok:true,applicationUrl:live+'/#P001RE',links:[hospitalLink,live+'/guide/']})};
  };
  await runInNewContext(readFileSync(require.resolve('../guide/tools.js'),'utf8'),{
    document:{}, window:{addEventListener(){}}, navigator:{modelContext:registry},
    location:{origin}, URL, AbortController,fetch,createSeoryuGuide:require('../agent/rules.js'),
  });
  const { execute } = tools.plan_documents;
  for (const input of [false,null,[],{name:'PRIVATE'},{price:1},{count:11},{count:0},{count:'1'},
    {document:'PRIVATE'},{delivery:'PRIVATE'},{hospital:'PRIVATE'},{hospital:['H001']},{['__proto__']:'PRIVATE'}]) {
    assert.equal((await execute(input)).ok,false);
  }
  assert.equal(calls.length,0);
  const input={hospital:'H001',document:'record',delivery:'email',count:1};
  const result=await execute(input);
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,'/api/plan');
  assert.equal(calls[0].req.credentials,'omit');
  assert.equal(calls[0].req.referrerPolicy,'no-referrer');
  assert.deepEqual(JSON.parse(calls[0].req.body),input);
  assert.equal(result.applicationUrl,origin+'/#P001RE');
  assert.equal(result.links[0],hospitalLink);
  assert.equal(result.links[1],origin+'/guide/');
  assert.equal((await execute({count:10})).ok,false);
  assert.equal(calls.length,2);
  assert.ok((await tools.list_hospitals.execute()).hospitals.length);
  assert.equal((await tools.estimate_service.execute({hospital:'H001',document:'image'})).ok,true);
  assert.equal(calls.length,2);
});

test('plan HTTP body limits, private headers and planner errors are isolated from intake', async () => {
  const calls=[], exported={};
  runInNewContext(readFileSync(require.resolve('../netlify/functions/plan.js'),'utf8'), {
    exports:exported, Buffer, TextDecoder,
    require: path=>{
      if (path==='../../openapi.json') return schema;
      assert.equal(path,'../../agent/planner.js');
      return {plan:args=>{
        calls.push({...args});
        if (args.hospital==='H999') throw Error('PRIVATE');
        return {ok:true};
      }};
    },
  });
  const input={hospital:'H001',document:'summary',delivery:'post',count:10};
  const event=post(input);
  event.headers['Poppy-Session']='PRIVATE';
  event.headers['Poppy-Version']='1.0';
  event.body=Buffer.from(event.body.padEnd(512,' ')).toString('base64');
  event.isBase64Encoded=true;
  const result=await exported.handler(event);
  assert.equal(result.statusCode,200);
  assert.equal(result.headers['Cache-Control'],'no-store');
  assert.deepEqual(calls,[input]);
  const error=await exported.handler(post({hospital:'H999'}));
  assert.equal(error.statusCode,503);
  assert.doesNotMatch(error.body,/PRIVATE/);
  assert.equal((await exported.handler(post({}))).statusCode,200);
});
