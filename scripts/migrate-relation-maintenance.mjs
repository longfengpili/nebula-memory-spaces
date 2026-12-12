import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { migrateRelationMaintenance } from '../lib/relations/relation-maintenance-store.mjs'
import { memoryRootFingerprint } from '../lib/storage-paths.mjs'

const usage = '用法：node scripts/migrate-relation-maintenance.mjs --data-root <主库目录> --legacy-maintenance-file <旧 relations.sqlite3> [--legacy-data-root <旧实例的数据根>]'

try {
  const { values } = parseArgs({options:{
    'data-root':{ type:'string' }, 'legacy-maintenance-file':{ type:'string' },
    'legacy-data-root':{ type:'string' }, help:{type:'boolean'}
  }})
  if (values.help) console.log(usage)
  else {
    if (!values['data-root'] || !values['legacy-maintenance-file']) throw new Error(usage)
    const root = fs.realpathSync(values['data-root'])
    const oldRoot = path.resolve(values['legacy-data-root'] ?? root)
    const report = migrateRelationMaintenance(root,path.resolve(values['legacy-maintenance-file']),memoryRootFingerprint(oldRoot))
    console.log(JSON.stringify(report,null,2))
  }
} catch (error) {
  process.stderr.write(error.message+'\n')
  process.exitCode = 1
}
