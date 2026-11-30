(() => {
  const labels = { lexical:'词法',time:'时间',graph:'关系',profile:'画像' }
  const scopes = { global:'全部记忆',personal:'个人知识' }

  function summary(counts) {
    return Object.entries(labels).map(([arm,label])=>label + ' ' + (counts?.[arm] ?? 0)).join(' · ')
  }

  function render(container, run, scopeLabel) {
    container.replaceChildren()
    if (!run) {
      container.textContent = '此条记录没有保存召回参数。'
      return
    }
    const { scope,lexical,time,graph,profiles } = run
    const scopeName = scopeLabel || scopes[scope.kind] ||
      [scope.workspace_id,scope.project_id,scope.context_id].filter(Boolean).join(' / ')
    const retry = lexical.retry
    const rows = [
      ['检索范围',scopeName],
      ['词法匹配',lexical.algorithm==='bm25f' ? 'BM25F' : '基础词法'],
      ['弱命中补查',retry ? '已触发 · 「' + retry.query + '」 · 补查返回 ' + retry.returned + ' 条'
        : lexical.weak_retry ? '已启用 · 本次未触发' : '已关闭'],
      ['时间条件',[time.recent && '优先最近收录',time.version && '版本 ' + time.version,
        time.as_of && '业务时点 ' + time.as_of,time.updated_after && '更新起点 ' + time.updated_after].filter(Boolean).join(' · ') || '无'],
      ['关系扩散',graph.enabled ? '最多 ' + graph.max_hops + ' 跳' : '已关闭'],
      ['画像提示',profiles.enabled ? '已启用' : '已关闭']
    ]
    const list = document.createElement('dl')
    for (const [name,value] of rows) {
      const term = document.createElement('dt')
      term.textContent = name
      const description = document.createElement('dd')
      description.textContent = value || '已选范围'
      list.append(term,description)
    }
    container.append(list)
  }
  globalThis.NebulaRecallDetails = Object.freeze({ summary,render })
})()
