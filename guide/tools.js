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
  const read = path => fetch(path,{credentials:'omit',referrerPolicy:'no-referrer',signal:lifetime.signal}).then(r=>r.json());
  const [schema, rows] = await Promise.all([read('/openapi.json'),read('/agent/hospitals.json')]);
  const {quote,catalog} = createSeoryuGuide(rows);
  for (const op of [schema.paths['/api/hospitals'].get,schema.paths['/api/estimate'].post]) {
    const name=op.operationId;
    const inputSchema=op.requestBody?.content['application/json'].schema || {type:'object',properties:{},additionalProperties:false};
    const outputSchema={type:'object',properties:{ok:{type:'boolean'},message:{type:'string'},
      service:{type:'object'}, hospitals:{type:'array',items:{type:'object'}},
      hospital:{type:'object'}, document:{type:'object'}, options:{type:'array',items:{type:'object'}}},
      required:['ok'],additionalProperties:true};
    const properties={description:op.description,inputSchema,outputSchema};
    const execute=async (input={})=>{
      if (name==='list_hospitals') {
        if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length) return {ok:false,message:'입력값 없이 조회해 주세요.'};
        return catalog();
      }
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
