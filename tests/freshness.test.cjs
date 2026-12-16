'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {check,fingerprint,allowed,main,privateDir}=require('../agent/check-sources.cjs');
const directory=[{id:'H001',name:'분당서울대학교병원',checked:'2026-12-17'}];
const url='https://www.snubh.org/personal/certi/emrCtfIssue.do';
const extra='https://www.snubh.org/appForm/list.do';
const sample={url,verified:true,original:true,checked:'2026-12-17',
  self:[{id:'record',source:url},{id:'visit',source:extra}],
  proxy:[{id:'record',source:url},{id:'image',source:url,fee:10000,feeSource:extra+'?idx=20'}]};
const facts={H001:sample};
const html=(price=10000,sign='자필 서명',noise='공지')=>`
  <head><title>발급 ${noise}</title></head><header>발급 ${noise}</header>
  <nav>위임장 ${noise}</nav><div class="gnb"><div>온라인 발급 ${noise}</div></div>
  <div class="left_menu">발급 ${noise}</div><ul class="notice">수수료 ${noise}</ul>
  <main><p>동의서 및 위임장 ${sign}</p><p>의무기록 사본을 창구에서 수령해요.</p>
  <table><tr><td>영상 CD</td><td>${price}원</td></tr></table></main>
  <script>const price='수수료 ${noise}';</script><footer>방문 ${noise}</footer>`;
const ok=(body=html())=>new Response(body,{headers:{'Content-Type':'text/html; charset=UTF-8'}});
const fake=async()=>ok();
const run=(options={})=>check({date:'2026-12-17',directory,facts,pause:async()=>{},fetcher:fake,...options});
const guide=r=>r.report.rows.find(row=>row.url===url);

test('offline by default, source deduplication, and independent 7/30/90-day boundaries',async()=>{
  let calls=0;
  for (const [date,periods] of [['2026-12-23',[]],['2026-12-24',[7]],['2027-01-16',[7,30]],['2027-03-17',[7,30,90]]]) {
    const {report}=await run({date,fetcher:()=>{calls++;}});
    assert.deepEqual([...new Set(report.rows.filter(x=>x.expired).map(x=>x.period))].sort((a,b)=>a-b),periods);
    assert.equal(report.total,4);
    assert.equal(report.requests,0);
    assert.equal(report.rows.find(x=>x.url===extra).period,30);
    assert.equal(report.rows.find(x=>x.url?.includes('idx')).period,7);
  }
  assert.equal(calls,0);
  for (const checked of ['2026-02-30','2027-01-01',null]) {
    const row=guide(await run({facts:{H001:{...sample,checked}}}));
    assert.ok(row.expired&&row.reasons.includes('확인일 오류'));
  }
});

test('ignore navigation, notices, duplicate layout and whitespace, retain Korean table fees and conditions',()=>{
  const base=fingerprint(html());
  assert.deepEqual(base,fingerprint(html(10000,'자필&nbsp;\n서명','2027년 신규 내용')));
  assert.notEqual(base['가격:image'],fingerprint(html(20000))['가격:image']);
  assert.notEqual(base.위임,fingerprint(html(10000,'전자 서명')).위임);
  assert.deepEqual(fingerprint('<nav>온라인 신청 수수료</nav><script>발급</script>'),{});
  assert.notEqual(fingerprint('<p>주소 서울특별시 종로구 대학로 101</p>',true)['명칭·주소'],
    fingerprint('<p>주소 서울특별시 종로구 대학로 102</p>',true)['명칭·주소']);
});

test('GET only with spacing, no follow or credentials, changes persist across outage and offline checks',async()=>{
  const input=structuredClone(facts), pauses=[], urls=[];
  const first=await run({live:true,fetcher:async(u,o)=>{
    urls.push([u,o.method,o.redirect,o.credentials]);
    return ok();
  },pause:async ms=>pauses.push(ms)});
  assert.deepEqual(urls.map(x=>x[0]),[url,extra,extra+'?idx=20']);
  for (const [,method,redirect,credentials] of urls) assert.deepEqual([method,redirect,credentials],['GET','manual','omit']);
  assert.deepEqual(pauses,[1500,1500]);
  assert.equal(guide(first).status,'새 자료');
  assert.doesNotMatch(JSON.stringify(first.state),/자필|위임장|<main>/);
  const change=await run({live:true,previous:first.state,date:'2026-12-24',
    fetcher:async u=>ok(u===url?html(10000,'정자로 작성'):html())});
  assert.equal(guide(change).status,'변경 의심');
  assert.deepEqual(guide(change).changes.map(x=>x.topic),['위임']);
  assert.deepEqual(guide(change).affected,['proxy:record','proxy:image']);
  assert.equal(change.report.rows.find(x=>x.url===extra).changes.length,0);
  const down=await run({live:true,previous:change.state,date:'2026-12-31',fetcher:async()=>new Response('',{status:503})});
  assert.equal(guide(down).status,'접속 장애');
  assert.equal(guide(down).lastOK,'2026-12-24');
  assert.equal(guide(down).lastAccess,'2026-12-31');
  assert.ok(guide(down).reasons.includes('변경 의심'));
  const offline=await run({previous:down.state,date:'2027-01-01'});
  assert.equal(guide(offline).lastAccess,'2026-12-31');
  assert.equal(guide(offline).checked,'2026-12-17');
  const back=await run({live:true,previous:down.state,date:'2027-01-07',fetcher:async()=>ok(html(10000,'정자로 작성'))});
  assert.equal(guide(back).status,'변경 의심');
  assert.ok(guide(back).expired);
  assert.deepEqual(input,facts);
});

