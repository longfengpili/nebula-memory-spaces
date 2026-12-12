import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { knowledgeEntryPath, knowledgeManifests, knowledgeMarkdownFiles } from './backup-knowledge.mjs'
import { backupManifest } from './backup-snapshot.mjs'
import { backupCommitPaths, gitAttributes, installRootSnapshot, loadBackupManifest, pruneEmptyBackupDirectories, verifyRootSnapshot } from './backup-root.mjs'

export class BackupPushBlocked extends Error {}

const gitMarker = 'Nebula-Backup: 1'
const manifestTrailer = 'Nebula-Backup-Manifest: '

export function backupGit(directory,args,{input='',env={},allowFailure=false} = {}) {
  return new Promise((resolve,reject)=>{
    const proc = spawn('git',['-C',directory,...args],{
      env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',...env},
      windowsHide:true,timeout:120_000
    })
    let output = ''
    proc.stdout.setEncoding('utf8').on('data',chunk=>{output += chunk})
    proc.stderr.resume()
    proc.stdin.on('error',()=>{})
    proc.stdin.end(input)
    proc.on('error',error=>reject(new Error(error.code === 'ENOENT' ? '请先安装 Git' : 'Git 无法运行')))
    proc.on('close',status=>{
      if (status === 0) resolve(output.trimEnd())
      else if (allowFailure) resolve(null)
      else reject(new Error('Git '+args[0]+' 失败，请检查仓库状态或登录凭据'))
    })
  })
}

export async function backupGitInfo(directory) {
  const top = await backupGit(directory,['rev-parse','--show-toplevel'],{allowFailure:true})
  if (!top) return null
  const root = await fs.realpath(top.trim())
  if (path.relative(root,await fs.realpath(directory))) throw new Error('请选择独立的备份仓库根目录')
  const branch = await backupGit(directory,['symbolic-ref','--short','HEAD'],{allowFailure:true})
  if (!branch) throw new Error('请将备份仓库切换到本地分支')
  const remotes = await backupGit(directory,['remote','get-url','--push','--all','origin'],{allowFailure:true})
  const url = remotes?.trim() ?? ''
  return {branch,remote:githubBackupUrl(url,false) ?? ''}
}

export function githubBackupUrl(value, strict = true) {
  const match = /^https:\/\/github\.com\/([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(value)
  if (match && !['.','..'].includes(match[2])) return 'https://github.com/'+match[1]+'/'+match[2]+'.git'
  if (strict) throw new Error('请填写 GitHub 仓库的 HTTPS 地址')
  return null
}

export async function openPrivateBackupRepository(directory,url) {
  const repo = new URL(url).pathname.slice(1,-4)
  const urlInfo = new URL(url)
  const user = await backupGit(directory,['credential','fill'],{
    input:'protocol=https\nhost=github.com\npath='+repo+'.git\n\n',allowFailure:true
  })
  const credential = user?.match(/^password=(.+)\r?$/m)?.[1]?.trim()
  if (!credential) throw new BackupPushBlocked('GitHub 未登录或凭据已失效，请先更新系统 Git 凭据')
  const repoUrl = 'https://api.github.com/repos'+urlInfo.pathname.slice(0,-4)
  const api = (endpoint='',options={})=>fetch(repoUrl+endpoint,{
    headers:{Authorization:'Bearer '+credential,Accept:'application/vnd.github+json','User-Agent':'nebula-memory-backup'},
    redirect:'error',signal:AbortSignal.timeout(15_000),...options
  })
  const response = await api()
  if (!response.ok) {
    const reason = '无法核验 GitHub 私库或凭据（HTTP '+response.status+'）'
    if ([401,404].includes(response.status)) throw new BackupPushBlocked(reason)
    throw new Error(reason)
  }
  const data = await response.json()
  if (data.visibility !== 'private' || data.private !== true || data.full_name?.toLowerCase() !== repo.toLowerCase()) {
    throw new BackupPushBlocked('远端必须是已确认的 GitHub 私有仓库')
  }
  return {api}
}

export async function checkPrivateBackup(directory,url,branch) {
  await openPrivateBackupRepository(directory,url)
  await backupGit(directory,['check-ref-format','refs/heads/'+branch])
}

async function assertClean(directory) {
  const changed = await backupGit(directory,['status','--porcelain','--untracked-files=all'])
  if (changed) throw new Error('备份仓库有未提交文件，请处理后重试')
}

async function stageSnapshot(directory,manifest,paths) {
  await backupGit(directory,['--literal-pathspecs','add','-f','-A','--pathspec-from-file=-','--pathspec-file-nul'],
    {input:paths.join('\0')+'\0'})
  await backupGit(directory,['diff','--cached','--check'])
  const changed = (await backupGit(directory,['diff','--cached','--name-only','-z'])).split('\0').filter(Boolean)
  if (changed.some(name=>!paths.includes(name))) throw new Error('Git 暂存包含非备份文件')
  const names = manifest.files.map(file=>file.path)
  const input = names.map(name=>path.join(directory,name)).join('\n')+'\n'
  const hashes = (await backupGit(directory,['hash-object','--no-filters','--stdin-paths'],{input})).split(/\r?\n/)
  const index = new Map((await backupGit(directory,['ls-files','--stage','-z'])).split('\0').filter(Boolean).map(entry=>{
    const [metadata,name] = entry.split('\t')
    return [name,metadata.split(' ')[1]]
  }))
  if (names.some((name,i)=>index.get(name)!==hashes[i])) throw new Error('Git 暂存内容与根目录快照不一致')
}

export function manifestFromBackupMessage(message) {
  const encoded = typeof message==='string' && message.split(/\r?\n/).find(line=>line.startsWith(manifestTrailer))?.slice(manifestTrailer.length)
  return encoded ? loadBackupManifest(gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:64*1024*1024}).toString('utf8')) : null
}

