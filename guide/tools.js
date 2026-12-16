// Optional, public-only WebMCP for supported browsers. The intake page never registers tools.
(async () => {
  const registry = [document.modelContext, window.toolManager, navigator.modelContext]
    .find(r => typeof r?.registerTool === 'function');
  const status = text => {
    if (!location.search || new URLSearchParams(location.search).get('preview')!=='1') return;
    const info = document.createElement('p');
    info.textContent='WebMCP · '+text;
    document.querySelector('footer').append(info);
  };
  if (!registry) return status('이 브라우저에서는 도구 등록을 지원하지 않습니다.');
  const lifetime = new AbortController();
  window.addEventListener('pagehide', e => {if (!e.persisted) lifetime.abort();}, {once:true});
  const requestSignal=()=>typeof AbortSignal!=='undefined' && AbortSignal.any && AbortSignal.timeout
    ? AbortSignal.any([lifetime.signal,AbortSignal.timeout(8000)]) : lifetime.signal;
  const read = path => fetch(path,{credentials:'omit',referrerPolicy:'no-referrer',signal:requestSignal()}).then(r=>r.json());
  const [schema, rows] = await Promise.all([read('/openapi.json'),read('/agent/hospitals.json')]);
  const {quote,catalog} = createSeoryuGuide(rows);
  // Only values from the public codebook may leave this page. Never serialize
  // the caller's raw object or accept an endpoint in the arguments.
  const runPlan=async (input,fields)=>{
    const invalid={ok:false,message:'병원·서류·수령 방법 코드와 병원 수(1~10)만 보내세요.'};
    const unavailable={ok:false,message:'서류 안내를 불러올 수 없어요. 잠시 후 다시 조회하세요.'};
    if (!input || typeof input!=='object' || Array.isArray(input)) return invalid;
    const args={};
    for(const [key,value] of Object.entries(input)) {
      if (key==='hospital') {
        if(typeof value!=='string' || !/^H[0-9]{3}$/.test(value)) return invalid;
      } else if (key==='count') {
        if(!Number.isInteger(value) || value<1 || value>10) return invalid;
      } else if (!['document','delivery'].includes(key) || !fields[key].enum.includes(value)) return invalid;
      args[key]=value;
    }
    try {
      const res=await fetch('/api/plan',{method:'POST',credentials:'omit',referrerPolicy:'no-referrer',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(args),signal:requestSignal()});
      const data=await res.json();
      if(!data || typeof data.ok!=='boolean' || (!res.ok && data.ok)) return unavailable;
      const origin=schema.servers[0].url;
      if(!data.ok || location.origin===origin) return data;
      // Nested guide and application links stay on the current preview. Keep official hospital links intact.
      return JSON.parse(JSON.stringify(data,(_,v)=>typeof v==='string' && v.startsWith(origin+'/')
        ? location.origin+v.slice(origin.length) : v));
    } catch {return unavailable;}
  };
  for (const op of [schema.paths['/api/hospitals'].get,schema.paths['/api/estimate'].post,schema.paths['/api/plan']?.post]) {
    if(!op) continue;
    const name=op.operationId;
    const inputSchema=op.requestBody?.content['application/json'].schema || {type:'object',properties:{},additionalProperties:false};
    const outputSchema=name==='plan_documents' ? op.responses['200'].content['application/json'].schema : {type:'object',properties:{ok:{type:'boolean'},message:{type:'string'},
      service:{type:'object'}, hospitals:{type:'array',items:{type:'object'}},
      hospital:{type:'object'}, document:{type:'object'}, options:{type:'array',items:{type:'object'}}},
      required:['ok'],additionalProperties:true};
    const properties={description:op.description,inputSchema,outputSchema};
    const execute=async (input={})=>{
      if (name==='list_hospitals') {
        if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length) return {ok:false,message:'입력값 없이 조회해 주세요.'};
        return catalog();
      }
      if (name==='plan_documents') return runPlan(input,inputSchema.properties);
      const data=quote(input);
      if (data.ok && location.origin!==schema.servers[0].url) {
        // Preview must not lead to a production submission.
        for(const o of data.options) o.applicationUrl=location.origin+'/'+new URL(o.applicationUrl).hash;
      }
      return data;
    };
    try {
      await registry.registerTool({name,title:op.summary,...properties,naturalLanguageProperties:properties,
        annotations:{readOnlyHint:true},execute},{signal:lifetime.signal});
      status(name+' 등록 완료');
    } catch (err) { status(name+' 등록 실패 · '+err.name); }
  }
})().catch(()=>{ /* The guide is usable without browser tooling. */ });