test('scheduled spacing, targeted rechecks and manual confirmation keep price alerts scoped to their document',async()=>{
  const initial=await run({live:true});
  const recent=await run({live:true,date:'2026-12-18',previous:initial.state});
  assert.equal(recent.report.requests,0);
  const bumped=await run({live:true,date:'2026-12-18',previous:recent.state,hospital:'H001',
    fetcher:async u=>ok(u===url?html(25000):html())});
  assert.equal(bumped.report.requests,3);
  assert.deepEqual(guide(bumped).affected,['proxy:image']);
  assert.equal(guide(bumped).status,'변경 의심');
  assert.equal(guide(bumped).checked,'2026-12-17');
  assert.ok(guide(bumped).changes.some(c=>c.topic==='가격'&&c.document==='image'));
  const accepted=await run({date:'2026-12-19',previous:bumped.state,facts:{H001:{...sample,checked:'2026-12-19'}}});
  assert.equal(guide(accepted).status,'변동 없음');
  assert.equal(guide(accepted).checked,'2026-12-19');
});

test('failure, missing content, server request limit and cross-site redirect never become a successful sample',async()=>{
  for (const [response,status] of [
    [async()=>new Response(null,{status:302,headers:{Location:'https://example.org/other'}}),'접속 장애'],
    [async()=>{throw Error('private fixture');},'접속 장애'],
    [async()=>ok('<script>발급 안내</script>'),'수동 확인'],
    [async()=>new Response('binary',{headers:{'content-type':'application/octet-stream'}}),'수동 확인']
  ]) {
    const r=await run({live:true,fetcher:response});
    assert.equal(guide(r).status,status);
    assert.equal(guide(r).lastOK,null);
    assert.doesNotMatch(JSON.stringify(r),/private fixture|example.org/);
  }
  const limit=await run({live:true,fetcher:async()=>new Response('',{status:429})});
  assert.equal(limit.report.requests,1);
  assert.equal(limit.report.rows.find(x=>x.url===extra).lastAccess,null);
});

test('network stays limited to the correct public branch without authentication or a free-form URL input',async()=>{
  for(const u of ['http://www.snubh.org/appForm/list.do','https://www.snubh.org.example.org/',
    'https://www.snubh.org:8080/appForm/list.do','https://www.snubh.org/login','https://example.org/',
    'https://www.snubh.org/?password=1','https://127.0.0.1','https://www.nhimc.or.kr/']) assert.equal(allowed('H001',u),false);
  assert.equal(allowed('H009','https://certi.cmcep.or.kr/servlet/PKI?COMMAND=START'),false);
  const r=await run({live:true,facts:{H001:{url:'https://example.org/',checked:sample.checked,verified:false}}});
  assert.equal(r.report.requests,0);
  assert.ok(r.report.review.some(x=>x.reasons.includes('미검증')));
  await assert.rejects(main(['--live']),/dir/);
  await assert.rejects(main(['--url','https://example.org/']));
});

test('private outputs only, no changes to public data and no real networking',async t=>{
  const dest=fs.mkdtempSync(path.join(os.tmpdir(),'seoryu-review-'));
  t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
  const app=path.join(__dirname,'..'), factsFile=path.join(app,'agent','facts.json');
  const before=fs.readFileSync(factsFile);
  assert.throws(()=>privateDir(path.join(app,'agent')),/외부/);
  assert.throws(()=>privateDir('output'),/외부/);
  if (process.platform!=='win32') {
    const link=path.join(dest,'back');
    fs.symlinkSync(app,link);
    assert.throws(()=>privateDir(path.join(link,'review')),/저장/);
  }
  t.mock.method(console,'log',()=>{});
  const mock=t.mock.method(global,'fetch',fake);
  const other=path.join(dest,'other');
  fs.mkdirSync(other,{mode:0o700});
  fs.writeFileSync(path.join(other,'review.json'),'다른 업무');
  await assert.rejects(main(['--dir',other]),/기존 보고서/);
  assert.equal(fs.readFileSync(path.join(other,'review.json'),'utf8'),'다른 업무');
  await main(['--dir',dest]);
  await main(['--dir',dest]);
  assert.equal(mock.mock.callCount(),0);
  assert.equal(fs.existsSync(path.join(dest,'state.json')),false);
  const report=JSON.parse(fs.readFileSync(path.join(dest,'audit.json')));
  assert.equal(report.requests,0);
  assert.ok(report.rows.some(x=>x.scopes.includes('proxy:image')));
  assert.equal(report.rows.filter(x=>x.period===90).length,50);
  assert.ok(fs.existsSync(path.join(dest,'review.json')));
  if (process.getuid) assert.equal(fs.statSync(path.join(dest,'review.json')).mode&0o777,0o600);
  assert.deepEqual(fs.readFileSync(factsFile),before);
});
