'use strict';
// Offline integration using the repository's actual release data and handlers.
// "live-data" means no fixture catalog or planner. It does not hit the live site.
// The browser host/registry and elapsed clock alone are simulated, not the lookup.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const directory = require('../agent/directory.json');
const facts = require('../agent/facts.json');
const definitions = require('../agent/documents.json');
const { plan } = require('../agent/planner.js');
const { catalog, quote, resolve } = require('../agent/service.cjs');
const { handler: http } = require('../netlify/functions/plan.js');
const { handler: mcp } = require('../netlify/functions/mcp.js');
const spec = require('../openapi.json');
const op = spec.paths['/api/plan'].post;
const origin = spec.servers[0].url;
const first = {hospital:'H001',document:'image',delivery:'post'};
const asJSON = o => JSON.parse(JSON.stringify(o));
const event = input => ({ httpMethod:'POST', headers:{'content-type':'application/json'},body:JSON.stringify(input) });
const rpc = async (input,id=1) => {
  const message=event({jsonrpc:'2.0',id,method:'tools/call',params:{name:op.operationId, arguments:input, _meta:{
    'io.modelcontextprotocol/protocolVersion':'2026-07-28',
    'io.modelcontextprotocol/clientCapabilities':{},
  }}});
  Object.assign(message.headers,{'mcp-protocol-version':'2026-07-28','mcp-method':'tools/call',
    'mcp-name':op.operationId,accept:'application/json, text/event-stream'});
  const reply = await mcp(message);
  assert.equal(reply.statusCode,200);
  const body=JSON.parse(reply.body);
  assert.equal(body.id,id);
  assert.equal(body.result.resultType,'complete');
  return body.result;
};

// Use just the mobile navigator registration surface. No external browser or
// service credentials. Static reads and POSTs stay in this Node process.
async function mobile(origin) {
  const tools={}, posted=[];
  const navigator={userAgentData:{mobile:true},modelContext:{registerTool:t=>{ tools[t.name]=t; }}};
  const fetch=async (path,req)=>{
    assert.equal(req.credentials,'omit');
    assert.equal(req.referrerPolicy,'no-referrer');
    if (path==='/openapi.json') return {ok:true,json:async()=>spec};
    if (path==='/agent/hospitals.json') return {ok:true,json:async()=>require('../agent/hospitals.json')};
    assert.equal(path,'/api/plan');
    assert.equal(req.method,'POST');
    posted.push(JSON.parse(req.body));
    const result=await http({httpMethod:req.method,headers:req.headers,body:req.body});
    return {ok:result.statusCode===200,json:async()=>JSON.parse(result.body)};
  };
  await runInNewContext(readFileSync(require.resolve('../guide/tools.js'),'utf8'), {
    navigator,location:{origin},document:{},window:{addEventListener(){}},
    fetch,createSeoryuGuide:require('../agent/rules.js'),URL,AbortController,
  });
  assert.deepEqual(Object.keys(tools),['list_hospitals','estimate_service','plan_documents']);
  assert.equal(tools.plan_documents.annotations.readOnlyHint,true);
  return {call:tools.plan_documents.execute,posted};
}

