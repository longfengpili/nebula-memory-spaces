import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const roots = ['memory','memory.team-access','memory.mode']
function inventory(parent) {
  const files = {}
  function walk(name) {
    const file = path.join(parent, name)
    const stat = fs.lstatSync(file)
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) walk(path.join(name,child))
    } else {
      assert.ok(stat.isFile(), 'Unsupported fixture entry: ' + name)
      files[name] = hash(fs.readFileSync(file))
    }
  }
  roots.forEach(walk)
  return files
}
const source = inventory('/original')
for (const directory of ['/backup','/restored']) {
  assert.deepEqual(fs.readdirSync(directory), [])
  const from = directory === '/backup' ? '/original' : '/backup'
  for (const root of roots) fs.cpSync(path.join(from,root), path.join(directory,root), {recursive:true,errorOnExist:true,force:false})
  assert.deepEqual(inventory(directory), source)
}
const result = {snapshot_files:Object.keys(source).length, database_checks:{}, originals:[]}
for (const file of ['memory/nebula.sqlite3','memory.team-access/credentials.sqlite3']) {
  const db = new DatabaseSync('/restored/' + file, {readOnly:true})
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check), ['ok'])
  result.database_checks[file] = 'ok'
  if (file.startsWith('memory/')) {
    const rows = db.prepare('SELECT archive_id, version, file_index, name, size, sha256 FROM source_files').all()
    assert.ok(rows.length > 0, 'No delivery originals to verify')
    for (const row of rows) {
      const payload = fs.readFileSync(path.join('/restored/memory/sources',row.archive_id,row.version,String(row.file_index)))
      assert.equal(payload.length, row.size)
      assert.equal(hash(payload), row.sha256)
      result.originals.push({name:row.name,size:row.size,sha256:row.sha256})
    }
  }
  db.close()
}
console.log(JSON.stringify(result))
