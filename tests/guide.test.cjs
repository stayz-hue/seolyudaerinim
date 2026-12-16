'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const {catalog,quote,matchHospital,resolve}=require('../agent/service.cjs');
const api=require('../netlify/functions/estimate.js').handler;
const list=require('../netlify/functions/hospitals.js').handler;
const mcp=require('../netlify/functions/mcp.js').handler;
const {hospitals,service}=catalog();
const post=data=>({httpMethod:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify(data)});
const json=r=>JSON.parse(r.body);
test('only fixed public operations, same discovery domain, no payment routes',()=>{
  const schema=JSON.parse(read('openapi.json'));
  const poppy=JSON.parse(read('.well-known/poppy.json'));
  const tasks=JSON.parse(read('poppy-tasks.json'));
  const origin=new URL(service.guideUrl).origin;
  assert.equal(schema.servers[0].url,origin);
  assert.deepEqual(Object.keys(schema.paths),['/api/hospitals','/api/estimate','/api/plan']);
  assert.equal(poppy.organization.domain,new URL(origin).host);
  assert.equal(poppy.web.disabled,true);
  assert.equal(poppy.tasks.endpoint,origin+'/poppy-tasks.json');
  assert.ok(tasks.excluded_tasks.length>=4);
  for(const p of poppy.apis) assert.equal(p.url,origin+(p.type==='openapi'?'/openapi.json':'/mcp'));
  const config=read('netlify.toml');
  assert.deepEqual([...config.matchAll(/from = "([^"]+)"/g)].map(m=>m[1]),['/mcp','/api/hospitals','/api/estimate','/api/plan']);
  assert.match(read('sitemap.xml'),/\/guide\/<\/loc>/);
});
test('each published quote, prefill, OpenAPI and MCP agree with the existing intake fee function',async()=>{
  const html=read('guide/index.html');
  const calc=read('index.html').match(/function calcFee\(\) \{[\s\S]*?\n\}/)[0];
  const all=json(await list({httpMethod:'GET'}));
  assert.deepEqual(all,catalog());
  assert.equal(new Set(hospitals.map(h=>h.id)).size,hospitals.length);
  let count=0;
  for(const h of hospitals){
    assert.match(h.id,/^H\d{3}$/);
    assert.ok(html.includes('id="'+h.id+'"'));
    assert.match(h.checked,/^\d{4}-\d\d-\d\d$/);
    for(const d of h.documents){
      assert.equal(new URL(d.source).protocol,'https:');
      assert.ok(html.includes(d.source));
      const input={hospital:h.id,document:d.id};
      const options=quote(input).options;
      assert.equal(options.length,d.id==='record'?2:1);
      for(const opt of options) {
        count++;
        const args={...input,delivery:opt.delivery};
        const estimate=quote(args);
        assert.deepEqual(json(await api(post(args))),estimate);
        const rpc=await mcp(post({jsonrpc:'2.0',id:count,method:'tools/call',params:{name:'estimate_service',arguments:args}}));
        assert.deepEqual(json(rpc).result.structuredContent,estimate);
        const fee=vm.runInNewContext(calc+'; calcFee()',{hospitalCount:1,deliveryMethod:opt.delivery});
        assert.equal(fee.total,opt.initialAmount);
        assert.equal(opt.estimatedTotal,d.id==='image'?fee.total+d.fee:null);
        const link=new URL(opt.applicationUrl);
        assert.equal(link.search,'');
        assert.ok(html.includes('href="/'+link.hash+'-W"'));
        for(const suffix of ['','-W','-G']) {
          const preset=resolve(link.hash+suffix);
          assert.equal(preset.hospital,h);
          assert.equal(preset.document,d);
          assert.deepEqual(preset.option,opt);
        }
      }
    }
  }
  assert.equal((html.match(/class="use"/g)||[]).length,count);
});
test('unrecognized, extra or private fields are never reflected',async()=>{
  const good={hospital:'H001',document:'image'};
  for (const input of [null,[],{},false,{...good,hospital:'H006'},{...good,document:'plain'},{...good,delivery:'email'},
    {...good,notes:'PRIVATE'},{...good,price:1},{...good,delivery:'PRIVATE'},{...good,hospital:'PRIVATE'}]){
    const result=await api(post(input));
    assert.equal(result.statusCode,400);
    assert.equal(json(result).ok,false);
    assert.ok(!result.body.includes('PRIVATE'));
  }
  for(const hash of ['','#H001','#P001IE','#P000RE','#P001RE?x','#P001RE-X','#P010IP','#P001RP-foo','#P001RP&amount=1'])assert.equal(resolve(hash),null);
  assert.equal((await api(post('x'.repeat(513)))).statusCode,413);
  assert.equal((await api({httpMethod:'GET'})).statusCode,405);
  assert.equal((await list(post({}))).statusCode,405);
  assert.equal((await list({httpMethod:'GET',queryStringParameters:{q:'x'}})).statusCode,400);
});
test('exact HIRA name and road number needed, including duplicates and alternate spacing',()=>{
  for(const h of hospitals) {
    const p={name:h.name.replaceAll(' ',''),address:h.address+', 본관 (테스트동)',source:'hira'};
    assert.equal(matchHospital(h,[p]),p);
    for(const bad of [[],[p,p],[{...p,address:h.address+'0'}],[{...p,name:h.name+'분원'}],[{...p,source:'other'}]])assert.equal(matchHospital(h,bad),null);
  }
});
test('metrics allow only anonymous counters and honor privacy/QA flags',()=>{
  for(const [search,navigator,expected] of [['',{},1],['?analytics=off',{},0],['?preview=1',{},0],['',{globalPrivacyControl:true},0],['',{doNotTrack:'1'},0]]){
    const sent=[],window={};
    const origin=new URL(service.guideUrl).origin;
    vm.runInNewContext(read('agent/count.js'),{window,navigator,location:{origin,search,hash:'#PRIVATE'},document:{visibilityState:'visible'},URLSearchParams,
      fetch:async(url,req)=>sent.push({url,req})});
    for(const what of ['preset_receipt','preset_receipt','PRIVATE'])window.seoryuCount(what,'tool');
    window.seoryuCount('preset_view','PRIVATE');
    assert.equal(sent.length,expected);
    if(expected) {
      assert.equal(sent[0].req.body,'preset_receipt|tool');
      assert.equal(sent[0].req.credentials,'omit');
      assert.equal(sent[0].req.referrerPolicy,'no-referrer');
    }
  }
});

test('supported browser agents see only the three public operations and reject extra arguments',async()=>{
  for (const variant of ['document','window','absent']) {
    const tools={};
    const registry={registerTool:t=>{ tools[t.name]=t; }};
    const document={modelContext:variant==='document'?registry:null};
    const window={toolManager:variant==='window'?registry:null,addEventListener(){}};
    await vm.runInNewContext(read('guide/tools.js'),{window,document,navigator:{},AbortController,URL,location:{origin:'https://preview.example'},
      fetch:async p=>({json:async()=>JSON.parse(read(p.slice(1)))}),createSeoryuGuide:require('../agent/rules.js')});
    if (variant==='absent') {assert.equal(Object.keys(tools).length,0);continue;}
    assert.deepEqual(Object.keys(tools),['list_hospitals','estimate_service','plan_documents']);
    assert.ok(Object.values(tools).every(t=>t.annotations.readOnlyHint));
    assert.ok(Object.values(tools).every(t=>t.naturalLanguageProperties.outputSchema.type==='object'));
    assert.equal((await tools.list_hospitals.execute()).hospitals.length,hospitals.length);
    assert.equal((await tools.list_hospitals.execute({extra:'forbidden'})).ok,false);
    const args={hospital:'H001',document:'image',delivery:'post'};
    const estimate=await tools.estimate_service.execute(args);
    assert.equal(estimate.options[0].applicationUrl,'https://preview.example/#P001IP');
    assert.equal((await tools.estimate_service.execute({...args,extra:'forbidden'})).ok,false);
  }
});
test('visible questions match the published FAQ, each listed hospital has a real section',()=>{
  const html=read('guide/index.html');
  const [listing,faq]=JSON.parse(html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)[1]);
  assert.equal(listing.mainEntity.itemListElement.length,hospitals.length);
  assert.equal(faq.mainEntity.length,4);
  for(const q of faq.mainEntity){
    assert.ok(html.includes('<summary>'+q.name+'</summary>'));
    assert.ok(html.includes('<p>'+q.acceptedAnswer.text+'</p>'));
  }
});
