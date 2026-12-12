import { createHash } from 'node:crypto'
import { trackBackupChanges } from '../backup/backup-snapshot.mjs'
import { recordTeamEvent } from './team-provenance.mjs'

export function submitPrivateReview(database,principal,title,text,comparison) {
  database.db.exec(`CREATE TABLE IF NOT EXISTS team_personal_reviews (
    id TEXT PRIMARY KEY,status TEXT NOT NULL,title TEXT NOT NULL,definition TEXT NOT NULL,
    actor TEXT NOT NULL,comparison TEXT NOT NULL,created_at TEXT NOT NULL,decision TEXT
  ) STRICT`)
  trackBackupChanges(database.db,['team_personal_reviews'])
  const id=createHash('sha256').update(JSON.stringify([principal.id,title,text])).digest('hex')
  const {id:grant,actor_id,actor_name,client}=principal
  database.db.prepare('INSERT INTO team_personal_reviews VALUES(?,?,?,?,?,?,?,NULL) ON CONFLICT(id) DO NOTHING')
    .run(id,'pending',title,text,JSON.stringify({id:grant,actor_id,actor_name,client}),
      JSON.stringify(comparison.matches),new Date().toISOString())
}

export function personalReviews(service,{id,status}) {
  const db=service.database?.db
  if(!db?.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_personal_reviews'").get()) return []
  const rows=id?db.prepare('SELECT * FROM team_personal_reviews WHERE id=?').all(id):
    db.prepare('SELECT * FROM team_personal_reviews WHERE status=?').all(status)
  return rows.map(row=>({id:row.id,kind:'personal',level:'personal',title:row.title,definition:row.definition,
    scope:'个人知识',review_state:row.status,created_at:row.created_at,proposer:JSON.parse(row.actor).actor_name,
    matches:JSON.parse(row.comparison),...(row.decision?JSON.parse(row.decision):{})}))
}

export function decidePersonal(service,input) {
  return service.database.transaction(()=>{
    const db=service.database.db
    const row=db.prepare('SELECT * FROM team_personal_reviews WHERE id=?').get(input.id)
    const title=(input.title??row.title).trim(),confirmation_ref=input.confirmation_ref?.trim()
    if(!title || title.length>160 || !confirmation_ref || confirmation_ref.length>500) throw new Error('标题或审核依据无效')
    const decision={title,confirmation_ref,decision:input.decision}
    if(row.decision) {
      if(Object.entries(decision).some(([key,value])=>JSON.parse(row.decision)[key]!==value)) throw new Error('审核决定已登记')
      return personalReviews(service,input)[0]
    }
    if(input.decision==='confirm') {
      const actor=JSON.parse(row.actor)
      const id='source-archive:W'+createHash('sha256').update(JSON.stringify([title,row.definition])).digest('hex').slice(0,32)+':v001'
      const exists=service.sourceArchive.databaseRow(id.split(':')[1],'v001')
      const result=service.sourceArchive.savePersonalKnowledge({title,text:row.definition})
      decision.memory_id=result.id
      recordTeamEvent(service.database,actor,result.id,exists?'reused':'created')
    }
    db.prepare('UPDATE team_personal_reviews SET decision=?,status=? WHERE id=?')
      .run(JSON.stringify(decision),input.decision==='confirm'?'confirmed':'rejected',row.id)
    return personalReviews(service,input)[0]
  })
}
