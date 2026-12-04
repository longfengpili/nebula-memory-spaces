import {randomBytes, randomUUID} from 'node:crypto'
import {tokenHash} from './team-access.mjs'

const secret = () => randomBytes(32).toString('base64url')
export const oauthScope = 'nebula.mcp'
export const businessScope = 'nebula.business'
const accessSeconds = 3600
const refreshMs = 30 * 86400000

export class OAuthError extends Error {}
function requireValue(value, error = 'invalid_request') {
  if (!value) throw new OAuthError(error)
}
function validRedirect(value) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return false
  const url = new URL(value)
  return !url.username && !url.password && !value.includes('#') && !/[\s\\]/u.test(value) &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
}

export class TeamOAuth {
  constructor(access,{owners,teamEnabled=()=>true}={}) {
    this.owners = owners
    this.teamEnabled = teamEnabled
    this.access = access
    this.db = access.db
    this.flows = new Map()
    this.codes = new Map()
    this.db.exec(`CREATE TABLE IF NOT EXISTS mcp_clients(id TEXT PRIMARY KEY, metadata TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mcp_tokens(digest BLOB PRIMARY KEY, kind TEXT NOT NULL, credential TEXT NOT NULL,
      client TEXT NOT NULL, resource TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS mcp_token_expiry ON mcp_tokens(expires)`)
  }

