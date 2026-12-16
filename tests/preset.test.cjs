'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const rows = require('../agent/hospitals.json');
const first = rows.find(h => h.id === 'H001');
const place = { name: first.name, address: first.address, lat: 37.351, lng: 127.124, source: 'hira' };

// The original fixture is local to its test file. Load its helper section without
// registering the intake tests a second time. Expose only the DOM-ready callback.
const source = fs.readFileSync(path.join(__dirname, 'intake.test.cjs'), 'utf8');
const helpers = source.slice(0, source.indexOf('function assertRecovered('))
  .replace('return {context, run, set, click', "return {ready: listeners.get('DOMContentLoaded'), context, run, set, click");
const { fixture, tick, successResponse } = compileFunction(
  helpers + '\nreturn {fixture, tick, successResponse};', ['require', '__dirname'])(require, __dirname);

async function visit(hash = '', mode = 'match', query = '?price=1&amount=1') {
  const f = fixture();
  const { context: c, elements, run } = f;
  const { document: doc, window: win } = c;
  const el = id => elements.get(id);
  const make = tag => doc.createElement(tag);
  const actions = make('div'), regular = make('button'), fee = make('div'), fieldset = make('fieldset');
  const scripts = [], searches = [], posts = [], metrics = [], unexpected = [];
  const watchers = new Map();
  let release;

  // Extend the adapter only for nodes and browser APIs the optional preset uses.
  const proto = Object.getPrototypeOf(regular);
  const inner = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
  Object.defineProperties(proto, {
    childElementCount: { get() { return this.children.length; } },
    isConnected: { get() { return !!this.parent?.children.includes(this); } },
    innerHTML: { ...inner, set(html) {
      inner.set.call(this, html);
      for (const [, id, value] of html.matchAll(/<input\b[^>]*\bid="([^"]+)"[^>]*\bvalue="([^"]*)"/g)) {
        el(id).value = value;
      }
    } },
  });
  proto.append = function (item) { this.appendChild(item); };
  proto.before = function (item) { this.parent.appendChild(item); };
  proto.addEventListener = function (name, cb) { this['event_' + name] = cb; };
  proto.removeEventListener = function (name) { delete this['event_' + name]; };
  regular.classList.replace = (from, to) => { regular.classList.remove(from); regular.classList.add(to); };
  actions.append(regular);
  el('delivery_email').closest = selector => selector === 'fieldset' ? fieldset : null;
  doc.querySelector = selector => ({
    '.sd-hero-actions button': regular, '.sd-hero-conversion .sd-fee': fee,
  })[selector] || null;
  doc.visibilityState = 'visible';
  c.location = Object.assign(win.location, { hash, search: query, pathname: '/', origin: 'https://' + win.location.hostname });
  c.history = { replaceState() { c.location.hash = ''; } };
  win.addEventListener = (name, cb) => { win['event_' + name] = cb; };
  win.removeEventListener = name => { delete win['event_' + name]; };
  c.MutationObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(node) { this.node = node; watchers.set(node, this.callback); }
    disconnect() { watchers.delete(this.node); }
  };

  // No network. Resolve the actual guide scripts and catalog locally, emulate only remote responses.
  doc.head = { appendChild(script) {
    assert.match(script.src, /^\/agent\/(preset|rules|count)\.js$/);
    scripts.push(script.src);
    if (mode === 'missing' && script.src === '/agent/rules.js') return script.onerror();
    run(fs.readFileSync(path.join(__dirname, '..', script.src), 'utf8'));
    script.onload?.();
  } };
  c.fetch = async (url, request) => {
    if (url === '/agent/hospitals.json') return { ok: mode !== 'unavailable', json: async () => rows };
    if (url.startsWith('/.netlify/functions/search?q=')) {
      searches.push(url);
      if (mode === 'hold') await new Promise(resolve => { release = resolve; });
      if (mode === 'outage') throw Error('mock outage');
      const places = {
        empty: [], duplicate: [place, place], address: [{ ...place, address: place.address + '0' }],
        name: [{ ...place, name: place.name + '검진센터' }],
      }[mode] || [place];
      return { ok: true, json: async () => ({ ok: true, places }) };
    }
    if (url.endsWith('/api/intake-metrics')) {
      metrics.push([request.body, request.referrerPolicy, request.credentials]);
      return { ok: true };
    }
    if (url === run('GAS_URL') && request.method === 'POST') {
      const data = JSON.parse(request.body);
      posts.push(data);
      return successResponse(request, { baseAmount: data.deliveryMethod === 'post' ? 45000 : 25000 });
    }
    unexpected.push('unexpected call');
    throw Error('network disabled');
  };
  f.ready();
  await tick();
  assert.equal(posts.length, 0);
  assert.equal(searches.length, 0);
  assert.deepEqual(unexpected, []);
  return {
    ...f, el, scripts, searches, posts, metrics, release: () => release(),
    start: () => el('presetStart').onclick(),
    regular() { run('goToStep(4)'); regular.event_click?.(); },
    notify(id) { watchers.get(el(id))?.(); },
  };
}

