// Single source for website, presets and read-only APIs. No account or order data.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.createSeoryuGuide = factory;
})(globalThis, function createGuide(hospitals) {
  'use strict';
  const origin = 'https://grand-raindrop-d7f7de.netlify.app';
  const service = {
    name: '서류대리님', currency: 'KRW', servicePerHospital: 25000, postPerRequest: 20000,
    scope: '서울·경기 병원 기준, 거주지 무관. 정신과 진료기록 제외. 처리 1~5영업일, 우편 배송 기간 별도.',
    eligibility: '본인이 동의하고 서명할 수 있는 성인의 지정 대리인 방문 기준입니다. 발급 여부는 병원이 서류 확인 후 결정합니다.',
    application: '보험사 제출용 신청입니다. 그 외 용도나 미성년자·동의가 어려운 경우는 먼저 문의하세요.',
    settlement: '신청 후 안내된 대행료와 등기료를 계좌이체합니다. 병원 발급비는 영수증 기준으로 별도 정산합니다.',
    privacy: '이름, 연락처, 신분증, 진료 정보는 AI에 보내지 마세요. 신청과 서명, 입금은 본인이 직접 진행합니다.',
    guideUrl: origin + '/guide/', inquiryUrl: 'https://pf.kakao.com/_XxjhEX/chat'
  };
  const compact = text => text.replace(/\s+/g, '');
  const street = text => compact(text.split(/[,(（]/, 1)[0])
    .replace(/^서울(?:특별)?시?/, '서울').replace(/^경기(?:도)?/, '경기');
  function matchHospital(hospital, places) {
    const names = [hospital.name, ...(hospital.aliases || [])].map(compact);
    const hits = places.filter(p => p && typeof p.name === 'string' && typeof p.address === 'string'
      && (!p.source || p.source === 'hira') && names.includes(compact(p.name))
      && street(hospital.address) === street(p.address));
    return hits.length === 1 ? hits[0] : null;
  }
  function catalog() {
    return { ok: true, service, hospitals, coverage: '안내에 없는 병원이나 서류는 별도 확인이 필요합니다. 목록은 전체 서비스 지역의 일부입니다.' };
  }
  // These are link formats, not approval. Only hospital-specific entries in the
  // application catalog can produce an option. Keep already shared P links intact.
  const detailCodes = new Set([
    'first','progress','summary','operation','test','pathology','report',
    'receipt','detail','diagnosis','discharge','visit','surgery'
  ]);
  function presetKey(hospitalId, documentId, delivery) {
    const number = hospitalId.slice(1);
    const mode = delivery === 'post' ? 'P' : 'E';
    if (documentId === 'record') return 'P' + number + 'R' + mode;
    if (documentId === 'image') return 'P' + number + 'I' + mode;
    return 'D' + number + '-' + documentId + '-' + mode;
  }
  const invalid = message => ({ok:false, message, guideUrl:service.guideUrl, inquiryUrl:service.inquiryUrl});
  function quote(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(k => !['hospital','document','delivery'].includes(k))) {
      return invalid('병원·서류·수령 방법 코드만 사용하세요.');
    }
    const candidates = hospitals.filter(v => v?.id === input.hospital);
    const h = candidates.length === 1 ? candidates[0] : null;
    const docs = Array.isArray(h?.documents) ? h.documents.filter(v => v?.id === input.document) : [];
    const d = docs.length === 1 ? docs[0] : null;
    if (!d || typeof h.id !== 'string' || !/^H[0-9]{3}$/.test(h.id)
        || (d.id !== 'record' && d.id !== 'image' && !detailCodes.has(d.id))
        || typeof d.label !== 'string' || !d.label || d.label.length > 500 || /[\r\n]/.test(d.label)
        || d.label.trim() !== d.label) {
      return invalid('해당 병원과 서류 조합은 별도 확인이 필요합니다.');
    }
    const allowed = d.id === 'image' ? ['post'] : ['email','post'];
    if (input.delivery !== undefined && !allowed.includes(input.delivery)) {
      return invalid('수령 방법을 확인하세요. 영상 디스크는 빠른 등기로만 안내합니다.');
    }
    const options = (input.delivery ? [input.delivery] : allowed).map(delivery => {
      const postage = delivery === 'post' ? service.postPerRequest : 0;
      const initialAmount = service.servicePerHospital + postage;
      const fee = d.id === 'image' && Number.isSafeInteger(d.fee) ? d.fee : null;
      const key = presetKey(h.id, d.id, delivery);
      return {
        delivery, method: postage ? '빠른 등기' : '이메일', postage, initialAmount,
        hospitalFeeForOneDisc: fee, estimatedTotal: fee === null ? null : initialAmount + fee,
        applicationUrl: origin + '/#' + key
      };
    });
    return {
      ok:true, hospital: {id:h.id, name:h.name, address:h.address, checked:h.checked},
      document:d, service, options,
      explanation:'한 병원 기준입니다. initialAmount는 병원 발급비를 뺀 금액입니다. 총액이 null이면 미정입니다. 영상 비용은 디스크 한 장 기준입니다. 수령 방식이 여러 개면 이용자가 선택한 링크만 안내하세요.'
    };
  }
  function resolve(hash) {
    if (typeof hash !== 'string') return null;
    const legacy = /^#P([0-9]{3})([RI])([EP])(?:-([WG]))?$/.exec(hash);
    const match = legacy || /^#D([0-9]{3})-([a-z]{4,9})-([EP])(?:-([WG]))?$/.exec(hash);
    if (!match) return null;
    const document = legacy ? (match[2] === 'I' ? 'image' : 'record') : match[2];
    if (!legacy && !detailCodes.has(document)) return null;
    const result = quote({hospital:'H'+match[1], document, delivery:match[3]==='P'?'post':'email'});
    if (!result.ok) return null;
    const hospital = hospitals.find(v => v?.id === result.hospital.id);
    return {hospital, document:result.document, option:result.options[0], channel:match[4]==='G'?'guide':match[4]==='W'?'web':'tool'};
  }
  return {catalog, quote, matchHospital, resolve};
});