  register(meta) {
    const redirects = meta?.redirect_uris
    requireValue(Array.isArray(redirects) && redirects.length && redirects.length <= 8 && redirects.every(validRedirect), 'invalid_redirect_uri')
    requireValue(!meta.token_endpoint_auth_method || meta.token_endpoint_auth_method === 'none','invalid_client_metadata')
    const name = meta.client_name ?? 'MCP client'
    requireValue(typeof name === 'string' && name.length <= 160,'invalid_client_metadata')
    const metadata = JSON.stringify({client_name:name,redirect_uris:redirects})
    requireValue(this.db.prepare('SELECT count(*) AS n FROM mcp_clients').get().n < 10000,'temporarily_unavailable')
    const client_id = randomUUID()
    this.db.prepare('INSERT INTO mcp_clients VALUES (?,?)').run(client_id,metadata)
    return {client_id,...JSON.parse(metadata),token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']}
  }

  remember(map, item, ttl) {
    const now = Date.now()
    for (const [id, record] of map) if (record.expires <= now) map.delete(id)
    requireValue(map.size < 1000,'temporarily_unavailable')
    const id = secret()
    map.set(id,{...item,expires:now+ttl})
    return id
  }

  begin(p, origin) {
    const row = this.db.prepare('SELECT metadata FROM mcp_clients WHERE id=?').get(p.client_id ?? '')
    requireValue(row,'invalid_client')
    const client = JSON.parse(row.metadata)
    requireValue(client.redirect_uris.includes(p.redirect_uri) && p.response_type === 'code')
    requireValue(p.code_challenge_method === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(p.code_challenge))
    const native = p.resource === origin+'/api/team' && ['api','data-agent'].includes(p.client_type)
    requireValue(native || p.resource === origin+'/mcp','invalid_target')
    requireValue(!p.scope || p.scope === (native ? businessScope : oauthScope),'invalid_scope')
    return this.remember(this.flows,{request:p,client:client.client_name},600000)
  }

  flow(id,origin) {
    const flow = this.flows.get(id)
    requireValue(flow && flow.expires > Date.now() && new URL(flow.request.resource).origin === origin)
    return flow
  }

  pending(envelope,origin) {
    requireValue(this.teamEnabled(),'invalid_grant')
    const preview = this.access.preview(envelope,origin)
    requireValue(preview?.client_type === 'mcp','invalid_grant')
    const row = this.db.prepare('SELECT record FROM credentials WHERE id=? AND revoked=0 AND activation_digest IS NOT NULL AND expires_at>?').get(preview.credential_id,Date.now())
    requireValue(row,'invalid_grant')
    return JSON.parse(row.record)
  }

  preview(id,envelope,origin) {
    const flow = this.flow(id,origin)
    requireValue(flow.request.resource === origin+'/mcp','invalid_target')
    delete flow.envelope
    const record = this.pending(envelope,origin)
    Object.assign(flow,{envelope,record})
    return record
  }

  approve(id,origin,owner=false) {
    const flow = this.flow(id,origin)
    if (owner) requireValue(this.owners,'access_denied')
    else requireValue(flow.envelope && JSON.stringify(this.pending(flow.envelope,origin)) === JSON.stringify(flow.record),'invalid_grant')
    const code = this.remember(this.codes,{...flow,owner},60000)
    this.flows.delete(id)
    return code
  }

  exchange(p,origin) {
    const resource = p.resource || origin+'/mcp'
    requireValue([origin+'/mcp',origin+'/api/team'].includes(resource),'invalid_target')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const now = Date.now()
      this.db.prepare('DELETE FROM mcp_tokens WHERE expires<=?').run(now)
      let credential
      let refreshExpiry = now + refreshMs
      if (p.grant_type === 'authorization_code') {
        const flow = this.codes.get(p.code)
        requireValue(flow && flow.expires > now,'invalid_grant')
        const request = flow.request
        requireValue(request.client_id === p.client_id && request.redirect_uri === p.redirect_uri &&
          request.resource === resource && p.resource === resource &&
          /^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier) &&
          tokenHash(p.code_verifier).toString('base64url') === request.code_challenge,'invalid_grant')
        if (flow.owner) {
          const native = resource === origin+'/api/team'
          const connection = this.owners.issue(flow.client,native ? request.client_type : 'mcp')
          if (native) {
            this.db.exec('COMMIT')
            this.codes.delete(p.code)
            return {access_token:connection.token,credential_id:connection.id,token_type:'Bearer',scope:businessScope}
          }
          credential = connection.id
        } else {
          const record = this.pending(flow.envelope,origin)
          requireValue(JSON.stringify(record) === JSON.stringify(flow.record) && this.access.consumeActivation(flow.envelope,origin,randomBytes(32),'mcp'),'invalid_grant')
          credential = record.id
        }
      } else if (p.grant_type === 'refresh_token') {
        requireValue(typeof p.refresh_token === 'string' && typeof p.client_id === 'string','invalid_grant')
        requireValue(!p.scope || p.scope === oauthScope,'invalid_scope')
        const row = this.db.prepare("DELETE FROM mcp_tokens WHERE digest=? AND kind='refresh' AND client=? AND resource=? RETURNING credential,expires")
          .get(tokenHash(p.refresh_token),p.client_id,resource)
        requireValue(row && this.principal(row.credential),'invalid_grant')
        credential = row.credential
        refreshExpiry = row.expires
      } else throw new OAuthError('unsupported_grant_type')
      const insert = this.db.prepare('INSERT INTO mcp_tokens VALUES(?,?,?,?,?,?)')
      const access_token = 'mcp_at_'+secret()
      const refresh_token = 'mcp_rt_'+secret()
      insert.run(tokenHash(access_token),'access',credential,p.client_id,resource,now+accessSeconds*1000)
      insert.run(tokenHash(refresh_token),'refresh',credential,p.client_id,resource,refreshExpiry)
      this.db.exec('COMMIT')
      if (p.grant_type === 'authorization_code') this.codes.delete(p.code)
      return {access_token,refresh_token,token_type:'Bearer',expires_in:accessSeconds,scope:oauthScope}
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  principal(id) {
    const owner = this.owners?.principal(id,'mcp')
    if (owner) return owner
    if (!this.teamEnabled()) return null
    const row = this.db.prepare("SELECT record FROM credentials WHERE id=? AND revoked=0 AND activated_at IS NOT NULL AND json_extract(record,'$.client_type')='mcp'").get(id)
    return row ? JSON.parse(row.record) : null
  }

  authenticate(token,origin) {
    if (typeof token !== 'string' || !/^mcp_at_[a-zA-Z0-9_-]{43}$/.test(token)) return null
    const row = this.db.prepare("SELECT credential FROM mcp_tokens WHERE digest=? AND kind='access' AND resource=? AND expires>?")
      .get(tokenHash(token),origin+'/mcp',Date.now())
    return row ? this.principal(row.credential) : null
  }
}
