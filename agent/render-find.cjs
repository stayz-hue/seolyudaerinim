'use strict';
// Static, fully linked public information. No live lookup or application credentials at build time.
const fs=require('node:fs'), path=require('node:path'),assert=require('node:assert/strict');
const {plan,docs,href}=require('./planner.js'), {catalog}=require('./service.cjs');
const {service}=catalog(), rows=require('./directory.json'), facts=require('./facts.json');
const site=new URL(service.guideUrl).origin, home='/guide/find/', full=site+home;
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const won=n=>n.toLocaleString('ko-KR')+'원';
const name=h=>h.aliases[0]||h.name;
const address=h=>h.address.split(' ').slice(0,2).join(' ').replace('서울특별시','서울').replace('경기도','경기');
const guide=h=>href(h.id).replace(site,'');
const urls=[site+'/',service.guideUrl], output=new Map();
const source=(url,title,cls='')=>{
  assert.ok(url && new URL(url).protocol==='https:');
  return '<a class="'+cls+'" href="'+esc(url)+'" rel="noopener noreferrer" target="_blank">'+title+' ↗</a>';
};
const compare=(a,b)=>name(a).localeCompare(name(b),'ko');
const sorted=rows.slice().sort(compare);
const title='병원 서류 발급 방법 찾기';
const links=sorted.map((h,i)=>({'@type':'ListItem',position:i+1,name:h.name,url:href(h.id)}));
const opt=docs.map(d=>'<option value="'+d.id+'">'+esc(d.label)+'</option>').join('');
const selectDoc=(text='모든 서류')=>'<label>필요한 서류<select id="kind"><option value="">'+text+'</option>'+opt+'</select></label>';
function page(sub,label,description,body,item){
 const url=full+sub;urls.push(url);
 const crumbs=[['서류대리님',site+'/'],[title,full]];
 if(sub)crumbs.push([label,url]);
 const data={'@context':'https://schema.org','@graph':[
  {'@type':'BreadcrumbList',itemListElement:crumbs.map(([name,item],i)=>({'@type':'ListItem',position:i+1,name,item}))},
  {'@type':'Organization','@id':site+'/#organization',name:'서류대리님',url:site+'/',logo:site+'/og-image.png'},
  {'@type':sub?'WebPage':'CollectionPage',url,name:label,description,publisher:{'@id':site+'/#organization'},...item}
 ]};
 const name=esc(label+' | 서류대리님');
 const css='<link rel="stylesheet" href="/design.css"><link rel="stylesheet" href="/guide/guide.css"><link rel="stylesheet" href="/guide/find.css">';
 const html='<!doctype html>\n<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="referrer" content="no-referrer">'+
 '<title>'+name+'</title><meta name="description" content="'+esc(description)+'"><link rel="icon" href="/favicon.ico"><link rel="canonical" href="'+url+'">'+
 '<meta property="og:type" content="website"><meta property="og:locale" content="ko_KR"><meta property="og:title" content="'+name+'"><meta property="og:url" content="'+url+'">'+
 '<meta property="og:description" content="'+esc(description)+'"><meta property="og:image" content="'+site+'/og-image.png">'+
 '<link rel="service-desc" href="/openapi.json" type="application/json">'+css+
 '<script type="application/ld+json">'+JSON.stringify(data).replace(/</g,'\\u003c')+'</script>'+
 '<script defer src="/agent/count.js"></script><script defer src="/agent/local-search.js"></script><script defer src="/agent/view-state.js"></script><script defer src="/guide/find.js"></script></head>\n<body>'+
 '<header><a href="/" class="brand"><img src="/icon-192.png" width="32" height="32" alt="">서류대리님</a><a href="'+(sub?home:'/guide/')+'">'+(sub?'병원 다시 찾기':'신청 전 확인')+'</a></header>\n<main>'+body+
 '<footer>서울·경기 병원 서류 대행 서비스 서류대리님이 정리한 안내입니다. 병원이 최종 발급 여부를 결정해요. 정신과 진료기록은 취급하지 않아요. 이 화면이나 AI에 신분증·진료 내용을 입력하지 마세요.<nav><a href="/">사업자 정보·개인정보처리방침</a> '+source(service.inquiryUrl,'문의·정보 정정')+'</nav></footer></main></body></html>\n';
 output.set('guide/find/'+sub+'index.html',html);
}
const common='<p>서울·경기 병원이면 거주지에 관계없이 문의할 수 있어요. 보험사 제출용으로 본인이 동의하고 서명할 수 있는 성인 기준이에요.</p>';
function costs(){
 return '<section class="calc" id="estimate" data-rate="'+service.servicePerHospital+'" data-post="'+service.postPerRequest+'"><h2>대행을 맡기면 얼마일까요?</h2>'+
 '<p>병원 한 곳당 '+won(service.servicePerHospital)+'이에요. 한 병원에서 여러 서류를 받아도 한 곳으로 계산해요.</p>'+
 '<div class="fields interactive" hidden><label>서로 다른 병원 수<select id="count">'+Array.from({length:10},(_,i)=>'<option value="'+(i+1)+'">'+(i+1)+'곳</option>').join('')+'</select></label>'+
 '<label>수령 방법<select id="via"><option value="email">이메일</option><option value="post">빠른 등기</option></select></label></div>'+
 '<output id="quote" aria-live="polite">한 곳 기준 이메일 25,000원 · 빠른 등기 45,000원</output>'+
 '<p class="caption">서류대리님 대행료와 배송료를 합친 금액이에요. 발급 가능 여부는 따로 확인해 주세요. 빠른 등기는 한 신청에 20,000원을 한 번만 더해요. 영상 디스크는 등기로만 보내드려요. 병원 발급비는 영수증 기준으로 별도 정산해요.</p></section>'+
 '<p>입금은 신청을 마친 뒤 안내에 따라 진행해 주세요. 입금 확인 후 1~5영업일이 걸려요. 우편 배송 기간은 별도예요.</p>';
}
const glossary=docs.map(d=>'<details id="doc-'+d.id+'"><summary>'+esc(d.label)+'</summary><p>'+esc(d.tip)+'</p></details>').join('\n');
const entries=sorted.map(h=>{
 const f=facts[h.id];
 const label=name(h);
 const action=f.verified?'<a class="entry" href="'+guide(h)+'"><span>'+esc(label)+'</span><small>'+address(h)+'</small></a>':
 '<div class="hold"><strong>'+esc(label)+'</strong> · '+address(h)+'<p>발급 조건 확인 중이에요. '+source(service.inquiryUrl,'문의하기')+'</p></div>';
 return '<li id="'+h.id+'" data-area="'+h.address.slice(0,2)+'" data-self="'+f.self.map(d=>d.id).join(' ')+'" data-proxy="'+f.proxy.map(d=>d.id).join(' ')+'">'+action+'<p class="tag" hidden></p></li>';
}).join('\n');
page('',title+' · 서울·경기 병원별 비용과 준비물', '서울·경기 병원에서 진료기록 사본, MRI 영상, 영수증을 직접 받는 방법과 지정 대리인 조건, 서류대리님 비용을 비교하세요.',
 '<div class="intro"><h1>병원 서류,<br>어떻게 받으면 될까요?</h1><img src="/assets/envelope.jpg" alt="" width="106" height="102"></div>'+
 '<p>집에서 직접 받을 수 있는 서류부터 확인해 보세요.</p>'+
 '<nav><a href="#estimate">대행 비용 계산</a><a href="#docs">서류 이름이 헷갈릴 때</a></nav>'+
 '<section id="filter" hidden class="interactive"><label>병원 이름<input id="find" type="search" autocomplete="off" maxlength="80" placeholder="예) 서울아산, 고대구로, 분당서울대"></label>'+
 '<div class="fields"><label>병원 지역<select id="area"><option value="">전체</option><option>서울</option><option>경기</option></select></label>'+selectDoc()+'</div>'+
 '<p id="tip"></p></section><div class="bar"><h2 id="total" aria-live="polite">병원 '+rows.length+'곳</h2><button class="interactive" hidden id="reset" type="button">초기화</button></div>'+
 '<p class="caption">안내를 조사한 병원 목록이에요. 대행 가능 여부는 지점과 서류에 따라 달라요.</p>'+
 '<ul id="places">'+entries+'</ul><div class="more"><h3>목록에 병원이 없나요?</h3>'+common+source(service.inquiryUrl,'다른 병원 문의하기')+'</div>'+
 costs()+'<div id="docs" class="faq"><h2>서류 이름 구분하기</h2>'+glossary+'</div><nav><a href="#places">병원 목록으로</a><a href="/guide/">기존 신청 조건 보기</a></nav>',
 {mainEntity:{'@type':'ItemList',itemListElement:links}});