export async function readBackupCommit(directory,ref='HEAD') {
  const message = await backupGit(directory,['log','-1','--format=%B',ref,'--'],{allowFailure:true})
  const embedded = manifestFromBackupMessage(message)
  if (embedded) return embedded
  const text = await backupGit(directory,['show',ref+':'+backupManifest],{allowFailure:true})
  return text ? loadBackupManifest(text) : null
}

async function setBackupGitAttributes(directory,files) {
  const file = await backupGit(directory,['rev-parse','--path-format=absolute','--git-path','info/attributes'])
  const previous = await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT') throw error})
  if (previous && !previous.isFile()) throw new Error('Git 本地属性须为普通文件')
  const text = previous ? await fs.readFile(file,'utf8') : ''
  const attrs = gitAttributes(text,files)
  if (attrs === text) return
  await fs.mkdir(path.dirname(file),{recursive:true})
  const stage = await fs.mkdtemp(path.join(path.dirname(file),'nebula-attrs-'))
  try {
    const staged = path.join(stage,'attributes')
    await fs.writeFile(staged,attrs)
    await fs.rename(staged,file)
  } finally {await fs.rm(stage,{recursive:true,force:true})}
}

export async function saveBackupCommit(directory,source,manifest) {
  await assertClean(directory)
  const info = await backupGitInfo(directory)
  if (!info) throw new Error('请先初始化备份仓库')
  const head = await backupGit(directory,['rev-parse','--verify','HEAD'],{allowFailure:true})
  const previous = head && await readBackupCommit(directory,head)
  const dataFiles = new Map([...(previous?.files ?? []),...manifest.files].map(file=>[file.path,file]))
  // The checkout was clean before installing raw-byte attributes. A clone can
  // have applied local newline rules, so refresh only the verified backup paths.
  await setBackupGitAttributes(directory,[...dataFiles.values()])
  if (previous?.format === 3) {
    try {await verifyRootSnapshot(directory,previous)}
    catch {
      await backupGit(directory,['checkout-index','--force','-z','--stdin'],{
        input:previous.files.map(file=>file.path).join('\0')+'\0'
      })
      await verifyRootSnapshot(directory,previous)
    }
  }
  if (previous?.format === 3 && previous.revision === manifest.revision && previous.extras === manifest.extras && manifest.backup_mode !== 'split-daily') return head
  const temp = head && await fs.mkdtemp(path.join(os.tmpdir(),'nebula-backup-git-'))
  const checkout = temp ? path.join(temp,'checkout') : directory
  let added = false
  try {
    if (temp) {
      await backupGit(directory,['-c','core.autocrlf=false','worktree','add','--detach','--quiet',checkout,head])
      added = true
    }
    const paths = await installRootSnapshot(checkout,source,manifest,path.join(temp || path.dirname(source),'rollback'),{git:true,previous})
    await stageSnapshot(checkout,manifest,paths)
    const data = gzipSync(JSON.stringify(manifest)).toString('base64')
    await backupGit(checkout,['commit','--allow-empty','-F','-'],{input:'备份星域记忆库\n\n'+gitMarker+'\n'+manifestTrailer+data+'\n'})
    const commit = (await backupGit(checkout,['rev-parse','HEAD'])).trim()
    if (temp) {
      await assertClean(directory)
      if (await backupGit(directory,['rev-parse','HEAD']) !== head ||
          (await backupGitInfo(directory)).branch !== info.branch) throw new Error('备份分支已变化，请重试')
      await backupGit(directory,['merge','--ff-only',commit])
    }
    await verifyRootSnapshot(directory,manifest)
    await pruneEmptyBackupDirectories(directory,manifest,previous)
    return commit
  } finally {
    if (added) await backupGit(directory,['worktree','remove','--force',checkout])
    if (temp) await fs.rm(temp,{recursive:true,force:true})
  }
}


