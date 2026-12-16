'use strict';
// Regenerate the crawlable, script-optional guide after changing public hospital facts.
const fs = require('node:fs');
const path = require('node:path');
const {catalog,quote} = require('./service.cjs');
const {hospitals,service} = catalog();
const short = h => h.aliases?.[0] || h.name;
const money = n => n.toLocaleString('ko-KR')+'원';
function optionBlock(h,d) {
  const q = quote({hospital:h.id, document:d.id});
  const source = '<a target="_blank" rel="noopener noreferrer" href="'+d.source+'">병원 안내</a>';
  const costSource = d.feeSource ? ' · <a target="_blank" rel="noopener noreferrer" href="'+d.feeSource+'">수수료표</a>' : '';
  const links = q.options.map(o =>
    '<a class="use" href="/'+new URL(o.applicationUrl).hash+'-W">'+o.method+' '+money(o.initialAmount)+'</a>').join('');
  const fee = d.fee ? '등기료 포함 · 병원 발급비 1장 '+money(d.fee)+' 별도<br>한 장 기준 총 예상 비용 <strong>'+money(q.options[0].estimatedTotal)+'</strong>' :
    '병원 발급비는 분량에 따라 별도 정산해요.';
  return '<section><h3>'+d.label+'</h3><p>'+d.note+' <span class="reference">'+source+costSource+'</span></p>'+
    '<div class="choices" aria-label="'+short(h)+' '+d.label+' 신청 조건 선택">'+links+'</div><p class="fee">'+fee+'</p></section>';
}
const sorted = [...hospitals].sort((a,b)=>short(a).localeCompare(short(b),'ko'));
const entries = sorted.map(h => '<details name="hospital" id="'+h.id+'"><summary><span>'+short(h)+'</span><small>'+h.address.split(' ').slice(1,-2).join(' ')+'</small></summary>'+
  '<div class="body"><p class="address">'+h.name+'<br>'+h.address+'</p><a href="/guide/find/'+h.id.toLowerCase()+'/">본인 발급 방법 먼저 보기 →</a>'+h.documents.map(d=>optionBlock(h,d)).join('')+
  '<p class="review">'+h.checked+' 병원 안내 확인</p></div></details>').join('\n');
const listing = {'@context':'https://schema.org','@type':'CollectionPage',name:'병원별 서류 대리 발급 안내',url:service.guideUrl,
  mainEntity:{'@type':'ItemList', itemListElement:sorted.map((h,i)=>({'@type':'ListItem',position:i+1,name:h.name,url:service.guideUrl+'#'+h.id}))}};
const template = fs.readFileSync(path.join(__dirname,'guide.template.txt'),'utf8');
const questions = [...template.matchAll(/<details><summary>([^<]+)<\/summary><p>([^<]+)<\/p><\/details>/g)].map(([,name,text])=>({
  '@type':'Question',name,acceptedAnswer:{'@type':'Answer',text}
}));
const faq = {'@context':'https://schema.org','@type':'FAQPage',mainEntity:questions};
const html = template.replace('<!--listing-->',JSON.stringify([listing,faq])).replace('<!--entries-->',entries);
const out=path.join(__dirname,'../guide/index.html');
if (process.argv.includes('--check')) require('node:assert/strict').equal(fs.readFileSync(out,'utf8'),html);
else fs.writeFileSync(out,html);
