import { readBackupRevision } from './backup-snapshot.mjs'

export function recallNeighbours(items, relations) {
  const byId = new Map()
  const neighbours = new Map()
  if (!relations.length) return { byId,neighbours }
  const visible = new Map(items.map(item=>[item.id,item]))
  const add = (origin,target,type) => {
    if (!neighbours.has(origin)) neighbours.set(origin,[])
    neighbours.get(origin).push({ target,type })
  }
  for (const { from,to,type='related' } of relations) {
    if (!visible.has(from) || !visible.has(to)) continue
    byId.set(from,visible.get(from))
    byId.set(to,visible.get(to))
    add(from,to,type)
    add(to,from,type)
  }
  return { byId,neighbours }
}

function fitsCache(graph, archives) {
  const budget = 8 * 1024 * 1024
  let bytes = 0
  for (const [id,item] of graph.byId) {
    bytes += 256 + JSON.stringify(item).length * 2 + graph.neighbours.get(id).length * 128
    if (bytes > budget) return false
  }
  for (const archive of archives) {
    bytes += 192 + JSON.stringify(archive).length * 2
    if (bytes > budget) return false
  }
  return true
}

export class RecallNeighbourCache {
  #cached

  constructor(service) {
    this.service = service
  }

  read(config, readDocument, inScope, unfiltered) {
    const { database,sourceArchive } = this.service
    const load = (readReferences) => {
      const { items,relations,unavailable } = this.service.catalogOverview(config,true,readDocument,inScope,readReferences)
      return { graph:recallNeighbours(items.filter(inScope),relations),unavailable }
    }
    if (!database || !unfiltered || database.db.isTransaction) return load().graph

    // Promotion visibility can change when a data-agent directory changes outside SQLite.
    const readBindings = () => JSON.stringify(database.relationMaintenance?.aiBindings() ?? [])
    let revision, bindings, native
    try {
      revision = readBackupRevision(database.db)
      if (revision !== this.#cached?.revision) this.#cached = undefined
      native = Boolean(this.#cached) || this.service.workspaces().every(space=>space.workspace_id==='default' || space.storage==='native')
      if (native) bindings = readBindings()
    } catch {
      return load().graph
    }
    if (!native) return load().graph

    const stillCurrent = () => {
      try { return bindings === readBindings() && revision === readBackupRevision(database.db) }
      catch { return false }
    }
    const retry = () => {
      this.#cached = undefined
      return database.transaction(()=>load().graph,{readOnly:true})
    }
    const cached = this.#cached
    if (cached && cached.bindings === bindings) {
      let unchanged = false
      try {
        unchanged = cached.archives.every(({entry,targets})=>{
          const current = sourceArchive.recallReferences(entry,readDocument)
          return targets.length === current.length && targets.every((target,i)=>target===current[i])
        })
      } catch { /* Re-read through the existing unavailable-source handling. */ }
      if (unchanged) return stillCurrent() ? cached.graph : retry()
    }

    this.#cached = undefined
    const archives = []
    const { graph,unavailable } = load(item=>{
      const { id,updated_at,source_kind } = item
      const entry = { id,updated_at,source_kind }
      const targets = sourceArchive.recallReferences(entry,readDocument)
      archives.push({entry,targets})
      return targets
    })
    // Only hold a read transaction when a concurrent update makes the first read inconclusive.
    if (!stillCurrent()) return retry()
    if (!unavailable.length && fitsCache(graph,archives)) this.#cached = { graph,revision,bindings,archives }
    return graph
  }
}
