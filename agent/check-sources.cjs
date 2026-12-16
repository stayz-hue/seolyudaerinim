#!/usr/bin/env node
'use strict';
// Standalone operator CLI. Never imported by the website or its API.
// node agent/check-sources.cjs                                  # offline, stdout only
// node agent/check-sources.cjs --dir "$HOME/.seoryu-review"     # private report
// node agent/check-sources.cjs --dir "$HOME/.seoryu-review" --live --hospital H001
// Use --live only on sites whose terms allow it. Bulk runs skip recent observations.
// --hospital selects a branch for an explicit recheck. There is no scheduler.
// After manual review, edit the relevant source facts and checked date separately.
const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {setTimeout: sleep} = require('node:timers/promises');
const {parseArgs} = require('node:util');

const DAY = 86400000, MAX_BYTES = 2500000, GAP = 1500;
const PERIOD = {risk:7, normal:30, basic:90};
const digest = s => createHash('sha256').update(s).digest('hex');
const todayKST = () => new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const validDate = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d)
  && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
const plus = (date,days) => new Date(Date.parse(date)+days*DAY).toISOString().slice(0,10);

// Independent branch whitelist. Only URLs in facts.json are considered. No crawling,
// PKI entry points, redirects, form actions or arbitrary command-line URLs.
const hosts = {
  H001:'www.snubh.org', H002:'www.nhimc.or.kr', H003:'www.paik.ac.kr', H004:'mokdong.eumc.ac.kr',
  H005:'guro.kumc.or.kr', H007:'www.schmc.ac.kr schmc.ac.kr', H008:'main.kbsmc.co.kr',
  H009:'www.cmcep.or.kr', H010:'bundang.chamc.co.kr', H011:'www.snuh.org', H012:'www.amc.seoul.kr',
  H013:'www.samsunghospital.com', H014:'sev.severance.healthcare', H015:'www.cmcseoul.or.kr',
  H016:'gs.severance.healthcare', H017:'gangnam.chamc.co.kr', H018:'www.cmcsungmo.or.kr',
  H019:'ch.cauhs.or.kr', H020:'healthcare.hyumc.com seoul.hyumc.com', H021:'www.kuh.ac.kr',
  H022:'khmc.or.kr', H023:'www.khnmc.or.kr', H024:'anam.kumc.or.kr', H025:'ansan.kumc.or.kr',
  H026:'www.kdh.or.kr', H027:'www.brmh.org', H028:'hosp.ajoumc.or.kr', H029:'www.cmcvincent.or.kr',
  H030:'hallym.hallym.or.kr', H031:'dongtan.hallym.or.kr', H032:'gh.cauhs.or.kr',
  H033:'schmc.ac.kr www.schmc.ac.kr', H034:'www.cmcbucheon.or.kr', H035:'www.cmcujb.or.kr',
  H036:'www.uemc.ac.kr', H037:'guri.hyumc.com', H038:'www.dumc.or.kr', H039:'www.ncc.re.kr ncc.re.kr',
  H040:'mjh.or.kr', H041:'yi.severance.healthcare', H042:'www.dmc.or.kr', H043:'www.scmc.kr',
  H044:'seoul.eumc.ac.kr', H045:'www.bohun.or.kr', H046:'www.seoulmc.or.kr', H047:'www.nmc.or.kr',
  H048:'www.eulji.or.kr eulji.or.kr', H049:'www.paik.ac.kr', H050:'hangang.hallym.or.kr', H051:'www.goodmhospital.co.kr'
};
const publicParams = new Set(('menuNo key idx pageType articleNo mode title site user_code left_menu screen uri '+
  'article.offset articleLimit cntntsId mi contseqn decorator menucdv sitecdv M2_IDX').split(' '));
