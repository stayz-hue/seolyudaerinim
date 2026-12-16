'use strict';
const directory=require('./directory.json');
const facts=require('./facts.json');
const docs=require('./documents.json').map(([id,label,tip])=>({id,label,tip}));
const {encode}=require('./view-state.js');
const {catalog,quote}=require('./service.cjs');
const {service}=catalog();
const root=service.guideUrl+'find/';
const invalid=()=>({ok:false,message:'공개된 병원·서류·수령 방법 코드와 병원 수(1~10)만 확인해 주세요.'});
function href(id){return facts[id]?.verified?root+id.toLowerCase()+'/':root+'#'+id;}
function plan(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['hospital','document','delivery','count'].includes(k)))return invalid();
  const {hospital,document,delivery,count=1}=input;
  const row=directory.find(h=>h.id===hospital), doc=docs.find(d=>d.id===document);
  if((hospital!==undefined&&!row)||(document!==undefined&&!doc)||!Number.isInteger(count)||count<1||count>10||
    ![undefined,'post','email'].includes(delivery)||(document==='image'&&delivery==='email'))return invalid();
  const rules='병원 소재지 기준 서울·경기, 거주지 무관. 성인 본인의 동의·서명과 보험사 제출용 기준. 정신과 기록 제외. 미성년자·사망자·동의 곤란·신규 진단서는 일반 신청으로 안내하지 마세요.';
  const info={ok:true,scope:rules,privacy:service.privacy,guideUrl:root,applicationUrl:null};
  const method=delivery??(doc?.id==='image'?'post':null);
  const fee=service.servicePerHospital*count;
  const estimate=(mode,proxy)=>{
    const postage=mode==='post'?service.postPerRequest:0;
    const oneDisc=doc?.id==='image'&&count===1&&Number.isInteger(proxy?.fee)?proxy.fee:null;
    return {delivery:mode,agencyFee:fee,postage,initialAmount:fee+postage,hospitalFeeForOneDisc:oneDisc,
      estimatedTotal:oneDisc===null?null:fee+postage+oneDisc};
  };
  const costs=proxy=>method?[estimate(method,proxy)]:[estimate('email',proxy),estimate('post',proxy)];
  if(count>1||delivery||doc){
    const estimates=costs(null);
    Object.assign(info,{count,delivery:method,estimates,initialAmount:method?estimates[0].initialAmount:null,
      costNote:'서로 다른 병원 수 기준 대행료와 한 번의 배송료입니다. 병원 발급비 별도, 발급 조건은 지점별로 확인하세요. 이 금액으로 송금하지 마세요.'});
    // Document-first searches have no branch yet. Carry only public choices
    // into the finder, including a single document with no delivery selected.
    if(!row){
      if(doc)info.document=doc;
      const fragment=encode({kind:doc?.id||'',count,via:delivery||'email'});
      if(fragment)info.guideUrl+='#'+fragment;
    }
  }
  if(!row)return {...info,documents:docs.map(({id,label})=>({id,label})),hospitals:directory.map(({id,name,address,aliases})=>({id,name,area:address.split(' ').slice(0,2).join(' '),alias:aliases[0]||name})),message:'지점이 모호하면 먼저 병원 소재지를 확인하세요. 목록은 대행 가능 여부와 무관한 조사 범위입니다.'};
  const fact=facts[row.id], {id,name,address,aliases}=row;
  Object.assign(info,{hospital:{id,name,address,aliases},checked:fact.checked,guideUrl:href(id),verified:fact.verified,
    hospitalNote:fact.note,source:fact.verified?fact.url:null,inquiryUrl:service.inquiryUrl,
    conditions:'신분증·동의서·위임장 등은 해당 병원 안내를 확인하세요. 전자서명 인정 여부와 원본 제출 조건은 별도 확인이 필요해요.'});
  const route=d=>({id:d.id,label:d.label,self:fact.self.some(x=>x.id===d.id),proxy:fact.proxy.some(x=>x.id===d.id)});
  if(!doc&&fact.verified&&(count>1||delivery==='post'))info.guideUrl+='#'+encode({count,via:delivery||'email'});
  if(!doc)return {...info,documents:docs.map(route),message:'self는 본인 발급 안내, proxy는 지정대리인 안내가 확인된 경우예요. 표시가 없으면 병원 확인이 필요해요. 업체의 발급을 보장하지 않아요.'};
  if(fact.verified)info.guideUrl+='#'+encode({kind:doc.id,count,via:delivery||'email'});
  const self=fact.self.find(x=>x.id===doc.id)||null,proxy=fact.proxy.find(x=>x.id===doc.id)||null;
  const routes=costs(proxy);
  // Directory entries never authorize a preset. Only explicit, pre-existing public offers do.
  const legacy=proxy&&count===1&&method?quote({hospital:id,document:doc.id,delivery:method}):null;
  const option=legacy?.ok?legacy.options[0]:null;
  const message=self?'병원 본인 발급 방법부터 살펴보세요. 발급 수수료와 수령 방법은 병원 안내를 확인하세요.':
    proxy?'병원에 위임 서류와 원본 요건을 확인하세요. 대리인 방문 안내만으로 대행을 확정할 수 없어요.':
    '이 지점에서 해당 서류를 받을 수 있는지 병원 확인이 필요해요. 아래 금액은 대행이 가능할 때의 요금 예시예요.';
  return {...info,document:doc,self,proxy,message,count,delivery:method,
    initialAmount:method?routes[0].initialAmount:null,estimates:routes,
    costNote:'원화 기준. 서로 다른 병원 수로 대행료를 계산하고 빠른 등기는 한 번만 더해요. 병원 발급비 별도 정산, 미정은 무료가 아니에요. 영상은 한 장 가정. 실제 입금은 신청 완료 후 안내를 따르세요.',
    period:service.scope,applicationUrl:option?.applicationUrl||null,
    next:self?'self_first':option?'check_conditions':'inquire',notice:'병원별 원본 요건과 실제 위임 방식이 맞는지 확인한 후에만 신청하세요. 복수 병원은 각 지점별 조건을 확인해 주세요.'};
}
module.exports={plan,docs,href};
