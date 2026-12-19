import {test} from 'node:test'
import assert from 'node:assert/strict'
import {defaultScoring,scoreRecall,sortScoredRecall,scoringSettings} from '../lib/recall/recall-scoring.mjs'

const now=Date.parse('2026-12-19T00:00:00Z')
const material={uses:3,manual:.05,verifiedAt:'2026-09-20T00:00:00Z'}
const enabled={...defaultScoring,feedback_enabled:true,decay_enabled:true}

test('使用、衰减和人工权重独立计入，并以真实时间计算',()=>{
  assert.deepEqual(scoreRecall(.8,material,enabled,now),{
    base:.8,usage:.03,time:-.02,manual:.05,adjustment:.06,final:.848
  })
  const next=scoreRecall(.8,material,enabled,now+90*86400000)
  assert.equal(next.time,-.03)
  assert.equal(scoreRecall(.8,material,defaultScoring,now).final,.84)
  assert.equal(scoreRecall(.8,{...material,manual:0},defaultScoring,now).final,.8)
  assert.equal(Math.abs(scoreRecall(.8,{...material,verifiedAt:undefined},enabled,now).time),0)
  assert.equal(scoreRecall(1,{...material,uses:999,manual:.05},{...enabled,feedback_max:.1,decay_enabled:false},now).final,1.1)
  assert.throws(()=>scoringSettings({...enabled,decay_days:0}),/评分/)
  assert.throws(()=>scoringSettings({...enabled,feedback_max:Infinity}),/评分/)
})

test('仅在同一优先级内换序，并保留加权前的完整顺序',()=>{
  const base=[{id:'exact',tier:0,score:.8},{id:'raw',tier:1,score:.8},{id:'use',tier:1,score:.78}]
  const output=sortScoredRecall(base,(a,b)=>a.tier-b.tier,row=>scoreRecall(row.score,
    {manual:row.id==='use'?.05:row.id==='exact'?-.05:0},defaultScoring,now))
  assert.deepEqual(output.map(row=>row.id),['exact','use','raw'])
  assert.deepEqual(base.map(row=>row.id),['exact','raw','use'])
  assert.equal(output[1].scoring.final,.819)
})
