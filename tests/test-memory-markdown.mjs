import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function node(tag) {
  return {
    tag, childNodes:[], classList:{ add() {}, remove() {} },
    get lastChild() { return this.childNodes.at(-1) ?? null },
    append(...children) { this.childNodes.push(...children) },
    replaceChildren(...children) { this.childNodes = children },
    set textContent(text) { this.childNodes = [text] },
    get textContent() { return this.childNodes.map(child => child.textContent ?? child).join('') }
  }
}

const vendor = fs.readFileSync(new URL('../web/vendor/katex/katex.min.js', import.meta.url), 'utf8')
const source = fs.readFileSync(new URL('../web/shared/memory-markdown.js', import.meta.url), 'utf8')
const { katex } = vm.runInNewContext(vendor + '\n globalThis')
function render(text, format, onBlock) {
  const target = node('article')
  vm.runInNewContext(source + '\nrenderMemoryMarkdown(target, data, { onBlock })', {
    target, data:{ text, format }, onBlock,
    document:{ createElement:node, createDocumentFragment:() => node('fragment') },
    katex:{ render: (formula, output, options) => { output.mathml = katex.renderToString(formula, options) } }
  })
  return target
}

function descendants(element) {
  return [element, ...element.childNodes.filter(child => typeof child !== 'string').flatMap(descendants)]
}

test('历史首版在检索时版本栏直接展示适用范围引文和正文', async () => {
  const script = fs.readFileSync(new URL('../web/shared/memory-revision-view.js', import.meta.url), 'utf8')
  const context = { formatNebulaTime:() => '', document:{
    createElement:tag => Object.assign(node(tag), { setAttribute() {} }),
    createDocumentFragment:() => node('fragment')
  } }
  vm.runInNewContext(source + '\n' + script, context)
  const container = node('section')
  const revision = { version:1, snapshot:{ scope:'漏斗业务', body:'匹配专用词' } }
  const view = context.createMemoryRevisionView(container, async () => ({ revision, previous:null }))
  view.reset({ id:'fixture', history_revision_id:'old', scope:'修改后的范围' }, new AbortController().signal)
  await view.load()
  const headers = descendants(container).filter(item => item.tag === 'header')
  assert.match(headers[1].textContent, /检索时版本.*适用范围.*漏斗业务/)
  assert.match(container.textContent, /匹配专用词/)
  assert.doesNotMatch(container.textContent, /修改后的范围/)
})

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

test('修订对比取得标题、列表、表格和多行代码各自完整的 Markdown 源文', () => {
  const blocks = [
    ['h2', '## 示例'],
    ['ul', '- **旧口径**\n- 第二条'],
    ['table', '| 表头 |\n| --- |\n| 旧值 |'],
    ['pre', '~~~sql\nSELECT 1;\n\nSELECT 2;\n~~~']
  ]
  const captured = []
  render(blocks.map(([,text])=>text).join('\n\n'), undefined,
    (element,source)=>captured.push([element.tag,source]))
  assert.deepEqual(captured,blocks)
})
