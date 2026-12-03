import fs from 'node:fs'

const pages = [['/', '首页'], ['/memories', '记忆总览'], ['/memory-profiles', '画像管理'], ['/memory-reviews', '记忆审核'], ['/memory-settings', '设置']]
const statusMarkup = new URL('./engine-status.html', import.meta.url)
const statusStyle = new URL('./engine-status.css', import.meta.url)
const statusScript = new URL('./engine-status.js', import.meta.url)

export function siteNavigationMtime() {
  return Math.max(...[new URL(import.meta.url), statusMarkup, statusStyle, statusScript]
    .map(file => fs.statSync(file).mtimeMs))
}

const style = `
:root{--site-ground:#131b30;--site-panel:#202d46;--site-ink:#edf1f7;--site-muted:#b4c1d5;--site-focus:#83c9ef;
  --site-font:"Microsoft YaHei","PingFang SC","Segoe UI",system-ui,sans-serif}
.site-document :is(.profile-body,.review-body,.comparison section) p,.memory-dialog #detail-body p{max-inline-size:42em;overflow-wrap:anywhere}
.site-header{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:12px;
  min-height:58px;padding:6px 14px;background:#101d30;border-bottom:1px solid #2b405b;
  color:#e4edf8;font:14px/1.4 "Microsoft YaHei","Segoe UI",system-ui,sans-serif}
.site-brand{display:flex;align-items:center;gap:8px;font-weight:700;white-space:nowrap}
.site-brand img{display:block;width:22px;height:22px}
.site-brand-note{font:12px Consolas,monospace;color:#afc2d8}
.site-nav{display:flex;align-items:center;gap:16px}
.site-nav a{box-sizing:border-box;display:flex;align-items:center;justify-content:center;min-height:44px;
  padding:0 8px;border-bottom:2px solid transparent;color:#b6c7da;font:inherit;font-weight:600;
  text-decoration:none;white-space:nowrap}
.site-nav a:hover{color:#e4edf8;border-bottom-color:#526982}
.site-nav a[aria-current=page]{color:var(--site-focus);border-bottom-color:var(--site-focus)}
.site-nav a:focus-visible{outline:2px solid var(--site-focus);outline-offset:1px}
@media(max-width:620px){
  .site-header{flex-wrap:wrap;gap:4px;padding:6px 12px}
  .site-brand-note{display:none}
  .site-nav{width:100%;gap:2px}
  .site-nav a{flex:1 1 auto;padding:0 2px}
}
@media(max-width:360px){
  .site-nav{flex-wrap:wrap}
  .site-nav a{min-height:36px}
}
`

export function includeSiteNavigation(html, current) {
  const engineState = '<span class="site-engine-state" aria-label="引擎版本与模式"><span id="tb-ver">v—</span><span id="tb-mode" class="badge local">local</span></span>'
  const links = pages.map(([url, label]) => {
    const active = current === url ? ' aria-current="page"' : ''
    const embedded = current === '/' && url !== '/' ?
      ' rel="noopener" onclick="if (window.self !== window.top) this.target = \'_blank\'"' : ''
    return `<a href="${url}"${active}${embedded}>${label}</a>`
  }).join('')
  return html.replace('</head>', '<script src="/assets/memory-api.js"></script></head>')
    .replace('/* SITE_NAVIGATION_STYLE */', () => style + fs.readFileSync(statusStyle, 'utf8'))
    .replace('<!-- ENGINE_STATUS -->', () => fs.readFileSync(statusMarkup, 'utf8') +
      '<script src="/assets/engine-status.js"></script>')
    .replace('<!-- SITE_NAVIGATION -->', () => `<header class="site-header">
  <div class="site-brand"><img src="/icon.svg" alt="">记忆星域 <span class="site-brand-note">NEBULA MEMORY SPACES</span>${engineState}</div>
  <nav class="site-nav" aria-label="页面导航">${links}</nav>
</header>`)
}