export const knowledgeBranch = 'knowledge'
const legacyKnowledgePath = 'knowledge.jsonl'
const legacyKnowledgeMarker = 'Nebula-Knowledge: 1'
const markdownKnowledgeMarker = 'Nebula-Knowledge: 2'

async function knowledgeTree(directory, files) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'nebula-knowledge-'))
  try {
    const names = [...files.keys()]
    const paths = names.map((_,index)=>path.join(temp,String(index)))
    await Promise.all(paths.map((file,index)=>fs.writeFile(file,files.get(names[index]))))
    const hashes = (await backupGit(directory,['hash-object','-w','--no-filters','--stdin-paths'],{input:paths.join('\n')+'\n'})).split(/\r?\n/)
    const entries = [], root = []
    for (const [index,name] of names.entries()) {
      const line = '100644 blob '+hashes[index]+'\t'
      if (name.startsWith('entries/')) entries.push(line+name.slice('entries/'.length))
      else root.push(line+name)
    }
    if (entries.length) {
      const subtree = await backupGit(directory,['mktree'],{input:entries.join('\n')+'\n'})
      root.push('040000 tree '+subtree+'\tentries')
    }
    return await backupGit(directory,['mktree'],{input:root.join('\n')+'\n'})
  } finally {
    await fs.rm(temp,{recursive:true,force:true})
  }
}

async function markdownKnowledgeTree(directory,ref) {
  const rows = (await backupGit(directory,['ls-tree','-r','-t','-z',ref])).split('\0').filter(Boolean)
  const manifests = new Set()
  for (const row of rows) {
    const separator = row.indexOf('\t')
    const metadata = row.slice(0,separator), name = row.slice(separator+1)
    if (metadata.startsWith('040000 tree ') && name==='entries') continue
    if (!metadata.startsWith('100644 blob ')) return false
    if (knowledgeManifests.includes(name)) manifests.add(name)
    else if (!knowledgeEntryPath.test(name)) return false
  }
  return manifests.size===knowledgeManifests.length
}

async function writeKnowledgeCommit(directory,tree,parent,subject) {
  return backupGit(directory,['commit-tree',tree,...(parent?['-p',parent]:[]),'-F','-'],
    {input:subject+'\n\n'+markdownKnowledgeMarker+'\n'})
}

