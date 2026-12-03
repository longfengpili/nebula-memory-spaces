'use strict'

function archiveFileUrl(id, index, inline = false) {
  const file = '/api/sources/' + encodeURIComponent(id) + '/files/' + encodeURIComponent(index)
  return inline ? file + '?inline=image' : file
}

function renderMemoryMarkdown(target, data, { id = data.archive_id, title, onBlock } = {}) {
  const text = data.text ?? ''
  if (data.format === 'text') {
    target.classList.remove('markdown-document')
    target.textContent = text
    return
  }
  target.classList.add('markdown-document')

  const directory = data.primary_name?.split('/').slice(0, -1).join('/')
  const files = new Map((id && data.primary_name ? data.files ?? [] : []).map(file => [file.name, file.index]))
  const imageExtension = /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i
  const destination = raw => {
    const path = raw.replace(/^<|>$/g, '')
    try {
      const decoded = decodeURIComponent(path)
      if (data.reference_links && Object.hasOwn(data.reference_links, decoded)) {
        return { url:'/memories?' + new URLSearchParams({ memory:data.reference_links[decoded] }) }
      }
      const name = decoded.replace(/^\.\//, '')
      const key = directory ? directory + '/' + name : name
      if (files.has(key)) return { url:archiveFileUrl(id, files.get(key)), image:imageExtension.test(name)
        ? archiveFileUrl(id, files.get(key), true) : undefined }
      if (path.startsWith('/memories?')) {
        const link = new URL(path, location.origin)
        if (link.searchParams.get('memory')) return { url:link.pathname + link.search }
      }
      if (/^https?:\/\//i.test(path)) return { url:new URL(path).href }
    } catch { /* 无法解析的目标以文本显示 */ }
    return {}
  }

  const element = (tag, content) => {
    const node = document.createElement(tag)
    if (content !== undefined) node.textContent = content
    return node
  }
  const math = (formula, raw, displayMode = false) => {
    const node = element(displayMode ? 'div' : 'span')
    if (displayMode) node.className = 'memory-math-block'
    if (typeof katex !== 'undefined' && formula.length <= 8000) {
      try {
        katex.render(formula, node, { output:'mathml', displayMode, trust:false, strict:'ignore', maxSize:20 })
        return node
      } catch { /* 公式无法渲染时仍可阅读原文。 */ }
    }
    node.textContent = raw
    return node
  }
  const inlinePattern = new RegExp([
    /(?<code>\x60+)(?<codeText>.+?)\k<code>/,
    /(?<image>!?)\[(?<label>[^\]\n]*)\]\((?<path><[^>\n]+>|[^()\s]+)(?:\s+"[^"\n]*")?\)/,
    /(?<!\\)\\\((?<bracketMath>[^\x60]+?)\\\)/,
    /(?<![\\$])\$(?![\s$])(?<dollarMath>(?:\\.|[^$\\\n\x60])+?)(?<!\s)\$(?![\d$])/,
    /(?<marker>\*\*|~~|\*)(?<inner>\S(?:.*?\S)?)\k<marker>/,
    /(?<![A-Za-z0-9_])(?<underscore>__?)(?!_)(?<underscoreInner>\S(?:.*?\S)?)\k<underscore>(?![A-Za-z0-9_])/
  ].map(pattern => pattern.source).join('|'), 'g')
  const appendInline = (parent, value, depth = 0) => {
    if (depth >= 8) { parent.append(value); return }
    let cursor = 0
    for (const match of value.matchAll(inlinePattern)) {
      parent.append(value.slice(cursor, match.index))
      const { code, codeText, image, label, path, marker, inner, underscore, underscoreInner, bracketMath, dollarMath } = match.groups
      if (code) parent.append(element('code', codeText))
      else if (path) {
        const { url, image: preview } = destination(path)
        if (image && preview) {
          const img = element('img')
          img.alt = label
          img.loading = 'lazy'
          img.src = preview
          parent.append(img)
        } else if (!image && url) {
          const link = element('a', label)
          link.href = url
          if (/^https?:/.test(url)) {
            link.target = '_blank'
            link.rel = 'noopener noreferrer'
          }
          parent.append(link)
        } else parent.append(label || match[0])
      } else if (bracketMath !== undefined || dollarMath !== undefined) {
        parent.append(math(bracketMath ?? dollarMath, match[0]))
      } else {
        const emphasis = marker ?? underscore
        const tag = emphasis === '~~' ? 'del' : emphasis.length === 2 ? 'strong' : 'em'
        const node = element(tag)
        appendInline(node, inner ?? underscoreInner, depth + 1)
        parent.append(node)
      }
      cursor = match.index + match[0].length
    }
    parent.append(value.slice(cursor))
  }

  const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/
  const fence = /^ {0,3}(\x60{3,}|~{3,})/
  const item = /^( *)([-+*]|\d{1,9}[.)]) +(.+)$/
  const rule = /^ {0,3}(?:\*(?: *\*){2,}|-(?: *-){2,}|_(?: *_){2,}) *$/
  const quote = /^ {0,3}> ?/
  const mathOpen = /^ {0,3}(?:(\$\$|\\\[)(.*)|(\[)\s*)$/
  function findMathBlock(lines, start) {
    const opening = mathOpen.exec(lines[start])
    if (!opening) return
    const legacy = Boolean(opening[3])
    const close = legacy ? ']' : opening[1] === '$$' ? '$$' : '\\]'
    let formula = opening[2]?.trim() ?? ''
    for (let end = start; end < lines.length && formula.length <= 8000; end++) {
      const part = end === start ? formula : lines[end].trim()
      if (legacy ? part === close : part.endsWith(close)) {
        if (end === start) formula = ''
        formula += part.slice(0, -close.length)
        if (!formula.trim() || (legacy && !/\\[a-z]+|[=^_+*/<>±×−÷∑√≤≥]/i.test(formula))) return
        // 旧资料里的百分号是显示内容，LaTeX 会把裸百分号当注释。
        if (legacy) formula = formula.replace(/(?<!\\)%/g, '\\%')
        return { formula, end }
      }
      if (end === start) continue
      if (fence.test(part) || heading.test(part) || mathOpen.test(part)) return
      formula += '\n' + part
    }
  }
  const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'))
  const table = (line, next) => line.includes('|') && next?.includes('|') &&
    cells(line).length === cells(next).length && cells(next).every(cell => /^:?-{3,}:?$/.test(cell))
  const isBlock = (line, next) => heading.test(line) || fence.test(line) || item.test(line) ||
    rule.test(line) || quote.test(line) || mathOpen.test(line) || table(line, next)
  const formatted = (tag, value) => {
    const node = element(tag)
    appendInline(node, value)
    return node
  }

  const blocks = (parent, lines, depth = 0) => {
    if (depth >= 12) { parent.append(element('p', lines.join('\n'))); return }
    let i = 0
    while (i < lines.length) {
      const start = i
      const line = lines[i++]
      if (!line.trim()) continue
      const previousNode = onBlock && depth === 0 ? parent.lastChild : null
      const opening = fence.exec(line)
      const section = heading.exec(line)
      const firstItem = item.exec(line)
      const formula = findMathBlock(lines, i - 1)
      if (opening) {
        const codeLines = []
        const closing = new RegExp('^ {0,3}' + opening[1][0] + '{' + opening[1].length + ',}\\s*$')
        while (i < lines.length && !closing.test(lines[i])) codeLines.push(lines[i++])
        if (i < lines.length) i++
        const pre = element('pre')
        pre.append(element('code', codeLines.join('\n')))
        parent.append(pre)
      } else if (formula) {
        parent.append(math(formula.formula, lines.slice(i - 1, formula.end + 1).join('\n'), true))
        i = formula.end + 1
      } else if (section) {
        if (section[1] !== '#' || section[2] !== title || parent.childNodes.length) {
          parent.append(formatted('h' + section[1].length, section[2]))
        }
      } else if (rule.test(line)) parent.append(element('hr'))
      else if (quote.test(line)) {
        const quotes = [line.replace(quote, '')]
        while (i < lines.length && quote.test(lines[i])) quotes.push(lines[i++].replace(quote, ''))
        const block = element('blockquote')
        blocks(block, quotes, depth + 1)
        parent.append(block)
      } else if (firstItem) {
        const indent = firstItem[1].length
        const isOrdered = /^\d/.test(firstItem[2])
        const list = element(isOrdered ? 'ol' : 'ul')
        if (isOrdered) list.start = parseInt(firstItem[2], 10)
        let entry = firstItem
        while (entry && entry[1].length === indent && /^\d/.test(entry[2]) === isOrdered && !rule.test(lines[i - 1])) {
          const li = element('li')
          const content = [entry[3]]
          while (i < lines.length && lines[i].match(/^ */)[0].length > indent && lines[i].trim()) {
            content.push(lines[i++].slice(indent + 1))
          }
          if (content.length === 1) appendInline(li, content[0])
          else blocks(li, content, depth + 1)
          list.append(li)
          entry = item.exec(lines[i] ?? '')
          if (!entry || entry[1].length !== indent || /^\d/.test(entry[2]) !== isOrdered || rule.test(lines[i])) break
          i++
        }
        parent.append(list)
      } else if (table(line, lines[i])) {
        const header = cells(line)
        const grid = element('table')
        const row = (values, tag) => {
          const tr = element('tr')
          header.forEach((_, index) => tr.append(formatted(tag, values[index] ?? '')))
          return tr
        }
        const head = element('thead')
        head.append(row(header, 'th'))
        const body = element('tbody')
        ++i
        while (i < lines.length && lines[i].includes('|') && !heading.test(lines[i])) {
          body.append(row(cells(lines[i++]), 'td'))
        }
        grid.append(head, body)
        parent.append(grid)
      } else {
        const paragraph = [line]
        while (i < lines.length && lines[i].trim() && !isBlock(lines[i], lines[i + 1])) paragraph.push(lines[i++])
        const node = element('p')
        paragraph.forEach((part, index) => {
          appendInline(node, part.trimEnd())
          if (index < paragraph.length - 1) node.append(part.endsWith('  ') ? element('br') : '\n')
        })
        parent.append(node)
      }
      if (onBlock && depth === 0 && parent.lastChild !== previousNode) {
        onBlock(parent.lastChild, lines.slice(start, i).join('\n'))
      }
    }
  }

  const content = document.createDocumentFragment()
  blocks(content, text.replace(/^\uFEFF/, '').split(/\r?\n/))
  target.replaceChildren(content)
}
