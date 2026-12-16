const test=require('node:test');
const assert=require('node:assert/strict');
const {find}=require('../agent/local-search.js');
const directory=require('../agent/directory.json');
test('every address is searchable by the published name and its aliases',()=>{
  assert.equal(new Set(directory.map(h=>h.id)).size,50);
  for(const h of directory){
    for(const term of [h.name,...h.aliases]){
      const r=find(directory,term);
      assert.ok(r.some(c=>c.name===h.name && c.address===h.address && c.checked===h.checked),term);
    }
  }
});
test('branch and address confirmation remains possible even with an ambiguous name',()=>{
  for(const key of ['세브란스','고대병원','서울대병원','이대병원']) assert.ok(find(directory,key).length>1,key);
});
test('diagnostic on unavailable search never copies the query or the provider payload',async t=>{
  const {handler}=require('../netlify/functions/search.js');
  t.mock.method(console,'error',()=>{});
  const fetch=t.mock.method(global,'fetch');
  process.env.HIRA_API_KEY='fixture';
  for(const [example,reason] of [
    [()=>({ok:false,status:429}),'capacity'],
    [()=>({ok:false,status:500}),'provider_http'],
    [()=>({ok:true,json:async()=>({response:{header:{resultCode:'fixture'}}})}),'provider_reply'],
    [()=>{throw new SyntaxError('fixture')},'format'],
    [()=>{throw new DOMException('fixture','TimeoutError')},'timeout'],
    [()=>{throw new Error('fixture')},'unavailable']
  ]){
    fetch.mock.mockImplementation(async()=>example());
    const r=await handler({httpMethod:'GET',queryStringParameters:{q:'fixture'}});
    assert.equal(r.statusCode,503);
    assert.equal(JSON.parse(r.body).reason,reason);
    assert.doesNotMatch(r.body,/fixture/);
  }
});
