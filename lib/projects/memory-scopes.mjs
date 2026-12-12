import fs from 'node:fs'
import path from 'node:path'

const PROJECT = /^P[0-9]+$/
const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/
const personalKeys = ['id', 'status', 'level', 'title', 'concept_key', 'scope', 'definition']
const fields = ['title', 'concept_key', 'scope', 'definition']
export const selected = value => value === true || value === 'true'
export const rank = Object.freeze({ project: 0, linked_scene: 1, company: 2, personal: 3 })

function entries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(item => item.isFile() && item.name.endsWith('.json'))
      .map(item => JSON.parse(fs.readFileSync(path.join(dir, item.name), 'utf8')))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function scopedFile(root, ref, prefix) {
  if (typeof ref !== 'string' || !ref.startsWith(prefix) ||
      ref.includes('\\') || ref.split('/').some(part => !part || part === '..' || part === '.')) return null
  const file = path.join(root, ref)
  try {
    const resolved = fs.realpathSync(file)
    const relative = path.relative(root, resolved)
    if (relative.startsWith('..') || path.isAbsolute(relative) || relative.split(path.sep).join('/') !== ref ||
        !fs.statSync(resolved).isFile()) return null
    return fs.readFileSync(resolved)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function freshCompany(vault, item, registeredProjects) {
  if (!KEY.test(item.id ?? '')) return false
  const fixed = scopedFile(vault, item.fixed_ref, 'curation/')
  const current = scopedFile(vault, item.path, 'wiki/')
  const pinnedRef = 'memory-scopes/drafts/' + item.id + '/approved-wiki.snapshot'
  const pinned = scopedFile(vault, pinnedRef, 'memory-scopes/')
  if (typeof item.review_ref !== 'string' || !/^curation\/\d{4}-\d{2}-\d{2}_\d{3}\/review\.md$/.test(item.review_ref)) return false
  const prefix = item.review_ref.slice(0, -'review.md'.length)
  if (item.fixed_ref !== prefix + 'fixed.md.snapshot') return false
  const review = scopedFile(vault, item.review_ref, 'curation/')
  const published = scopedFile(vault, prefix + 'publish.md', 'curation/')
  const index = scopedFile(vault, 'index.md', 'index.md')
  if (!published?.toString('utf8').includes(item.path) || !index?.toString('utf8').includes('](' + item.path + ')')) return false
  const approvalBytes = scopedFile(vault, item.review_ref.replace(/review\.md$/, 'memory-approval.json'), 'curation/')
  const draftBytes = scopedFile(vault, 'memory-scopes/drafts/' + item.id + '/draft.json', 'memory-scopes/')
  if (!fixed || !current || !review || !approvalBytes || !draftBytes || !pinned || !current.equals(fixed) || !current.equals(pinned)) return false
  const approval = JSON.parse(approvalBytes.toString('utf8'))
  const decisions = [...review.toString('utf8').matchAll(/^固定稿\s*[：:]?\s*(PASS|FAIL|BLOCKED)\b/gm)]
  if (approval.promotion_id !== item.id || approval.decision !== 'PASS' || approval.confirmed !== true ||
      approval.target !== item.path || approval.scope !== item.scope || !approval.reviewer ||
      !approval.maintainer || approval.reviewer === approval.maintainer ||
      !review.toString('utf8').includes(approval.reviewer) || decisions.at(-1)?.[1] !== 'PASS') return false
  const draft = JSON.parse(draftBytes.toString('utf8'))
  if (draft.level !== 'company' || draft.workspace_id !== item.workspace_id || !Array.isArray(draft.sources) ||
      fields.some(key => draft[key] !== item[key]) ||
      JSON.stringify(approval.targets) !== JSON.stringify(item.targets) ||
      JSON.stringify(draft.targets) !== JSON.stringify(item.targets) ||
      JSON.stringify(approval.versions ?? []) !== JSON.stringify(item.versions ?? []) ||
      JSON.stringify(draft.versions ?? []) !== JSON.stringify(item.versions ?? [])) return false
  const refs = [...draft.sources, ...(draft.authority_ref ? [draft.authority_ref] : [])]
  return refs.length > 0 && refs.every((ref, i) => {
    if (typeof ref !== 'string') return false
    const source = scopedFile(vault, ref, ref.startsWith('raw/') ? 'raw/' : 'memory/')
    if (ref.startsWith('memory/')) {
      const contexts = registeredProjects.get(ref.split('/')[1])
      const lines = source?.toString('utf8').split(/\r?\n/) ?? []
      const end = lines.indexOf('---', 1)
      const header = lines.slice(1, end)
      const declared = header.find(line => /^context_ids:\s*/.test(line))
      if (!contexts || lines[0] !== '---' || end < 0 || !declared ||
          !header.some(line => /^status:\s*(?:confirmed|"confirmed")\s*$/.test(line))) return false
      const ids = JSON.parse(declared.slice(declared.indexOf(':') + 1))
      if (!Array.isArray(ids) || !ids.some(id => contexts.has(id))) return false
    }
    const snapshot = scopedFile(vault, 'memory-scopes/drafts/' + item.id + '/source-' + i + '.snapshot', 'memory-scopes/')
    return source && snapshot && source.equals(snapshot)
  })
}

export function classifications(platform, workspaceId) {
  if (!platform) return { projects: new Map(), links: [] }
  const base = path.join(platform, 'knowledge', 'memory-scopes')
  const projects = new Map(entries(path.join(base, 'projects'))
    .filter(item => item.workspace_id === workspaceId && PROJECT.test(item.project_id) &&
      ['product', 'scene'].includes(item.project_type))
    .map(item => [item.project_id, item.project_type]))
  const links = entries(path.join(base, 'links')).filter(item => item.workspace_id === workspaceId &&
    projects.get(item.product_id) === 'product' && projects.get(item.scene_id) === 'scene' &&
    Array.isArray(item.exposures))
  return { projects, links }
}

export function sharedPages(platform, registryRoot, scope, personal, registeredProjects) {
  const vault = path.join(platform, 'knowledge')
  const base = path.join(vault, 'memory-scopes')
  const pages = []
  const review = []
  for (const item of entries(path.join(base, 'company'))) {
    if (item.workspace_id !== scope.workspace_id || item.level !== 'company' ||
        item.status !== 'published' || !Array.isArray(item.targets) ||
        !item.targets.includes(scope.project_id) || !fields.every(key => typeof item[key] === 'string')) continue
    if (!freshCompany(vault, item, registeredProjects)) {
      review.push({ level: 'company', path: 'knowledge/' + item.path, concept_key: item.concept_key })
      continue
    }
    pages.push({ ...item, path: 'knowledge/' + item.path, confirmation_ref: 'knowledge/' + item.review_ref,
      source_ids: [], evidence_refs: [], aliases: [], versions: item.versions ?? [] })
  }
  if (personal) {
    for (const item of entries(path.join(registryRoot, 'personal-knowledge'))) {
      if (!KEY.test(item.id ?? '') || item.level !== 'personal' || !fields.every(key => typeof item[key] === 'string') ||
          !Object.keys(item).every(key => personalKeys.includes(key))) continue
      const ref = 'personal/' + item.id
      if (item.status === 'needs_review') review.push({ level: 'personal', path: ref, concept_key: item.concept_key })
      else if (item.status === 'confirmed') {
        pages.push({ ...item, path: ref, confirmation_ref: '个人确认', source_ids: [], evidence_refs: [], aliases: [], versions: item.versions ?? [] })
      }
    }
  }
  return { pages, review }
}

export function openShared(platform, page) {
  if (page.level === 'personal') return '# ' + page.title + '\n\n' + page.definition
  const bytes = scopedFile(platform, page.path, 'knowledge/wiki/')
  const fixed = scopedFile(platform, 'knowledge/' + page.fixed_ref, 'knowledge/curation/')
  const pinned = scopedFile(platform, 'knowledge/memory-scopes/drafts/' + page.id + '/approved-wiki.snapshot',
    'knowledge/memory-scopes/')
  if (!bytes || !fixed || !pinned || !bytes.equals(fixed) || !bytes.equals(pinned)) {
    throw new Error('公司记忆原文已变化或不可读取')
  }
  return bytes.toString('utf8')
}
