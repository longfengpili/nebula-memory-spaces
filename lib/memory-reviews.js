(() => {
  const byId=id=>document.getElementById(id)
  const workspace=byId('review-workspace'), project=byId('review-project'), state=byId('review-state'), kind=byId('review-kind')
  const queue=byId('review-queue'), detail=byId('review-detail'), status=byId('review-status')
  const dialog=byId('review-confirm'), decision=byId('review-decision')
  const initial=new URLSearchParams(location.search)
  const states={pending:'待处理',review_failed:'审核未通过',confirmed:'已收录',rejected:'未收录',superseded:'已替代'}
  const reviewChannels={web:'网页手动审核',api:'API 审核'}
  const kinds={project:'项目候选',conflict:'口径冲突',company:'空间候选'}
  const stamp=item=>item.conflict_resolved_at ?? item.review_decided_at ?? item.superseded_at ?? item.confirmed_at ?? item.created_at
  const date=value=>Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN') : ''
  let generation=0, workspaceRequest=0, items=[], selected, action

  function node(tag,text,css) {
    const element=document.createElement(tag)
    if (text!=null) element.textContent=text
    if (css) element.className=css
    return element
  }
  function button(label,run,css) {
    const element=node('button',label,css)
    element.type='button'
    element.addEventListener('click',run)
    return element
  }
  async function api(operation,args={},write=false) {
    const response=await fetch(nebulaMemoryRequest(operation,args,write),write?{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args),cache:'no-store'
    }:{cache:'no-store'})
    const value=await response.json()
    if (!response.ok) throw Error(value.error ?? '星域暂不可用')
    return value
  }

  const relationNames={issues:'未解决问题',candidates:'待确认候选'}
  const relationGroup=byId('review-relation-group')
  const relationUpdates=typeof BroadcastChannel==='function' ? new BroadcastChannel('nebula-relation-maintenance') : null
  const relationGroups=Object.keys(relationNames)
  let relationItems={}, selectedRelation

  function relationScope() {
    const query={workspace_id:workspace.value||undefined,project_id:project.value||undefined}
    const label=workspace.value ? [workspace.selectedOptions[0]?.text,project.value && project.selectedOptions[0]?.text]
      .filter(Boolean).join(' / ') : '全局（含无归属）'
    return {query,label}
  }

  function visibleRelationGroups() {
    if(kind.value==='relations') return relationGroup.value ? [relationGroup.value] : relationGroups
    return kind.value==='' && state.value==='pending' ? relationGroups : []
  }

  function configureReviewView() {
    const onlyRelations=kind.value==='relations'
    byId('review-relation-group-label').hidden=!onlyRelations
    state.closest('label').hidden=onlyRelations
    workspace.options[0].text=onlyRelations ? '全局（含无归属）' : '全部空间'
  }

  function reflectReviewLocation() {
    const url=new URL(location.href)
    if(kind.value==='relations') {
      url.searchParams.set('kind','relations')
      for(const [name,selection] of [
        ['relation',relationGroup.value],['workspace',workspace.value],['project',project.value]
      ]) {
        if(selection) url.searchParams.set(name,selection)
        else url.searchParams.delete(name)
      }
    } else if(url.searchParams.get('kind')==='relations') {
      url.searchParams.delete('kind')
      url.searchParams.delete('relation')
    }
    if(url.href!==location.href) history.replaceState(history.state,'',url)
  }

  function relationRow(group,item) {
    const issue=group==='issues'
    const label=issue ? relationIssueNames[item.kind] || '巡检问题' : relationTypeNames[item.type] || item.type
    const caption=issue ? item.evidence : item.titles.map(title=>title||'无标题记忆').join(' / ')
    const hint=issue && !item.workspace_id ? ' · 无空间归属' : ''
    const row=node('li')
    const choice=button(label+(!issue && item.status==='deferred' ? '（已暂缓）':''),()=>selectRelation(group,item,true))
    choice.dataset.reviewKey=reviewKey(group,item)
    choice.setAttribute('aria-controls','review-detail')
    choice.append(node('small','关系巡检 · '+relationNames[group]+' · '+caption+hint))
    row.append(choice)
    return row
  }

  async function relationReviewChanged(notice) {
    relationUpdates?.postMessage('changed')
    await loadQueue(notice)
  }

  function refreshRelationsInQueue() {
    if(visibleRelationGroups().length) void loadQueue()
  }

  relationUpdates?.addEventListener('message',refreshRelationsInQueue)
  addEventListener('pageshow',event=>{if(event.persisted) refreshRelationsInQueue()})

  function reportRelation(view,message,error=false) {
    view.status.textContent=message
    view.status.classList.toggle('error',error)
  }

  const relationTypeNames = { same:'同概念', difference:'差异', related:'相关', update:'更新' }
  const relationIssueNames = {
    'edge-dangling':'关系断链', 'edge-inaccessible':'端点不可访问', 'edge-duplicate':'重复关系',
    'original-missing':'原件缺失', 'original-hash':'原件校验不符', 'superseded-cycle':'替代链成环'
  }
  const isRelationCurrent=view=>selectedRelation===view

  function relationMemoryLink(id, title = '查看记忆') {
    const link = node('a', title || '无标题记忆', 'memory-entry')
    link.href = '/memories?' + new URLSearchParams({memory:id}) + '#search-form'
    link.target = '_blank'
    link.rel = 'noopener'
    return link
  }

  function showRelationIssue(view, issue) {
    view.body.append(node('p', issue.evidence),
      node('p', '首次发现 ' + date(issue.first_seen) +
        ' · 最近发现 ' + date(issue.last_seen), 'muted'),
      node('p', '问题编号 ' + issue.id, 'muted'))
    if (issue.references.length) {
      const links = node('div', '', 'actions')
      for (const target of issue.references) links.append(relationMemoryLink(target.id,target.title))
      view.body.append(links)
    }
    if (issue.unavailable_count) {
      view.body.append(node('p', '有 ' + issue.unavailable_count + ' 个引用当前无法定位。', 'muted'))
    }
    const actions=node('div',null,'actions')
    actions.append(button('复查当前范围',event=>rescanRelationScope(view,event.currentTarget),'primary'))
    view.body.append(actions)
  }

  async function loadRelationCandidate(view, item) {
    const query={id:item.id,workspace_id:item.workspace_id,project_id:item.project_id}
    reportRelation(view,'正在读取候选…')
    try {
      const candidate=await api('relation-candidate',query)
      if(isRelationCurrent(view)) renderRelationCandidate(view,query,candidate)
    } catch(error) {
      if(isRelationCurrent(view)) reportRelation(view,error.message,true)
    }
  }


  function reviewSequenceDiff(oldLines,newLines,cellLimit) {
    const rows=[]
    let added=0, removed=0
    const common=(oldIndex,newIndex)=>rows.push({kind:'context',oldLine:oldIndex+1,newLine:newIndex+1,text:oldLines[oldIndex]})
    const remove=index=>{
      rows.push({kind:'remove',oldLine:index+1,text:oldLines[index]})
      removed++
    }
    const add=index=>{
      rows.push({kind:'add',newLine:index+1,text:newLines[index]})
      added++
    }

    let start=0, oldEnd=oldLines.length, newEnd=newLines.length
    while(start<oldEnd && start<newEnd && oldLines[start]===newLines[start]) {
      common(start,start)
      start++
    }
    while(oldEnd>start && newEnd>start && oldLines[oldEnd-1]===newLines[newEnd-1]) {
      oldEnd--
      newEnd--
    }

    const height=oldEnd-start, width=newEnd-start
    // Limit browser memory for unusually large replacements. Keep the shared prefix and suffix.
    const coarse=height>0 && width>0 && (height+1)*(width+1)>cellLimit
    if (!height || !width || coarse) {
      for(let oldIndex=start;oldIndex<oldEnd;oldIndex++) remove(oldIndex)
      for(let newIndex=start;newIndex<newEnd;newIndex++) add(newIndex)
    } else {
      const stride=width+1
      const lcs=new Uint32Array((height+1)*stride)
      for(let i=height-1;i>=0;i--) {
        for(let j=width-1;j>=0;j--) {
          const at=i*stride+j
          lcs[at]=oldLines[start+i]===newLines[start+j]
            ? lcs[at+stride+1]+1 : Math.max(lcs[at+stride],lcs[at+1])
        }
      }
      let i=0, j=0
      while(i<height || j<width) {
        if(i<height && j<width && oldLines[start+i]===newLines[start+j]) {
          common(start+i,start+j)
          i++
          j++
        } else if(i<height && (j===width || lcs[(i+1)*stride+j]>=lcs[i*stride+j+1])) {
          remove(start+i++)
        } else {
          add(start+j++)
        }
      }
    }
    while(oldEnd<oldLines.length) common(oldEnd++,newEnd++)
    return {rows,added,removed,coarse}
  }

  function reviewLineDiff(before,after) {
    const lines=text=>text ? text.replace(/\r\n?/g,'\n').split('\n') : []
    const oldLines=lines(before),newLines=lines(after)
    const diff=reviewSequenceDiff(oldLines,newLines,2_000_000)
    return {...diff,numberWidth:Math.max(3,String(oldLines.length).length,String(newLines.length).length)}
  }

  function alignReviewChanges(removed,added) {
    const height=removed.length,width=added.length
    if(!height || !width || height*width>4096) {
      return Array.from({length:Math.max(height,width)},(_,index)=>({left:removed[index],right:added[index]}))
    }

    // Prefer a similar counterpart within the same changed block. Unmatched lines keep an empty cell.
    const grams=row=>{
      const characters=Array.from(row.text.trim().replace(/\s+/g,'')).slice(0,240)
      return new Set(characters.slice(1).map((letter,index)=>characters[index]+letter))
    }
    const oldGrams=removed.map(grams),newGrams=added.map(grams)
    const similarity=(left,right)=>{
      let common=0
      for(const pair of left) if(right.has(pair)) common++
      const size=Math.max(left.size,right.size)
      return size && common/size>=.2 ? Math.round(common*100/size) : 0
    }
    const stride=width+1
    const aligned=new Uint16Array((height+1)*stride)
    const matches=new Uint8Array(height*width)
    for(let i=height-1;i>=0;i--) {
      for(let j=width-1;j>=0;j--) {
        const at=i*stride+j
        const value=similarity(oldGrams[i],newGrams[j])
        matches[i*width+j]=value
        aligned[at]=Math.max(aligned[at+stride],aligned[at+1],value+aligned[at+stride+1])
      }
    }
    const pairs=[]
    let i=0,j=0
    while(i<height || j<width) {
      const at=i*stride+j
      const score=i<height && j<width ? matches[i*width+j] : 0
      if(score && score+aligned[at+stride+1]===aligned[at]) pairs.push({left:removed[i++],right:added[j++]})
      else if(i<height && (j===width || aligned[at+stride]>=aligned[at+1])) pairs.push({left:removed[i++]})
      else pairs.push({right:added[j++]})
    }
    return pairs
  }

  function reviewDiffPairs(rows) {
    const pairs=[]
    let removed=[],added=[]
    const flush=()=>{
      for(const pair of alignReviewChanges(removed,added)) pairs.push(pair)
      removed=[]
      added=[]
    }
    for(const row of rows) {
      if(row.kind==='context') {
        flush()
        pairs.push({left:row,right:row})
      } else if(row.kind==='remove') removed.push(row)
      else added.push(row)
    }
    flush()
    return pairs
  }

  const reviewSegmenter=typeof Intl.Segmenter==='function' ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null

  function reviewInlineDiff(left,right) {
    const graphemes=text=>reviewSegmenter ? Array.from(reviewSegmenter.segment(text),part=>part.segment) : Array.from(text)
    const {rows}=reviewSequenceDiff(graphemes(left),graphemes(right),35_000)
    const oldParts=[],newParts=[]
    const append=(parts,value,changed)=>{
      const previous=parts.at(-1)
      if(previous?.changed===changed) previous.text+=value
      else parts.push({text:value,changed})
    }
    for(const row of rows) {
      if(row.kind!=='add') append(oldParts,row.text,row.kind==='remove')
      if(row.kind!=='remove') append(newParts,row.text,row.kind==='add')
    }
    return [oldParts,newParts]
  }

  function reviewDiffCell(row,side,parts) {
    const cell=node('div',null,'review-diff-cell review-diff-'+side)
    if(!row) {
      cell.classList.add('review-diff-empty')
      cell.setAttribute('aria-hidden','true')
      return cell
    }
    cell.classList.add('review-diff-'+row.kind)
    const code=node('code')
    if(parts) {
      for(const part of parts) code.append(part.changed ? node('mark',part.text,'review-diff-inline') : part.text)
    } else code.textContent=row.text
    const marker=node('span',row.kind==='add' ? '+' : row.kind==='remove' ? '−' : '')
    cell.append(node('span',row.oldLine ? String(row.oldLine) : '', 'review-diff-number review-diff-old-number'),
      node('span',row.newLine ? String(row.newLine) : '', 'review-diff-number review-diff-new-number'),
      marker,code)
    return cell
  }

  function reviewDiffPair({left,right}) {
    const shared=left?.kind==='context'
    const row=node('div',null,'review-diff-pair'+(shared ? ' review-diff-common' : ''))
    const parts=left && right && !shared ? reviewInlineDiff(left.text,right.text) : []
    row.append(reviewDiffCell(left,'left',parts[0]),reviewDiffCell(right,'right',parts[1]))
    return row
  }

  function renderReviewLineDiff(target,diff,type) {
    if(!diff.added && !diff.removed) {
      target.append(node('p','两条记忆的正文相同。','muted'))
      return
    }
    if(diff.coarse) target.append(node('p','改动区段较长，中间部分按整段对照。','muted'))
    const list=node('div',null,'review-line-diff')
    list.setAttribute('role','group')
    list.setAttribute('aria-label','逐行正文差异')
    list.tabIndex=0
    list.style.setProperty('--review-diff-number-width',diff.numberWidth+'ch')
    const left=type==='update' ? '旧条目' : '左侧条目'
    const right=type==='update' ? '新条目' : '右侧条目'
    const caption=node('div',null,'review-diff-caption')
    caption.append(node('div',left,'review-diff-split-label'),node('div',right,'review-diff-split-label'),
      node('div',left+'行号 / '+right+'行号','review-diff-narrow-caption'))
    list.append(caption)

    const pairs=reviewDiffPairs(diff.rows)
    const visible=new Uint8Array(pairs.length)
    for(const [index,pair] of pairs.entries()) {
      if(pair.left?.kind!=='context') visible.fill(1,Math.max(0,index-3),Math.min(visible.length,index+4))
    }
    let skippedFrom=-1
    const appendContext=(end)=>{
      if(skippedFrom<0) return
      const start=skippedFrom
      const fold=node('details',null,'review-diff-gap')
      fold.append(node('summary',end-start+' 行相同内容'))
      fold.addEventListener('toggle',()=>{
        if(fold.open) for(let i=start;i<end;i++) fold.append(reviewDiffPair(pairs[i]))
      },{once:true})
      list.append(fold)
      skippedFrom=-1
    }
    for(const [index,pair] of pairs.entries()) {
      if(!visible[index]) {
        if(skippedFrom<0) skippedFrom=index
        continue
      }
      appendContext(index)
      list.append(reviewDiffPair(pair))
    }
    appendContext(pairs.length)
    target.append(list)
  }

  function appendReviewComparison(target,comparison,{endpoints,type}) {
    if(endpoints.length!==2) {
      target.append(comparison)
      return
    }
    const diff=reviewLineDiff(endpoints[0].body,endpoints[1].body)
    const controls=node('div',null,'actions review-compare-controls')
    controls.setAttribute('role','group')
    controls.setAttribute('aria-label','正文显示方式')
    const changes=node('div')
    changes.hidden=true
    let rendered=false
    const choose=showDiff=>{
      comparison.hidden=showDiff
      changes.hidden=!showDiff
      preview.setAttribute('aria-pressed',String(!showDiff))
      difference.setAttribute('aria-pressed',String(showDiff))
      if(showDiff && !rendered) {
        renderReviewLineDiff(changes,diff,type)
        rendered=true
      }
    }
    const preview=button('Markdown 正文',()=>choose(false))
    const difference=button('差异 +' + diff.added + ' / −' + diff.removed,()=>choose(true))
    controls.append(preview,difference)
    choose(Boolean(diff.added || diff.removed))
    target.append(controls,comparison,changes)
  }

  function renderRelationCandidate(view, query, candidate) {
    const type = relationTypeNames[candidate.type] || candidate.type
    const stillReviewable = ['pending','deferred'].includes(candidate.status) && candidate.endpoints.length === 2
    if (candidate.existing) {
      const existing = relationTypeNames[candidate.existing.type] || candidate.existing.type
      view.body.append(node('p', '已有关系 ' + existing + ' → 建议关系 ' + type))
      if (candidate.existing.reason) {
        view.body.append(node('p', '已有关系依据 ' + candidate.existing.reason, 'muted'))
      }
    } else view.body.append(node('p', '建议关系 ' + type))
    view.body.append(node('p', candidate.evidence, 'muted'))
    const comparison = node('div', '', 'comparison')
    for (const endpoint of candidate.endpoints) {
      const card = node('section')
      if (candidate.type === 'update') {
        card.append(node('p', endpoint.id === candidate.from ? '旧条目' : '新条目', 'muted'))
      }
      card.append(node('h3', endpoint.title || '无标题记忆'))
      if (Array.isArray(endpoint.versions) && endpoint.versions.length) {
        card.append(node('p', '版本 ' + endpoint.versions.join('、'), 'muted'))
      }
      if (endpoint.scope) {
        const scope = typeof endpoint.scope === 'string' ? endpoint.scope : JSON.stringify(endpoint.scope)
        card.append(node('p', '适用范围 ' + scope, 'muted'))
      }
      const content=endpoint.body ? markdown(endpoint.body,'relation-queue-content') : node('p','暂无正文','muted')
      card.append(content,relationMemoryLink(endpoint.id))
      comparison.append(card)
    }
    appendReviewComparison(view.body,comparison,candidate)
    if (!stillReviewable) {
      reportRelation(view, '候选状态或证据已变化，请刷新清单。')
      return
    }
    reportRelation(view, '')
    const form = document.createElement('form')
    const controls = node('fieldset', '', 'relation-review-controls')
    const reasonLabel = node('label', '处理依据（选填）')
    const reason = document.createElement('textarea')
    reason.maxLength = 1000
    reason.rows = 2
    reasonLabel.append(reason)
    controls.append(reasonLabel)
    const replace = document.createElement('input')
    replace.type = 'checkbox'
    if (candidate.existing) {
      const replacement = node('label', '', 'toggle')
      replacement.append(replace,node('span','确认用建议关系替换已有关系'))
      controls.append(replacement)
    }
    const actions = node('div', '', 'actions')
    const decisions = { confirm:'确认', reject:'驳回', defer:'暂缓' }
    for (const [value,label] of Object.entries(decisions)) {
      const button = node('button', label, value === 'confirm' ? 'primary' : '')
      button.type = 'submit'
      button.value = value
      actions.append(button)
    }
    controls.append(actions)
    form.append(controls)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      const decision = event.submitter?.value
      if (!Object.hasOwn(decisions,decision) || controls.disabled) return
      const replaceExisting = decision === 'confirm' && Boolean(candidate.existing)
      if (replaceExisting && !replace.checked) {
        reportRelation(view, '请先核对并勾选替换已有关系。', true)
        replace.focus()
        return
      }
      controls.disabled = true
      reportRelation(view, '正在保存审核…')
      try {
        const basis=reason.value.trim()
        const result = await api('review-relation-candidate',{
          ...query,decision,reviewer:reviewChannels.web,...(basis ? {reason:basis} : {}),
          ...(replaceExisting ? {replace_existing:true} : {})
        },true)
        if (isRelationCurrent(view)) reportRelation(view,'')
        await relationReviewChanged(result.status === 'stale' ? '候选已过期，已刷新清单。' : '已' + decisions[decision] + '候选。')
      } catch (error) {
        if (isRelationCurrent(view)) reportRelation(view,error.message,true)
      } finally {
        controls.disabled = false
      }
    })
    view.body.append(form)
  }

  function selectRelation(group,item,focus=false) {
    const key=reviewKey(group,item)
    const {query,label}=relationScope()
    selected=null
    markReviewSelection(key)
    const revision=JSON.stringify([item,query])
    if(selectedRelation?.key===key && selectedRelation.revision===revision) {
      if (focus && matchMedia('(max-width:650px)').matches) detail.querySelector('h2')?.focus()
      return
    }
    const heading=node('h2',group==='issues' ? relationIssueNames[item.kind] || '巡检问题' : '候选关系详情')
    heading.tabIndex=-1
    const body=node('div')
    const feedback=node('p',null,'relation-detail-status muted')
    feedback.setAttribute('role','status')
    const view={key,revision,query,body,status:feedback}
    selectedRelation=view
    detail.replaceChildren(heading,node('p','巡检范围 · '+label,'muted'),feedback,body)
    if(focus && matchMedia('(max-width:650px)').matches) heading.focus()
    if(group==='issues') showRelationIssue(view,item)
    else void loadRelationCandidate(view,item)
  }

  async function rescanRelationScope(view,control) {
    control.disabled=true
    reportRelation(view,'正在复查当前范围…')
    try {
      await api('audit-relations',view.query,true)
      if(isRelationCurrent(view)) reportRelation(view,'')
      await relationReviewChanged('复查完成。')
    } catch(error) {
      if(isRelationCurrent(view)) reportRelation(view,error.message,true)
    } finally {
      control.disabled=false
    }
  }

  const itemKind=item=>item.level==='company'?'company':
    item.requires_conflict_review || item.conflict_decision ? 'conflict':'project'
  function statusLabel(item) {
    if(item.review_state!=='pending') return states[item.review_state]
    if(item.level!=='company') return item.requires_conflict_review ? '待处理冲突':'待确认收录'
    const last=item.reviews?.at(-1)?.decision
    return last==='PASS' ? '审核通过，待发布' : '待审核'
  }
  const title=item=>item.title || item.concept_key
  function summarize(item) {
    return [kinds[itemKind(item)], statusLabel(item), item.workspace_name, item.project_name ?? item.project_id,item.directory_name ?? item.context_id]
      .filter(Boolean).join(' · ')
  }
  const reviewKey=(group,item)=>JSON.stringify([group,item.workspace_id,item.id])

  function markReviewSelection(key) {
    for(const choice of queue.querySelectorAll('button[data-review-key]')) {
      choice.setAttribute('aria-current',String(choice.dataset.reviewKey===key))
    }
  }

  function select(item) {
    selected=item
    selectedRelation=null
    markReviewSelection(reviewKey('memory',item))
    showDetail(item)
  }

  function renderQueue() {
    const visible=items.filter(item=>!kind.value || itemKind(item)===kind.value)
    const list=node('ol')
    for (const item of visible) {
      const row=node('li')
      const choice=button(title(item),()=>select(item))
      choice.dataset.id=item.id
      choice.dataset.reviewKey=reviewKey('memory',item)
      choice.setAttribute('aria-controls','review-detail')
      choice.append(node('small',summarize(item)))
      row.append(choice)
      list.append(row)
    }
    const relations=visibleRelationGroups().flatMap(group=>(relationItems[group] ?? []).map(item=>({group,item})))
    for(const {group,item} of relations) list.append(relationRow(group,item))
    const count=list.childElementCount
    const empty=kind.value==='relations' && relationGroup.value
      ? '当前范围没有'+relationNames[relationGroup.value]+'。' : '当前筛选下暂无审核记录。'
    queue.replaceChildren(count ? list : node('p',empty,'muted'))
    status.textContent=count ? count+' 条记录' : ''
    const matching=relations.find(({group,item})=>reviewKey(group,item)===selectedRelation?.key)
    const next=visible.find(item=>item.id===selected?.id && item.workspace_id===selected.workspace_id) ?? visible[0]
    if(matching) selectRelation(matching.group,matching.item)
    else if(next) select(next)
    else if(relations.length) selectRelation(relations[0].group,relations[0].item)
    else {
      selected=null
      selectedRelation=null
      detail.replaceChildren(node('p','选择一条审核记录查看详情。','muted'))
    }
  }

  function markdown(text,css) {
    const body=node('div',null,css)
    renderMemoryMarkdown(body,{text})
    return body
  }

  async function browseSources(item,container) {
    container.replaceChildren(node('p','正在读取原件…','muted'))
    try {
      const {files}=await api('memory-review-source',{workspace_id:item.workspace_id,id:item.id})
      if(item!==selected) return
      if(!files.length) { container.replaceChildren(node('p','此条审核记录没有归档原件。','muted')); return }
      const list=node('ul',null,'review-originals')
      for (const [index,file] of files.entries()) {
        const row=node('li')
        const download=node('a',file.name)
        download.href=nebulaMemoryRequest('archive-file',{workspace_id:item.workspace_id,review_id:item.id,file:index})
        row.append(download)
        list.append(row)
      }
      container.replaceChildren(list)
    } catch(error) { if(item===selected) container.replaceChildren(node('p',error.message,'warning')) }
  }

  function showDetail(item) {
    detail.replaceChildren(node('h2',title(item)),node('p',summarize(item),'muted'))
    const when=date(stamp(item))
    if(when) detail.append(node('p',when,'muted'))
    if(item.scope) detail.append(node('p','适用范围 · '+item.scope,'muted'))
    if(item.level==='company') {
      if(item.proposer) detail.append(node('p','提交人 · '+item.proposer,'muted'))
      const target={all_projects:'全部项目（含以后新增的产品和场景）',
        all_products:'全部产品（含以后新增的产品）'}[item.target_scope] ?? item.target_project_names?.join('、')
      if(target) detail.append(node('p','适用项目 · '+target,'muted'))
    }
    detail.append(node('h3','正文'),markdown(item.definition,'review-body'))
    if(item.requires_conflict_review && item.review_state==='pending'){
      detail.append(node('h3','口径对照'))
      const compare=node('div',null,'comparison'), prior=node('section'), ours=node('section')
      prior.append(node('h3','现行口径'))
      for(const record of item.conflicts ?? []) prior.append(node('strong',title(record)),
        markdown(record.definition),node('p',[record.scope,record.directory_name ?? record.context_id].filter(Boolean).join(' · '),'muted'))
      if(!item.conflicts?.length) prior.append(node('p','当前无相冲突的现行口径。','muted'))
      ours.append(node('h3','拟入库口径'),markdown(item.definition))
      if(item.conflicts?.length && !item.replace_available) ours.append(node('p','冲突涉及其他目录，可选择并存或不收录。','warning'))
      compare.append(prior,ours)
      detail.append(compare)
    }
    const evidence=[item.review_ref,...(item.evidence_refs ?? []),item.confirmation_ref].filter(Boolean)
    detail.append(node('h3','原件与依据'))
    if(evidence.length) detail.append(node('p',[...new Set(evidence)].join(' · '),'muted'))
    for(const source of item.source_memories ?? []) {
      const link=node('a',source.title)
      link.href='/memories?' + new URLSearchParams({memory:source.id})
      link.target='_blank'
      link.rel='noopener'
      const reference=node('p','来源记忆 · ')
      reference.append(link)
      detail.append(reference)
    }
    const files=node('div')
    detail.append(files)
    void browseSources(item,files)
    if(item.reviews?.length) {
      const log=node('ol',null,'review-log')
      for(const review of item.reviews) log.append(node('li',[
        review.decision==='PASS'?'审核通过':'审核未通过',reviewChannels[review.channel] ?? '历史审核',review.evidence_ref,date(review.at)
      ].filter(Boolean).join(' · ')))
      detail.append(node('h3','审核记录'),log)
    }
    if(item.conflict_decision) detail.append(node('p','冲突处理 · '+{coexist:'并存入库',replace:'替代当前口径',reject:'不收录'}[item.conflict_decision],'muted'))
    if(item.review_state==='review_failed') detail.append(node('p','修订后重新送审，新版本会出现在待处理队列。','muted'))
    if(item.review_state!=='pending') return
    const actions=node('div',null,'actions')
    if(item.level==='company') {
      actions.append(button('通过并发布',event=>publish(item,event.currentTarget),'primary'),
        button('审核不通过',()=>openDecision(item,'reject-company')))
    } else if(item.requires_conflict_review) actions.append(button('处理冲突',()=>openDecision(item,'conflict'),'primary'))
    else actions.append(button('确认收录',()=>openDecision(item,'confirm'),'primary'),button('不收录',()=>openDecision(item,'reject')))
    detail.append(actions)
  }

  async function publish(item,control) {
    control.disabled=true
    status.textContent='正在发布…'
    try {
      await api('memory-review-decision',{workspace_id:item.workspace_id,id:item.id,decision:'PASS'},true)
      await loadQueue()
      status.textContent='空间记忆已发布。'
    } catch(error) { status.textContent=error.message }
    finally { control.disabled=false }
  }

  function resetTitle() {
    const hidden=action.type==='reject-company'||action.type==='reject'||decision.value==='reject'
    byId('review-title-label').hidden=hidden
    byId('review-title-input').disabled=hidden
  }
  function openDecision(item,type) {
    action={item,type}
    const rejectCompany=type==='reject-company'
    byId('review-confirm-title').textContent={'reject-company':'审核不通过',
      conflict:'处理口径冲突',confirm:'确认收录',reject:'确认不收录'}[type]
    byId('review-confirm-context').textContent=title(item)
    byId('review-evidence-label').textContent=rejectCompany?'不通过原因':'处理依据'
    byId('review-submit').textContent=rejectCompany?'提交审核结果':'确认'
    byId('review-title-input').value=title(item)
    decision.value=''
    decision.disabled=type!=='conflict'
    decision.required=type==='conflict'
    decision.options[2].disabled=!item.replace_available
    byId('review-decision-label').hidden=type!=='conflict'
    byId('review-evidence').value=''
    byId('review-error').hidden=true
    resetTitle()
    dialog.showModal()
  }
  decision.addEventListener('change',resetTitle)
  byId('review-cancel').addEventListener('click',()=>dialog.close())
  byId('review-confirm-form').addEventListener('submit',async event=>{
    event.preventDefault()
    const {item,type}=action
    const rejectCompany=type==='reject-company'
    const operation=rejectCompany?'memory-review-decision':type==='conflict'?'resolve-conflict':'confirm'
    const payload={workspace_id:item.workspace_id,id:item.id}
    const evidence=byId('review-evidence').value.trim()
    if(rejectCompany) Object.assign(payload,{decision:'FAIL',evidence_ref:evidence})
    else Object.assign(payload,{project_id:item.project_id,context_id:item.context_id,
      title:byId('review-title-input').value,confirmation_ref:evidence})
    if(type==='reject') payload.decision='reject'
    if(type==='conflict') Object.assign(payload,{decision:decision.value,expected_conflict_ids:(item.conflicts ?? []).map(prior=>prior.id)})
    const submit=byId('review-submit'), errorBox=byId('review-error')
    submit.disabled=true
    errorBox.hidden=true
    try {
      await api(operation,payload,true)
      dialog.close()
      await loadQueue()
      status.textContent=rejectCompany?'已移至「审核未通过」。':'已保存审核结果。'
    } catch(error) {
      errorBox.textContent=error.message
      errorBox.hidden=false
    } finally {submit.disabled=false}
  })

  async function loadQueue(notice='') {
    configureReviewView()
    reflectReviewLocation()
    const run=++generation
    const {query}=relationScope()
    const requests=visibleRelationGroups().map(group=>[group, api('relation-maintenance-queue',{...query,kind:group})])
    if(kind.value!=='relations') {
      requests.unshift(['memories',api('memory-review-queue',{...query,status:state.value})])
    }
    status.textContent='正在读取审核记录…'
    const results=await Promise.allSettled(requests.map(([,request])=>request))
    if(run!==generation) return
    items=[]
    relationItems={}
    const errors=[]
    for(const [index,result] of results.entries()) {
      const [group]=requests[index]
      if(result.status==='rejected') {
        errors.push((relationNames[group] ?? '审核记录')+'：'+result.reason.message)
      } else if(group==='memories') items=result.value.items
      else relationItems[group]=result.value.items
    }
    renderQueue()
    if(errors.length) status.textContent=errors.join('；')
    else if(notice) status.textContent=notice
  }

  async function changeWorkspace(projectId='') {
    generation++
    const run=++workspaceRequest
    project.replaceChildren(new Option('全部项目',''))
    selected=null
    items=[]
    relationItems={}
    renderQueue()
    project.disabled=true
    if(!workspace.value) return loadQueue()
    try {
      const {items:projects}=await api('settings-projects',{workspace_id:workspace.value})
      if(run!==workspaceRequest) return
      projects.forEach(item=>project.add(new Option(item.name,item.project_id)))
      if(projects.some(item=>item.project_id===projectId)) project.value=projectId
      project.disabled=!projects.length
      if(kind.value==='relations' && projectId && !project.value) {
        configureReviewView()
        status.textContent='指定的项目已不可用，请选择巡检范围。'
        return
      }
      await loadQueue()
    } catch(error){if(run===workspaceRequest) status.textContent=error.message}
  }

  workspace.addEventListener('change',()=>changeWorkspace())
  for(const filter of [project,state,kind,relationGroup]) filter.addEventListener('change',()=>{
    items=[]
    relationItems={}
    selected=null
    renderQueue()
    void loadQueue()
  })
  byId('review-refresh').addEventListener('click',()=>loadQueue())
  api('workspaces').then(spaces=>{
    const eligible=spaces.filter(item=>item.storage==='native')
    eligible.forEach(item=>workspace.add(new Option(item.name,item.workspace_id)))
    workspace.disabled=!eligible.length
    const requestedKind=initial.get('kind')
    if (requestedKind==='relations' || Object.hasOwn(kinds,requestedKind)) kind.value=requestedKind
    const requestedGroup=initial.get('relation')
    if (Object.hasOwn(relationNames,requestedGroup)) relationGroup.value=requestedGroup
    const wanted=initial.get('workspace')
    workspace.value=eligible.find(item=>item.workspace_id===wanted)?.workspace_id ?? ''
    if(requestedKind==='relations' && !workspace.value && (wanted || initial.get('project'))) {
      configureReviewView()
      status.textContent=wanted ? '指定的空间已不可用，请选择巡检范围。' : '查看指定项目前，请先选择所属空间。'
      return
    }
    return changeWorkspace(initial.get('project'))
  }).catch(error=>{status.textContent=error.message})
})()
