import {trackBackupChanges} from '../backup/backup-snapshot.mjs'

const defaults={relation:'manual',wiki:'manual',description:'manual'}
export const kinds=Object.keys(defaults)
export function modes(service){
  return {...defaults,...service.configRecord('settings','smart-review')}
}
export function setMode(service,{kind,mode}){
  if(!kinds.includes(kind)||!['manual','smart'].includes(mode))throw Error('审核设置无效')
  service.saveConfigRecord('settings','smart-review',{...modes(service),[kind]:mode},{replace:true})
}
export function ledger(service){
  const db=service.database.db
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='smart_reviews'").get()){
    db.exec(`CREATE TABLE IF NOT EXISTS smart_reviews(
      seq INTEGER PRIMARY KEY,kind TEXT NOT NULL,item TEXT NOT NULL,title TEXT NOT NULL,
      at INTEGER NOT NULL,status TEXT NOT NULL,reason TEXT NOT NULL,evidence TEXT NOT NULL,
      snapshot TEXT NOT NULL,undone INTEGER,actor TEXT,UNIQUE(kind,item)
    ) STRICT`)
    trackBackupChanges(db,['smart_reviews'])
  }
  return db
}
export function record(service,row,{reason,evidence={},snapshot={},status='accepted'}){
  ledger(service).prepare('INSERT INTO smart_reviews(kind,item,title,at,status,reason,evidence,snapshot) VALUES(?,?,?,?,?,?,?,?)')
    .run(row.review_type,row.review_id,row.title||row.titles?.join(' ↔ ')||row.id,Date.now(),status,reason,JSON.stringify(evidence),JSON.stringify(snapshot))
}
export function overview(service,before=Number.MAX_SAFE_INTEGER){
  const db=service.database.db, midnight=new Date()
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='smart_reviews'").get())
    return {modes:modes(service),counts:{accepted:0,held:0,failed:0,undone:0},more:false,records:[]}
  midnight.setHours(0,0,0,0)
  const counts=db.prepare(`SELECT count(*) FILTER(WHERE status='accepted') accepted,
    count(*) FILTER(WHERE status='held') held,count(*) FILTER(WHERE status='failed') failed,
    (SELECT count(*) FROM smart_reviews WHERE undone>=?) undone FROM smart_reviews WHERE at>=?`).get(+midnight,+midnight)
  if(before===0)return {modes:modes(service),counts}
  const records=db.prepare('SELECT seq,kind,item,title,at,status,reason,evidence,undone,actor FROM smart_reviews WHERE seq<? ORDER BY seq DESC LIMIT 51').all(before)
  return {modes:modes(service),counts,more:records.length>50,records:records.slice(0,50).map(r=>({...r,evidence:JSON.parse(r.evidence)}))}
}