function allowed(id, raw, basic=false) {
  try {
    const u = new URL(raw);
    if (u.protocol!=='https:' || u.port || u.username || u.password || u.hash ||
        !/^[\w/.\-]+$/.test(u.pathname) || raw.length>1024) return false;
    if (basic) return u.host==='www.hira.or.kr' && u.pathname==='/ra/hosp/hospInfoAjax.do'
      && !!u.searchParams.get('ykiho') && [...u.searchParams].every(([k,v])=>
        k==='ykiho' ? /^[a-zA-Z0-9+/=]{1,180}$/.test(v) : /^(isNewWindow|isPopupYn|pageType)$/.test(k) && /^\w+$/.test(v));
    return (hosts[id]||'').split(' ').includes(u.hostname)
      && !/login|logout|servlet|auth|payment|submit|register|password|upload|delete|write|modify/i.test(u.pathname)
      && [...u.searchParams].every(([k,v])=>publicParams.has(k)
        && (k==='mode' ? v==='view' : k==='title' ? /^[가-힣\w\s?]{1,120}$/.test(v) : /^[\w.-]{1,80}$/.test(v)));
  } catch { return false; }
}

// Keep only hashes of relevant text. Row boundaries preserve the link between a
// table's label and a price. Whitespace, repeated mobile menus and order are ignored.
const keywords = {
  '위임':/위임|동의서|대리인|친족|신분증|자필|서명|법정대리|원본|signature|proxy|consent|representative/i,
  '가격':/가격|비용|수수료|요금|발급비|무료|유료|\d[\d,]*원|₩|fees?|krw/i,
  '수령':/수령|우편|등기|방문|창구|모바일|온라인|인터넷|이메일|팩스|배송|pdf|online|delivery|pickup/i,
  '발급':/의무기록|진료기록|제증명|발급|영상|사본|영수증|진단서|세부내역|입퇴원|통원|구비서류|신청불가|발행|cd|dvd|medicalrecords?|certificate/i
};
const documentWords = {
  image:/영상(?:자료|복사|사본|저장|cd|dvd)|시디|디스크|cd|dvd/i,
  receipt:/영수증/, detail:/세부내역|세부산정/, record:/의무기록|진료기록/,
  visit:/통원|외래진료사실/, discharge:/입퇴원/, diagnosis:/진단서/,
  first:/초진/, progress:/경과기록|재진기록/, summary:/퇴원요약/, operation:/수술기록/,
  test:/검사결과/, pathology:/조직검사|병리결과/, report:/판독지|판독결과/, surgery:/수술확인/
};
const skipTags = /^(head|header|footer|nav|aside|script|style|template|noscript|select|svg|iframe)$/;
const ignoreBox = /(?:class|id|role)\s*=\s*["'][^"']*(?:navigation|gnb|lnb|snb|header|footer|nav|menu|breadcrumb|notice|popup|banner|sidebar|quick)/i;
function lines(html) {
  const out = [], skipped = [];
  for (const [part] of html.replace(/<!--[\s\S]*?-->/g,'').matchAll(/<[^>]*>|[^<]+/g)) {
    if (part[0]!=='<') {
      if (!skipped.length) out.push(part.replace(/\s+/g,' '));
      continue;
    }
    const m = /^<(\/?)(\w+)/.exec(part);
    if (!m) continue;
    const t=m[2].toLowerCase();
    if (m[1]) {
      if (skipped.at(-1)===t) skipped.pop();
    } else if (!/^(br|img|input|hr|meta|link|source|area|col|wbr|embed|param)$/.test(t) && !part.endsWith('/>') &&
               (skipped.at(-1)===t || skipTags.test(t) || ignoreBox.test(part))) skipped.push(t);
    if (!skipped.length && /^(div|p|li|dt|dd|h[1-6]|br|tr|section|article|main)$/.test(t)) out.push('\n');
  }
  return out.join('').replace(/&#(x[\da-f]+|\d+);/gi,(_,n)=>{
    const c=Number(n[0].toLowerCase()==='x'?'0'+n:n);
    return c<=0x10ffff ? String.fromCodePoint(c) : '';
  }).replace(/&(?:nbsp|ensp|emsp|thinsp);/gi,'').replace(/&amp;/g,'&')
    .normalize('NFKC').split(/\n/).map(s=>s.replace(/[\s\u200b-\u200d]/g,'')).filter(Boolean);
}
function fingerprint(html,basic=false) {
  const text=lines(html);
  const sections=basic ? {'명칭·주소':/병원명|의료기관명|기관명|소재지|주소|경기도|서울특별시/} : keywords;
  const hashes={};
  for (const [name,pattern] of Object.entries(sections)) {
    const found=[...new Set(text.filter(s=>pattern.test(s)))].sort();
    const groups=new Map();
    for (const s of found) {
      const docs=basic?[]:Object.keys(documentWords).filter(id=>documentWords[id].test(s));
      const group=docs.length===1?name+':'+docs[0]:name;
      if (!groups.has(group)) groups.set(group,[]);
      groups.get(group).push(s);
    }
    for (const [group,values] of groups) hashes[group]=digest(values.join('\n'));
  }
  return text.join('').length>=8 ? hashes : {};
}

