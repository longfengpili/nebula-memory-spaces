// The backup revision also tracks activity and settings. A separate stamp keeps reads
// and other unrelated writes from invalidating the live relation graph.
const tables = ['memory_entries','profiles','workspaces','workspace_state',
  'project_bindings','memory_relations','source_archives','source_files']
const workspaceFields = ['workspace_id','name','data_agent_root','storage','attributes']

export function trackRecallGraphChanges(database) {
  database.transaction(()=>{
    const trigger = (table, action) => {
      const condition = table==='workspaces' && action==='UPDATE'
        ? ' WHEN ' + workspaceFields.map(field=>`NEW.${field} IS NOT OLD.${field}`).join(' OR ')
        : ''
      return `CREATE TRIGGER IF NOT EXISTS recall_graph_${table}_${action.toLowerCase()}
        AFTER ${action} ON ${table}${condition}
        BEGIN UPDATE recall_graph_revision SET revision=lower(hex(randomblob(16))) WHERE id=1; END;`
    }
    database.db.exec(`
      CREATE TABLE IF NOT EXISTS recall_graph_revision (
        id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO recall_graph_revision VALUES(1,lower(hex(randomblob(16))));
      ${tables.flatMap(table=>['INSERT','UPDATE','DELETE'].map(action=>trigger(table,action))).join('\n')}
    `)
  })
}

export function readRecallGraphRevision(db) {
  return db.prepare('SELECT revision FROM recall_graph_revision WHERE id=1').get().revision
}
