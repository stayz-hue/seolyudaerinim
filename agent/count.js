// These are aggregate events, not unique users. Never send a URL or form content.
(() => {
  const counted=new Set();
  window.seoryuCount=(event,channel) => {
    try {
      const query = new URLSearchParams(location.search);
      if (location.origin !== 'https://grand-raindrop-d7f7de.netlify.app' ||
          navigator.webdriver || navigator.globalPrivacyControl || ['1','yes'].includes(navigator.doNotTrack)
          || query.getAll('analytics').includes('off') || query.getAll('preview').includes('1')
          || counted.has(event) || (!['tool','web','guide'].includes(channel) && !(channel==='ai'&&['plan_view','self_open','plan_continue'].includes(event)))
          || !['plan_view','self_open','plan_continue','guide_view','guide_continue','preset_view','preset_applied','preset_receipt'].includes(event)) return;
      if (document.prerendering || document.visibilityState !== 'visible') {
        document.addEventListener('visibilitychange', () => window.seoryuCount(event,channel), {once:true});
        return;
      }
      counted.add(event);
      void fetch('https://seoryu-daerinim.daeriseo.chatgpt.site/api/intake-metrics', {
        method:'POST', credentials:'omit', referrerPolicy:'no-referrer', keepalive:true,
        headers:{'Content-Type':'text/plain'},body:event+'|'+channel
      }).catch(()=>{});
    } catch { /* Analytics are optional. */ }
  };
})();
