'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter(match => !/type=["']application\/ld\+json["']/i.test(match[1]))
  .map(match => match[2]);
const tick = () => new Promise(resolve => setImmediate(resolve));
const successResponse = (request, overrides = {}) => {
  const {orderId} = JSON.parse(request.body);
  return {ok:true, json:()=>Promise.resolve({ok:true,orderId,receiptNo:orderId,baseAmount:25000,state:'waiting_payment',duplicate:false,...overrides})};
};

// A small DOM adapter executes the shipped inline scripts, without contacting any service.
function fixture(options = {}) {
  const elements = new Map(), htmlWrites = [], alerts = [], confirms = [], requests = [];
  const readers = [], images = [], blobs = [], timers = new Map(), prompts = [];
  let timerId = 0, readMode = options.readMode || 'success';
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase(); this.children = []; this.style = {}; this.value = '';
      this.checked = false; this.disabled = false; this._id = ''; this._text = ''; this._html = '';
      this.classes = new Set();
      this.classList = {
        add: (...items) => items.forEach(item => this.classes.add(item)),
        remove: (...items) => items.forEach(item => this.classes.delete(item)),
        contains: item => this.classes.has(item),
        toggle: (item, value = !this.classes.has(item)) => value ? this.classes.add(item) : this.classes.delete(item)
      };
    }
    set id(value) { this._id = value; if (value) elements.set(value, this); }
    get id() { return this._id; }
    set className(value) { this.classes = new Set(value.split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classes].join(' '); }
    unregister() { if (elements.get(this.id) === this) elements.delete(this.id); this.children.forEach(child => child.unregister()); }
    clear() { this.children.forEach(child => child.unregister()); this.children = []; }
    set innerHTML(value) {
      this.clear(); this._html = value; this._text = ''; htmlWrites.push(value);
      for (const match of value.matchAll(/<([\w-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
        const child = new Element(match[1]); child.id = match[3];
        const klass = match[2].match(/\bclass="([^"]*)"/); if (klass) child.className = klass[1];
        this.appendChild(child);
      }
    }
    get innerHTML() { return this._html; }
    set textContent(value) { this.clear(); this._text = String(value); this._html = ''; }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    appendChild(child) { this.children.push(child); child.parent = this; return child; }
    remove() { this.unregister(); if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    addEventListener() {}
    setAttribute(name,value) { this[name]=String(value); }
    getAttribute(name) { return this[name] ?? null; }
    removeAttribute(name) { delete this[name]; }
    closest(selector) { return this.classList.contains(selector.slice(1)) ? this : this.parent?.closest(selector) || null; }
    after(node) { if (this.parent) this.parent.appendChild(node); }
    focus() { this.focused = true; }
    scrollIntoView(options) { this.scrollPosition = options.block; }
    contains(child) { return child === this || this.children.some(item => item.contains(child)); }
    getBoundingClientRect() { return {width:320, height:200}; }
    getContext() {
      const self = this;
      return {
        drawImage() {}, fillRect() {}, scale() {},
        getTransform() { return {a:1}; },
        setTransform() {},
        getImageData() {
          if (self.unreadable) throw new Error('simulated image read failure');
          return {data:new Uint8ClampedArray([0,0,0,self.blank ? 0 : 255])};
        }
      };
    }
    toBlob(callback, type) { blobs.push(blob => callback(blob && {type, ...blob})); }
  }
  for (const match of html.matchAll(/<([\w-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const node = new Element(match[1]); node.id = match[3];
    const klass = match[2].match(/\bclass="([^"]*)"/); if (klass) node.className = klass[1];
    node.checked = /\bchecked\b/.test(match[2]);
    node.required = /\brequired\b/.test(match[2]);
    node.hidden = /(?:^|\s)hidden(?:\s|$)/.test(match[2]);
    if (node.tagName === 'DIALOG') node.open = false;
    for (const attr of match[2].matchAll(/\b(onclick|oncancel)="([^"]+)"/g)) node[attr[1]] = attr[2];
  }
  const buttons = [...elements.values()].filter(el => el.classes.has('btn-next') && el.classes.has('submit'));
  const listeners = new Map();
  const document = {
    getElementById: id => elements.get(id) || null,
    createElement: tag => new Element(tag),
    querySelectorAll: selector => selector === '.btn-next.submit' ? buttons :
      [...elements.values()].filter(el => el.classes.has(selector.slice(1))),
    addEventListener(name, callback) { listeners.set(name, callback); }, body: new Element('body')
  };
  const context = vm.createContext({
    document, window:{scrollTo() {}, devicePixelRatio:1, location:{hostname:options.hostname || 'grand-raindrop-d7f7de.netlify.app'}}, navigator:options.navigator || {},
    crypto:webcrypto, console, URLSearchParams, AbortController,
    alert: message => alerts.push(message),
    confirm: message => { confirms.push(message); return options.confirm !== false; },
    prompt: (...args) => prompts.push(args),
    setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, {callback, delay}); return id; },
    clearTimeout: id => timers.delete(id), requestAnimationFrame() {},
    File: class { constructor(parts, name, props) { this.name = name; this.type = props.type; this.size = 100; } },
    FileReader: class {
      constructor() { readers.push(this); }
      readAsDataURL(file) {
        this.file = file;
        if (readMode === 'throw') throw new Error('private file path');
        if (readMode === 'error') { this.onerror(); return; }
        if (readMode === 'abort') { this.onabort(); return; }
        if (readMode === 'success') this.onload({target:{result:'data:image/jpeg;base64,dGVzdA=='}});
      }
    },
    Image: class { constructor() { images.push(this); } },
    SignaturePad: class { constructor() { throw new Error('Existing signature must not be replaced'); } },
    fetch: (url, request) => {
      requests.push({url, request, payload: request?.body ? JSON.parse(request.body) : undefined});
      return options.fetch ? options.fetch(url, request) : Promise.resolve(successResponse(request));
    }
  });
  for (const script of scripts) vm.runInContext(script, context);
  function run(code) { return vm.runInContext(code, context); }
  function click(id) { run(elements.get(id).onclick); }
  function set(id, value) { elements.get(id).value = value; }
  function seedForm() {
    run('buildHospitalBlocks()');
    set('patientPhone', '010-0000-0000');
    set('email', 'test@example.com');
    set('hospital_1', '테스트 병원'); set('treatPeriod_1', '2025'); set('reason_1', '보험사 제출'); set('docEtc_1', '진료기록');

    elements.get('screen2').classList.add('active');
    run("idCardFileObj = {name:'test.jpg',type:'image/jpeg',size:100}; hasAttachedPhoto=true; signaturePad={empty:false,isEmpty(){return this.empty},clear(){this.empty=true},toDataURL:()=> 'data:image/png;base64,c2ln'}; hospitalCoords=[{name:'테스트 병원',address:'병원 주소',lat:1,lng:2}]");
  }
  return {context, run, set, click, elements, htmlWrites, alerts, confirms, requests, readers, images, blobs, timers, buttons, prompts,
    seedForm,
    submit(differentPayer = false) {
      click('openPayerButton');
      if (!elements.get('payerDialog').open) return;
      if (differentPayer) click('otherPayerButton');
      click(differentPayer ? 'confirmOtherPayerButton' : 'selfPayerButton');
    },
    setReadMode(value) { readMode = value; },
    type(id, value) { set(id, value); listeners.get('input')({target:elements.get(id)}); },
    file(name = 'test.jpg') { return {name, type:'image/jpeg', size:100}; },
    input(file) { return {files:[file], value:'selected'}; },
    loadImage(width=100,height=100,index=images.length-1) { const img = images[index]; img.naturalWidth=width;img.naturalHeight=height;img.onload(); }
  };
}

function assertRecovered(f) {
  assert.equal(f.elements.get('loading').classList.contains('show'), false);
  assert.equal(f.elements.get('success').classList.contains('show'), false);
  assert.equal(f.elements.get('screen2').classList.contains('active'), true);
  assert.equal(f.elements.get('email').value, 'test@example.com');
  assert.equal(f.run('signaturePad.toDataURL()'), 'data:image/png;base64,c2ln');
  assert.equal(f.run('submissionBusy'), false);
  assert.ok(f.buttons.every(button => !button.disabled));
}

test('the shared Netlify preview never transmits a photo or creates a real order', async () => {
  for (const alternate of [false, true]) {
    const f=fixture({hostname:'deploy-preview-8--grand-raindrop-d7f7de.netlify.app'});
    f.seedForm(); f.set('depositorName','예시입금'); f.set('receiptPhone','010-0000-0001');
    f.submit(alternate); await tick();
    assert.equal(f.requests.length,0);
    assert.equal(f.elements.get('payerDialog').open,false);
    assert.match(f.alerts.at(-1),/미리보기/);
  }
});

test('all inline scripts parse; explicit success displays a stable order number and blocks later submissions', async () => {
  scripts.forEach(script => new vm.Script(script));
  const f = fixture(); f.seedForm(); f.submit(); await tick();
  assert.equal(f.elements.get('success').classList.contains('show'), true);
  assert.equal(f.elements.get('receiptNum').textContent, f.requests[0].payload.orderId);
  f.submit(); assert.equal(f.requests.length,1);
});

for (const [label, fetch] of [
  ['server rejection', () => Promise.resolve({ok:true,json:()=>Promise.resolve({ok:false,error:'secret server details'})})],
  ['missing explicit success', () => Promise.resolve({ok:true,json:()=>Promise.resolve({receiptNo:'unexpected'})})],
  ['old server response missing delivery contract', () => Promise.resolve({ok:true,json:()=>Promise.resolve({ok:true})})],
  ['HTTP failure', () => Promise.resolve({ok:false,json:()=>Promise.resolve({ok:true})})],
  ['invalid JSON', () => Promise.resolve({ok:true,json:()=>Promise.reject(new Error('private response'))})],
  ['network loss', () => Promise.reject(new Error('private response'))],
  ['synchronous fetch exception', () => { throw new Error('private response'); }]
]) {
  test(label + ' preserves input and signature, shows uncertainty and does not automatically retry', async () => {
    const f=fixture({fetch}); f.seedForm(); f.submit(); await tick(); assertRecovered(f);
    assert.equal(f.requests.length,1); assert.equal(f.run('submissionUncertain'),true);
    assert.ok(f.alerts.at(-1).includes(f.requests[0].payload.orderId));
    assert.ok(!f.alerts.join('').includes('private') && !f.alerts.join('').includes('secret'));
    assert.equal(f.timers.size,0);
  });
}

test('request timeout recovers as uncertain without another request', async () => {
  const f=fixture({fetch:(url,request)=>new Promise((resolve,reject)=>request.signal.addEventListener('abort',()=>reject(new Error('timeout'))))});
  f.seedForm();f.submit();
  [...f.timers.values()].find(timer=>timer.delay===45000).callback();await tick();assertRecovered(f);
  assert.equal(f.requests.length,1);assert.equal(f.run('submissionUncertain'),true);
});

test('double click while waiting emits only one request', async () => {
  let resolve;
  const f=fixture({fetch:()=>new Promise(done=>{resolve=done})}); f.seedForm();f.submit();f.submit();
  assert.equal(f.requests.length,1);assert.ok(f.buttons.every(button=>button.disabled));
  resolve(successResponse(f.requests[0].request,{receiptNo:'SERVER-RECEIPT'}));await tick();
  assert.equal(f.elements.get('receiptNum').textContent,f.requests[0].payload.orderId);
  assert.equal(f.elements.get('receiptMeta').textContent,'접수번호: SERVER-RECEIPT');
});

test('manual retry warns about duplicates and keeps the original order number', async () => {
  const f=fixture({fetch:()=>Promise.reject(new Error('offline'))});f.seedForm();f.submit();await tick();
  f.submit();await tick();
  assert.equal(f.requests.length,2);assert.equal(f.requests[0].payload.orderId,f.requests[1].payload.orderId);
  assert.equal(f.confirms.length,1);
});

test('declining uncertain retry leaves the original request untouched', async () => {
  const f=fixture({confirm:false,fetch:()=>Promise.reject(new Error('offline'))});f.seedForm();f.submit();await tick();
  f.submit();assert.equal(f.requests.length,1);
});

test('an uncertain order keeps its payer and receipt number until the identical request is confirmed', async () => {
  let attempts = 0;
  const f = fixture({fetch: (_url, request) => ++attempts === 1
    ? Promise.reject(new Error('offline')) : Promise.resolve(successResponse(request))});
  f.seedForm();
  f.set('depositorName','예시입금자'); f.set('receiptPhone','010-1111-2222');
  f.submit(true); await tick();
  const original = f.requests[0].payload;
  f.submit(false);
  assert.equal(f.requests.length, 1);
  assert.equal(f.confirms.length, 0);
  assert.ok(f.alerts.at(-1).includes(original.orderId));
  f.click('otherPayerButton');
  f.set('receiptPhone','010-3333-4444'); f.click('confirmOtherPayerButton');
  assert.equal(f.requests.length, 1);
  assert.equal(f.confirms.length, 0);
  f.set('receiptPhone','01011112222'); f.click('confirmOtherPayerButton'); await tick();
  assert.deepEqual(f.requests.map(r => r.payload), [original, original]);
  assert.equal(f.confirms.length, 1);
  assert.equal(f.run('submissionComplete'), true);
});

test('an uncertain order cannot be retried with a replacement ID, even when its file name matches', async () => {
  const f = fixture({fetch: () => Promise.reject(new Error('offline'))});
  f.seedForm(); f.submit(); await tick();
  const orderId = f.requests[0].payload.orderId;
  f.setReadMode('manual'); f.context.newPhotoInput = f.input(f.file());
  f.run('handleUpload(newPhotoInput)');
  f.readers.at(-1).onload({target:{result:'data:image/jpeg;base64,/9j/test'}});
  f.loadImage(); f.run('signaturePad.empty=false');
  f.submit();
  assert.equal(f.requests.length, 1);
  assert.equal(f.confirms.length, 0);
  assert.equal(f.run('submissionUncertain'), true);
  assert.ok(f.alerts.at(-1).includes(orderId));
});

for(const readMode of ['error','abort','throw']) {
  test('file read '+readMode+' restores the form without sending',()=>{
    const f=fixture({readMode});f.seedForm();f.submit();assertRecovered(f);
    assert.equal(f.requests.length,0);assert.equal(f.run('submissionUncertain'),false);
    assert.ok(f.alerts.at(-1).includes('전송하지 않았어요'));
  });
}

test('a read failure on uncertain retry does not erase uncertainty about the previous request',async()=>{
  const f=fixture({fetch:()=>Promise.reject(new Error('offline'))});f.seedForm();f.submit();await tick();
  f.setReadMode('error');f.submit();assert.equal(f.run('submissionUncertain'),true);assert.equal(f.requests.length,1);
});

test('returning to the signature step preserves the existing pad',()=>{
  const f=fixture();f.seedForm();const before=f.run('signaturePad');f.run('initSig()');assert.equal(f.run('signaturePad'),before);
});

test('leaving before delayed signature setup does not create a zero-size pad',()=>{
  const f=fixture();
  const canvas=f.elements.get('signaturePad1');
  let visible=true,created=0;
  canvas.getBoundingClientRect=()=>visible?{width:320,height:116}:{width:0,height:0};
  f.context.SignaturePad=class { constructor() { created++; } addEventListener() {} };
  f.run('goToStep(2)');
  const firstSetup=[...f.timers.values()].find(timer=>timer.delay===200);
  visible=false;f.run('goToStep(4)');firstSetup.callback();
  assert.equal(created,0);assert.equal(f.run('signaturePad'),null);
  visible=true;f.run('goToStep(2)');
  const nextSetup=[...f.timers.values()].filter(timer=>timer.delay===200).at(-1);
  nextSetup.callback();
  assert.equal(created,1);assert.equal(canvas.width,320);assert.equal(canvas.height,116);
});

test('a broken replacement image clears acceptance and cannot pass validation',()=>{
  const f=fixture({readMode:'manual'});f.seedForm();const input=f.input(f.file());f.context.uploadInput=input;
  f.run('handleUpload(uploadInput)');assert.equal(f.run('idCardFileObj'),null);assert.equal(f.run('validatePhoto()'),false);
  f.readers[0].onload({target:{result:'data:image/jpeg;base64,broken'}});f.images[0].onerror();
  const error=f.elements.get('field-error'),area=f.elements.get('uploadArea');
  assert.match(error.textContent,/사진을 읽지 못했어요/);
  assert.equal(area.getAttribute('aria-invalid'),'true');
  assert.equal(area.focused,true);assert.equal(area.getAttribute('aria-describedby'),error.id);
  assert.equal(f.elements.get('uploadSub').textContent,'');assert.equal(f.alerts.length,0);
  assert.equal(f.run('validatePhoto()'),false);assert.equal(f.run('idCardLoading'),false);assert.equal(input.value,'');
  f.run('handleUpload(uploadInput)');
  assert.equal(f.elements.has('field-error'),false);assert.equal(area.getAttribute('aria-invalid'),null);
});

test('late resize for old selection cannot replace the latest uploaded file',()=>{
  const f=fixture({readMode:'manual'});f.context.first=f.input(f.file('first.jpg'));f.context.second=f.input(f.file('second.jpg'));
  f.run('handleUpload(first)');f.readers[0].onload({target:{result:'first'}});f.loadImage(2400,1800);
  assert.equal(f.run('idCardLoading'),true);
  f.run('handleUpload(second)');f.readers[1].onload({target:{result:'data:image/jpeg;base64,/9j/fixture'}});f.loadImage();
  f.blobs[0]({size:80});assert.equal(f.run('idCardFileObj.name'),'second.jpg');assert.equal(f.run('validatePhoto()'),true);
});

test('late decode failure for old selection cannot clear a newer valid image',()=>{
  const f=fixture({readMode:'manual'});f.context.first=f.input(f.file('first.jpg'));f.context.second=f.input(f.file('second.jpg'));
  f.run('handleUpload(first)');f.readers[0].onload({target:{result:'first'}});
  f.run('handleUpload(second)');f.readers[1].onload({target:{result:'data:image/jpeg;base64,/9j/fixture'}});f.loadImage();f.images[0].onerror();
  assert.equal(f.run('idCardFileObj.name'),'second.jpg');assert.equal(f.alerts.length,0);
});

test('resize failure leaves no accepted file',()=>{
  const f=fixture();f.context.input=f.input(f.file());f.run('handleUpload(input)');f.loadImage(2400,1800);f.blobs[0](null);
  assert.equal(f.run('idCardFileObj'),null);assert.equal(f.run('validatePhoto()'),false);
});

test('removing a middle hospital preserves later fields and coordinates; one hospital remains minimum',()=>{
  const f=fixture();f.seedForm();f.run('addHospital();addHospital()');
  for(let i=1;i<=3;i++)for(const prefix of ['hospital_','treatPeriod_','reason_','docEtc_','hospAddr_'])f.set(prefix+i,prefix+i);
  f.run("hospitalCoords=[{name:'one'},{name:'two'},{name:'three',manual:true}]");
  f.elements.get('hospBadge_3').textContent='세번째 주소';f.elements.get('hospManualAddr_3').style.display='block';
  assert.ok(f.run('hospitalBlockHTML(2)').includes('removeHospital(2)'));
  f.run('removeHospital(2)');
  assert.equal(f.run('hospitalCount'),2);
  for(const prefix of ['hospital_','treatPeriod_','reason_','docEtc_','hospAddr_'])assert.equal(f.elements.get(prefix+'2').value,prefix+'3');
  assert.equal(f.run('hospitalCoords[1].name'),'three');
  assert.equal(f.elements.get('hospBadge_2').textContent,'세번째 주소');assert.equal(f.elements.get('hospManualAddr_2').style.display,'block');
  f.run('removeHospital(2);removeHospital(1)');assert.equal(f.run('hospitalCount'),1);assert.equal(f.elements.get('hospital_1').value,'hospital_1');
});

test('manual hospital address is retained without a map lookup and survives removing another hospital',()=>{
  const f=fixture();f.seedForm();f.run('addHospital();addHospital()');
  f.set('hospital_3','수기 병원');f.run('manualInput(3)');f.set('hospAddr_3','서울특별시 테스트로 3');
  f.run('updateManualHospitalAddress(3);removeHospital(2)');
  assert.equal(f.run('hospitalCoords[1].address'),'서울특별시 테스트로 3');
  assert.equal(f.elements.get('hospAddr_2').value,'서울특별시 테스트로 3');
  assert.equal(f.requests.length,0);
});

test('hospital search service failures show retryable failure and are not cached as missing hospitals',async()=>{
  for(const response of [
    {ok:false,json:async()=>({ok:true,places:[]})},
    {ok:true,json:async()=>({ok:false,error:'service unavailable'})},
    {ok:true,json:async()=>({ok:true,places:null})}
  ]) {
    let failed=true;
    const f=fixture({fetch:async()=>failed?response:{ok:true,json:async()=>({ok:true,places:[]})}});
    f.seedForm();f.run("searchHospital('테스트 병원',1)");await tick();
    const drop=f.elements.get('hospDrop_1');
    assert.match(drop.textContent,/검색 실패/);assert.ok(!drop.textContent.includes('검색 결과 없음'));
    assert.equal(drop.children.at(-1).tagName,'BUTTON');
    failed=false;f.run("searchHospital('테스트 병원',1)");await tick();
    assert.match(drop.textContent,/검색 결과 없음/);assert.equal(f.requests.length,2);
    f.run("searchHospital('테스트 병원',1)");await tick();assert.equal(f.requests.length,2);
  }
});

test('hung hospital lookup stops after 4.5 seconds and supports direct input or a fresh retry',async()=>{
  let hung=true;
  const f=fixture({fetch:(_url,request)=>hung
    ?new Promise((_resolve,reject)=>request.signal.addEventListener('abort',()=>reject(new Error('timeout'))))
    :Promise.resolve({ok:true,json:async()=>({ok:true,places:[]})})});
  f.seedForm();f.run("searchHospital('테스트 병원',1)");await tick();
  [...f.timers.values()].find(timer=>timer.delay===4500).callback();await tick();
  assert.match(f.elements.get('hospDrop_1').textContent,/검색 실패/);
  assert.match(f.elements.get('hospDrop_1').children.at(-1).textContent,/직접 입력/);
  assert.equal(f.run('hospitalSearchPending.size'),0);assert.equal(f.timers.size,0);
  hung=false;f.run("searchHospital('테스트 병원',1)");await tick();
  assert.equal(f.requests.length,2);assert.match(f.elements.get('hospDrop_1').textContent,/검색 결과 없음/);
});

test('multiple hospitals cost 25000 each with one optional postal fee; all urgency flags stay off',async()=>{
  const f=fixture();f.seedForm();f.run('addHospital()');
  f.set('hospital_2','두 번째 병원');f.set('treatPeriod_2','2026');f.set('docEtc_2','진료기록');
  f.run("hospitalCoords[1]={name:'두 번째 병원',address:'서울특별시 테스트로 2',lat:37,lng:127}");
  assert.equal(f.run('calcFee().total'),50000);
  f.run("setDelivery('post')");
  assert.equal(f.run('calcFee().total'),70000);
  assert.equal(f.elements.get('feeTotal').textContent,'50,000원');
  assert.equal(f.elements.get('deliveryFeeTotal').textContent,'70,000원');
  assert.equal(f.elements.get('reviewFeeTotal').textContent,'70,000원');
  f.set('postAddress','등기 주소');f.run('goToStep(4);nextStep(4);nextStep(5)');f.submit();await tick();
  assert.deepEqual(f.requests[0].payload.urgentFlags,[false,false]);
});

test('official search result without coordinates and direct-entry address remain valid in submission',async()=>{
  const f=fixture();f.seedForm();
  f.run("selectHospital(1,{place_name:'주소만 있는 병원',y:null,x:null,address_name:'서울특별시 테스트로 1'})");
  assert.equal(f.run('hospitalCoords[0].lat'),null);
  assert.equal(f.run('hospitalCoords[0].address'),'서울특별시 테스트로 1');
  assert.equal(f.run('validateHospitals()'),true);
  f.set('hospital_1','수기 병원');f.run('manualInput(1)');f.set('hospAddr_1','경기도 테스트로 2');
  f.run('updateManualHospitalAddress(1)');
  assert.equal(f.run('validateHospitals()'),true);
  assert.equal(f.run('hospitalCoords[0].address'),'경기도 테스트로 2');
  f.submit();await tick();
  assert.equal(f.requests[0].payload.hospitalCoords[0].address,'경기도 테스트로 2');
  assert.equal(Object.hasOwn(f.requests[0].payload,'bundleResult'),false);
});

test('hospital result labels and addresses render external text literally',async()=>{
  const label='<b>테스트 병원</b>';
  const f=fixture({fetch:async()=>({ok:true,json:async()=>({ok:true,places:[{name:label,address:label}]})})});
  f.seedForm();f.run("searchHospital('테스트 병원',1)");await tick();
  const [name,address]=f.elements.get('hospDrop_1').children[0].children;
  assert.equal(name.textContent,label);assert.equal(address.textContent,label);
  assert.ok(!f.htmlWrites.some(value=>value.includes(label)));
});

test('account copy offers a manual fallback when clipboard is unavailable',()=>{
  const f=fixture();f.elements.get('successAccount').textContent='123-456';f.run('copyIntakeAccount()');
  assert.equal(f.prompts[0][1],'123456');
});

test('invalid fields get one adjacent message and focus, and editing restores their existing hint',()=>{
  const f=fixture();f.seedForm();
  const field=f.elements.get('docEtc_1');
  const group=f.context.document.createElement('div');group.className='field';
  f.elements.get('screen4').appendChild(group);group.appendChild(field);
  field.setAttribute('aria-describedby','document-example');
  f.type('docEtc_1','');
  assert.equal(f.elements.has('field-error'),false);
  f.submit();
  assert.equal(f.elements.get('screen4').classList.contains('active'),true);
  assert.equal(f.elements.get('screen2').classList.contains('active'),false);
  const error=f.elements.get('field-error');
  assert.equal(error.parent,group);assert.match(error.textContent,/서류/);
  assert.equal(field.focused,true);assert.equal(field.getAttribute('aria-invalid'),'true');
  assert.equal(field.getAttribute('aria-describedby'),'document-example field-error');
  f.run('nextStep(4)');
  assert.equal(group.children.filter(node=>node.id==='field-error').length,1);
  f.type('docEtc_1','진료기록');
  assert.equal(f.elements.has('field-error'),false);
  assert.equal(field.getAttribute('aria-invalid'),null);
  assert.equal(field.getAttribute('aria-describedby'),'document-example');
  assert.equal(f.requests.length,0);assert.equal(f.alerts.length,0);
});

test('independent applications started in the same millisecond receive different compatible order IDs',async()=>{
  const ids=[];
  for(let i=0;i<2;i++){
    const f=fixture();f.seedForm();f.run('Date.now=()=>1740000000000');f.submit();
    await tick();
    const id=f.requests[0].payload.orderId;
    assert.match(id,/^SRY[A-Za-z0-9_-]{6,76}$/);
    ids.push(id);
  }
  assert.notEqual(ids[0],ids[1]);
});

test('email delivery is the default; contact phone reuses current patient phone without replacing patient data',async()=>{
  const f=fixture();f.seedForm();
  assert.equal(f.run('deliveryMethod'),'email');
  assert.equal(f.elements.has('sameContact'),false);
  f.set('patientPhone','010-1234-5678');f.set('email','  reply@example.com  ');
  f.submit();await tick();
  const payload=f.requests[0].payload;
  assert.equal(payload.schemaVersion,4);assert.equal(payload.deliveryMethod,'email');
  assert.equal(payload.patientPhone,'010-1234-5678');assert.equal(payload.contactPhone,'01012345678');
  assert.equal(payload.email,'reply@example.com');assert.equal(payload.postAddress,'');
  assert.ok(f.elements.get('successDelivery').textContent.includes('reply@example.com'));
});

test('one telephone field populates both legacy backend fields',async()=>{
 const f=fixture();f.seedForm();f.set('patientPhone','010 2222 3333');
 f.submit();await tick();
 assert.equal(f.requests[0].payload.patientPhone.replace(/\D/g,''),'01022223333');
 assert.equal(f.requests[0].payload.contactPhone,'01022223333');
 assert.equal(f.elements.has('contactPhone'),false);
});

test('invalid or absent email blocks both step validation and direct submission without losing entered data',()=>{
  for(const email of ['', 'missing-at.example.com','name@host','a@example.com,b@example.com','a@example.com; b@example.com','a@example.com\r\nBcc:x@example.com']) {
    const f=fixture();f.seedForm();f.set('email',email);
    assert.equal(f.run('validateDelivery()'),false,email);f.submit();
    assert.equal(f.requests.length,0,email);assert.equal(f.run('submissionBusy'),false,email);
    assert.equal(f.elements.get('email').value,email);assert.equal(f.run('signaturePad.toDataURL()'),'data:image/png;base64,c2ln');
  }
});

test('SMS contact validation rejects empty, landline, short and letter-containing numbers',()=>{
  for(const phone of ['', '02-123-4567','010-1234','abc01012345678']) {
    const f=fixture();f.seedForm();f.set('patientPhone',phone);
    assert.equal(f.run('validateDelivery()'),false,phone);f.submit();assert.equal(f.requests.length,0,phone);
    assert.equal(f.elements.get('patientPhone').value,phone);
  }
});

for (const email of ['a..b@example.com', 'a@-host.com', 'a@b..com']) {
  test('email validation matches delivery rejection for ' + email,()=>{
    const f=fixture();f.seedForm();f.set('email',email);
    assert.equal(f.run('validateDelivery()'),false);
    f.submit();assert.equal(f.requests.length,0);
    assert.equal(f.elements.get('email').value,email);
    assert.equal(f.run('signaturePad.toDataURL()'),'data:image/png;base64,c2ln');
  });
}

test('physical originals and CDs retain postal delivery, address and 20000 surcharge without requiring email',async()=>{
  const f=fixture({fetch:(_url,request)=>Promise.resolve(successResponse(request,{baseAmount:45000}))});f.seedForm();
  f.set('email','ignored-invalid-draft');f.run("setDelivery('post')");
  assert.equal(f.elements.get('emailBox').hidden,true);assert.equal(f.elements.get('postAddrBox').hidden,false);
  assert.equal(f.elements.get('email').required,false);
  assert.equal(f.run('validateApplicant()'),true);assert.equal(f.run('validateDelivery()'),false);
  f.submit();assert.equal(f.requests.length,0);
  f.set('postAddress','테스트시 테스트로 1, 원본 수령인');f.set('docEtc_1','영상CD, 진료기록 원본');
  assert.equal(f.run('validateDelivery()'),true);assert.equal(f.run('calcFee().addPost'),20000);
  assert.equal(f.run('calcFee().total'),45000);
  f.submit();await tick();
  const payload=f.requests[0].payload;
  assert.equal(payload.deliveryMethod,'post');assert.equal(payload.email,'');
  assert.equal(payload.postAddress,'테스트시 테스트로 1, 원본 수령인');
  assert.ok(f.elements.get('successDelivery').textContent.includes('등기'));
  assert.equal(f.elements.get('successFee').textContent,'45,000원');
});

test('switching back from post to email restores required email and does not discard postal address',()=>{
  const f=fixture();f.seedForm();f.set('postAddress','보존할 등기 주소');f.set('email','');
  f.run("setDelivery('post');setDelivery('email')");
  assert.equal(f.elements.get('email').required,true);assert.equal(f.run('validateDelivery()'),false);
  assert.equal(f.elements.get('emailBox').hidden,false);assert.equal(f.elements.get('postAddrBox').hidden,true);
  assert.equal(f.run('calcFee().addPost'),0);assert.equal(f.elements.get('postAddress').value,'보존할 등기 주소');
});

test('three steps keep contact, period, delivery, attachment and signature across back navigation', () => {
  const f = fixture(); f.seedForm();
  const photo = f.run('idCardFileObj'), signature = f.run('signaturePad');
  f.run('goToStep(0);toggleLegalInformation()');
  assert.equal(f.elements.get('legalSection').scrollPosition, 'start');
  assert.equal(f.elements.get('homeLegalToggle').getAttribute('aria-expanded'), 'true');
  const screens = [...f.elements.values()].filter(el => el.classList.contains('form-screen'));
  assert.deepEqual(screens.map(el => el.id).sort(), ['screen2', 'screen4', 'screen5']);
  f.elements.get('periodToggle_1').checked = true;
  f.run('togglePeriod(1)');
  f.set('treatPeriod_1', '2025.01 ~ 2026.03');
  f.set('email', '');
  f.run('goToStep(4);nextStep(4)');
  assert.equal(f.elements.get('screen5').classList.contains('active'), true);
  assert.equal(f.elements.get('stepTitle5').focused, true);
  const progress = f.elements.get('progressBar5').children;
  assert.equal(progress.length, 3);
  assert.equal(progress[1].classList.contains('active'), true);
  f.run('nextStep(5)');
  assert.equal(f.elements.get('email').getAttribute('aria-invalid'), 'true');
  f.set('email', 'test@example.com');
  f.run('nextStep(5)');
  assert.equal(f.elements.get('screen2').classList.contains('active'), true);
  assert.equal(f.elements.get('stepTitle2').focused, true);
  f.run('goToStep(5);goToStep(4);nextStep(4);nextStep(5)');
  assert.equal(f.elements.get('treatPeriod_1').value, '2025.01 ~ 2026.03');
  assert.equal(f.elements.get('email').value, 'test@example.com');
  assert.equal(f.elements.get('patientPhone').value, '010-0000-0000');
  assert.equal(f.run('idCardFileObj'), photo);
  assert.equal(f.run('signaturePad'), signature);
  assert.equal(f.requests.length, 0);
});

test('success uses the server order and fee, and duplicate already-paid states never show deposit instructions',async()=>{
  for(const state of ['waiting_payment','paid','delivered','cancelled']) {
    const f=fixture({fetch:(_url,request)=>Promise.resolve(successResponse(request,{baseAmount:50000,state,duplicate:true}))});
    f.seedForm();f.submit();await tick();
    assert.equal(f.elements.get('success').classList.contains('show'),true,state);
    assert.equal(f.elements.get('successFee').textContent,'50,000원',state);
    assert.equal(f.elements.get('receiptNum').textContent,f.requests[0].payload.orderId,state);
    assert.equal(f.elements.get('successBank').style.display,state==='waiting_payment'?'':'none',state);
    if(state!=='waiting_payment')assert.ok(!f.elements.get('successIntro').textContent.includes('아래 계좌로'),state);
  }
});

test('mismatched receipt, invalid fee and unsupported state retain the form without showing success',async()=>{
  for(const overrides of [{orderId:'ANOTHER-ORDER'},{receiptNo:''},{baseAmount:'25000'},{baseAmount:0},{state:'unknown'}]) {
    const f=fixture({fetch:(_url,request)=>Promise.resolve(successResponse(request,overrides))});
    f.seedForm();f.submit();await tick();assertRecovered(f);
    assert.equal(f.run('submissionUncertain'),true);
  }
});

test('default payer submits without OCR or inferred patient names and the receipt explains the transfer name',async()=>{
  const f=fixture();f.seedForm();
  assert.equal(f.elements.has('diffDepositor'),false);
  f.submit();await tick();
  const payload=f.requests[0].payload;
  assert.equal(payload.differentDepositor,false);
  for(const key of ['patientName','patientBirth','patientAddress','depositorName','receiptPhone','identityReview']) assert.ok(!(key in payload),key);
  assert.doesNotMatch(html,/id=["']patientName["']|id-ocr\.js|tesseract/i);
  assert.equal(f.alerts.length,0);
  assert.equal(f.elements.get('successDepositor').textContent,'신분증 명의');
});

test('network failure retains single contact, email, physical-delivery address and signature',async()=>{
  const f=fixture({fetch:()=>Promise.reject(new Error('offline'))});f.seedForm();
  f.set('patientPhone','010-2222-3333');
  f.set('postAddress','보존할 등기 주소');f.run("setDelivery('post')");f.submit();await tick();
  assertRecovered(f);assert.equal(f.elements.get('patientPhone').value,'010-2222-3333');
  assert.equal(f.elements.has('sameContact'),false);assert.equal(f.elements.get('postAddress').value,'보존할 등기 주소');
  assert.equal(f.run('deliveryMethod'),'post');
});

test('the other payer supplies a name and a receipt phone, including a phone matching the applicant contact', async () => {
  for (const number of ['010-0000-0000', '010-5555-6666']) {
    const f = fixture(); f.seedForm();
    f.run('nextStep(2);showPayerChoice(true)');
    assert.equal(f.elements.get('depositorCustom').hidden, false);
    assert.equal(f.requests.length, 0);
    f.set('depositorName', ' 김입금 '); f.set('receiptPhone', number);
    f.run('submitForm(true)'); await tick();
    const payload = f.requests[0].payload;
    assert.equal(payload.differentDepositor, true);
    assert.equal(payload.depositorName, '김입금');
    assert.equal(payload.receiptPhone, number.replace(/-/g, ''));
    assert.equal(f.elements.get('successDepositor').textContent, '김입금');
  }
});

test('missing or invalid alternate details keep the sheet open and create no order', () => {
  const f = fixture(); f.seedForm();
  f.run('nextStep(2);showPayerChoice(true);submitForm(true)');
  assert.equal(f.elements.get('depositorName').getAttribute('aria-invalid'), 'true');
  f.set('depositorName','김입금'); f.set('receiptPhone','02-1234-5678');
  f.run('submitForm(true)');
  assert.equal(f.elements.get('receiptPhone').getAttribute('aria-invalid'), 'true');
  assert.equal(f.elements.get('payerDialog').open, true);
  assert.equal(f.requests.length, 0);
});

test('switching back from another payer omits their draft receipt details from the order', async () => {
  const f = fixture(); f.seedForm();
  f.run('nextStep(2);showPayerChoice(true)');
  f.set('depositorName', '김입금'); f.set('receiptPhone', '잘못된 값');
  f.run('submitForm(true);showPayerChoice(false)');
  assert.equal(f.elements.get('depositorCustom').hidden, true);
  assert.equal(f.elements.get('receiptPhone').getAttribute('aria-invalid'), null);
  f.run('submitForm(false)'); await tick();
  assert.equal(f.requests[0].payload.differentDepositor, false);
  assert.ok(!('depositorName' in f.requests[0].payload));
  assert.ok(!('receiptPhone' in f.requests[0].payload));
});

test('a mismatched alternate payer echoed by the backend leaves the order uncertain', async () => {
  const f = fixture({fetch:(_url, request) => Promise.resolve(successResponse(request, {depositorName:'다른성명'}))});
  f.seedForm(); f.set('depositorName', '김입금'); f.set('receiptPhone', '01011112222');
  f.submit(true); await tick();
  assert.equal(f.run('submissionUncertain'), true);
  assert.equal(f.run('submissionComplete'), false);
});

test('whole period is default and switching restores a custom period draft',()=>{
 const f=fixture();f.run('buildHospitalBlocks()');
 f.elements.get('periodToggle_1').checked=true;f.run('togglePeriod(1)');f.set('treatPeriod_1','2025.01 ~ 2026.03');
 f.elements.get('periodToggle_1').checked=false;f.run('togglePeriod(1)');assert.equal(f.elements.get('treatPeriod_1').value,'전체 기간');
 f.elements.get('periodToggle_1').checked=true;f.run('togglePeriod(1)');assert.equal(f.elements.get('treatPeriod_1').value,'2025.01 ~ 2026.03');
});

test('confirmed pre-save validation rejection explains correction and preserves photo and signature without requiring inquiry',async()=>{
  const error='병원 정보를 확인해 주세요.';
  let attempts=0;
  const f=fixture({fetch:(_url,request)=>Promise.resolve(++attempts===1
    ? {ok:true,json:()=>Promise.resolve({ok:false,code:'validation',error})} : successResponse(request))});
  f.seedForm();const photo=f.run('idCardFileObj');
  f.submit();await tick();assertRecovered(f);
  assert.equal(f.run('idCardFileObj'),photo);
  assert.equal(f.run('submissionUncertain'),false);assert.equal(f.run('submissionComplete'),false);
  assert.equal(f.alerts.at(-1),error);assert.ok(!f.alerts.at(-1).includes('문의'));
  assert.equal(f.requests.length,1);assert.equal(f.timers.size,0);
  f.set('docEtc_1','수정한 서류'); f.submit(); await tick();
  assert.equal(f.confirms.length,0);
  assert.equal(f.requests[1].payload.orderId,f.requests[0].payload.orderId);
  assert.deepEqual(f.requests[1].payload.hospitals[0].documents,['수정한 서류']);
  assert.equal(f.run('submissionComplete'),true);
});

test('validation failure after an uncertain earlier request retains its order and inquiry warning',async()=>{
  let attempt=0;const error='병원 정보를 확인해 주세요.';
  const f=fixture({fetch:()=>++attempt===1?Promise.reject(new Error('offline')):Promise.resolve({ok:true,json:()=>Promise.resolve({ok:false,code:'validation',error})})});
  f.seedForm();f.submit();await tick();
  f.submit();await tick();assertRecovered(f);
  assert.equal(f.run('submissionUncertain'),true);assert.equal(f.requests.length,2);
  assert.equal(f.requests[0].payload.orderId,f.requests[1].payload.orderId);
  assert.ok(f.alerts.at(-1).includes(error));assert.ok(f.alerts.at(-1).includes('문의'));
  assert.ok(f.alerts.at(-1).includes(f.requests[0].payload.orderId));
});

test('three-step flow fixes insurance purpose even if hidden fields change',async()=>{
 const f=fixture();f.seedForm();f.set('reason_1','tampered');f.submit();await tick();
 assert.equal(f.requests[0].payload.reason,'보험사 제출용');
 assert.equal(f.requests[0].payload.hospitals[0].reason,'보험사 제출용');
 assert.ok(!html.includes('id="screen6"'));
 assert.ok(!html.includes('병원 서류 발급 비용은 별도로 문자 안내'));
});
test('missing ID photo blocks submission without requiring an applicant name',()=>{
  const f=fixture();f.seedForm();f.run('idCardFileObj=null');f.submit();
  assert.equal(f.requests.length,0);
  assert.equal(f.elements.get('uploadArea').getAttribute('aria-invalid'),'true');
});

test('the first accepted photo keeps an existing signature even after an unreadable first attempt',()=>{
  const f=fixture({readMode:'manual'});f.seedForm();
  f.run('idCardFileObj=null;hasAttachedPhoto=false');
  f.context.upload=f.input(f.file());
  f.run('handleUpload(upload)');f.readers[0].onerror();
  f.run('handleUpload(upload)');f.readers[1].onload({target:{result:'data:image/jpeg;base64,/9j/valid'}});
  f.loadImage();
  assert.equal(f.run('signaturePad.isEmpty()'),false);
  assert.equal(f.run('validateApplicant()'),true);
  assert.equal(f.elements.get('uploadSub').textContent,'사진을 첨부했어요.');
});

test('an accepted replacement clears only a previous signature and prompts for a new one',()=>{
  for (const signed of [true,false]) {
    const f=fixture({readMode:'manual'});f.seedForm();f.context.upload=f.input(f.file());
    if (!signed) f.run('signaturePad.clear()');
    f.run('handleUpload(upload)');f.readers[0].onerror();
    assert.equal(f.run('idCardFileObj'),null);
    assert.equal(f.run('validatePhoto()'),false);
    f.run('handleUpload(upload)');f.readers[1].onload({target:{result:'data:image/jpeg;base64,/9j/valid'}});
    f.loadImage();
    assert.equal(f.run('signaturePad.isEmpty()'),true);
    assert.equal(f.run('validateApplicant()'),false);
    assert.equal(f.elements.get('uploadSub').textContent.includes('다시 서명'),signed);
  }
});

test('completion of a superseded attachment cannot clear a signature made for the new attachment',()=>{
  const f=fixture({readMode:'manual'});f.seedForm();f.context.upload=f.input(f.file());
  f.run('handleUpload(upload)');f.readers[0].onload({target:{result:'data:image/jpeg;base64,/9j/old'}});
  f.loadImage(3600,2400);
  f.run('handleUpload(upload)');f.readers[1].onload({target:{result:'data:image/jpeg;base64,/9j/new'}});
  f.loadImage();
  f.run('signaturePad.empty=false');f.blobs[0]({size:100});
  assert.equal(f.run('validateApplicant()'),true);
});

test('application opens the payer sheet; dismissing and reopening never submits or loses signed data', async () => {
  const f = fixture(); f.seedForm();
  const photo = f.run('idCardFileObj'), signature = f.run('signaturePad');
  f.run('submitForm(false);submitForm(true)');
  assert.equal(f.requests.length, 0);
  f.click('openPayerButton');
  const dialog = f.elements.get('payerDialog');
  assert.equal(dialog.open, true);
  assert.equal(f.requests.length, 0);
  f.run('submitForm();submitForm(true)');
  assert.equal(f.requests.length, 0);
  f.click('otherPayerButton');
  f.run('submitForm(false)');
  assert.equal(f.requests.length, 0);
  f.set('depositorName', '예시입금자'); f.set('receiptPhone', '01012345678');
  let cancelled = false;
  f.context.event = {preventDefault() { cancelled = true; }};
  f.run(dialog.oncancel);
  assert.equal(cancelled, true);
  assert.equal(dialog.open, false);
  assert.equal(f.elements.get('openPayerButton').focused, true);
  assert.equal(f.requests.length, 0);
  assert.equal(f.run('idCardFileObj'), photo);
  assert.equal(f.run('signaturePad'), signature);
  f.click('openPayerButton');
  assert.equal(dialog.open, true);
  assert.equal(f.elements.get('payerChoices').hidden, false);
  assert.equal(f.elements.get('depositorCustom').hidden, true);
  assert.equal(f.requests.length, 0);
  f.click('selfPayerButton'); await tick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].payload.differentDepositor, false);
});

test('a pending photo read retains one snapshot of hospitals, notes, addresses and alternate payer',async()=>{
  const f=fixture({readMode:'manual'});f.seedForm();f.run('addHospital()');
  f.set('hospital_2','두 번째 병원');f.set('treatPeriod_2','2024');f.set('docEtc_2','영상 CD');
  f.set('depositorName','김입금');f.set('receiptPhone','01011112222');
  f.run("hospitalCoords[1]={name:'두 번째 병원',address:'테스트길 2',lat:null,lng:null}");f.submit(true);
  f.set('hospital_2','바뀐 병원');f.set('docEtc_2','바뀐 서류');
  f.set('depositorName','바뀐이름');f.set('receiptPhone','01099998888');
  f.run("hospitalCoords[1].address='바뀐 주소'");
  f.readers.at(-1).onload({target:{result:'data:image/jpeg;base64,dGVzdA=='}});
  await tick();
  const payload=f.requests[0].payload;
  assert.equal(payload.hospitals[1].name,'두 번째 병원');
  assert.equal(payload.hospitalCoords[1].address,'테스트길 2');
  assert.equal(payload.extraNote,'[추가 병원 정보]\n2번째: 두 번째 병원 / 2024 / 영상 CD');
  assert.equal(payload.depositorName,'김입금');
  assert.equal(payload.receiptPhone,'01011112222');
});

test('ten hospitals keep all requested documents when the legacy summary exceeds 3000 characters',async()=>{
  const f=fixture();f.seedForm();
  const documents='서류'.repeat(250);
  for(let i=2;i<=10;i++){
    f.run('addHospital()');
    f.set('hospital_'+i,'테스트 병원 '+i);f.set('treatPeriod_'+i,'전체 기간');f.set('docEtc_'+i,documents);
    f.run('hospitalCoords['+(i-1)+']={name:"테스트 병원",address:"테스트 주소",lat:null,lng:null}');
  }
  f.submit();await tick();
  const {hospitals,extraNote}=f.requests[0].payload;
  assert.equal(hospitals.length,10);
  assert.ok(hospitals.slice(1).every(hospital=>hospital.documents[0]===documents));
  assert.ok(extraNote.length<=3000);assert.match(extraNote,/9곳/);
});
test('manual hospital entry is available during lookup and survives a late provider response',async()=>{
  let resolveLookup;
  const f=fixture({fetch:()=>new Promise(resolve=>{resolveLookup=resolve})});
  f.seedForm();f.run("searchHospital('테스트 병원',1)");await tick();
  const drop=f.elements.get('hospDrop_1'),manual=drop.children.at(-1);
  assert.equal(manual.tagName,'BUTTON');assert.match(manual.textContent,/직접 입력/);
  manual.onclick();f.set('hospAddr_1','직접 입력한 주소');f.run('updateManualHospitalAddress(1)');
  resolveLookup({ok:true,json:async()=>({ok:true,places:[{name:'기타 병원',address:'다른 주소'}]})});
  await tick();
  assert.equal(drop.classList.contains('show'),false);
  assert.ok(!drop.textContent.includes('기타 병원'));
  assert.equal(f.run('hospitalCoords[0].address'),'직접 입력한 주소');
});

test('a large ID photo is resized for submission without running any recognition',()=>{
  const f=fixture({readMode:'manual'});f.context.uploadInput=f.input(f.file('large.jpg'));
  f.run('handleUpload(uploadInput)');
  f.readers[0].onload({target:{result:'data:image/jpeg;base64,/9j/fixture'}});
  f.loadImage(4000,3000);f.blobs[0]({size:80});
  assert.equal(f.run('idCardFileObj.name'),'id_resized.jpg');
  assert.equal(f.elements.get('uploadSub').textContent,'사진을 첨부했어요.');
  assert.equal(f.requests.length,0);
});

test('uploads keep decodable small JPEG and PNG; unsupported encodings and oversized files convert without upscaling',()=>{
  const jpeg='data:image/jpeg;base64,/9j/fixture';
  const png='data:image/png;base64,iVBORw0KGgofixture';
  for(const [type,size,source,convert] of [
    ['image/jpeg',100,jpeg,false],
    ['image/png',100,png,false],
    ['image/webp',100,'data:image/webp;base64,UklGRg==',true],
    ['image/png',4*1024*1024+1,png,true],
    ['image/jpeg',100,'data:image/jpeg;base64,iVBORw0KGgo',true]
  ]){
    const f=fixture({readMode:'manual'});
    const original={name:'photo',type,size};
    const create=f.context.document.createElement;
    let canvas;
    f.context.document.createElement=tag=>{
      const el=create(tag);if(tag==='canvas')canvas=el;return el;
    };
    f.context.uploadInput=f.input(original);f.run('handleUpload(uploadInput)');
    f.readers[0].onload({target:{result:source}});f.loadImage(800,600);
    if(convert){
      assert.equal(canvas.width,800);assert.equal(canvas.height,600);
      f.blobs[0]({size:200});
      assert.equal(f.run('idCardFileObj.type'),'image/jpeg');
    }else{
      assert.equal(canvas,undefined);assert.equal(f.run('idCardFileObj'),original);
    }
  }
});

test('changing a hospital name closes the previous results and invalidates its manual address',()=>{
 const f=fixture();f.seedForm();
 f.run('manualInput(1)');f.set('hospAddr_1','서울특별시 테스트로 7');f.run('updateManualHospitalAddress(1)');
 f.elements.get('hospDrop_1').classList.add('show');
 f.set('hospital_1','두 번째 병원');f.run('onHospInput(1)');
 assert.equal(f.elements.get('hospDrop_1').classList.contains('show'),true);
 assert.match(f.elements.get('hospDrop_1').textContent,/검색 중.*병원 직접 입력/);
 assert.equal(f.requests.length,0);
 assert.ok([...f.timers.values()].some(timer=>timer.delay===180));
 assert.equal(f.elements.get('hospManualAddr_1').style.display,'none');
 assert.equal(f.elements.get('hospAddr_1').value,'');
 assert.equal(f.run('hospitalCoords[0]'),null);
});

test('a delayed lookup for an old query cannot replace the current hospital results',async()=>{
 let pending, signal;
 const f=fixture({fetch:(_url,request)=>new Promise(resolve=>{pending=resolve;signal=request.signal;})});f.seedForm();
 f.run("searchHospital('테스트 병원',1)");await tick();
 f.set('hospital_1','다른 병원');f.run('onHospInput(1)');
 assert.equal(signal.aborted,true);
 pending({ok:true,json:()=>Promise.resolve({ok:true,places:[{name:'테스트 병원',address:'서울특별시 테스트로 1'}]})});
 await tick();
 assert.equal(f.elements.get('hospDrop_1').classList.contains('show'),true);
 assert.doesNotMatch(f.elements.get('hospDrop_1').textContent,/테스트로 1/);
 assert.match(f.elements.get('hospDrop_1').textContent,/직접 입력/);
 assert.equal(f.run('hospitalSearchCache.has("테스트 병원")'),false);
 assert.equal(f.run('hospitalCoords[0]'),null);
});

test('a repeated hospital query returns cached name and address without another request',async()=>{
 const f=fixture({fetch:async()=>({ok:true,json:async()=>({ok:true,places:[{name:'예시병원',address:'예시로 1'}]})})});f.seedForm();
 f.run("searchHospital('테스트 병원',1)");await tick();
 f.run('closeDropdown(1)');f.run("searchHospital('테스트 병원',1)");await tick();
 assert.equal(f.requests.length,1);
 assert.match(f.elements.get('hospDrop_1').textContent,/예시병원예시로 1/);
});

test('a missing signature library is explained without permitting an unsigned submission',()=>{
 const f=fixture();f.seedForm();f.context.SignaturePad=undefined;
 f.run('signaturePad=null;initSig()');
 assert.match(f.elements.get('signatureHint').textContent,/서명 기능을 불러오지 못했어요/);
 assert.equal(f.run('validateApplicant()'),false);
 assert.equal(f.requests.length,0);
});

test('the hospital limit is visible and the add button is restored after removal',()=>{
 const f=fixture();f.seedForm();f.run('for(let i=2;i<=10;i++) addHospital()');
 assert.equal(f.elements.get('hospital_10').focused,true);
 assert.equal(f.elements.get('addHospitalButton').disabled,true);
 assert.equal(f.elements.get('addHospitalPrice').textContent,'최대 10곳');
 f.run('removeHospital(10)');
 assert.equal(f.elements.get('addHospitalButton').disabled,false);
 assert.equal(f.elements.get('addHospitalPrice').textContent,'+25,000원');
});

test('the account-copy label resets normally even after two successful clicks',async()=>{
 const f=fixture({navigator:{clipboard:{writeText:()=>Promise.resolve()}}});
 const button=f.elements.get('addHospitalButton');button.textContent='계좌번호 복사';f.context.copyButton=button;
 f.run('copyIntakeAccount(copyButton)');await tick();
 f.run('copyIntakeAccount(copyButton)');await tick();
 assert.equal(button.textContent,'복사했어요 ✓');
 const active=[...f.timers.values()].filter(timer=>timer.delay===2000);
 assert.equal(active.length,1);active[0].callback();
 assert.equal(button.textContent,'계좌번호 복사');
});

test('photos that require conversion decode from the file and release its object URL', () => {
  for (const [type, size] of [['image/jpeg', 4 * 1024 * 1024 + 1], ['image/webp', 100]]) {
    const f = fixture({readMode:'manual'});
    const original = {type, size, name:'selected-photo'};
    const released = [];
    f.context.URL = {
      createObjectURL(file) { assert.equal(file, original); return 'blob:photo'; },
      revokeObjectURL(url) { released.push(url); }
    };
    f.context.uploadInput = f.input(original);
    f.run('handleUpload(uploadInput)');
    assert.equal(f.readers.length, 0);
    assert.equal(f.images[0].src, 'blob:photo');
    f.loadImage(4000, 3000);
    assert.deepEqual(released, ['blob:photo']);
    f.blobs[0]({size:1024});
    assert.equal(f.run('idCardFileObj.name'), 'id_resized.jpg');
    assert.equal(f.run('idCardLoading'), false);
  }
});

test('replacing a decoding photo and failing its replacement release each object URL once', () => {
  const f = fixture({readMode:'manual'});
  const released = [];
  f.context.URL = {
    createObjectURL(file) { return 'blob:' + file.name; },
    revokeObjectURL(url) { released.push(url); }
  };
  for (const name of ['first', 'second']) {
    f.context.uploadInput = f.input({type:'image/png', size:5 * 1024 * 1024, name});
    f.run('handleUpload(uploadInput)');
  }
  f.images[0].onerror();
  f.loadImage(4000, 3000, 0);
  assert.deepEqual(released, ['blob:first']);
  assert.equal(f.run('idCardLoading'), true);
  assert.equal(f.blobs.length, 0);
  f.images[1].onerror();
  assert.deepEqual(released, ['blob:first', 'blob:second']);
  assert.equal(f.run('idCardLoading'), false);
  assert.equal(f.run('idCardFileObj'), null);
  assert.equal(f.elements.get('uploadTitle').textContent, '신분증 사진 다시 올리기');
});

// Added locally for the screen-only proposal. Original cases remain in place.
// The fixture supplies simulated pixels. Separate browser checks inspect PNG output.
for (const place of ['before', 'after']) {
  for (const failure of ['blank','unreadable']) {
    test('Additional ink check / '+place+' dialog / '+failure,async()=>{
      const f=fixture();
      f.seedForm();
      const surface=f.elements.get('signaturePad1');
      if(place==='after'){
        f.click('openPayerButton');
        assert.equal(f.elements.get('payerDialog').open,true);
      }
      surface[failure]=true;
      if(place==='after')f.click('selfPayerButton');
      else f.submit();
      await tick();
      assert.equal(f.requests.length,0);
      assert.equal(f.run('submissionComplete'),false);
      assert.equal(surface.getAttribute('aria-invalid'),'true');
      assert.equal(f.run('submissionUncertain'),false);
      f.run('clearSig()');
      surface[failure]=false;
      f.run('signaturePad.empty=false');
      f.submit();
      await tick();
      assert.equal(f.requests.length,1);
      assert.equal(f.run('submissionComplete'),true);
    });
  }
}

test('resize an empty pad before ink; never reset a signed pad on the next stroke',()=>{
  const f=fixture(), c=f.elements.get('signaturePad1');
  f.seedForm();
  const events={};
  const pad=f.run('signaturePad');
  pad.addEventListener=(name,handler)=>{events[name]=handler};
  let width=280;
  f.context.window.devicePixelRatio=2;
  c.getBoundingClientRect=()=>({width,height:140});
  c.width=560; c.height=280;
  let scale=2;
  c.getContext=()=>({
    getTransform:()=>({a:scale}),
    setTransform:x=>{scale=x},
    getImageData:()=>({data:[0,0,0,255]})
  });
  f.run('watchInkLayout()');
  pad.empty=true;
  width=372;
  let blocked=0;
  const start=()=>events.beginStroke({preventDefault(){blocked++}});
  start();
  assert.equal(c.width,744);
  assert.equal(blocked,0);
  pad.empty=false;
  width=280;
  start();
  assert.equal(blocked,1);
  assert.equal(c.width,744);
  assert.equal(pad.isEmpty(),false);
  assert.equal(f.run('validateApplicant()'),false);
  f.run('clearSig()');
  start();
  assert.equal(c.width,560);
  assert.equal(blocked,1);
});

for (const action of ['click','cancel','retry','stale']) {
  test('manual hospital control during lookup / '+action,async()=>{
    let finish;
    const f=fixture({fetch:()=>new Promise(resolve=>{finish=resolve})});
    const listeners={}, buttons={}, capture={};
    f.seedForm();
    const doc=f.context.document, create=doc.createElement;
    doc.createElement=tag=>{
      const el=create(tag);
      if(tag==='button')el.addEventListener=(k,fn)=>{buttons[k]=fn};
      return el;
    };
    f.context.window.addEventListener=(k,fn,opts)=>{
      listeners[k]=fn; capture[k]=!!opts.capture;
      opts.signal.addEventListener('abort',()=>{delete listeners[k]},{once:true});
    };
    f.run("searchHospital('테스트 병원',1)");
    await tick();
    const drop=f.elements.get('hospDrop_1'),manual=drop.children.at(-1);
    const press=id=>buttons.pointerdown({type:'pointerdown',isPrimary:true,button:0,pointerId:id});
    function advance(){
      for (const [id,timer] of [...f.timers]) if (timer.delay===350) {
        f.timers.delete(id);
        timer.callback();
      }
    }
    press(2);
    if (capture.blur) listeners.blur({target:f.elements.get('hospital_1')});
    advance();
    finish({ok:true,json:async()=>({ok:true,places:[{name:'대조 병원',address:'모의 주소'}]})});
    await tick();
    assert.match(drop.textContent,/검색 중/);
    if(action==='retry'){
      listeners.pointercancel({pointerId:2});
      press(3);
      advance();
      assert.match(drop.textContent,/검색 중/);
      listeners.pointerup({pointerId:3});
    }else if(action==='cancel'){
      listeners.pointercancel({pointerId:2});
    }else listeners.pointerup({pointerId:2});
    if(action==='stale')f.set('hospital_1','다른 검색어');
    if(action==='click'||action==='retry')manual.onclick();
    advance();
    assert.deepEqual(Object.keys(listeners),[]);
    if(action==='click'||action==='retry')assert.equal(f.run('hospitalCoords[0].manual'),true);
    assert.equal(drop.textContent.includes('대조 병원'),action==='cancel');
  });
}
