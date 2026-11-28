import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function node(tag) {
  return {
    tag, childNodes:[], classList:{ add() {}, remove() {} },
    append(...children) { this.childNodes.push(...children) },
    replaceChildren(...children) { this.childNodes = children },
    set textContent(text) { this.childNodes = [text] },
    get textContent() { return this.childNodes.map(child => child.textContent ?? child).join('') }
  }
}

const vendor = fs.readFileSync(new URL('../lib/vendor/katex/katex.min.js', import.meta.url), 'utf8')
const source = fs.readFileSync(new URL('../lib/memory-markdown.js', import.meta.url), 'utf8')
const { katex } = vm.runInNewContext(vendor + '\n globalThis')
function render(text, format) {
  const target = node('article')
  vm.runInNewContext(source + '\nrenderMemoryMarkdown(target, data)', {
    target, data:{ text, format },
    document:{ createElement:node, createDocumentFragment:() => node('fragment') },
    katex:{ render: (formula, output, options) => { output.mathml = katex.renderToString(formula, options) } }
  })
  return target
}

function descendants(element) {
  return [element, ...element.childNodes.filter(child => typeof child !== 'string').flatMap(descendants)]
}

test('记忆正文渲染标准公式与旧资料的独立方括号公式', () => {
  const text = [
    String.raw`行内 $x_i^2$ 和 \(\sqrt{y}\)。`,
    String.raw`$$\sum_{i=1}^{n}x_i$$`,
    String.raw`\[`, String.raw`\frac{x}{y}`, String.raw`\]`,
    '[', String.raw`CR_i=\frac{N_i}{N_{i-1}}\times100%`, ']'
  ].join('\n')
  const formulas = descendants(render(text)).map(element => element.mathml).filter(Boolean)
  assert.equal(formulas.length, 5)
  assert.equal(formulas.filter(math => math.includes('display="block"')).length, 3)
  for (const tag of ['<msubsup>', '<msqrt>', '<mfrac>']) assert.ok(formulas.some(math => math.includes(tag)))
})

test('代码、金额、普通括号和无效公式保留原文', () => {
  const text = ['金额 $20 和 $30。代码：`$x$`。', '普通行内公式 $x$',
    '~~~', '$$x^2$$', '~~~', '[', '普通括号内容', ']', String.raw`$$\notamathcommand$$`].join('\n')
  const rendered = render(text)
  const tags = descendants(rendered)
  assert.equal(tags.filter(element => element.mathml).length, 1)
  assert.deepEqual(tags.filter(element => element.tag === 'code').map(element => element.textContent), ['$x$', '$$x^2$$'])
  assert.ok(rendered.textContent.includes('金额 $20 和 $30。'))
  assert.ok(rendered.textContent.includes('普通括号内容'))
  assert.ok(rendered.textContent.includes(String.raw`$$\notamathcommand$$`))
  assert.ok(render('$x$', 'text').textContent.includes('$x$'))
})

test('字段名中的下划线保留，独立的下划线仍可标记强调', () => {
  const text = '使用 user_id、register_time、level_pass_1、raw__count，并核对 _说明_ 和 __加粗__。'
  const rendered = render(text)
  assert.equal(rendered.textContent, '使用 user_id、register_time、level_pass_1、raw__count，并核对 说明 和 加粗。')
  const emphasis = descendants(rendered).filter(element => ['em', 'strong'].includes(element.tag))
  assert.deepEqual(emphasis.map(element => [element.tag, element.textContent]), [['em', '说明'], ['strong', '加粗']])
})
