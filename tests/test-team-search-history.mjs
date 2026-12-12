import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { storeTeamSearch,readTeamSearch } from '../lib/team/team-search-history.mjs'
test('检索快照按接入隔离，缩小权限后旧快照不可读',()=>{
  const db=new DatabaseSync(':memory:')
  try {
    const user={id:'A',grants:[{layer:'personal',permissions:['read_memory']}]}
    const snapshot={scope:{layer:'personal'},hits:[{id:'1',text:'当时的内容'}],recall:{}}
    const id=storeTeamSearch(db,user,'注册时间',snapshot)
    assert.deepEqual(readTeamSearch(db,user,id).result,snapshot)
    assert.equal(readTeamSearch(db,user).items[0].hit_count,1)
    assert.throws(()=>readTeamSearch(db,{...user,id:'B'},id))
    assert.throws(()=>readTeamSearch(db,{...user,grants:[]},id))
    assert.equal(readTeamSearch(db,{...user,grants:[]}).items.length,0)
  }finally{db.close()}
})