function sources(directory,facts) {
  const groups=new Map();
  for (const h of directory) {
    const f=facts[h.id]||{};
    const add=(url,scope,period,checked=f.checked,verified=f.verified)=>{
      const basic=period===PERIOD.basic;
      const key=h.id+'-'+digest((basic?'basic:':'guide:')+(url||''));
      if (!groups.has(key)) groups.set(key,{key,id:h.id,name:h.name,url:url||null,checked:checked||null,
        verified:!!verified,period,basic,scopes:[]});
      const g=groups.get(key);
      g.period=Math.min(period,g.period);
      if (!g.scopes.includes(scope)) g.scopes.push(scope);
    };
    add(f.publicSource||h.publicSource,'directory',PERIOD.basic,h.checked,!!h.checked);
    add(f.url,'guide',(!f.verified||f.original||keywords.위임.test(f.note)||keywords.가격.test(f.note))?PERIOD.risk:PERIOD.normal);
    for (const kind of ['self','proxy']) for (const item of f[kind]||[]) {
      const scope=kind+':'+item.id;
      add(item.source,scope,kind==='proxy'||item.fee!=null||keywords.가격.test(item.note)?PERIOD.risk:PERIOD.normal);
      if (item.feeSource) add(item.feeSource,scope,PERIOD.risk);
    }
  }
  return [...groups.values()];
}

// No page storage, active content, authentication or retries. Reject redirects,
// oversized replies and unrecognized HTML instead of treating them as a change.
async function readPage(g,fetcher) {
  try {
    const r=await fetcher(g.url,{method:'GET',credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(12000),
      headers:{'User-Agent':'Seoryu-public-guide-review/1.0','Accept':'text/html, application/xhtml+xml'}});
    const type=r.headers.get('content-type')||'';
    if (r.status!==200 || !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type) || Number(r.headers.get('content-length'))>MAX_BYTES) {
      await r.body?.cancel();
      return {problem:r.status===200?'본문 형식 또는 크기 확인':'HTTP '+r.status,manual:r.status===200};
    }
    const chunks=[];
    let length=0;
    for await (const b of r.body) {
      length+=b.length;
      if (length>MAX_BYTES) return {problem:'본문 크기 확인',manual:true};
      chunks.push(b);
    }
    const bytes=Buffer.concat(chunks);
    const encoding=/charset\s*=\s*["']?([\w.-]+)/i.exec(type+' '+bytes.subarray(0,4096).toString('latin1'))?.[1]||'utf-8';
    const html=new TextDecoder(/^(?:cp949|ks_c_5601-1987)$/i.test(encoding)?'euc-kr':encoding,{fatal:true}).decode(bytes);
    const hashes=fingerprint(html,g.basic);
    return Object.keys(hashes).length?{hashes}:{problem:'본문 키워드 미확인',manual:true};
  } catch (e) {
    return {problem:e.name==='TimeoutError'?'응답 지연':e.name==='TypeError'&&e.code==='ERR_ENCODING_INVALID_ENCODED_DATA'?'인코딩 확인':'접속 오류'};
  }
}

