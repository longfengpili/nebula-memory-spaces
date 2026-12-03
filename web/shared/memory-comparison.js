'use strict';

function reviewSequenceDiff(oldLines,newLines,cellLimit) {
  const rows=[]
  const common=(oldIndex,newIndex)=>rows.push({kind:'context',oldLine:oldIndex+1,newLine:newIndex+1,text:oldLines[oldIndex]})
  const remove=index=>rows.push({kind:'remove',oldLine:index+1,text:oldLines[index]})
  const add=index=>rows.push({kind:'add',newLine:index+1,text:newLines[index]})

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
  return rows
}

function alignReviewChanges(removed,added) {
  const height=removed.length,width=added.length
  if(!height || !width || height*width>4096) {
    return Array.from({length:Math.max(height,width)},(_,index)=>({left:removed[index],right:added[index]}))
  }

  // Pair similar blocks so replacements can highlight their changed characters.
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
  const tokens=text=>Array.from(text.matchAll(/[A-Za-z0-9_]+|[^A-Za-z0-9_]+/gu)).flatMap(([part])=>
    /^[A-Za-z0-9_]/.test(part) ? [part] : reviewSegmenter ? Array.from(reviewSegmenter.segment(part),s=>s.segment) : Array.from(part))
  const rows=reviewSequenceDiff(tokens(left),tokens(right),35_000)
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

function reviewMarkdownBlocks(body) {
  const blocks=[]
  const visit=parent=>{
    for(const element of parent.children) {
      if(element.matches('blockquote,ul,ol,table,thead,tbody,tfoot')) visit(element)
      else blocks.push(element)
    }
  }
  if(body) visit(body)
  return blocks
}

function markReviewMarkdownInline(block,parts) {
  if(!parts.some(part=>part.changed)) return
  const walker=document.createTreeWalker(block,NodeFilter.SHOW_TEXT)
  const textNodes=[]
  while(walker.nextNode()) textNodes.push(walker.currentNode)
  let partIndex=0,partOffset=0
  for(const text of textNodes) {
    const content=document.createDocumentFragment()
    const markable=!text.parentElement.closest('math')
    let cursor=0,highlighted=false
    while(cursor<text.length) {
      const part=parts[partIndex]
      const length=Math.min(text.length-cursor,part.text.length-partOffset)
      const value=text.data.slice(cursor,cursor+length)
      if(markable && part.changed) {
        const mark=document.createElement('mark')
        mark.className='review-markdown-inline'
        mark.textContent=value
        content.append(mark)
        highlighted=true
      } else content.append(value)
      cursor+=length
      partOffset+=length
      if(partOffset===part.text.length) {
        partIndex++
        partOffset=0
      }
    }
    if(highlighted) text.replaceWith(content)
  }
}

function markReviewMarkdownChanges(comparison,selector='.relation-queue-content') {
  const [before,after]=Array.from(comparison.children,card=>
    Array.from(card.querySelectorAll(selector)).flatMap(reviewMarkdownBlocks))
  const signature=blocks=>blocks.map(element=>element.outerHTML)
  const rows=reviewSequenceDiff(signature(before),signature(after),2_000_000)
  const changes=rows.map(row=>row.kind==='context' ? row : {...row,
    text:row.kind==='remove' ? before[row.oldLine-1].textContent : after[row.newLine-1].textContent})
  for(const {left,right} of reviewDiffPairs(changes)) {
    if(left?.kind==='context') continue
    const oldBlock=left && before[left.oldLine-1]
    const newBlock=right && after[right.newLine-1]
    oldBlock?.classList.add('review-markdown-remove')
    newBlock?.classList.add('review-markdown-add')
    if(oldBlock && newBlock) {
      const [oldParts,newParts]=reviewInlineDiff(left.text,right.text)
      markReviewMarkdownInline(oldBlock,oldParts)
      markReviewMarkdownInline(newBlock,newParts)
    }
  }
}