test('published facts, POST, modern MCP and mobile WebMCP adapter agree for 50 hospitals × 15 documents',async t=>{
  const browser=await mobile(origin);
  // Public limits stay enabled. Advance the local clock between hospital runs.
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const list=plan({});
  assert.equal(list.hospitals.length,50);
  assert.equal(list.documents.length,15);
  assert.deepEqual(list.documents,definitions.map(([id,label])=>({id,label})));
  assert.deepEqual(list.documents.map(d=>d.id),op.requestBody.content['application/json'].schema.properties.document.enum);
  assert.deepEqual(new Set(list.hospitals.map(h=>h.id)),new Set(directory.map(h=>h.id)));
  assert.deepEqual(await browser.call(),asJSON(list));
  assert.deepEqual((await rpc({})).structuredContent,asJSON(list));
  assert.equal(list.applicationUrl,null);
  let cases=0, confirmed=0, unknown=0, self=0, proxy=0, maxBytes=0;
  const presets=new Set();
  for (const h of directory) {
    t.mock.timers.tick(11000);
    const fact=facts[h.id];
    const routes=plan({hospital:h.id});
    assert.equal(routes.hospital.name,h.name);
    assert.equal(routes.hospital.address,h.address);
    assert.equal(routes.applicationUrl,null);
    assert.equal(routes.documents.length,definitions.length);
    assert.deepEqual(await browser.call({hospital:h.id}),routes);
    assert.deepEqual((await rpc({hospital:h.id})).structuredContent,routes);
    for (const [document,label,tip] of definitions) {
      const image=document==='image';
      const input={hospital:h.id,document,delivery:image?'post':'email',count:1};
      const p=plan(input);
      assert.equal(p.ok,true);
      assert.deepEqual(p.document,{id:document,label,tip});
      assert.equal(p.verified,fact.verified);
      assert.equal(p.checked,fact.checked);
      assert.equal(p.source,fact.verified?fact.url:null);
      assert.equal(new URL(p.guideUrl).origin,origin);
      assert.equal(new URL(p.guideUrl).hash,'#'+(fact.verified?document:h.id));
      assert.deepEqual(p.self,fact.self.find(x=>x.id===document)||null);
      assert.deepEqual(p.proxy,fact.proxy.find(x=>x.id===document)||null);
      const route=routes.documents.find(x=>x.id===document);
      assert.equal(route.self,!!p.self);
      assert.equal(route.proxy,!!p.proxy);
      for (const entry of [p.self,p.proxy].filter(Boolean)) {
        assert.equal(new URL(entry.source).protocol,'https:');
        assert.ok(entry.note.trim());
        assert.equal(fact.verified,true);
      }
      if (p.self) self++;
      if (p.proxy) proxy++;
      if (!p.self && !p.proxy) {
        unknown++;
        assert.equal(p.next,'inquire');
        assert.ok(p.inquiryUrl);
        assert.match(p.message,/확인|문의/);
        assert.equal(p.applicationUrl,null);
      } else confirmed++;
      assert.equal(p.next,p.self?'self_first':p.applicationUrl?'check_conditions':'inquire');
      const legacy=quote({hospital:h.id,document,delivery:input.delivery});
      assert.equal(p.applicationUrl,legacy.ok?legacy.options[0].applicationUrl:null);
      if (p.applicationUrl) {
        const url=new URL(p.applicationUrl);
        assert.ok(p.proxy);
        assert.equal(url.origin,origin);
        assert.equal(url.search,'');
        const preset=resolve(url.hash);
        assert.equal(preset.hospital.id,h.id);
        assert.equal(preset.document.id,document);
        assert.equal(preset.option.delivery,input.delivery);
        presets.add(h.id+'/'+document);
      }
      assert.equal(p.initialAmount,image?45000:25000);
      const est=p.estimates[0],disc=image?p.proxy?.fee??null:null;
      assert.equal(est.hospitalFeeForOneDisc,disc);
      assert.equal(est.estimatedTotal,disc===null?null:p.initialAmount+disc);
      const httpRes=await http(event(input));
      assert.equal(httpRes.statusCode,200);
      maxBytes=Math.max(maxBytes,Buffer.byteLength(httpRes.body));
      assert.deepEqual(JSON.parse(httpRes.body),p);
      const m=await rpc(input,++cases);
      assert.equal(m.isError,false);
      assert.deepEqual(m.structuredContent,p);
      assert.deepEqual(JSON.parse(m.content[0].text),p);
      assert.deepEqual(await browser.call(input),p);
    }
  }
  assert.equal(cases,750);
  assert.equal(confirmed+unknown,cases);
  assert.equal(browser.posted.length,1+50+cases);
  const offered=catalog().hospitals.flatMap(h=>h.documents.map(d=>h.id+'/'+d.id));
  assert.equal(offered.length,17);
  assert.deepEqual(presets,new Set(offered));
  t.diagnostic(JSON.stringify({cases,confirmed,unknown,self,proxy,presets:presets.size,maxDetailBytes:maxBytes}));
});

test('clinical record, discharge summary and reissue exceptions stay explicit',async()=>{
  const list=plan({});
  for (const marker of ['서울','경기','보험사 제출','성인','정신과','제외','미성년자','사망자','신규 진단서']) {
    assert.ok(list.scope.includes(marker));
  }
  const get=document=>plan({hospital:'H001',document});
  assert.equal(get('summary').document.label,'퇴원요약지');
  assert.notEqual(get('summary').document.label,get('discharge').document.label);
  assert.notEqual(get('operation').document.label,get('surgery').document.label);
  assert.notEqual(get('report').document.label,get('image').document.label);
  assert.equal(get('diagnosis').document.label,'진단서 재발급');
  assert.match(get('diagnosis').document.tip,/처음|신규/);
  assert.equal(get('diagnosis').applicationUrl,null);
  assert.equal(get('summary').applicationUrl,null);
  assert.match(get('record').conditions,/전자서명/);
  assert.match(get('record').conditions,/원본/);
  assert.match(op.requestBody.content['application/json'].schema.properties.document.description,/diagnosis 진단서 재발급/);
  assert.equal((await rpc({hospital:'H001',document:'diagnosis'})).structuredContent.next,'self_first');
});