function compare(before={},after={}) {
  return [...new Set([...Object.keys(before),...Object.keys(after)])]
    .filter(k=>before[k]!==after[k]).map(key=>{
      const [topic,document]=key.split(':');
      return {topic,document:document||null,before:before[key]||null,after:after[key]||null};
    });
}
async function check({directory,facts,previous={},date=todayKST(),live=false,hospital,
                      fetcher=globalThis.fetch,pause=sleep}) {
  if (!validDate(date)) throw Error('점검 날짜 오류');
  const rows=[], cache=new Map(), stopped=new Set(), state={};
  let requests=0;
  for (const {key,...g} of sources(directory,facts)) {
    const prior=previous[key]||{};
    const goodDate=validDate(g.checked)&&g.checked<=date;
    const due=goodDate?plus(g.checked,g.period):null;
    const expired=!due||date>=due;
    const permitted=allowed(g.id,g.url,g.basic);
    const s={...prior};
    // An operator's later source date can acknowledge a prior observation. Access
    // alone never approves a change, clears a prior warning, or moves that date.
    if (goodDate && g.verified && s.observed && g.checked>s.checked && g.checked>=s.lastOK) s.base=s.observed;
    if (goodDate) s.checked=g.checked;
    let accessed=false;
    const revisit=!validDate(s.lastAccess)||date>=plus(s.lastAccess,s.problem?1:g.period);
    if (live && permitted && (hospital ? g.id===hospital : revisit)) {
      const host=new URL(g.url).host;
      if (!cache.has(g.url) && !stopped.has(host)) {
        if (requests++) await pause(GAP);
        const result=await readPage(g,fetcher);
        cache.set(g.url,result);
        if (['HTTP 429','HTTP 403'].includes(result.problem)) stopped.add(host);
      }
      const result=cache.get(g.url);
      if (result) {
        accessed=true;
        s.lastAccess=date;
        s.problem=result.problem||null;
        s.manual=!!result.manual;
        if (result.hashes) {
          s.first=!s.base;
          s.base ||= result.hashes;
          s.observed=result.hashes;
          s.lastOK=date;
        }
      } else {
        s.manual=false;
        s.problem='동일 사이트 요청 중지';
      }
    }
    state[key]=s;
    const changes=compare(s.base,s.observed);
    const manual=!permitted||s.manual;
    const status=manual?'수동 확인':s.problem?'접속 장애':changes.length?'변경 의심':
      !s.base||s.first?'새 자료':'변동 없음';
    const reasons=[];
    if (!g.verified) reasons.push('미검증');
    if (changes.length) reasons.push('변경 의심');
    if (status!=='변동 없음'&&!reasons.includes(status)) reasons.push(status);
    if (expired) reasons.push(goodDate?'검토 기한 만료':'확인일 오류');
    const urgent=changes.length||!g.verified||(expired&&g.period===PERIOD.risk);
    let affected=g.scopes.filter(t=>t!=='guide');
    if (g.scopes.includes('guide') && changes.some(c=>c.topic==='위임')) {
      for (const d of facts[g.id]?.proxy||[]) affected.push('proxy:'+d.id);
    }
    if (changes.length && changes.every(c=>c.topic==='위임')) affected=affected.filter(t=>t.startsWith('proxy:'));
    if (changes.length && changes.every(c=>c.document)) {
      const specific=affected.filter(scope=>changes.some(c=>scope.endsWith(':'+c.document)));
      if (specific.length) affected=specific;
    }
    if (!affected.length) affected=['guide'];
    rows.push({...g,status,reasons,affected:[...new Set(affected)],changes,expired,due,
      lastVerified:g.verified&&goodDate?g.checked:null,
      detail:g.basic&&!g.url?'심평원 등록명과 주소 수동 대조':!permitted?'공식 공개 안내 경로 수동 대조':s.problem||null,
      lastAccess:s.lastAccess||null,lastOK:s.lastOK||null,accessed,
      priority:urgent?'우선 확인':reasons.length?'검토':'정기',
      owner:'서류대리님 운영 담당',next:urgent||expired?date:s.problem?plus(s.lastAccess||date,1):due});
  }
  const review=rows.filter(r=>r.reasons.length)
    .sort((a,b)=>Number(b.priority==='우선 확인')-Number(a.priority==='우선 확인') || a.next.localeCompare(b.next));
  return {state,report:{date,live,hospital:hospital||null,requests,total:rows.length,review,rows}};
}

