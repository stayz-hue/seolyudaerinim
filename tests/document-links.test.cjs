'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {compileFunction} = require('node:vm');
const createGuide = require('../agent/rules.js');
const codes = require('../agent/documents.json');
const published = require('../agent/hospitals.json');
const simulated = [{
  ...published.find(h => h.id === 'H001'),
  documents: codes.map(([id,label]) => ({id,label}))
}];

// Reuse the offline intake DOM and provider stubs. The fixture supplies the only
// fetch implementation and intercepts the application, searches and counters.
const source = fs.readFileSync(path.join(__dirname,'preset.test.cjs'),'utf8');
const helpers = source.slice(0,source.indexOf('async function submit('));
function page(rows) {
  const load = id => id === '../agent/hospitals.json' ? rows : require(id);
  return compileFunction(helpers + '\nreturn {visit,blank,tick};',['require','__dirname'])(load,__dirname);
}
const mock = page(simulated);
const guide = createGuide(simulated);
const channels = [['','tool'],['-W','web'],['-G','guide']];

test('the application catalog remains limited to the original 17 hospital/document pairs',async()=>{
  const live = createGuide(published);
  const intake = page(published);
  assert.equal(published.length,9);
  assert.equal(published.flatMap(h=>h.documents).length,17);
  for (const h of published) {
    for (const [id] of codes) {
      if (id==='image' || id==='record') continue;
      assert.equal(live.quote({hospital:h.id,document:id}).ok,false);
      assert.equal(live.resolve('#D'+h.id.slice(1)+'-'+id+'-P-W'),null);
    }
  }
  // A recognized code is still unsupported without explicit approval at this hospital.
  for (const [id] of codes) {
    if (id==='image' || id==='record') continue;
    const f=await intake.visit('#D001-'+id+'-E');
    assert.equal(f.el('presetStart'),undefined);
    assert.deepEqual(f.metrics,[]);
    f.regular();
    intake.blank(f);
  }
});

for (const [id,label] of codes) {
  test('simulated approval / '+id+' keeps the exact label through link, intake and intercepted request', async()=>{
    const result = guide.quote({hospital:'H001',document:id});
    assert.equal(result.ok,true);
    assert.deepEqual(result.options.map(o=>o.delivery),id==='image'?['post']:['email','post']);
    for (const option of result.options) {
      const post = option.delivery === 'post';
      const url = new URL(option.applicationUrl);
      const prefix = id==='record'?'#P001R':id==='image'?'#P001I':'#D001-'+id+'-';
      assert.equal(url.hash,prefix+(post?'P':'E'));
      assert.equal(url.search,'');
      assert.equal(option.initialAmount,post?45000:25000);
      for (const [suffix,channel] of channels) {
        const resolved = guide.resolve(url.hash+suffix);
        assert.equal(resolved.document.id,id);
        assert.equal(resolved.document.label,label);
        assert.equal(resolved.channel,channel);
        assert.deepEqual(resolved.option,option);
      }

      const f=await mock.visit(url.hash+(post?'-W':'-G'));
      assert.ok(f.el('presetStart'));
      assert.equal(f.el('hospital_1'),undefined);
      await f.start();
      assert.equal(f.el('hospital_1').value,simulated[0].name);
      assert.equal(f.el('docEtc_1').value,label);
      assert.equal(f.run('deliveryMethod'),option.delivery);
      assert.equal(f.run('calcFee().total'),option.initialAmount);
      assert.equal(f.el('delivery_email').disabled,id==='image');
      assert.equal(f.posts.length,0);

      f.set('patientPhone','010-0000-0000');
      if (post) f.set('postAddress','테스트 주소');
      else f.set('email','test@example.invalid');
      f.run('nextStep(4); nextStep(5)');
      f.context.mockFile=f.file();
      f.run("idCardFileObj=mockFile; signaturePad={isEmpty:()=>false,toDataURL:()=> 'data:image/png;base64,c2ln'}");
      f.submit();
      await mock.tick();
      assert.equal(f.posts.length,1);
      const [body]=f.posts;
      assert.deepEqual(body.documents,[label]);
      assert.deepEqual(body.hospitals[0].documents,[label]);
      assert.equal(body.deliveryMethod,option.delivery);
      assert.ok(f.el('success').classList.contains('show'));
    }
  });
}

test('unknown codes, unsupported transports, suffixes and noncanonical aliases never prefill',async()=>{
  for (const hash of ['#P001IE','#D001-record-E','#D001-image-P','#D002-first-E',
    '#D001-unknown-P','#D001-first-X','#D001-First-E','#D001-previous-E',
    '#D001-first-E-G-W','#D001-first-E?amount=1','#D001-first-E&doc=record',
    '#D001-first-E#P001RE','#D001-first-P-OTHER','#D001-%66irst-E']) {
    assert.equal(guide.resolve(hash),null,hash);
    const f=await mock.visit(hash);
    assert.equal(f.el('presetStart'),undefined,hash);
    f.regular();
    mock.blank(f);
  }
  assert.equal(guide.resolve(['#D001-first-E']),null);
  assert.equal(guide.quote({hospital:'H001',document:'image',delivery:'email'}).ok,false);
});

test('ambiguity, invalid labels and a removed approval do not fall back to record',async()=>{
  const first={id:'first',label:'외래 초진기록지'};
  const one={...simulated[0],documents:[first]};
  const f=await page([one]).visit('#D001-first-E');
  await f.start();
  assert.equal(f.el('docEtc_1').value,first.label);
  assert.equal(createGuide([one]).resolve('#P001RE'),null);
  for (const rows of [[one,one],[{...one,documents:[first,first]}],
    [{...one,documents:[{id:'record',label:'진료기록 사본'}]}],
    [{...one,documents:[{id:'first',label:''}]}],[{...one,documents:[]}],
    [{...one,documents:[{id:'first',label:'진료\n기록'}]}]]) {
    const checked=createGuide(rows);
    assert.equal(checked.quote({hospital:one.id,document:'first'}).ok,false);
    assert.equal(checked.resolve('#D001-first-E'),null);
  }
  const unknown = createGuide([{...one,documents:[{id:'custom',label:'예시'}]}]);
  assert.equal(unknown.quote({hospital:'H001',document:'custom'}).ok,false);
  assert.equal(unknown.resolve('#D001-custom-P'),null);
});
