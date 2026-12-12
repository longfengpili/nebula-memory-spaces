import { backupGit, githubBackupUrl, manifestFromBackupMessage, openPrivateBackupRepository } from './backup-git.mjs'
import { saveRestoreArchive } from './restore-archive.mjs'

const validCommit = value=>typeof value==='string' && /^[a-f0-9]{40}$/.test(value)

export class GitHubMemoryRestore {
  constructor(directory) { this.directory = directory }

  async snapshots(remote,branch) {
    const url = githubBackupUrl(remote)
    if (typeof branch!=='string' || !branch.trim() || branch.length>180) throw new Error('请输入备份分支')
    await backupGit(this.directory,['check-ref-format','refs/heads/'+branch])
    const {api} = await openPrivateBackupRepository(this.directory,url)
    const items = []
    for (let page=1; page<=3 && items.length<8;page++){
      const query = new URLSearchParams({sha:branch,per_page:20,page})
      const response = await api('/commits?'+query)
      if (!response.ok) throw new Error('无法读取备份分支（HTTP '+response.status+'）')
      const commits = await response.json()
      for (const row of commits) {
        if (!validCommit(row.sha)) continue
        const manifest = manifestFromBackupMessage(row.commit?.message)
        if (manifest?.format===3) {
          items.push({commit:row.sha,created_at:manifest.created_at,files:manifest.files.length,
            bytes:manifest.files.reduce((total,file)=>total+file.size,0)})
        }
        if (items.length===8) break
      }
      if (commits.length<20) break
    }
    if (!items.length) throw new Error('此分支近 60 个提交中没有可恢复的新格式备份')
    return {remote:url,branch,items}
  }

  async download(selection,archive) {
    const {remote,commit} = selection
    if (!validCommit(commit)) throw new Error('请选择有效的备份提交')
    const {api} = await openPrivateBackupRepository(this.directory,remote)
    const details = await api('/git/commits/'+commit)
    if (!details.ok) throw new Error('无法读取选定提交（HTTP '+details.status+'）')
    const row = await details.json()
    const manifest = manifestFromBackupMessage(row.message)
    if (row.sha!==commit || manifest?.format!==3) throw new Error('选定提交缺少有效的备份校验清单')
    const signal = AbortSignal.timeout(20*60*1000)
    let response = await api('/zipball/'+commit,{redirect:'manual',signal})
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) throw new Error('GitHub 未返回备份下载地址')
      const target = new URL(location)
      if (target.origin!=='https://codeload.github.com' || target.username || target.password) {
        throw new Error('GitHub 返回了无法验证的下载地址')
      }
      response = await fetch(target,{redirect:'error',signal})
    }
    if (!response.ok) throw new Error('备份下载失败（HTTP '+response.status+'）')
    await saveRestoreArchive(response.body,archive)
    return manifest
  }
}
