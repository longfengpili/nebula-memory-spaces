import fs from 'node:fs'

const template = new URL('../../panel.html', import.meta.url)
const style = new URL('./home.css', import.meta.url)
// 保留首页单脚本的初始化顺序，让离线包和嵌入面板继续使用同一个 HTTP 响应。
const scripts = ['runtime.js', 'recall.js', 'records.js', 'pipeline.js', 'galaxy.js', 'board.js', 'main.js']
  .map(file => new URL(file, import.meta.url))

export function readHomePanel() {
  return fs.readFileSync(template, 'utf8')
    .replace('/* HOME_STYLE */', () => fs.readFileSync(style, 'utf8'))
    .replace('/* HOME_SCRIPT */', () => scripts.map(file => fs.readFileSync(file, 'utf8')).join('\n'))
}

export function homePanelMtime() {
  return Math.max(...[template, style, ...scripts].map(file => fs.statSync(file).mtimeMs))
}
