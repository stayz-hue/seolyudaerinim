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