function blank(f) {
  assert.equal(f.el('hospital_1').value, '');
  assert.equal(f.el('docEtc_1').value, '');
  assert.equal(f.run('hospitalCoords[0]'), null);
  assert.equal(f.run('deliveryMethod'), 'email');
  assert.equal(f.run('calcFee().total'), 25000);
  assert.equal(f.posts.length, 0);
}

async function submit(preset, post) {
  const f = await visit(preset ? (post ? '#P001RP' : '#P001RE') : '');
  if (preset) {
    await f.start();
    assert.equal(f.context.location.hash, '');
  } else {
    f.regular();
    blank(f);
    f.context.place = place;
    f.run('selectHospital(1, {place_name:place.name,y:place.lat,x:place.lng,road_address_name:place.address})');
    f.set('docEtc_1', '진료기록 사본');
    if (post) f.run("setDelivery('post')");
  }
  assert.equal(f.el('hospital_1').value, place.name);
  assert.equal(f.el('docEtc_1').value, '진료기록 사본');
  assert.equal(f.el('treatPeriod_1').value, '전체 기간');
  assert.equal(f.run('calcFee().total'), post ? 45000 : 25000);
  for (const id of ['email', 'patientPhone', 'postAddress', 'receiptPhone', 'depositorName']) assert.equal(f.el(id).value, '');
  f.set('patientPhone', '010-0000-0000');
  if (post) {
    f.set('postAddress', '테스트 주소');
    f.set('depositorName', '모의입금');
    f.set('receiptPhone', '010-0000-0000');
  } else {
    f.set('email', 'offline@example.invalid');
  }
  f.run('nextStep(4); nextStep(5)');
  assert.ok(f.el('screen2').classList.contains('active'));
  f.context.mockFile = f.file();
  f.run("idCardFileObj=mockFile; signaturePad={isEmpty:()=>false,toDataURL:()=> 'data:image/png;base64,c2ln'}");
  assert.equal(f.posts.length, 0);
  f.submit(post);
  await tick();
  f.notify('success');
  f.notify('success');
  assert.equal(f.posts.length, 1);
  assert.ok(f.el('success').classList.contains('show'));
  assert.equal(f.el('successFee').textContent, post ? '45,000원' : '25,000원');
  assert.equal(f.el('successDepositor').textContent, post ? '모의입금' : '신분증 명의');
  const expected = preset ? ['preset_view', 'preset_applied', 'preset_receipt'] : [];
  assert.deepEqual(f.metrics, expected.map(key => [key + '|tool', 'no-referrer', 'omit']));
  const { orderId, ...data } = f.posts[0];
  assert.match(orderId, /^SRY/);
  return data;
}

for (const post of [true, false]) {
  test('same simulated submission except order ID, ' + (post ? 'post/alternate payer' : 'email/self'), async () => {
    assert.deepEqual(await submit(true, post), await submit(false, post));
  });
}

