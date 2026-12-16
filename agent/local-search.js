// Offline candidate finder. No automatic selection, geocoding or lookup by patient data.
(function (root) {
  'use strict';
  const compact = s => s.normalize('NFC').toLowerCase().replace(/[\s·().-]+/g, '');
  const initials = s => s.replace(/[가-힣]/g, c =>
    'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'[Math.floor((c.charCodeAt(0) - 0xac00) / 588)]);
  const short = name => name.replace(/의과대학|부속/g, '').replace(/대학교/g, '대')
    .replace(/고려대/g, '고대').replace(/이화여자?대/g, '이대')
    .replace(/병원(?=[가-힣])/, '');
  // Match explicitly named families, including every branch. Do not drop arbitrary
  // suffixes: "일산병원" and "일산백병원" are different hospitals.
  const families = /^(서울대|고대|이대|한양대|중앙대|한림대|을지대|경희대|순천향대|삼성|세브란스|성모|아산)병원$/;
  function score(names, key) {
    const q = short(key);
    const family = q.match(families)?.[1];
    const branch = q.match(/^(서울대|고대|이대|세브란스|한양대)(분당|안암|구로|안산|서울|목동|신촌|강남|용인|구리)(?:병원)?$/);
    const initial = /^[ㄱ-ㅎ]{2,}$/.test(q);
    let rank = 0;
    for (const name of names) {
      if (name === key) return 5;
      const n = short(name);
      if (n === q) rank = Math.max(rank, 4);
      else if (n.includes(q) || name.includes(key)) rank = Math.max(rank, 3);
      else if (family && n.includes(family)) rank = Math.max(rank, 2);
      else if (initial && (initials(n).includes(q) || initials(name).includes(q))) rank = Math.max(rank, 1);
      else if (branch && n.includes(branch[2]+branch[1])) rank = Math.max(rank, 2);
    }
    return rank;
  }
  function find(rows, query) {
    if (!Array.isArray(rows) || typeof query !== 'string' || query.length > 80) return [];
    const key = compact(query).replace(/벙원|병언|병웜/g, '병원');
    const generic = /^(병원|대병원|대학|대학교|대학병원|서울|서울시|서울특별시|경기|경기도|ㅂㅇ)$/;
    if (key.length < 2 || generic.test(key)) return [];
    const matches = [], regional = [];
    for (const h of rows) {
      if (!h || !/^H\d{3}$/.test(h.id) || typeof h.name !== 'string' || !h.name.trim() || h.name.length > 160
        || typeof h.address !== 'string' || !/^(?:서울특별시|서울시|경기도|서울|경기)\s+\S+[시구군]\s+.+\d/.test(h.address)
        || h.address.length > 500 || !/^\d{4}-\d{2}-\d{2}$/.test(h.checked)
        || !Number.isFinite(Date.parse(h.checked)) || new Date(h.checked).toISOString().slice(0,10) !== h.checked) continue;
      const aliases = Array.isArray(h.aliases) ? h.aliases : [];
      const names = [h.name, ...aliases].filter(v => typeof v === 'string' && v.trim()).map(compact);
      const rank = score(names, key);
      if (rank) { matches.push({rank,h}); continue; }
      // Only remove a leading region matching this address. Prefer a full name such
      // as 서울성모 over the broader query "성모" inside Seoul.
      let rest = key;
      for (const part of h.address.split(/\s+/).slice(0,-2)) {
        const area = [part, part.replace(/(?:특별시|[시군구도])$/, '')]
          .find(a => a.length >= 2 && rest.startsWith(a));
        if (area) rest = rest.slice(area.length);
      }
      if (rest === key || rest.length < 2 || generic.test(rest)) continue;
      const localRank = score(names,rest);
      if (localRank) regional.push({rank:localRank,h});
    }
    return (matches.length ? matches : regional).sort((a,b) => b.rank - a.rank).slice(0, 8)
      .map(({h:{name,address,checked}}) => ({name,address,checked}));
  }

  // Share one in-flight fetch. An error never disables a subsequent attempt.
  let directory;
  async function load() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch('/agent/directory.json', {
        signal:controller.signal, credentials:'omit', referrerPolicy:'no-referrer'
      });
      if (!res.ok) throw Error('Directory unavailable');
      const rows = await res.json();
      if (!Array.isArray(rows)) throw Error('Invalid directory');
      return rows;
    } finally { clearTimeout(timer); }
  }
  async function lookup(query) {
    if (!directory) directory = load().catch(error => { directory = null; throw error; });
    return find(await directory,query);
  }
  if (typeof module === 'object' && module.exports) module.exports = {find,lookup};
  else root.seoryuLocalSearch = {find,lookup};
})(typeof window === 'undefined' ? globalThis : window);
