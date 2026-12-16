// Optional, public-only WebMCP for supported browsers. The intake page never registers tools.
(async () => {
  const registry = [document.modelContext, window.toolManager, navigator.modelContext]
    .find(r => typeof r?.registerTool === 'function');
  if (!registry) return;
  const lifetime = new AbortController();
  window.addEventListener('pagehide', e => {if (!e.persisted) lifetime.abort();}, {once:true});
  const read = path => fetch(path,{credentials:'omit',referrerPolicy:'no-referrer',signal:lifetime.signal}).then(r=>r.json());
  const [schema, rows] = await Promise.all([read('/openapi.json'),read('/agent/hospitals.json')]);
  const {quote,catalog} = createSeoryuGuide(rows);
  for (const op of [schema.paths['/api/hospitals'].get,schema.paths['/api/estimate'].post]) {
    const name=op.operationId;
    const inputSchema=op.requestBody?.content['application/json'].schema || {type:'object',properties:{},additionalProperties:false};
    const properties={description:op.description,inputSchema};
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
    await registry.registerTool({name,title:op.summary,...properties,naturalLanguageProperties:properties,
      annotations:{readOnlyHint:true},execute},{signal:lifetime.signal});
  }
})().catch(()=>{ /* The guide is usable without browser tooling. */ });