function detail(h){
 const f=facts[h.id], verified=f.verified;
 if(!verified)return;
 const short=name(h);
 const cases=docs.map(d=>plan({hospital:h.id,document:d.id}));
 function block(p){
   const {document:d,self,proxy}=p;
   const options=(d.id==='image'?['post']:['email','post']).map(delivery=>plan({hospital:h.id,document:d.id,delivery})).filter(x=>x.applicationUrl);
   if(!self&&!proxy)return '';
   const direct=self?'<p class="route">본인 발급</p><p>'+esc(self.note)+'</p>'+source(self.source,'병원에서 직접 확인','direct'):'';
   const assisted=proxy?'<p class="route">지정 대리인 방문</p><p>'+esc(proxy.note)+'</p>'+source(proxy.source,'대리 발급 조건')+(proxy.feeSource?' · '+source(proxy.feeSource,'수수료표'):''):'';
   const one=options[0]?.estimates[0];
   const fee=one?.estimatedTotal?'<p class="caption" id="single-disc">서류대리님에 '+esc(short)+' 영상 한 장만 빠른 등기로 신청하면 <strong>첫 입금액은 '+won(one.initialAmount)+'</strong>이에요. 병원 발급비 '+won(one.hospitalFeeForOneDisc)+'을 별도로 정산하면 예상 합계는 '+won(one.estimatedTotal)+'이에요. 매체와 장수에 따라 달라져요. 송금 전 신청 완료 화면을 확인해 주세요.</p>':
    proxy?.fee?'<p class="caption">병원 발급비 1장 '+won(proxy.fee)+' 기준이에요. 매체와 장수에 따라 달라져요.</p>':'';
   const pick=options.length?'<details class="apply"><summary>대행이 필요하다면</summary><p>병원에서 위임 서류를 받는 방식을 먼저 확인하세요. '+(d.id==='image'?'영상 디스크는 빠른 등기로만 보내드려요.':'수령 방법은 아래 비용 계산에서 바꿀 수 있어요.')+' 원본을 요구하면 전자서명만으로 진행하기 어려울 수 있어요.</p>'+
    '<p>'+source(service.inquiryUrl,'서류대리님에 조건 문의')+'</p><div class="choices">'+options.map(o=>'<a class="use" href="/'+new URL(o.applicationUrl).hash+'-W">'+(o.delivery==='email'?'이메일':'빠른 등기')+' '+won(o.initialAmount)+'</a>').join('')+'</div>'+
    '<p class="caption">한 병원 기준 · 병원 발급비 별도</p></details>':'';
   return '<section class="doc" id="'+d.id+'"><h3>'+esc(d.label)+'</h3>'+direct+assisted+fee+pick+'</section>';
 }
 const list=cases.map(block).join('\n');
 const other=cases.filter(p=>!p.self&&!p.proxy);
 const first=f.self.find(s=>s.id==='record')||f.self.find(s=>s.id==='image')||f.self[0];
 const lead=first?docs.find(d=>d.id===first.id).label+' · '+first.note:f.note;
 const mark='확인한 발급 방법';
 const heading=short+' 서류 발급';
 const about=f.proxy.concat(f.self).some(d=>d.id==='image')?'진료기록 사본·영상 디스크 발급':'진료기록과 서류 발급';
 const text=short+' '+about+' 안내. '+lead+' 서류대리님 대행료와 병원 위임 조건을 함께 확인하세요.';
 page(h.id.toLowerCase()+'/',short+' '+about+' 방법',text,
 '<p class="eyebrow">'+address(h)+' · '+f.checked+' 확인</p><h1>'+esc(heading)+'</h1><p class="subtitle">'+esc(h.name)+'<br>'+esc(h.address)+'</p>'+
 '<div class="brief"><p>'+esc(f.note)+'</p>'+source(f.url,'병원 공식 안내')+'</div>'+
 '<h2>'+mark+'</h2><p>원하는 서류를 고르면 발급 경로를 확인할 수 있어요. 온라인 신청만 가능하고 수령은 방문해야 하는 경우도 있어요.</p>'+
 '<div class="interactive panel" hidden>'+selectDoc('서류 전체 보기')+'<p id="tip"></p></div>'+
 '<div id="methods">'+list+'</div><section id="question" '+(other.length?'':'hidden')+'><h3>병원에 먼저 물어볼 서류</h3><p id="missing">'+other.map(p=>p.document.label).join(' · ')+'</p>'+
 '<p>발급 범위와 수령 방법을 아직 확인하지 못했어요. 병원에 “이 서류를 본인이 온라인으로 받을 수 있나요? 대리인 방문 시 자필 원본이 필요한가요?”라고 확인해 주세요.</p></section>'+
 '<p id="multi-note" hidden>여러 병원을 선택했어요. 각 지점의 발급 조건을 확인한 뒤 한 신청서에서 병원을 추가해 주세요. 등기료는 한 번만 계산해요.</p><h2>방문이 어렵다면</h2>'+common+'<p>동의서와 위임장의 자필서명·원본 조건을 먼저 확인하세요. 병원의 지정 대리인 안내만으로 전자서명 접수가 보장되지는 않아요.</p>'+
 '<nav>'+source(service.inquiryUrl,'서류대리님에 가능 여부 문의','inquire')+'</nav>'+costs()+
 '<nav><a href="'+home+'">다른 병원 찾기</a><a href="'+home+'#docs">서류 이름 구분하기</a></nav>',
 {dateModified:f.checked,about:{'@type':'Hospital',name:h.name,address:h.address},citation:[...new Set([f.url,...f.self.concat(f.proxy).map(d=>d.source)])]});
}
rows.forEach(detail);
output.set('sitemap.xml','<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+urls.map(url=>'  <url><loc>'+url+'</loc></url>').join('\n')+'\n</urlset>\n');
for(const [file,html] of output){
 const fileName=path.resolve(__dirname,'..',file);
 if(process.argv.includes('--check'))assert.ok(fs.readFileSync(fileName,'utf8')===html,file+' needs regeneration');
 else{fs.mkdirSync(path.dirname(fileName),{recursive:true});fs.writeFileSync(fileName,html);}
}
console.log(output.size-1,'public pages');
