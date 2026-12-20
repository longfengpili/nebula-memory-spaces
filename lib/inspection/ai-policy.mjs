import { AsyncLocalStorage } from 'node:async_hooks'
import { checkScope } from './inspection-model-provider.mjs'

export const background = new AsyncLocalStorage()
export const policyDefaults = {
  pause_all:false, background:true, reserve:0, limits:{}, enhance:false, enhance_backlog:false,
  enhance_memory:true, enhance_profiles:false, enhance_archives:false, enhance_feedback:true, enhance_limit:50
}
const features=['relations','profiles','project_upgrades','personal_upgrades','capture_comparison','enhance',
  'wiki_generate','wiki_inspect','wiki_recall','manual_description']
export function featureOf(task) {
  if (task==='recall_describe') return background.getStore()==='enhance'?'enhance':'manual_description'
  if (task.startsWith('recall_')) return 'wiki_recall'
  if (task==='project_directory'||task==='directory_wiki') return 'wiki_generate'
  if (task.startsWith('directory_')) return 'wiki_inspect'
  return ({recommend_profile:'profiles',promote_workspace:'project_upgrades',promote_personal:'personal_upgrades',capture_comparison:'capture_comparison'})[task]??'relations'
}
const validLimit=n=>Number.isInteger(n)&&n>=0&&n<=9999
export function patchPolicy(old,patch) {
  if (!patch||typeof patch!=='object'||Array.isArray(patch)) throw new Error('模型策略无效')
  for(const [key,value] of Object.entries(patch)){
    if(!Object.hasOwn(policyDefaults,key))throw new Error('未知模型策略')
    if(key==='limits'){
      if(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).some(([f,v])=>!features.includes(f)||!validLimit(v)))throw new Error('功能限额无效')
    }else if(typeof policyDefaults[key]==='boolean'?typeof value!=='boolean':!validLimit(value))throw new Error('模型策略值无效')
  }
  return {...old,...patch,limits:{...old.limits,...patch.limits}}
}

export function blockReason(config,feature,automatic,counts={}){
  const {policy,daily_limit}=config
  if(policy.pause_all || automatic&&!policy.background)return 'paused'
  if(automatic&&feature==='enhance'&&!policy.enhance)return 'disabled'
  const limit=feature==='enhance'?policy.enhance_limit:policy.limits[feature]
  if(daily_limit>0 && (counts.total??0)>=daily_limit-(automatic?policy.reserve:0))return 'budget'
  if(limit>0 && (counts[feature]??0)>=limit)return 'budget'
}

// 管理界面的有效状态由服务端计算，保持“已勾选”与“允许执行”分离。
export function aiFeatures(config,status,{scope,wiki,enabledHere,automatic,universal}){
  const {policy}=config
  const entries=features.map(name=>{
    const patrol=features.indexOf(name)<4
    const auto=patrol||name==='wiki_inspect'||name==='enhance'
    const enabled=patrol?config[name]:({capture_comparison:config.capture_comparison,enhance:policy.enhance,
      manual_description:true,wiki_generate:true,wiki_inspect:wiki.inspection,wiki_recall:wiki.enabled})[name]
    const reason=!enabled?'disabled':!config.model_configured?'unconfigured':
      scope&&!checkScope({scope},config.scopes)?'out_of_scope':
      (name==='enhance'||name==='manual_description')&&!universal?'recall_disabled':
      patrol&&(!automatic||!config.enabled)?'queue_disabled':
      (name==='wiki_inspect'||name==='wiki_recall')&&(!wiki.enabled||!enabledHere)?'wiki_disabled':
      status.paused_reason?'paused':blockReason(config,name,auto,status.usage)
    return [name,{enabled:Boolean(enabled),effective:!reason,reason:reason??null}]
  })
  return Object.fromEntries(entries)
}