test('Netlify routes public planning to its own rate-limited, no-store function',async()=>{
  const config=readFileSync(require.resolve('../netlify.toml'),'utf8');
  const route=config.split('[[redirects]]').find(x=>x.includes('from = "/api/plan"'))?.split('[[headers]]')[0];
  assert.match(route,/to = "\/\.netlify\/functions\/plan"/);
  assert.match(route,/status = 200/);
  assert.match(route,/\[redirects\.rate_limit\]/);
  const preflight=await http({httpMethod:'OPTIONS'});
  assert.equal(preflight.statusCode,204);
  assert.equal(preflight.headers['Access-Control-Allow-Methods'],'POST, OPTIONS');
  assert.equal(preflight.headers['Access-Control-Allow-Credentials'],undefined);
  const req=event(first);
  req.headers['Poppy-Session']='PRIVATE';
  req.headers['Poppy-Version']='1.0';
  const answer=await http(req);
  assert.equal(answer.statusCode,200);
  assert.equal(answer.headers['Cache-Control'],'no-store');
  assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
  assert.deepEqual(JSON.parse(answer.body),plan(first));
});

test('disc uses registered mail, multiple hospitals pay for one shipment, no shared application link',async()=>{
  for(const h of directory){
    const p=plan({hospital:h.id,document:'image'});
    assert.equal(p.delivery,'post');
    assert.deepEqual(p.estimates.map(e=>e.delivery),['post']);
    assert.equal(plan({hospital:h.id,document:'image',delivery:'email'}).ok,false);
    const both=plan({hospital:h.id,document:'receipt'});
    assert.equal(both.initialAmount,null);
    assert.deepEqual(both.estimates.map(e=>e.delivery),['email','post']);
  }
  for(let count=2;count<=10;count++){
    const input={...first,count};
    const p=plan(input);
    assert.equal(p.applicationUrl,null);
    assert.equal(p.initialAmount,25000*count+20000);
    assert.equal(p.estimates[0].postage,20000);
    assert.equal(p.estimates[0].estimatedTotal,null);
    assert.deepEqual(JSON.parse((await http(event(input))).body),p);
    assert.deepEqual((await rpc(input)).structuredContent,p);
  }
});

test('private inputs and unsupported selections produce no links, preview stays on preview',async()=>{
  const preview='https://preview.example';
  const browser=await mobile(preview);
  for (const invalid of [{...first,patientPhone:'PRIVATE'}, {...first,diagnosis:'PRIVATE'},
    {...first,price:1}, {...first,document:'PRIVATE'}, {...first,hospital:'PRIVATE'}, {...first,count:11}]){
    assert.equal((await browser.call(invalid)).ok,false);
    assert.equal(browser.posted.length,0);
  }
  for(const invalid of [{...first,hospital:'H999'},{...first,hospital:'H006'},{...first,delivery:'email'},
    {...first,document:'new_diagnosis'},{...first,notes:'PRIVATE'},{...first,amount:0},{...first,count:11}]) {
    const reply=await http(event(invalid));
    assert.equal(reply.statusCode,400);
    const m=await rpc(invalid);
    assert.equal(m.isError,true);
    assert.doesNotMatch(reply.body+JSON.stringify(m),/PRIVATE|applicationUrl|#P001/);
    assert.equal((await browser.call(invalid)).ok,false);
  }
  const p=await browser.call(first);
  assert.equal(new URL(p.applicationUrl).origin,preview);
  assert.equal(new URL(p.guideUrl).origin,preview);
  assert.equal(p.proxy.source,plan(first).proxy.source);
  assert.deepEqual(asJSON(browser.posted.at(-1)),first);
});

test('single disc text separates first payment from later hospital cost before opening application details',()=>{
  const won=n=>n.toLocaleString('ko-KR')+'원';
  let total=0;
  for(const h of directory) {
    if(!facts[h.id].verified)continue;
    const html=readFileSync(require.resolve('../guide/find/'+h.id.toLowerCase()+'/index.html'),'utf8');
    const p=plan({...first,hospital:h.id}),q=p.estimates[0];
    if(!p.applicationUrl||q.estimatedTotal==null){assert.ok(!html.includes('첫 입금액은'));continue;}
    const text=html.split('id="image">')[1].split('<details')[0].replace(/<[^>]*>/g,'');
    const block=html.split('id="image">')[1].split('</section>')[0];
    assert.ok(block.includes('id="single-disc"'));
    assert.ok(block.includes('영상 디스크는 빠른 등기로만'));
    assert.ok(!block.includes('수령 방법은 아래'));
    assert.ok(text.includes('첫 입금액은 '+won(q.initialAmount)));
    assert.ok(text.includes('병원 발급비 '+won(q.hospitalFeeForOneDisc)));
    assert.ok(text.includes('예상 합계는 '+won(q.estimatedTotal)));
    assert.equal(q.initialAmount+q.hospitalFeeForOneDisc,q.estimatedTotal);
    total++;
  }
  assert.equal(total,catalog().hospitals.filter(h=>h.documents.some(d=>d.id==='image'&&Number.isInteger(d.fee))).length);
});
