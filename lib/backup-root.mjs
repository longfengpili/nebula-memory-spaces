import fs from 'node:fs/promises'
import path from 'node:path'
import { backupHash, backupInventory, backupManifest, snapshotFolder } from './backup-snapshot.mjs'

const instructions = 'BACKUP.md'
const attributesFile = '.gitattributes'
const dbFile = 'nebula.sqlite3'
const reserved = new Set([instructions,attributesFile,backupManifest,snapshotFolder,'.git','.nebula-backup.lock']
  .map(name=>name.toLowerCase()))

const exists = file=>fs.lstat(file).catch(error=>{if(error.code!=='ENOENT') throw error})

export function validBackupPath(value) {
  if (typeof value !== 'string') return false
  const parts = value.split('/')
  return !reserved.has(parts[0].toLowerCase()) &&
    !parts[0].toLowerCase().startsWith('.nebula-') &&
    parts.every(part=>part && !['.','..','.git'].includes(part.toLowerCase()) && !/[:\\\u0000-\u001f]/.test(part))
}

export function validateBackupManifest(manifest) {
  if (![1,2].includes(manifest?.format) || !Array.isArray(manifest.files) ||
      !Array.isArray(manifest.directories)) throw new Error('现有备份清单格式无效')
  const names = new Set()
  for (const file of manifest.files) {
    if (!validBackupPath(file?.path) || names.has(file.path) || !Number.isSafeInteger(file.size) ||
        file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('备份文件路径或校验值无效：'+file?.path)
    names.add(file.path)
  }
  if (!names.has(dbFile) || manifest.directories.some(name=>!validBackupPath(name))) throw new Error('备份清单目录无效')
  return manifest
}

export function loadBackupManifest(text) {
  return validateBackupManifest(JSON.parse(text))
}

async function checkedDirectory(root,parts) {
  let current = root
  for (const item of parts) {
    current = path.join(current,item)
    const found = await exists(current)
    if (found && !found.isDirectory()) throw new Error('备份目标不是普通目录：'+parts.join('/'))
  }
  return current
}

async function checkedPath(root,relative) {
  await checkedDirectory(root,relative.split('/').slice(0,-1))
  const file = path.join(root,relative)
  const found = await exists(file)
  if (found && !found.isFile()) throw new Error('备份目标不是普通文件：'+relative)
  return {file,found}
}

export async function verifyRootSnapshot(directory,manifest) {
  for (const directoryName of manifest.directories) {
    const target = await checkedDirectory(directory,directoryName.split('/'))
    await fs.mkdir(target,{recursive:true})
  }
  for (const {path:relative,size,sha256} of manifest.files) {
    const {file,found} = await checkedPath(directory,relative)
    if (!found || found.size !== size || await backupHash(file)!==sha256) {
      throw new Error('备份根目录的文件校验失败：'+relative)
    }
  }
}

function gitAttributes(original,files) {
  const begin = '# BEGIN NEBULA BACKUP PATHS'
  const end = '# END NEBULA BACKUP PATHS'
  const lines = original.replaceAll('\r\n','\n').split('\n')
  const first = lines.indexOf(begin)
  const last = lines.indexOf(end)
  if ((first<0)!==(last<0) || (first>=0 && first>=last)) throw new Error('备份 Git 属性区段不完整')
  if (first>=0) lines.splice(first,last-first+1)
  const rule = ' binary -filter -ident -working-tree-encoding'
  const legacy = '/snapshot/**'+rule
  const previous = lines.filter(line=>line!==legacy).join('\n').trimEnd()
  const entries = files.map(({path:name})=>JSON.stringify('/'+name.replace(/[*?\[\]\\]/g,'\\$&'))+rule)
  return (previous ? previous+'\n\n' : '')+[begin,...entries,end].join('\n')+'\n'
}

export async function installRootSnapshot(directory,source,manifest,rollback,{git=false} = {}) {
  validateBackupManifest(manifest)
  const manifestFile = await checkedPath(directory,backupManifest)
  const prior = manifestFile.found ? loadBackupManifest(await fs.readFile(manifestFile.file,'utf8')) : null
  const legacy = path.join(directory,snapshotFolder)
  const duplicate = await exists(legacy)
  if (duplicate) {
    if (!duplicate.isDirectory() || prior?.format !== 1) throw new Error('发现未登记的 snapshot 目录，请核对后再备份')
    const old = new Map(prior.files.map(file=>[file.path,file]))
    const actual = await backupInventory(legacy)
    if (actual.files.length !== old.size || actual.files.some(file=>file.sha256!==old.get(file.path)?.sha256)) {
      throw new Error('旧 snapshot 与清单不符，已保留旧目录')
    }
  }

  const paths = new Set(manifest.files.map(file=>file.path))
  const priorFiles = new Set(prior?.files.map(file=>file.path))
  const stale = prior?.format === 2 ? [...priorFiles].filter(name=>!paths.has(name)) : []
  const mutations = []
  const touched = new Set()
  async function replace(relative,writer) {
    const {file,found} = await checkedPath(directory,relative)
    await fs.mkdir(path.dirname(file),{recursive:true})
    const previous = found && path.join(rollback,String(mutations.length))
    if (previous) await fs.rename(file,previous)
    mutations.push({file,previous})
    touched.add(relative)
    if (writer) await writer(file)
  }

  const readme = await checkedPath(directory,'README.md')
  const repoInstructions = await checkedPath(directory,instructions)
  const moveInstructions = readme.found && paths.has('README.md') && !repoInstructions.found && prior?.format!==2
  if (moveInstructions && !git && !prior) throw new Error('备份目录已有 README.md，请使用独立目录')
  const originalReadme = moveInstructions && await fs.readFile(readme.file)
  for (const file of manifest.files) {
    const {found,file:target} = await checkedPath(directory,file.path)
    if (!found || (prior?.format === 2 && priorFiles.has(file.path))) continue
    const knownLegacyFile = git && (file.path===dbFile || file.path.startsWith('sources/'))
    const priorCopy = prior?.format === 1 && priorFiles.has(file.path)
    if (knownLegacyFile || (file.path==='README.md' && moveInstructions) ||
        (priorCopy && await backupHash(target)===prior.files.find(item=>item.path===file.path).sha256) ||
        await backupHash(target)===file.sha256) continue
    throw new Error('备份文件与仓库自有文件同名：'+file.path)
  }

  await fs.mkdir(rollback,{recursive:true})
  let oldSnapshot
  try {
    if (moveInstructions) {
      await replace(instructions,async file=>{
        const prefix = Buffer.from('# 星域备份说明\n\n请通过星域「设置 → 记忆库备份」执行备份。下面保留迁移前的仓库说明供参考，旧脚本无需运行。\n\n')
        await fs.writeFile(file,Buffer.concat([prefix,originalReadme]))
      })
    }
    for (const file of manifest.files) {
      await replace(file.path,target=>fs.copyFile(path.join(source,file.path),target))
    }
    for (const relative of stale) await replace(relative)
    await verifyRootSnapshot(directory,manifest)
    if (git) {
      const {file,found} = await checkedPath(directory,attributesFile)
      const previousAttributes = found ? await fs.readFile(file,'utf8') : ''
      const updated = gitAttributes(previousAttributes,manifest.files)
      if (updated !== previousAttributes) await replace(attributesFile,file=>fs.writeFile(file,updated))
    }
    await replace(backupManifest,file=>fs.writeFile(file,JSON.stringify(manifest,null,2)+'\n'))
    if (duplicate) {
      oldSnapshot = path.join(rollback,snapshotFolder)
      await fs.rename(legacy,oldSnapshot)
      for (const file of prior.files) touched.add(snapshotFolder+'/'+file.path)
    }
    return [...touched]
  } catch (error) {
    try {
      for (const {file,previous} of mutations.reverse()) {
        await fs.unlink(file).catch(failure=>{if(failure.code!=='ENOENT') throw failure})
        if (previous) await fs.rename(previous,file)
      }
      if (oldSnapshot && await exists(oldSnapshot)) await fs.rename(oldSnapshot,legacy)
    } catch {
      const failure = new Error('无法恢复上次备份，原文件保留在 '+rollback)
      failure.preserveSnapshot = true
      throw failure
    }
    throw error
  }
}

export function backupCommitPaths(current,previous) {
  const files = new Set([backupManifest,attributesFile,instructions])
  for (const manifest of [current,previous]) {
    if (!manifest) continue
    for (const {path:name} of manifest.files) files.add(manifest.format===1 ? snapshotFolder+'/'+name : name)
  }
  return files
}
