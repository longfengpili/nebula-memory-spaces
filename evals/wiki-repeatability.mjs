// 只统计预先标注的配对题，不读取模型输入或业务正文。
export function repeatability(rows,expected,rounds=3){
  if(!Number.isInteger(rounds)||rounds<2||!expected.length)throw Error('invalid rubric')
  const groups=expected.map(()=>new Map())
  for(const {n,rep,status} of rows){
    const group=groups[n-1]
    if(!group || !Number.isInteger(rep)||rep<1||rep>rounds||group.has(rep))throw Error('invalid pair')
    group.set(rep,status)
  }
  let stable=0,negative=0,falsePass=0,correct=0,incomplete=0
  const valid=['sufficient','partial','insufficient']
  for(const [i,group] of groups.entries()){
    if(group.size!==rounds||!valid.includes(expected[i]))throw Error('missing pair or label')
    const results=[...group.values()]
    if(valid.includes(results[0])&&new Set(results).size===1)stable++
    for(const status of results){
      if(!valid.includes(status))incomplete++
      if(status===expected[i])correct++
      if(expected[i]!=='sufficient'){
        negative++
        if(status==='sufficient')falsePass++
      }
    }
  }
  return {stable,questions:groups.length,negative,falsePass,correct,incomplete,total:rows.length}
}

// factsCorrect 由预先定义的事实清单独立判分，不以模型自报的充分性代替。
export function scoreReviewedRuns(rows,expected,rounds=3){
  const summary=repeatability(rows,expected,rounds)
  const missed=new Set()
  let strictCorrect=0
  for(const {n,status,factsCorrect} of rows){
    if(typeof factsCorrect!=='boolean')throw Error('missing fact review')
    if(status===expected[n-1] && factsCorrect)strictCorrect++
    else missed.add(n)
  }
  return {...summary,strictCorrect,allRoundsCorrect:expected.length-missed.size}
}
