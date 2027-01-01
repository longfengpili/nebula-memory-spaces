const limit=50

export function navigationStats(row){
  if(row.navigation_stats)return row.navigation_stats
  const events=row.navigation??[]
  // 旧快照恰好满窗时，无法判定是否丢过更早的阅读。
  return {
    source_reads:events.filter(event=>event.action==='source').length||null,
    ...(events.length>=limit?{source_reads_lower_bound:true}:{})
  }
}

export function appendNavigation(row,action,count){
  const events=row.navigation??[]
  const stats={...navigationStats(row)}
  // 一次原文请求算一次阅读，count 是本次返回的条目数。
  if(action==='source')stats.source_reads=(stats.source_reads??0)+1
  if(events.length>=limit)stats.navigation_truncated=true
  row.navigation_stats=stats
  row.navigation=[...events.slice(1-limit),{action,count,at:new Date().toISOString()}]
}
