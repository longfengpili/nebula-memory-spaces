import { profileRecommendationTask } from './profiles/profile-recommendations.mjs'
import { inspectionTaskTypes } from './relation-ai-jobs.mjs'

// 本机 HTTP 入口核验实例授权后，在同一队列中执行操作。
export function runInstanceInspection(service, maintenance, operation, input) {
  if (operation==='status') {
    const result = maintenance.inspectorStatus()
    for (const kind of ['profile','promotion']) {
      result.pending_review += service.memoryReviewQueue({kind}).items.filter(item=>item.kind===kind).length
    }
    return result
  }
  if (operation==='claim') {
    const { capabilities } = input
    if (capabilities !== undefined && (!Array.isArray(capabilities) || !capabilities.length ||
        capabilities.some(task=>!inspectionTaskTypes.includes(task)))) throw new Error('巡检任务类型无效')
    const profiles = capabilities?.some(task=>task===profileRecommendationTask || task.startsWith('promote_')) ? service.profileRecommendations : undefined
    return {job:maintenance.claimAiInstance(Date.now(),profiles,capabilities)}
  }
  return maintenance.finishAiInstance(input,Date.now(),service.profileRecommendations)
}
