(() => {
  'use strict';
  const id=s=>document.getElementById(s);
  const kind=id('kind'), via=id('via'),count=id('count'),calc=id('estimate'),list=id('places');
  const query=new URLSearchParams(location.search);
  const quiet=query.getAll('preview').includes('1')||query.getAll('analytics').includes('off');
  const ref=location.hash==='#guide'||location.hash.endsWith('-G')?'guide':'web';
  const countEvent=type=>{if(!quiet)window.seoryuCount?.(type,ref)};
  const choices=Array.from(document.querySelectorAll('.apply'));
  const won=n=>n.toLocaleString('ko-KR')+'원';
  function estimate(){
    const discs=kind.value==='image';
    if(discs)via.value='post';
    via.disabled=discs;
    const fee=Number(count.value)*Number(calc.dataset.rate),post=via.value==='post'?Number(calc.dataset.post):0;
    id('quote').textContent='대행료 '+won(fee)+' + 배송료 '+won(post)+'\n처음 안내받는 금액 '+won(fee+post);
    for(const e of choices){
      e.hidden=count.value!=='1';
      if(e.hidden)e.open=false;
    }
  }
  const links=Array.from(document.querySelectorAll('a[href^="/"]'));
  function setupLinks(){
    for(const a of links){
      const u=new URL(a.href);
      if(quiet)u.search='?analytics=off';
      if(a.matches('a.use'))u.hash=u.hash.slice(0,-1)+(ref==='guide'?'G':'W');
      a.href=u.href;
    }
  }
  let tips=[],directory;
  function refresh(){
    estimate();
    const key=kind.value;
    id('tip').textContent=tips.find(a=>a[0]===key)?.[2]||'';
    if(list){
      const input=id('find').value.trim(),area=id('area').value;
      const matches=input&&directory&&window.seoryuLocalSearch?
        new Set(window.seoryuLocalSearch.find(directory,input).map(x=>x.address)):null;
      const clean=s=>s.toLowerCase().replace(/\s/g,'');
      let total=0;
      for(const li of list.children){
        const h=directory?.find(x=>x.id===li.id);
        const text=[li.textContent,h?.name,...(h?.aliases||[]),h?.address].join(' ');
        const match=!input||matches?.has(h?.address)||clean(text).includes(clean(input));
        li.hidden=!match||!!(area&&area!==li.dataset.area);
        if(li.hidden)continue;
        total++;
        const a=li.querySelector('.entry'),tag=li.querySelector('.tag');
        if(!a)continue;
        const self=li.dataset.self.split(' ').includes(key),proxy=li.dataset.proxy.split(' ').includes(key);
        a.hash=key?key+(ref==='guide'?'-G':''):(ref==='guide'?'guide':'');
        tag.hidden=!key;
        tag.textContent=!key?'':self&&proxy?'본인 발급 · 대리인 방문 안내':self?'본인 발급 안내':proxy?'대리인 방문 안내':'병원에 확인이 필요해요';
      }
      id('total').textContent=total?'병원 '+total+'곳':'다른 이름으로 찾아보세요';
    }else{
      let matched=false;
      for(const e of id('methods').children){e.hidden=!!key&&key!==e.id;if(!e.hidden)matched=true;}
      id('question').hidden=!!key&&matched;
      id('missing').textContent=key?kind.selectedOptions[0].textContent:missing;
    }
  }
  const missing=id('missing')?.textContent;
  function init(){
    const frag=location.hash.slice(1).replace(/-G$/,'');
    if(!list){
      kind.value=Array.from(kind.options).some(o=>o.value===frag)?frag:'';
    }else if(frag.startsWith('doc-')&&id(frag)?.tagName==='DETAILS')id(frag).open=true;
    refresh();
  }
  setupLinks();
  const get=file=>fetch('/agent/'+file+'.json',{credentials:'omit',referrerPolicy:'no-referrer'}).then(r=>r.json()).catch(()=>null);
  if(list){
    get('directory').then(data=>{if(Array.isArray(data)){directory=data;refresh();}});
    id('find').addEventListener('input',refresh);id('area').addEventListener('change',refresh);
    id('reset').onclick=()=>{id('find').value='';id('area').value='';kind.value='';refresh();id('find').focus();};
  }
  get('documents').then(data=>{if(Array.isArray(data)){tips=data;refresh();}});
  kind.addEventListener('change',()=>{
    refresh();
    if(!list)history.replaceState(null,'',location.pathname+location.search+(kind.value?'#'+kind.value+(ref==='guide'?'-G':''):''));
  });
  for(const e of [via,count])e.addEventListener('change',estimate);
  window.addEventListener('hashchange',init);
  window.addEventListener('pageshow',refresh);
  document.addEventListener('click',e=>{
    if(!e.isTrusted||e.defaultPrevented)return;
    if(e.target.closest('a.direct'))countEvent('self_open');
    if(e.target.closest('a.use'))countEvent('plan_continue');
  });
  init();
  for(const el of document.querySelectorAll('.interactive'))el.hidden=false;
  if(!list)countEvent('plan_view');
})();
