// 题目和评分原文仅保存在本机。摘要锁定题序、范围和事实要求。
import {createHash} from 'node:crypto'

export function lockedWikiRegression(questions,rubric){
  const hash=value=>createHash('sha256').update(value).digest('hex')
  if(hash(questions)!=='81813a06f8059aa339e67813f491c1a1c1cdb7dd7a576f7f2b5c2f4251977d37' ||
     hash(rubric)!=='7b1d79ca3195a32226c4b3f766031950d0b7b40b163f4b8e32205f9b6730f739')
    throw Error('Wiki 回归题或评分标准已变化')
  return {cases:JSON.parse(questions),labels:JSON.parse(rubric).map(row=>row[1])}
}
