import { trackBackupChanges } from '../backup/backup-snapshot.mjs'

// 与内容同事务登记。复用或修改均追加事件，不更换原作者。
export function recordTeamEvent(database,principal,entryId,action,revision=null,review=null) {
  const db=database.db
  db.exec(`CREATE TABLE IF NOT EXISTS team_content_events (
    sequence INTEGER PRIMARY KEY,entry_id TEXT NOT NULL,action TEXT NOT NULL,revision TEXT,
    actor_id TEXT NOT NULL,actor_name TEXT NOT NULL,grant_id TEXT NOT NULL,client TEXT NOT NULL,at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS team_content_events_entry ON team_content_events(entry_id,sequence)`)
  trackBackupChanges(db,['team_content_events'])
  if (review && !hasReviewColumns(db)) {
    db.exec('ALTER TABLE team_content_events ADD COLUMN review_id TEXT; ALTER TABLE team_content_events ADD COLUMN review_channel TEXT; ALTER TABLE team_content_events ADD COLUMN reviewer_role TEXT; CREATE INDEX team_review_event_id ON team_content_events(review_id,sequence)')
  }
  const event = db.prepare('INSERT INTO team_content_events(entry_id,action,revision,actor_id,actor_name,grant_id,client,at) VALUES(?,?,?,?,?,?,?,?)')
    .run(entryId,action,revision,principal.actor_id,principal.actor_name,principal.id,principal.client,new Date().toISOString())
  if (review) db.prepare('UPDATE team_content_events SET review_id=?,review_channel=?,reviewer_role=? WHERE sequence=?')
    .run(review.id,review.channel,review.role,event.lastInsertRowid)
}

function hasReviewColumns(db) {
  return db.prepare("SELECT 1 FROM pragma_table_info('team_content_events') WHERE name='review_id'").get()
}

export function reviewEvents(database,reviewId) {
  if (!database || !hasReviewColumns(database.db)) return []
  return database.db.prepare('SELECT revision,actor_id,actor_name,reviewer_role,review_channel,at FROM team_content_events WHERE review_id=? ORDER BY sequence').all(reviewId)
}

export function teamEvents(database,entryId) {
  const db=database.db
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='team_content_events' AND type='table'").get()) return []
  const extra=hasReviewColumns(db)?',review_channel,reviewer_role':''
  return db.prepare('SELECT action,revision,actor_id,actor_name,client,at'+extra+' FROM team_content_events WHERE entry_id=? ORDER BY sequence').all(entryId)
}
