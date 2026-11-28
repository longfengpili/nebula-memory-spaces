import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { NebulaMemory } from '../memory/index.mjs'
import { legacyWebMemoryDirectory, personalProfileDirectory } from '../lib/storage-paths.mjs'

const source = legacyWebMemoryDirectory()
const destination = personalProfileDirectory()
const files = ['nodes.jsonl', 'edges.jsonl']

function checkDirectory(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry:false })
  if (stat && !stat.isDirectory()) throw new Error('记忆目录不能重定向：' + dir)
  return stat
}

function readLedger(dir) {
  return files.map(name => {
    const file = path.join(dir, name)
    const stat = fs.lstatSync(file, { throwIfNoEntry:false })
    if (stat && !stat.isFile()) throw new Error('记忆文件不能重定向：' + file)
    return stat ? fs.readFileSync(file) : null
  })
}

if (!checkDirectory(source)) {
  console.log('旧网页默认库不存在')
} else {
  checkDirectory(path.dirname(source))
  const before = readLedger(source)
  const snapshot = NebulaMemory.readGraphSnapshot(source)
  if (snapshot.nodes.some(node => node.kind !== 'profile')) {
    throw new Error('旧库有非画像条目，请先为这些条目确认归属；源数据未改动')
  }
  if (!snapshot.nodes.length) {
    console.log('旧网页默认库没有需要迁移的画像')
  } else if (checkDirectory(destination)) {
    readLedger(destination)
    if (!isDeepStrictEqual(snapshot, NebulaMemory.readGraphSnapshot(destination))) {
      throw new Error('新画像库已有不同内容，请核对后再迁移；源数据未改动')
    }
    console.log('画像已复制，无需重复迁移')
  } else {
    const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.personal-profile-migrate-'))
    for (const [index, name] of files.entries()) {
      if (before[index]) fs.writeFileSync(path.join(staging, name), before[index], { flag:'wx' })
    }
    if (!isDeepStrictEqual(before, readLedger(source)) ||
      !isDeepStrictEqual(snapshot, NebulaMemory.readGraphSnapshot(staging))) {
      throw new Error('迁移过程中旧库发生变化，或副本校验失败；源数据未改动')
    }
    fs.renameSync(staging, destination)
    console.log('已复制并校验 ' + snapshot.nodes.length + ' 条个人画像；旧库原样保留')
  }
}
