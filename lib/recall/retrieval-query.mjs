import tokens from '../../memory/tokenize.cjs'

const { normalizeText } = tokens

// 只收录稳定的业务同义词。具体项目的别名仍跟随已登记的记忆条目。
const aliases = [
  { pattern:/(?<![a-z0-9])d1\s*留存|次留(?!存)/gi, to:'次日留存' },
  { pattern:/(?<![a-z0-9])d7\s*留存/gi, to:'七日留存' },
  { pattern:/漏斗分母/g, to:'漏斗 分母' },
  { pattern:/第一次通关/g, to:'首次通关' }
]
const sourceRef = /\bs\d{6}(?:\s*\/\s*v\d+)?\b/gi
const wantsFile = /下载|原件|源文件|源\s*sql|原始\s*(?:ddl|sql|文件|截图|附件|文档)|\.(?:sql|pdf|md|csv|xlsx|json|png)(?:$|\s)/i
const method = /使用边界|使用说明|操作说明|方法|原理|指南|输入检查|定义框架|如何使用|(?:怎么|如何|怎样)(?:区分|识别|判断|验证|设计|处理)/
const business = /漏斗|分母|口径|次留|留存|指标定义|怎么(?:算|计算)/
const questionFiller = /(?:请问|帮我找|帮我查|查一下|搜一下|想知道)|(?:是)?(?:怎么|如何|怎样)(?:算|计算|统计|定义)(?:的)?[?？。]*$/g
const analysisQuestion = /^(?:如何|怎么|怎样)(?:进行|开展|做)\s*(.{2,}?)\s*分析$/

export const withoutSourceRefs = text => text.replace(sourceRef, ref => ' '.repeat(ref.length))

export function understandQuery(value) {
  if (typeof value !== 'string') return value
  const text = normalizeText(value)
  const refs = [...new Set(text.match(sourceRef) ?? [])].map(ref => {
    const [id, version] = ref.replace(/\s/g, '').split('/')
    return { id:id.toUpperCase(), version }
  })
  const funnel = /注册/.test(text) && /通关/.test(text) && /流失|转化|到达|到第/.test(text)
  const intent = refs.length || wantsFile.test(text) ? 'source' : method.test(text) ? 'method'
    : business.test(text) || funnel ? 'definition' : 'general'
  const core = text.replace(questionFiller, '').replace(intent === 'source'
    ? /下载|原始|原件|源文件|查看|打开|检索|的(?=\s|$)/g : /(?:查看|搜索|检索)(?=\s)/g, ' ')
    .replace(/[?？。]+$/g, '').replace(/\s+/g, ' ').trim()
  const substitutions = []
  let expanded = core
  for (const { pattern, to } of aliases) {
    expanded = expanded.replace(pattern, from => {
      if (!substitutions.some(item => item.from === from && item.to === to)) substitutions.push({ from, to })
      return to
    })
  }
  const variants = [{ text:core }]
  if (expanded !== core) variants.push({ text:expanded, substitutions })
  const topic = expanded.match(analysisQuestion)?.[1].trim()
  if (topic) variants.push({ text:topic, rewrite:'提取主题：' + topic })
  if (funnel) variants.push({ text:'注册同期群 关卡漏斗', rewrite:'注册到通关的流失 → 注册同期群关卡漏斗' })
  else if (core === '关卡漏斗') variants.push({ text:'行为漏斗', rewrite:'关联主题：行为漏斗' })
  const preciseMetric = /^(?:次日留存|七日留存)(?:率)?$/.test(expanded) &&
    /(?:怎么|如何|怎样)(?:算|计算|统计|定义)/.test(text)
  return { text, intent, refs, variants, aliases:substitutions, preciseMetric,
    required:funnel ? [['注册'], ['通关','关卡'], ['漏斗','流失','转化']] : [] }
}

export function weakQueryVariants(plan) {
  if (plan.refs.length || plan.preciseMetric || /[a-z0-9]+[._+#/-][a-z0-9]+/i.test(plan.text)) return []
  const question = plan.text
  if (/(?:两个|两组|两样本|双组|2组)/.test(question) && /均值|平均值/.test(question) &&
      /比较|对比|差异/.test(question) && /实验|试验|检验/.test(question) && /参数|准备|样本|收集/.test(question)) {
    return ['样本量估算','样本量输入'].map(text=>({
      text,rewrite:'弱命中补查：两组均值比较 · ' + text,required:[['均值','平均值']],intent:'method'
    }))
  }
  return []
}

export function weakRetrySummary(attempts, returned, added) {
  const last = attempts.at(-1)
  return { query:last.text,queries:attempts.map(attempt=>attempt.text),reason:last.rewrite,returned,added }
}

export function recallExperiment(value=process.env.NEBULA_RECALL_EXPERIMENT) {
  return { bm25f:value === 'bm25f' || value === 'combined', weakRetry:value === 'weak-retry' || value === 'combined' }
}

export function querySummary({ intent, aliases, variants, understanding }) {
  const rewrites = variants.flatMap(item => item.rewrite ? [item.rewrite] : [])
  if(understanding) return { intent, aliases, rewrites, ...understanding }
  return intent === 'general' && !aliases.length && !rewrites.length ? undefined : { intent, aliases, rewrites }
}
