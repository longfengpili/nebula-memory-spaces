'use strict'

window.createWikiRelationshipTree = function createWikiRelationshipTree(container, result, handlers) {
  const entryById = new Map(result.entries.map(entry => [entry.id, entry]))
  const topics = result.wiki.map((page, index) => ({ ...page, key: 'topic-' + index }))
  const archives = new Map()
  const minZoom = .35
  const maxZoom = 2.25
  const labels = { project:'Wiki 总览', topic:'主题', group:'子主题', source:'来源记忆', archive:'归档原件' }
  const clampZoom = value => Math.max(minZoom, Math.min(maxZoom, value))
  const make = (tag, content = '', className = '') => {
    const element = document.createElement(tag)
    element.textContent = content
    element.className = className
    return element
  }
  const button = (content, label, action) => {
    const element = make('button', content)
    element.type = 'button'
    element.setAttribute('aria-label', label)
    element.addEventListener('click', action)
    return element
  }
  const rowsFor = ids => (ids ?? []).map(id => entryById.get(id)).filter(Boolean)
  const root = make('section', '', 'wiki-tree')
  const toolbar = make('div', '', 'wiki-tree-toolbar')
  const search = make('input')
  search.type = 'search'
  search.placeholder = '筛选主题或来源'
  search.setAttribute('aria-label', '筛选 Wiki 主题或来源')
  const controls = make('div', '', 'wiki-tree-controls')
  const scaleLabel = make('output')
  scaleLabel.setAttribute('aria-label', '当前缩放')
  const zoomOut = button('−', '缩小 Wiki 图谱', () => zoomFromCenter(1 / 1.18))
  const zoomIn = button('＋', '放大 Wiki 图谱', () => zoomFromCenter(1.18))
  const reset = button('复位', '定位当前 Wiki 分支或总览', center)
  controls.append(zoomOut, scaleLabel, zoomIn, reset)
  toolbar.append(search, controls)

  const viewport = make('div', '', 'wiki-tree-viewport')
  viewport.tabIndex = 0
  viewport.setAttribute('role', 'region')
  viewport.setAttribute('aria-label', '可拖拽缩放的 Wiki 关系树')
  const canvas = make('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  const stage = make('div', '', 'wiki-tree-stage')
  viewport.append(canvas, stage)
  const legend = make('div', '', 'wiki-tree-legend')
  for (const type of ['topic','group','source','archive']) {
    const item = make('span', labels[type])
    item.dataset.kind = type
    legend.append(item)
  }
  legend.append(make('span', '拖拽移动 · 滚轮或双指缩放', 'wiki-tree-hint'))
  const status = make('p', '', 'wiki-tree-status')
  status.setAttribute('role', 'status')
  root.append(toolbar, viewport, legend, status)
  container.append(root)

  let expanded = handlers.focus ? topics.find(t=>t.topic_id===handlers.focus) ?? null : null
  let selected = 'project'
  let scene
  let archiveRequest
  let camera = { x:0, y:0, scale:1 }
  let cameraMoved = false

  function currentTopics() {
    const query = search.value.trim().toLocaleLowerCase()
    if (!query) return topics
    return topics.filter(topic => {
      const ids = [...(topic.direct ?? []), ...(topic.children ?? []).flatMap(child => child.sources ?? [])]
      const fields = [topic.title, ...(topic.aliases ?? []), ...(topic.children ?? []).map(child => child.title),
        ...rowsFor(ids).flatMap(entry => [entry.title, entry.summary])]
      return fields.some(value => String(value ?? '').toLocaleLowerCase().includes(query))
    })
  }

  function makeScene(visible) {
    const nodes = []
    const edges = []
    const topicY = 64
    const step = 80
    let y = topicY
    function add(node, parent) {
      nodes.push(node)
      if (parent) edges.push({from:parent,to:node.id,type:node.type})
    }
    for (const topic of visible) {
      const active = expanded === topic
      const groups = active ? topic.children ?? [] : []
      const direct = active ? rowsFor(topic.direct) : []
      const lanes = groups.map(group => ({group, sources:rowsFor(group.sources)}))
      const count = Math.max(1, direct.length + lanes.reduce((n,lane) => n + Math.max(1,lane.sources.length),0))
      add({id:topic.key,type:'topic',level:1,y:y+(count-1)*step/2,title:topic.title,topic},'project')
      function addSources(entries, parent) {
        for (const [index, entry] of entries.entries()) {
          const id = parent + '-source-' + index
          add({id,type:'source',level:3,y,title:entry.title,entry,topic},parent)
          const archiveCount=archives.get(entry.id)
          if (archiveCount) {
            add({id:id+'-archive',type:'archive',level:4,y,title:archiveCount+' 个归档文件',entry,topic},id)
          }
          y += step
        }
      }
      for (const [index, lane] of lanes.entries()) {
        const id=topic.key+'-group-'+index
        add({id,type:'group',level:2,y:y+Math.max(0,lane.sources.length-1)*step/2,title:lane.group.title,topic},topic.key)
        if (lane.sources.length) addSources(lane.sources,id)
        else y+=step
      }
      addSources(direct,topic.key)
      if (!lanes.length&&!direct.length) y+=step
    }
    const projectY = visible.length>8 ? topicY+step*2 : (topicY+y-step)/2
    nodes.unshift({id:'project',type:'project',level:0,y:projectY,title:handlers.scopeLabel})
    return {nodes,edges,columns:expanded?[.07,.29,.525,.718,.91]:[.15,.62],minWidth:expanded?1040:416}
  }

  function render(reposition = true) {
    const previouslyFocused = stage.contains(document.activeElement) ? document.activeElement.dataset.node : ''
    const visible = currentTopics()
    viewport.hidden = !visible.length
    stage.replaceChildren()
    if (!visible.length) {
      scene = undefined
      status.textContent = '没有匹配的主题或来源。'
      return
    }
    const graph=makeScene(visible)
    const width=Math.max(viewport.clientWidth,graph.minWidth)
    const title=make('div','主题总览 · '+visible.length+' 个','wiki-tree-column')
    title.style.left=100*graph.columns[1]+'%'
    stage.append(title)
    stage.style.width=width+'px'
    const positions = new Map()
    for (const node of graph.nodes) {
      const interactive=node.type==='topic'||Boolean(node.entry)
      const control=interactive ? button('',node.title,()=>selectNode(node)) : make('div')
      control.className='wiki-tree-node'
      control.dataset.kind=node.type
      control.dataset.node=node.id
      if (interactive) control.setAttribute('aria-current',String(node.id===selected))
      control.title=node.title
      control.style.left=100*graph.columns[node.level]+'%'
      control.style.top=node.y+'px'
      const name=make('strong',node.title)
      if (node.type==='topic') {
        const open=node.topic===expanded
        const count=(node.topic.children?.length ?? 0)+' 个子主题'
        control.setAttribute('aria-expanded',String(open))
        control.setAttribute('aria-label',(open?'收起 ':'展开 ')+node.title+'，'+count)
        control.append(name,make('span',count,'wiki-tree-child-count'),make('span',open?'−':'＋','wiki-tree-toggle'))
      } else {
        if (node.entry) control.setAttribute('aria-haspopup','dialog')
        const kind=node.type==='source' && node.entry.topic!==node.topic.title ? '关联来源' : labels[node.type]
        control.append(make('small',kind),name)
      }
      stage.append(control)
      positions.set(node.id,{x:width*graph.columns[node.level],y:node.y,element:control})
    }
    scene = {...graph,positions}
    if (reposition) center()
    else paint()
    if (previouslyFocused) positions.get(previouslyFocused)?.element.focus({preventScroll:true})
  }

  function selectNode(node) {
    selected=node.id
    if (node.type==='topic') {
      expanded = expanded===node.topic ? null : node.topic
      archiveRequest?.abort()
      cameraMoved=false
      status.textContent=''
      render()
      if (expanded) { handlers.onExpand?.(expanded); void loadArchives(expanded) }
      return
    }
    for (const [id, position] of scene.positions) {
      if (position.element.tagName==='BUTTON') position.element.setAttribute('aria-current',String(id===selected))
    }
    void handlers.openSource(node.entry,node.type==='archive')
  }

  async function loadArchives(topic) {
    const controller=new AbortController()
    archiveRequest=controller
    const entries=new Map(scene.nodes.filter(node=>node.topic===topic&&node.type==='source')
      .map(node=>[node.entry.id,node.entry]))
    const pending=[...entries.values()].filter(entry=>!archives.has(entry.id))
    if (!pending.length) return
    status.textContent='正在读取当前分支的归档原件…'
    let failed=0
    const read=async()=>{
      while (pending.length&&!controller.signal.aborted) {
        const entry=pending.shift()
        try {
          const data=await handlers.readSources(entry,controller.signal)
          archives.set(entry.id,data.archive_id ? data.files?.length ?? 0 : 0)
        } catch {
          if (!controller.signal.aborted) failed++
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(pending.length,5)},read))
    if (controller.signal.aborted||expanded!==topic||!root.isConnected) return
    status.textContent=failed?'部分归档原件暂时无法读取。':''
    render(!cameraMoved)
  }

  function center() {
    if (!scene) return
    const chosen=expanded ? scene.nodes.filter(node=>node.topic===expanded) : scene.nodes
    const positions=chosen.map(node=>scene.positions.get(node.id))
    const left=Math.min(...positions.map(p=>p.x-p.element.offsetWidth/2))
    const right=Math.max(...positions.map(p=>p.x+p.element.offsetWidth/2))
    const top=Math.min(...positions.map(p=>p.y-p.element.offsetHeight/2))
    const bottom=Math.max(...positions.map(p=>p.y+p.element.offsetHeight/2))
    const width=viewport.clientWidth, height=viewport.clientHeight
    const horizontal=(width-42)/Math.max(1,right-left)
    const vertical=(height-64)/Math.max(1,bottom-top)
    const scale=clampZoom(Math.min(1,horizontal,expanded?Math.max(.55,vertical):1))
    const y = (bottom-top)*scale>height-55
      ? expanded ? height*.49-(scene.positions.get(expanded.key)?.y ?? top)*scale : 46-top*scale
      : (height-(top+bottom)*scale)/2
    camera={scale,x:(width-(left+right)*scale)/2,y}
    cameraMoved=false
    paint()
  }

  function paint() {
    if (!scene||viewport.hidden) return
    const {x,y,scale}=camera
    stage.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')'
    stage.style.setProperty('--heading-y',Math.max(0,(6-y)/scale)+'px')
    scaleLabel.value=Math.round(scale*100)+'%'
    zoomIn.disabled=scale>=maxZoom
    zoomOut.disabled=scale<=minZoom
    const pixel=devicePixelRatio||1
    const width=Math.round(viewport.clientWidth*pixel), height=Math.round(viewport.clientHeight*pixel)
    if (canvas.width!==width) canvas.width=width
    if (canvas.height!==height) canvas.height=height
    const context=canvas.getContext('2d')
    context.resetTransform()
    context.clearRect(0,0,width,height)
    context.scale(pixel,pixel)
    context.translate(x,y)
    context.scale(scale,scale)
    context.lineWidth=1.5
    for (const edge of scene.edges) {
      const a=scene.positions.get(edge.from), b=scene.positions.get(edge.to)
      if (Math.max(a.y,b.y)*scale+y<0 || Math.min(a.y,b.y)*scale+y>viewport.clientHeight) continue
      const middle=(a.x+b.x)/2
      context.strokeStyle=edge.type==='archive'?'#d6a765':'#74adbf'
      context.globalAlpha=edge.from==='project' ? .29 : .68
      context.setLineDash(edge.type==='archive'?[4,4]:[])
      context.beginPath()
      context.moveTo(a.x,a.y)
      context.bezierCurveTo(middle,a.y,middle,b.y,b.x,b.y)
      context.stroke()
    }
  }

  function scaleAt(factor,x,y) {
    const next=clampZoom(camera.scale*factor)
    const ratio=next/camera.scale
    camera.x=x-(x-camera.x)*ratio
    camera.y=y-(y-camera.y)*ratio
    camera.scale=next
    cameraMoved=true
  }

  function zoomFromCenter(factor) {
    scaleAt(factor,viewport.clientWidth/2,viewport.clientHeight/2)
    paint()
  }

  const pointers=new Map()
  let dragging=false
  const point=event=>{
    const bounds=viewport.getBoundingClientRect()
    return {x:event.clientX-bounds.x,y:event.clientY-bounds.y}
  }
  function startDrag() {
    dragging=true
    for (const id of pointers.keys()) viewport.setPointerCapture(id)
    viewport.classList.add('is-panning')
  }
  viewport.addEventListener('pointerdown',event=>{
    if (event.button!==0||pointers.size>=2) return
    pointers.set(event.pointerId,point(event))
    if (pointers.size===2) startDrag()
    else if (!event.target.closest('button')) viewport.setPointerCapture(event.pointerId)
  })
  viewport.addEventListener('pointermove',event=>{
    const previous=pointers.get(event.pointerId)
    if (!previous) return
    const current=point(event)
    const dx=current.x-previous.x, dy=current.y-previous.y
    if (!dragging) {
      if (Math.hypot(dx,dy)<5) return
      startDrag()
    }
    const other=[...pointers].find(([id])=>id!==event.pointerId)?.[1]
    if (other) {
      const before=Math.hypot(previous.x-other.x,previous.y-other.y)
      const after=Math.hypot(current.x-other.x,current.y-other.y)
      if (before) scaleAt(after/before,(previous.x+other.x)/2,(previous.y+other.y)/2)
    }
    camera.x+=other?dx/2:dx
    camera.y+=other?dy/2:dy
    cameraMoved=true
    pointers.set(event.pointerId,current)
    paint()
  })
  function release(event) {
    if (event.type==='lostpointercapture'&&event.target!==viewport) return
    pointers.delete(event.pointerId)
    if (!pointers.size) {
      dragging=false
      viewport.classList.remove('is-panning')
    }
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) viewport.addEventListener(event,release)
  viewport.addEventListener('wheel',event=>{
    event.preventDefault()
    const {x,y}=point(event)
    const delta=event.deltaMode===1?event.deltaY*16:event.deltaY
    scaleAt(Math.exp(-Math.max(-180,Math.min(180,delta))*.003),x,y)
    paint()
  },{passive:false})
  viewport.addEventListener('keydown',event=>{
    if (event.target!==viewport) return
    const step={ArrowLeft:[36,0],ArrowRight:[-36,0],ArrowUp:[0,36],ArrowDown:[0,-36]}[event.key]
    if (!step) return
    event.preventDefault()
    camera.x+=step[0]
    camera.y+=step[1]
    cameraMoved=true
    paint()
  })
  search.addEventListener('input',()=>{
    archiveRequest?.abort()
    expanded=null
    selected='project'
    status.textContent=''
    render()
  })
  const resize=new ResizeObserver(()=>render(!cameraMoved))
  resize.observe(viewport)
  render()
  if (expanded) { handlers.onExpand?.(expanded); void loadArchives(expanded) }
  return ()=>{
    archiveRequest?.abort()
    resize.disconnect()
    root.remove()
  }
}
