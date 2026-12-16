'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {compileFunction} = require('node:vm');
const {find} = require('../agent/local-search.js');

// Reuse the ordinary intake page's test DOM and run the shipped code, without network.
const intake = fs.readFileSync(path.join(__dirname,'intake.test.cjs'),'utf8');
const {fixture,tick} = compileFunction(intake.slice(0,intake.indexOf('function assertRecovered(')) +
  '\nreturn {fixture,tick};',['require','__dirname'])(require,__dirname);
const script = fs.readFileSync(path.join(__dirname,'../agent/local-search.js'),'utf8');
const hospital = (name, address, aliases = []) => ({
  id:'H001', name, address, aliases, checked:'2026-12-17', lat:37, lng:127
});
const main = hospital('서울대학교병원', '서울특별시 종로구 대학로 101', ['서울대병원 본원']);
const branch = hospital('분당서울대학교병원','경기도 성남시 분당구 구미로173번길 82',['분당서울대병원']);
const rows = [main,branch];
const names = (list,q) => find(list,q).map(h=>h.name).sort();

test('exact names, branches, spacing, initials and common misspellings only produce suggestions', () => {
  for (const q of ['서울대병원','서울대벙원','ㅅㅇㄷㅂㅇ']) assert.deepEqual(names(rows,q),rows.map(h=>h.name).sort());
  for (const q of ['분당 서울대','ㅂㄷㅅㅇㄷ','서울대병원 분당','경기도 성남시 서울대병원'])
    assert.deepEqual(names(rows,q),[branch.name],q);
  for (const q of ['서울대 본원','서울대병원 본원','종로구 서울대병원'])
    assert.deepEqual(names(rows,q),[main.name],q);
  for (const q of ['부산 서울대병원','다른동네병원','서울','ㅅ','병원','',null,{},'가'.repeat(81)])
    assert.deepEqual(names(rows,q),[]);
});

test('brand queries do not silently prefer a particular branch', () => {
  for (const [brand,branches] of [['고대',['안암','구로','안산']],['이대',['서울','목동']],['세브란스',['신촌','강남','용인']]]) {
    const group = branches.map(area=>hospital((brand==='세브란스' ? area+brand : brand+area)+'병원',main.address));
    assert.equal(find(group,brand+'병원').length,branches.length);
    branches.forEach((area,i)=>assert.deepEqual(names(group,brand+' '+area),[group[i].name]));
  }
  const ilsan = ['일산병원','일산백병원'].map(n=>hospital(n,'경기도 고양시 일산서구 예시로 1'));
  assert.deepEqual(names(ilsan,'일산병원'),['일산병원']);
  assert.deepEqual(names(ilsan,'일산백'),['일산백병원']);
  assert.equal(find([main,{...main,address:branch.address}],main.name).length,2);
});

test('only dated rows with Seoul or Gyeonggi addresses can be offered, without coordinates', () => {
  const invalid = [null,{}, {...main,checked:''}, {...main,checked:'2026-02-31'},
    {...main,address:'부산광역시 중구 예시로 7'}, {...main,address:'서울특별시'}];
  assert.deepEqual(find([...invalid,main],main.name),[{name:main.name,address:main.address,checked:main.checked}]);
  assert.deepEqual(find(null,main.name),[]);
});

function visit({mode='failure',directory=async()=>rows,confirm=true,missing=false}={}) {
  const f = fixture({confirm,fetch:async url=>{
    if (url==='/agent/directory.json') return {ok:true,json:directory};
    assert.match(url,/^\/\.netlify\/functions\/search\?q=/);
    if (mode==='failure') return {ok:false,status:503};
    const places = mode==='live' ? [main] : [];
    return {ok:true,json:async()=>({ok:true,places})};
  }});
  f.context.document.head={appendChild(s){
    assert.equal(s.src,'/agent/local-search.js');
    if (missing) return s.onerror();
    f.run(script);
    s.onload();
  }};
  f.run('buildHospitalBlocks()');
  const drop=f.elements.get('hospDrop_1');
  const search=async(q='분당서울대')=>{
    f.set('hospital_1',q);
    f.run("searchHospital(v('hospital_1'),1)");
    await tick();
  };
  return {...f,drop,search};
}
const click = node=>node.onclick({stopPropagation(){}});
for (const mode of ['failure','empty']) test(mode+' permits local entry only after explicit address confirmation',async()=>{
  const f=visit({mode});
  await f.search();
  assert.match(f.drop.textContent,mode==='failure'?/실시간 검색 실패/:/실시간 검색 결과 없음/);
  assert.match(f.drop.textContent,/저장된 목록/);
  assert.equal(f.requests.length,2);
  assert.equal(f.requests[1].url,'/agent/directory.json');
  assert.equal(f.requests[1].request.referrerPolicy,'no-referrer');
  assert.equal(f.requests[1].request.credentials,'omit');
  const button=f.drop.children.at(-1);
  assert.match(button.textContent,/2026-12-17/);
  assert.equal(f.run('hospitalCoords[0]'),null);
  click(button);
  assert.ok(f.confirms[0].includes(branch.address));
  assert.equal(f.run("v('hospital_1')"),branch.name);
  assert.equal(f.run("v('hospAddr_1')"),branch.address);
  assert.deepEqual(JSON.parse(f.run('JSON.stringify(hospitalCoords[0])')),
    {name:branch.name,address:branch.address,manual:true,lat:null,lng:null});
  f.set('hospAddr_1','수정한 주소');
  f.run('updateManualHospitalAddress(1)');
  assert.equal(f.run('hospitalCoords[0].address'),'수정한 주소');
  assert.equal(f.requests.length,2);
});
test('decline preserves input and manual action; stale click cannot confirm an old candidate',async()=>{
  const f=visit({confirm:false});
  await f.search();
  const button=f.drop.children.at(-1);
  click(button);
  assert.equal(f.run("v('hospital_1')"),'분당서울대');
  assert.equal(f.run("v('hospAddr_1')"),'');
  assert.equal(f.run('hospitalCoords[0]'),null);
  await f.search('다른병원');
  click(button);
  assert.equal(f.confirms.length,1);
  click(f.drop.children.at(-1));
  assert.equal(f.run('hospitalCoords[0].name'),'다른병원');
  assert.equal(f.requests.length,3);
});
test('late directory response cannot replace an existing manual choice',async()=>{
  let release;
  const f=visit({directory:()=>new Promise(resolve=>{release=resolve;})});
  await f.search();
  click(f.drop.children.at(-1));
  f.set('hospAddr_1','수기 주소');
  f.run('updateManualHospitalAddress(1)');
  release(rows);
  await tick();
  assert.equal(f.run('hospitalCoords[0].address'),'수기 주소');
  assert.doesNotMatch(f.drop.textContent,/저장된 목록/);
});
test('successful real-time result never loads local files or requires fallback confirmation',async()=>{
  const f=visit({mode:'live'});
  await f.search(main.name);
  assert.equal(f.requests.length,1);
  assert.equal(f.context.window.seoryuLocalSearch,undefined);
  click(f.drop.children[0]);
  assert.equal(f.run('hospitalCoords[0].lat'),37);
  assert.equal(f.confirms.length,0);
});
test('missing helper, broken directory and network failures preserve manual entry',async()=>{
  for (const cfg of [{missing:true},{directory:async()=>({})},{directory:async()=>{throw Error('offline');}}]){
    const f=visit(cfg);
    await f.search();
    const button=f.drop.children.at(-1);
    assert.match(button.textContent,/직접 입력/);
    click(button);
    assert.equal(f.run('hospitalCoords[0].manual'),true);
  }
});
