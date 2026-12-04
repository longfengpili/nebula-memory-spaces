import {randomBytes,randomUUID} from 'node:crypto'
import {tokenHash} from './team-access.mjs'
import {ownerPrincipal} from './owner-principal.mjs'

export class OwnerConnections {
  constructor(db,service) {
    this.db = db
    this.service = service
    db.exec(`CREATE TABLE IF NOT EXISTS owner_connections (
      id TEXT PRIMARY KEY, digest BLOB UNIQUE NOT NULL, client TEXT NOT NULL,
      client_type TEXT NOT NULL, issued_at INTEGER NOT NULL, revoked_at INTEGER)`)
  }

  issue(client,kind) {
    const id = randomUUID()
    const token = randomBytes(32).toString('base64url')
    this.db.prepare('INSERT INTO owner_connections VALUES(?,?,?,?,?,NULL)')
      .run(id,tokenHash(token),client,kind,Date.now())
    return {id,token}
  }

  principal(id,kind) {
    const row = this.db.prepare('SELECT id,client,client_type FROM owner_connections WHERE id=? AND revoked_at IS NULL AND client_type=?').get(id,kind)
    return row ? ownerPrincipal(this.service,row) : null
  }

  authenticate(token) {
    if (typeof token !== 'string' || token.length !== 43) return null
    const row = this.db.prepare("SELECT id,client,client_type FROM owner_connections WHERE digest=? AND revoked_at IS NULL AND client_type IN ('api','data-agent')").get(tokenHash(token))
    return row ? ownerPrincipal(this.service,row) : null
  }

  list() {
    return this.db.prepare('SELECT id,client,client_type,issued_at,revoked_at FROM owner_connections ORDER BY issued_at DESC').all()
  }

  revoke(id) {
    return Boolean(this.db.prepare('UPDATE owner_connections SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(Date.now(),id).changes)
  }
}