// Only a dedicated, owner-private directory outside the published application.
// Atomic replacements avoid following a previously planted output-file symlink.
function privateDir(dir) {
  const app=fs.realpathSync(path.join(__dirname,'..'));
  const outside=p=>p!==app && !p.startsWith(app+path.sep);
  if (!path.isAbsolute(dir)||!outside(path.resolve(dir))) throw Error('앱 외부 비공개 절대경로가 필요해요.');
  const parent=fs.realpathSync(path.dirname(dir));
  const target=path.join(parent,path.basename(dir));
  if (!outside(target)||target===parent) throw Error('앱 폴더에는 저장할 수 없어요.');
  if (!fs.existsSync(target)) fs.mkdirSync(target,{mode:0o700});
  const stat=fs.lstatSync(target);
  if (!stat.isDirectory() || (process.getuid && ((stat.mode&0o077)||stat.uid!==process.getuid())))
    throw Error('소유자만 접근할 수 있는 전용 폴더를 지정해 주세요.');
  return target;
}
function save(dir,filename,data) {
  const temp=path.join(dir,'.'+randomUUID());
  try {
    fs.writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(temp,path.join(dir,filename));
  } finally { fs.rmSync(temp,{force:true}); }
}
async function main(args) {
  const {values:v}=parseArgs({args,options:{dir:{type:'string'},live:{type:'boolean'},
    hospital:{type:'string'},help:{type:'boolean'}}});
  if (v.help) {
    console.log('node agent/check-sources.cjs [--dir "$HOME/.seoryu-review"] [--live [--hospital H001]]\n'+
      '기본은 오프라인입니다. --live는 사이트별 이용 조건을 확인한 후에만 사용하세요.\n'+
      '전체 실행은 신규·주기 도래 자료만 조회하며 --hospital은 특정 지점을 다시 조회합니다.\n'+
      '앱 외부 비공개 경로에만 결과를 저장하며 병원 정보와 확인일은 수정하지 않습니다.');
    return;
  }
  if (v.live&&!v.dir) throw Error('--live에는 비공개 --dir 경로가 필요해요.');
  const directory=require('./directory.json'), facts=require('./facts.json');
  if (v.hospital!==undefined&&!directory.some(x=>x.id===v.hospital)) throw Error('등록된 병원 코드만 지정해 주세요.');
  let previous={},dir;
  if (v.dir) {
    dir=privateDir(v.dir);
    const audit=path.join(dir,'audit.json');
    if (fs.existsSync(audit)||fs.existsSync(path.join(dir,'review.json'))) {
      if (!fs.existsSync(audit)||!fs.lstatSync(audit).isFile()||
          JSON.parse(fs.readFileSync(audit,'utf8')).tool!=='seoryu-source-check')
        throw Error('기존 보고서를 보호하려면 다른 전용 폴더를 지정해 주세요.');
    }
    const file=path.join(dir,'state.json');
    if (fs.existsSync(file)) {
      if (!fs.lstatSync(file).isFile()) throw Error('점검 기록 파일을 확인해 주세요.');
      const old=JSON.parse(fs.readFileSync(file,'utf8'));
      if (old.version!==1 || !old.state) throw Error('다른 작업의 폴더입니다. 전용 폴더를 지정해 주세요.');
      previous=old.state;
    }
  }
  const {state,report}=await check({directory,facts,previous,live:v.live,hospital:v.hospital});
  if (dir) {
    if (v.live) save(dir,'state.json',{version:1,state});
    const {review,...audit}=report;
    save(dir,'audit.json',{tool:'seoryu-source-check',...audit});
    save(dir,'review.json',report.review);
    console.log('점검 대상 %d건, HTTP 요청 %d건, 검토 대상 %d건',report.total,report.requests,review.length);
  } else console.log(JSON.stringify(report.review,null,2));
}
module.exports={check,allowed,fingerprint,sources,privateDir,main};
if (require.main===module) main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
