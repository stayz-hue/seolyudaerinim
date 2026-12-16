// Public selection only. Never put a search term, clinical notes, or a payer in a URL.
(function (root) {
  'use strict';
  function encode({kind='',count=1,via='email',source='web'}){
    if(!/^[a-z]{0,10}$/.test(kind)||!Number.isInteger(count)||count<1||count>10||!['post','email'].includes(via))return '';
    const mode=count===1 && (via==='email'||kind==='image')?'':'~'+count+(via==='post'?'P':'E');
    const code=kind+mode;
    return code?code+(source==='guide'?'-G':''):source==='guide'?'guide':'';
  }
  function read(hash,known){
    const m=/^#([a-z]{0,10})(?:~([1-9]|10)([PE]))?(-G)?$/.exec(hash);
    if(!m || (m[1]&&!known.includes(m[1])))return null;
    return {kind:m[1],count:Number(m[2]||1),via:m[3]==='P'?'post':'email',source:m[4]?'guide':'web'};
  }
  if(typeof module==='object'&&module.exports)module.exports={encode,read};else root.seoryuView={encode,read};
})(typeof window==='undefined'?globalThis:window);
