// Runs once, only for a short catalog fragment. Never read the URL as form values.
(async () => {
  'use strict';
  const hash = location.hash;
  const byId = id => document.getElementById(id);
  const untouched = () => !byId('hospitalBlocks').childElementCount
    && byId('app').classList.contains('sd-home') && hospitalCount === 1
    && !submissionBusy && !submissionComplete && location.hash === hash;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  let analytics = false;
  try {
    const [, rows] = await Promise.all([
      new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = '/agent/rules.js';
        s.onload = ok;
        s.onerror = fail;
        document.head.appendChild(s);
      }),
      fetch('/agent/hospitals.json', {signal:controller.signal, credentials:'omit', referrerPolicy:'no-referrer'})
        .then(r => { if (!r.ok) throw Error(); return r.json(); })
    ]);
    const api = createSeoryuGuide(rows);
    const item = api.resolve(hash);
    if (!item || !untouched()) return;
    const {hospital, document:doc, option, channel} = item;
    const original = document.querySelector('.sd-hero-actions button');
    const panel = document.createElement('section');
    panel.setAttribute('aria-label','선택한 발급 조건');
    panel.style.cssText = 'background:var(--sd-soft);padding:16px;border-radius:16px;margin-bottom:14px;line-height:1.5;word-break:keep-all';
    const add = (tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      panel.append(el);
      return el;
    };
    const won = n => n.toLocaleString('ko-KR') + '원';
    add('strong', hospital.name).style.fontSize = '18px';
    add('p', hospital.address).style.cssText='font-size:14px;color:var(--sd-sub)';
    add('p', doc.label + ' · ' + option.method + ' · ' + won(option.initialAmount)).style.marginTop='10px';
    const feeNote = option.hospitalFeeForOneDisc ? '영상 1장 ' + won(option.hospitalFeeForOneDisc) + ' 별도' : '병원 발급비 별도';
    add('p', feeNote + ' · 보험사 제출용').style.fontSize='15px';
    const message = add('p','처음에는 전체 기간으로 표시돼요. 다음 화면에서 필요한 기간과 서류를 확인해 주세요.');
    message.setAttribute('role','status');
    message.style.cssText = 'margin:10px 0 12px;font-size:15px;color:var(--sd-sub)';
    const start = add('button','선택한 내용으로 시작');
    start.className = 'sd-primary';
    start.id = 'presetStart';
    start.type = 'button';
    const fee = document.querySelector('.sd-hero-conversion .sd-fee');
    const previousTitle = original.textContent;
    const revert = () => {
      panel.remove();
      fee.hidden=false;
      original.textContent=previousTitle;
      original.classList.add('sd-primary');
      original.style.fontSize='';
      original.classList.remove('sd-secondary');
      window.removeEventListener('hashchange', revert);
      original.removeEventListener('click', revert);
      if (location.hash === hash) {
        try { history.replaceState(history.state,'',location.pathname + location.search); } catch {}
      }
    };
    original.before(panel);
    fee.hidden=true;
    original.textContent='직접 입력으로 시작';
    original.classList.replace('sd-primary','sd-secondary');
    original.style.fontSize='16px';
    original.addEventListener('click',revert);
    window.addEventListener('hashchange',revert);
    const fresh = () => panel.isConnected && untouched();
    let manual;
    const allowManual = () => {
      if (!manual) {
        manual = add('button','위 주소 확인 후 직접 입력란에 채우기');
        manual.type='button';
        manual.id='presetManual';
        manual.className='sd-secondary';
        manual.style.cssText='font-size:16px;text-decoration:underline;text-underline-offset:4px';
        manual.onclick=() => {
          if (fresh() && !manual.hidden && !start.disabled) apply(null);
        };
      }
      manual.hidden=false;
    };
    start.onclick = async () => {
      if (!fresh() || start.disabled) return;
      if (manual) manual.hidden=true;
      start.disabled=true;
      start.textContent='병원 주소 확인 중…';
      let match, unavailable=false;
      try {
        const {places} = await fetchHospitalResults(hospital.name, 'preset');
        match = api.matchHospital(hospital,places);
      } catch { unavailable=true; }
      if (!fresh()) return;
      if (!match) {
        if (unavailable) {
          message.textContent='병원 검색이 지연되고 있어요. 위 병원 이름과 주소가 맞으면 직접 입력란에 그대로 옮길 수 있어요.';
          allowManual();
        } else {
          message.textContent='검색 결과에서 같은 병원을 한 곳으로 확인하지 못했어요. 병원명과 주소를 직접 확인해 주세요.';
        }
        start.disabled=false;
        start.textContent='병원 다시 확인';
        return;
      }
      apply(match);
    };
    function apply(match) {
      revert();
      goToStep(4);
      if (v('hospital_1') || v('docEtc_1') || hospitalCoords[0]) return;
      if (match) {
        selectHospital(1, {place_name:match.name, y:match.lat, x:match.lng,
          road_address_name:match.address, address_name:match.address});
      } else {
        byId('hospital_1').value=hospital.name;
        byId('hospAddr_1').value=hospital.address;
        manualInput(1);
        byId('stepTitle4').focus({preventScroll:true});
      }
      byId('docEtc_1').value=doc.label;
      setDelivery(option.delivery);
      if (doc.id==='image') {
        // A physical disc cannot travel by email. Only constrain this exact preset.
        const email=byId('delivery_email');
        const hint=document.createElement('p');
        hint.className='sd-field-note';
        hint.textContent='영상 디스크는 빠른 등기로 보내드려요.';
        email.closest('fieldset').append(hint);
        const update=()=>{
          const stillDisc = v('docEtc_1').trim()===doc.label && v('hospital_1')===(match?.name || hospital.name);
          email.disabled=stillDisc;
          hint.hidden=!stillDisc;
          if (stillDisc && deliveryMethod!=='post') setDelivery('post');
        };
        byId('hospitalBlocks').addEventListener('input',update);
        new MutationObserver(update).observe(byId('screen5'),{attributes:true,attributeFilter:['class']});
        update();
      }
      // Only the existing success UI signals a completed application, never a payment.
      if (analytics) {
        window.seoryuCount?.('preset_applied', channel);
        const box=byId('success');
        const watcher=new MutationObserver(() => {
          if (submissionComplete && box.classList.contains('show')) {
            watcher.disconnect();
            window.seoryuCount?.('preset_receipt', channel);
          }
        });
        watcher.observe(box,{attributes:true,attributeFilter:['class']});
      }
    }
    const metrics = document.createElement('script');
    metrics.src='/agent/count.js';
    metrics.onload=() => {
      analytics=true;
      window.seoryuCount?.('preset_view',channel);
    };
    document.head.appendChild(metrics);
  } catch { /* A missing guide never blocks a direct application. */ }
  finally { clearTimeout(timeout); }
})();
