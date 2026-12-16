const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {docs,plan}=require('../agent/planner.js'),{encode,read}=require('../agent/view-state.js');
const directory=require('../agent/directory.json'),facts=require('../agent/facts.json');
const known=docs.map(d=>d.id);
test('delivery and hospital count survive selection without including any personal fields',()=>{
 for (let n=1;n<=10;n++) for(const kind of known)for(const via of ['email','post'])for(const source of ['web','guide']){
   const code=encode({kind,count:n,via,source});
   const s=read('#'+code,known);
   assert.equal(s.kind,kind);assert.equal(s.source,source);assert.equal(s.count,n);
   if(kind!=='image')assert.equal(s.via,via);
   if(kind!=='image'||via==='post'){
    const v=plan({hospital:'H001',document:kind,count:n,delivery:via});
    const decoded=read(new URL(v.guideUrl).hash,known);
    assert.equal(decoded.count,n);assert.equal(decoded.kind,kind);
    assert.equal(v.initialAmount,n*25000+(via==='post'?20000:0));
    if(n>1)assert.equal(v.applicationUrl,null);
   }
 }
 for(const hash of ['#private','#image~11P','#record~0P','#record~2P?data=1','#record-admin','#summary~3A'])assert.equal(read(hash,known),null);
});
test('all verified branches have canonical static pages, citations and correct legacy links',()=>{
 const html=f=>fs.readFileSync(require.resolve('../'+f),'utf8');
 const index=html('guide/find/index.html'),xml=html('sitemap.xml');
 const canon=new Set();let total=0;
 for(const h of directory){
   const v=plan({hospital:h.id}),f=facts[h.id];
   assert.ok(index.includes('id="'+h.id+'"'));
   if(!f.verified){assert.equal(f.self.length+f.proxy.length,0);continue;}
   const page=html('guide/find/'+h.id.toLowerCase()+'/index.html');
   assert.ok(page.includes('<link rel="canonical" href="'+v.guideUrl+'">'));
   assert.ok(xml.includes('<loc>'+v.guideUrl+'</loc>'));
   const data=JSON.parse(page.match(/ld\+json">(.+?)<\/script>/)[1])['@graph'].at(-1);
   assert.equal(data.about.name,h.name);
   for(const s of f.self.concat(f.proxy))assert.ok(data.citation.includes(s.source));
   assert.ok(!canon.has(data.url));canon.add(data.url);
   const links=[...page.matchAll(/class="use" href="\/(#[^"]+)"/g)];
   for(const [,hash] of links){
     const item=require('../agent/service.cjs').resolve(hash);assert.equal(item.hospital.id,h.id);
   }
   total+=links.length;
 }
 assert.equal(total,26);
 assert.equal(canon.size,46);
 assert.equal([...xml.matchAll(/<loc>/g)].length,canon.size+3);
});
test('aggregate AI attribution is a category only, not the referrer, and is separate from applications',()=>{
 const {channel}=require('../agent/view-state.js');
 for(const url of ['https://chatgpt.com/','https://gemini.google.com/app?private','https://www.perplexity.ai/'])assert.equal(channel('',url),'ai');
 for(const url of ['','garbage','https://www.google.com/?q=ai','https://random.test/chatgpt.com','https://chatgpt.com.example.org'])assert.equal(channel('',url),'web');
 const sent=[],window={};
 require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../agent/count.js'),'utf8'),{window,navigator:{},location:{origin:'https://grand-raindrop-d7f7de.netlify.app',search:''},document:{visibilityState:'visible'},URLSearchParams,fetch:async(url,req)=>sent.push(req.body)});
 for(const type of ['plan_view','self_open','plan_continue','preset_receipt','patient','guide_view'])window.seoryuCount(type,'ai');
 assert.deepEqual(sent,['plan_view|ai','self_open|ai','plan_continue|ai']);
});
test('two unnamed hospitals, one mailing fee, no inferred application',()=>{
 const p=plan({count:2,delivery:'post'});assert.equal(p.initialAmount,70000);assert.equal(p.applicationUrl,null);
 assert.equal(p.estimates[0].postage,20000);
 assert.equal(p.estimates[0].estimatedTotal,null);
 assert.equal(read(new URL(p.guideUrl).hash,known).count,2);
});

test('guide sharing metadata identifies the canonical guide and repeats its visible rate',()=>{
 const html=fs.readFileSync(require.resolve('../guide/index.html'),'utf8');
 const attribute=key=>html.match(new RegExp('<meta (?:name|property)="'+key+'" content="([^"]+)"'))[1];
 const canonical=html.match(/rel="canonical" href="([^"]+)"/)[1];
 assert.equal(attribute('og:url'),canonical);
 assert.equal(attribute('og:type'),'website');
 assert.equal(attribute('og:description'),attribute('description'));
 assert.ok(attribute('description').includes('25,000원'));
});

// Use the production handler, generated options and browser script. Replace only
// the DOM and public-file reads so no live site or analytics calls are made.
test('document-first plans keep each selection from POST through the finder and branch links',async t=>{
 const {handler}=require('../netlify/functions/plan.js');
 const {Script}=require('node:vm');
 const html=fs.readFileSync(require.resolve('../guide/find/index.html'),'utf8');
 const js=new Script(fs.readFileSync(require.resolve('../guide/find.js'),'utf8'));
 const controls=key=>[...html.split('<select id="'+key+'">')[1].split('</select>')[0].matchAll(/<option value="([^"]*)"/g)].map(([,value])=>({value}));
 const [rate,post]=html.match(/data-rate="(\d+)" data-post="(\d+)"/).slice(1);
 const show=href=>{
   const location=new URL(href);
   const fields={};
   for(const key of ['kind','via','count','estimate','places','quote','tip','find','area','total','reset']){
     fields[key]={value:'',focus(){},addEventListener(event,fn){this[event]=fn;}};
   }
   for(const key of ['kind','via','count']){
     const options=controls(key);
     Object.assign(fields[key],{options,value:options[0].value});
   }
   fields.estimate.dataset={rate,post};
   const url=new URL(html.match(/id="H001"[^>]*><a class="entry" href="([^"]+)"/)[1],location);
   fields.places.children=[{id:'H001',dataset:{self:'record',proxy:'image'},querySelector:s=>s==='.entry'?url:{textContent:'분당서울대병원'}}];
   const document={getElementById:k=>fields[k],querySelectorAll:()=>[],addEventListener(){}};
   const window={seoryuView:require('../agent/view-state.js'),addEventListener(){}};
   const history={replaceState:(_s,_t,path)=>{location.href=new URL(path,location).href;}};
   const fetch=async path=>({json:async()=>path==='/agent/directory.json'?directory:require('../agent/documents.json')});
   js.runInNewContext({document,window,location,history,URL,URLSearchParams,fetch});
   return {fields,location,url};
 };
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 let checked=0;
 for(const kind of known){
   t.mock.timers.tick(11000);
   for(let count=1;count<=10;count++)for(const via of [undefined,'post','email']){
     const input={document:kind,delivery:via};
     if(count>1)input.count=count;
     const res=await handler({httpMethod:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});
     if(kind==='image'&&via==='email'){assert.equal(res.statusCode,400);continue;}
     assert.equal(res.statusCode,200);
     const p=JSON.parse(res.body);
     assert.equal(p.document.id,kind);
     assert.equal(p.applicationUrl,null);
     assert.equal(p.hospitals.length,50);
     const {fields,location,url}=show(p.guideUrl);
     assert.equal(location.pathname,'/guide/find/');
     assert.equal(url.pathname,'/guide/find/h001/');
     assert.equal(url.hash,location.hash);
     assert.ok(fields.kind.options.some(x=>x.value===kind));
     assert.equal(fields.kind.value,kind);
     assert.equal(fields.count.value,String(count));
     const delivery=kind==='image'?'post':via||'email';
     assert.equal(fields.via.value,delivery);
     assert.equal(fields.via.disabled,kind==='image');
     const total=p.estimates.find(x=>x.delivery===delivery).initialAmount;
     assert.ok(fields.quote.textContent.includes(total.toLocaleString('ko-KR')+'원'));
     checked++;
   }
 }
 assert.equal(checked,440);
 const {fields,location,url}=show(plan({document:'operation'}).guideUrl);
 fields.find.value='분당서울';
 fields.count.value='2';fields.count.change();
 fields.via.value='post';fields.via.change();
 assert.equal(location.hash,'#operation~2P');
 assert.equal(url.hash,location.hash);
 fields.reset.onclick();
 assert.equal(location.hash,'');
 assert.equal(url.hash,'');
 for(const h of directory.filter(h=>!facts[h.id].verified)){
   const p=plan({hospital:h.id,document:'operation'});
   assert.equal(p.applicationUrl,null);
   assert.equal(new URL(p.guideUrl).hash,'#'+h.id);
   assert.equal(p.next,'inquire');
 }
});

test('disc-only single hospital example is hidden on multi-hospital quotes and restored on reset',()=>{
 const fields={kind:{options:[{value:'image'}]},via:{value:'email'},count:{value:'1'},estimate:{dataset:{rate:'25000',post:'20000'}},quote:{},methods:{children:[]},tip:{},question:{},missing:{},'single-disc':{},'multi-note':{}};
 for(const c of Object.values(fields))c.addEventListener=(key,fn)=>{c[key]=fn;};
 const document={getElementById:k=>fields[k],querySelectorAll:()=>[],addEventListener(){}};
 const window={seoryuView:require('../agent/view-state.js'),addEventListener(){}};
 fields.kind.selectedOptions=[{textContent:'영상'}];
 require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../guide/find.js'),'utf8'),
  {document,window,location:new URL('https://example.org/#image~2P'),URL,URLSearchParams,fetch:async()=>({json:async()=>[]})});
 for(const n of [2,1,3,1]){
   fields.count.value=String(n);
   fields.count.change();
   assert.equal(fields['single-disc'].hidden,n!==1);
   assert.equal(fields['multi-note'].hidden,n===1);
   assert.equal(fields.via.disabled,true);
   assert.equal(fields.via.value,'post');
   assert.ok(fields.quote.textContent.includes((25000*n+20000).toLocaleString('ko-KR')+'원'));
 }
});
