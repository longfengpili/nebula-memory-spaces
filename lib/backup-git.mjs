import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { backupManifest, snapshotFolder } from './backup-snapshot.mjs'

export class BackupPushBlocked extends Error {}

const gitMarker = 'Nebula-Backup: 1'
const allowedSnapshotPath = name=>name === backupManifest || name === '.gitattributes' || name.startsWith(snapshotFolder+'/')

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

export async function checkPrivateBackup(directory,url,branch) {
  const repo = new URL(url).pathname.slice(1,-4)
  const urlInfo = new URL(url)
  const user = await backupGit(directory,['credential','fill'],{
    input:'protocol=https\nhost=github.com\npath='+repo+'.git\n\n',allowFailure:true
  })
  const credential = user?.match(/^password=(.+)\r?$/m)?.[1]?.trim()
  if (!credential) throw new BackupPushBlocked('GitHub 未登录或凭据已失效，请先更新系统 Git 凭据')
  const response = await fetch('https://api.github.com/repos'+urlInfo.pathname.slice(0,-4),{
    headers:{Authorization:'Bearer '+credential,Accept:'application/vnd.github+json','User-Agent':'nebula-memory-backup'},
    redirect:'error',signal:AbortSignal.timeout(15_000)
  })
  if (!response.ok) {
    const reason = '无法核验 GitHub 私库或凭据（HTTP '+response.status+'）'
    if ([401,404].includes(response.status)) throw new BackupPushBlocked(reason)
    throw new Error(reason)
  }
  const data = await response.json()
  if (data.visibility !== 'private' || data.private !== true || data.full_name?.toLowerCase() !== repo.toLowerCase()) {
    throw new BackupPushBlocked('远端必须是已确认的 GitHub 私有仓库')
  }
  await backupGit(directory,['check-ref-format','refs/heads/'+branch])
}

async function assertClean(directory) {
  const changed = await backupGit(directory,['status','--porcelain','--untracked-files=all'])
  if (changed) throw new Error('备份仓库有未提交文件，请处理后重试')
}

async function installSnapshot(directory,source,manifest) {
  const target = path.join(directory,snapshotFolder)
  const old = await fs.lstat(target).catch(error=>{if (error.code!=='ENOENT') throw error})
  if (old) {
    const prior = await fs.readFile(path.join(directory,backupManifest),'utf8').then(JSON.parse)
    if (!old.isDirectory() || prior.format !== 1) throw new Error('备份目录已有同名的非星域快照')
    await fs.rm(target,{recursive:true})
  }
  await fs.cp(source,target,{recursive:true,errorOnExist:true,force:false})
  await fs.writeFile(path.join(directory,backupManifest),JSON.stringify(manifest,null,2)+'\n')
  const attributeFile = path.join(directory,'.gitattributes')
  const attributeStat = await fs.lstat(attributeFile).catch(error=>{if (error.code!=='ENOENT') throw error})
  if (attributeStat && !attributeStat.isFile()) throw new Error('备份仓库的 .gitattributes 必须为普通文件')
  const attributes = await fs.readFile(attributeFile,'utf8').catch(error=>{
    if (error.code!=='ENOENT') throw error
    return ''
  })
  const rule = '/snapshot/** binary -filter -ident -working-tree-encoding'
  if (!attributes.split(/\r?\n/).includes(rule)) {
    await fs.writeFile(attributeFile,attributes+(attributes && !attributes.endsWith('\n') ? '\n' : '')+rule+'\n')
  }
}

async function stageSnapshot(directory,manifest) {
  const paths = [snapshotFolder,backupManifest,'.gitattributes']
  await backupGit(directory,['add','-f','-A','--',...paths])
  await backupGit(directory,['diff','--cached','--check'])
  // Git attributes or hooks must not silently rewrite archived bytes.
  const expected = new Set(manifest.files.map(file=>snapshotFolder+'/'+file.path))
  const entries = (await backupGit(directory,['ls-files','-z','--',snapshotFolder])).split('\0').filter(Boolean)
  if (entries.length !== expected.size || entries.some(name=>!expected.has(name))) {
    throw new Error('Git 暂存文件与备份清单不一致')
  }
  const input = entries.map(name=>path.join(directory,name)).join('\n')+'\n'
  const objects = (await backupGit(directory,['hash-object','--no-filters','--stdin-paths'],{input})).split(/\r?\n/)
  const index = (await backupGit(directory,['ls-files','--stage','-z','--',snapshotFolder])).split('\0').filter(Boolean)
  if (index.some((entry,i)=>entry.split(' ')[1]!==objects[i])) throw new Error('Git 暂存内容与快照字节不一致')
}

export async function saveBackupCommit(directory,source,manifest) {
  await assertClean(directory)
  const info = await backupGitInfo(directory)
  if (!info) throw new Error('请先初始化备份仓库')
  const head = await backupGit(directory,['rev-parse','--verify','HEAD'],{allowFailure:true})
  const temp = head && await fs.mkdtemp(path.join(os.tmpdir(),'nebula-backup-git-'))
  const checkout = temp ? path.join(temp,'checkout') : directory
  let added = false
  try {
    if (temp) {
      await backupGit(directory,['worktree','add','--detach','--quiet',checkout,head])
      added = true
    }
    await installSnapshot(checkout,source,manifest)
    await stageSnapshot(checkout,manifest)
    await backupGit(checkout,['commit','-m','备份星域记忆库','-m',gitMarker])
    const commit = (await backupGit(checkout,['rev-parse','HEAD'])).trim()
    if (temp) {
      await assertClean(directory)
      if (await backupGit(directory,['rev-parse','HEAD']) !== head ||
          (await backupGitInfo(directory)).branch !== info.branch) throw new Error('备份分支已变化，请重试')
      await backupGit(directory,['merge','--ff-only',commit])
    }
    return commit
  } finally {
    if (added) await backupGit(directory,['worktree','remove','--force',checkout])
    if (temp) await fs.rm(temp,{recursive:true,force:true})
  }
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
    if (!message.split(/\r?\n/).includes(gitMarker) || !files.length || files.some(file=>!allowedSnapshotPath(file))) {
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