test('absent and malformed links keep the original intake, without loading optional code', async () => {
  for (const hash of ['', '#P001RP&fee=1', '#P001RE-extra', '#patient']) {
    const f = await visit(hash);
    assert.deepEqual(f.scripts, []);
    f.regular();
    blank(f);
  }
});

test('unsupported combinations and missing guide resources leave the ordinary button usable', async () => {
  for (const [hash, mode] of [['#P001IE'], ['#P999RP'], ['#P001RP', 'missing'], ['#P001RP', 'unavailable']]) {
    const f = await visit(hash, mode);
    assert.equal(f.el('presetStart'), undefined);
    f.regular();
    blank(f);
  }
});

test('no prefill on search outage, no match, duplicate, changed name or street number', async () => {
  for (const mode of ['outage', 'empty', 'duplicate', 'address', 'name']) {
    const f = await visit('#P001RP', mode);
    await f.start();
    assert.equal(f.searches.length, 1);
    assert.equal(f.el('presetStart').disabled, false);
    f.regular();
    blank(f);
  }
});

test('disc handling, edited fields, back navigation and hospital count reuse existing controls', async () => {
  for (const hash of ['#P001IP', '#P001RE-W', '#P001RP-G']) {
    const f = await visit(hash);
    await f.start();
    assert.equal(f.el('hospital_1').value, place.name);
    assert.equal(f.run('calcFee().total'), hash.includes('RE') ? 25000 : 45000);
    if (hash.includes('IP')) assert.equal(f.el('delivery_email').disabled, true);
    f.set('docEtc_1', '수정한 서류');
    f.el('hospitalBlocks').event_input?.();
    assert.equal(f.el('delivery_email').disabled, false);
    f.run('nextStep(4); goToStep(4); goToStep(0)');
    f.regular();
    assert.equal(f.el('docEtc_1').value, '수정한 서류');
    f.run('addHospital()');
    assert.equal(f.run('calcFee().base'), 50000);
    f.run('removeHospital(2)');
    assert.equal(f.run('calcFee().base'), 25000);
    assert.equal(f.posts.length, 0);
  }
});

test('double click and delayed search cannot overwrite manual input', async () => {
  const f = await visit('#P001RP', 'hold');
  const pending = f.start();
  await f.start();
  await tick();
  assert.equal(f.searches.length, 1);
  f.regular();
  f.set('docEtc_1', '직접 입력');
  f.release();
  await pending;
  assert.equal(f.el('hospital_1').value, '');
  assert.equal(f.el('docEtc_1').value, '직접 입력');
  assert.equal(f.run('calcFee().total'), 25000);
  assert.equal(f.posts.length, 0);
});

test('analytics opt-out and preview flags do not prevent starting the application', async () => {
  for (const query of ['?analytics=off', '?preview=1']) {
    const f = await visit('#P001RE-W', 'match', query);
    await f.start();
    assert.equal(f.el('hospital_1').value, place.name);
    assert.deepEqual(f.metrics, []);
  }
});

test('outage only: user can explicitly confirm the address into ordinary manual fields',async()=>{
  for(const mode of ['empty','duplicate','address','name']) {
    const f=await visit('#P001IP',mode);
    await f.start();
    assert.equal(f.el('presetManual'),undefined);
  }
  const f=await visit('#P001IP','outage');
  await f.start();
  assert.equal(f.run('hospitalCoords.length'),0);
  f.el('presetManual').onclick();
  assert.equal(f.el('hospital_1').value,place.name);
  assert.equal(f.el('hospAddr_1').value,place.address);
  assert.equal(f.run('hospitalCoords[0].manual'),true);
  assert.equal(f.el('delivery_email').disabled,true);
  assert.equal(f.run('calcFee().total'),45000);
  f.run('nextStep(4)');
  assert.ok(f.el('screen5').classList.contains('active'));
  assert.equal(f.posts.length,0);
});
