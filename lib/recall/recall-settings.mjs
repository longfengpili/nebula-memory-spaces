import { recallExperiment } from './retrieval-query.mjs'
import { defaultScoring, scoringSettings } from './recall-scoring.mjs'

export const scopedGraphWeights = Object.freeze({ source:.44, reference:.38, same:.32, update:.27, difference:.24, related:.14 })

export const defaultRecallSettings = Object.freeze({
  bm25f:false, weak_retry:false, recent:false, graph:true, graph_hops:2, profiles:true, scoring:defaultScoring
})

export function readRecallSettings(service) {
  const saved = service.configRecord('recall-settings','current')
  if (saved) return { ...defaultRecallSettings,...saved,scoring:scoringSettings(saved.scoring) }
  const { bm25f, weakRetry } = recallExperiment()
  return { ...defaultRecallSettings, bm25f, weak_retry:weakRetry }
}

export function saveRecallSettings(service, input) {
  const settings = {}
  for (const [name,value] of Object.entries(defaultRecallSettings)) {
    if (name==='scoring') {
      settings.scoring=scoringSettings(input.scoring)
      continue
    }
    if (typeof value === 'boolean' ? typeof input[name] !== 'boolean' : ![1,2].includes(input[name])) {
      throw new Error('四路召回设置无效：' + name)
    }
    settings[name] = input[name]
  }
  const previous=readRecallSettings(service)
  for(const name of ['universal','understand','inherit','rerank']){
    if(input[name]!==undefined && typeof input[name]!=='boolean')throw new Error('通用召回设置无效')
    if(input[name]!==undefined || previous[name]!==undefined) settings[name]=input[name]??previous[name]
  }
  service.saveConfigRecord('recall-settings','current',settings,{replace:true})
  return settings
}

export function describeRecallRun(settings, scope, { intent, updated_after, analysis, hybrid=true, hops=settings.graph_hops } = {}) {
  return {
    scope,
    scoring:settings.scoring ?? defaultScoring,
    lexical:{ algorithm:settings.bm25f ? 'bm25f' : 'classic', weak_retry:settings.weak_retry,
      retry:analysis?.weak_retry ?? null },
    time:{ recent:Boolean(hybrid && intent?.recent), version:intent?.version || null,
      as_of:intent?.as_of || null, ...(intent?.known_at ? {known_at:intent.known_at} : {}), updated_after:updated_after || null },
    graph:{ enabled:hybrid && settings.graph, max_hops:hybrid && settings.graph ? hops : 0 },
    profiles:{ enabled:hybrid && settings.profiles }
  }
}
