(() => {
  const block = document.getElementById('hospitals');
  function select() {
    const id = /^#(H[0-9]{3}|guide)$/.exec(location.hash)?.[1];
    const target = id && document.getElementById(id);
    if (target && target.parentElement===block) {
      target.open=true;
      target.scrollIntoView({block:'start'});
    }
    for (const link of block.querySelectorAll('a.use')) {
      const url = new URL(link.href);
      url.hash = url.hash.slice(0,-1)+(id?'G':'W');
      const flags=new URLSearchParams(location.search);
      if (flags.getAll('analytics').includes('off') || flags.getAll('preview').includes('1')) url.search='?analytics=off';
      link.href=url.href;
    }
    const flags=new URLSearchParams(location.search);
    for(const a of document.querySelectorAll('a[href^="/guide/find/"]')){
      const u=new URL(a.href);
      if(flags.getAll('analytics').includes('off')||flags.getAll('preview').includes('1'))u.search='?analytics=off';
      if(id)u.hash='guide';
      a.href=u.href;
    }
    return id?'guide':'web';
  }
  let source = select();
  window.addEventListener('hashchange',()=>{source=select();});
  window.seoryuCount?.('guide_view', source);
  block.addEventListener('click', event => {
    if (event.isTrusted && !event.defaultPrevented && event.target.closest('a.use')) window.seoryuCount?.('guide_continue', source);
  });
})();