export async function saveKnowledgeCommit(directory, text) {
  const ref = 'refs/heads/'+knowledgeBranch
  const previous = await backupGit(directory,['rev-parse','--verify',ref],{allowFailure:true})
  let parent = previous
  let previousTree
  let previousProjection
  if (previous) {
    const message = (await backupGit(directory,['log','-1','--format=%B',previous])).split(/\r?\n/)
    if (message.includes(legacyKnowledgeMarker) &&
        await backupGit(directory,['ls-tree','--name-only',previous])===legacyKnowledgePath) {
      previousProjection = await backupGit(directory,['show',previous+':'+legacyKnowledgePath])
      previousTree = await knowledgeTree(directory,knowledgeMarkdownFiles(previousProjection))
      parent = await writeKnowledgeCommit(directory,previousTree,previous,'将知识清单转换为 Markdown')
    } else if (message.includes(markdownKnowledgeMarker) && await markdownKnowledgeTree(directory,previous)) {
      previousTree = await backupGit(directory,['rev-parse',previous+'^{tree}'])
    } else {
      throw new BackupPushBlocked('knowledge 分支含其他类型的提交')
    }
  }

  const tree = previousProjection===text.trimEnd() ? previousTree :
    await knowledgeTree(directory,knowledgeMarkdownFiles(text))
  const commit = tree===previousTree ? parent :
    await writeKnowledgeCommit(directory,tree,parent,'更新星域知识、关系和原件清单')
  if (commit!==previous) await backupGit(directory,['update-ref',ref,commit,previous ?? '0'.repeat(commit.length)])
  return commit
}
export async function publishBackupCommit(directory,url,branch,verify = checkPrivateBackup) {
  await verify(directory,url,branch)
  const configured = await backupGit(directory,['ls-remote','--get-url',url])
  if (configured !== url) throw new BackupPushBlocked('Git 地址重写与已确认的私库地址不一致')
  const ref = 'refs/heads/'+branch
  const head = await backupGit(directory,['rev-parse','--verify',ref])
  async function remoteHead() {
    return (await backupGit(directory,['ls-remote','--refs',url,ref])).split('\t')[0]
  }
  const old = await remoteHead()
  if (old === head) return head
  if (old && await backupGit(directory,['merge-base','--is-ancestor',old,head],{allowFailure:true}) === null) {
    throw new BackupPushBlocked('远端分支已有不同提交，已保留本地备份，请先核对分支')
  }
  const range = old ? old+'..'+head : head
  for (const commit of (await backupGit(directory,['rev-list',range])).split(/\r?\n/).filter(Boolean)) {
    const message = await backupGit(directory,['log','-1','--format=%B',commit])
    const files = (await backupGit(directory,['diff-tree','--root','--no-commit-id','--name-only','-r','-z',commit]))
      .split('\0').filter(Boolean)
    if (branch===knowledgeBranch) {
      const markers = message.split(/\r?\n/)
      const legacy = markers.includes(legacyKnowledgeMarker) && files.length===1 && files[0]===legacyKnowledgePath &&
        await backupGit(directory,['ls-tree','--name-only',commit])===legacyKnowledgePath
      const markdown = markers.includes(markdownKnowledgeMarker) && await markdownKnowledgeTree(directory,commit) &&
        files.every(name=>knowledgeManifests.includes(name) || knowledgeEntryPath.test(name) || name===legacyKnowledgePath)
      if (!legacy && !markdown) throw new BackupPushBlocked('远端待推送范围含非知识清单提交')
      continue
    }
    const current = await readBackupCommit(directory,commit)
    if (branch==='backup/daily' && current?.backup_mode!=='split-daily') {
      throw new BackupPushBlocked('每日分支含旧备份提交，请使用独立分支')
    }
    const allowed = backupCommitPaths(current,await readBackupCommit(directory,commit+'^'))
    if (!message.split(/\r?\n/).includes(gitMarker) || !current || (current.format < 3 && !files.length) || files.some(file=>!allowed.has(file))) {
      throw new BackupPushBlocked('远端待推送范围含非星域备份提交，请先核对仓库')
    }
  }
  const rewrites = await backupGit(directory,['config','--get-regexp','^url\\..*\\.pushinsteadof$'],{allowFailure:true})
  if (rewrites?.split(/\r?\n/).some(line=>{
    const prefix = line.slice(line.indexOf(' ')+1)
    return prefix && url.startsWith(prefix)
  })) throw new BackupPushBlocked('Git 推送地址重写与已确认的私库地址不一致')
  await backupGit(directory,['push','--no-follow-tags',url,head+':'+ref])
  if (await remoteHead() !== head) throw new Error('远端未返回本次备份提交，请重试核对')
  return head
}
