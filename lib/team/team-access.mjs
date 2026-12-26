import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from '../node-sqlite.mjs'
import { instanceKey, openActivation, sealActivation } from './team-access-envelope.mjs'

export const teamPermissions = ['read_memory', 'read_profile', 'write_memory', 'write_profile', 'read_source', 'read_receipt', 'inspect', 'verify_wiki']
export const tokenHash = value => createHash('sha256').update(value).digest()

function identifier(value) {
  return typeof value === 'string' && value.length <= 160 && value.trim().length > 0 && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)
}

function validScope(scope) {
  if (!scope) return false
  if (scope.layer === 'personal') return scope.workspace_id == null && scope.project_id == null
  if (!identifier(scope.workspace_id)) return false
  if (scope.layer === 'workspace') return scope.project_id == null
  return scope.layer === 'project' && identifier(scope.project_id)
}

export function allowsTeamAccess(principal, permission, scope) {
  if (!validScope(scope) || !teamPermissions.includes(permission)) return false
  return principal?.isAdmin === true || Boolean(principal?.grants?.some(grant =>
    grant.layer === scope.layer && (grant.workspace_id ?? null) === (scope.workspace_id ?? null)
    && (grant.project_id ?? null) === (scope.project_id ?? null) && grant.permissions.includes(permission)))
}

function normalizeGrant(grant) {
  if (!validScope(grant) || !Array.isArray(grant.permissions) || !grant.permissions.length ||
      !grant.permissions.every(p => teamPermissions.includes(p))) throw new TypeError('授权范围或权限无效')
  const scope = {layer:grant.layer, permissions:[...new Set(grant.permissions)]}
  if (grant.workspace_id) scope.workspace_id = grant.workspace_id
  if (grant.project_id) scope.project_id = grant.project_id
  return scope
}

function normalizeGrants(grants) {
  if (!Array.isArray(grants) || !grants.length || grants.length > 256) throw new TypeError('授权范围无效')
  return grants.map(normalizeGrant)
}

function lifetime(minutes = 30) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 525600) throw new TypeError('有效时间须为 1 至 525600 整分钟')
  return minutes * 60000
}

function status(row, now) {
  if (row.revoked) return 'revoked'
  if (!row.pending) return 'active'
  return row.expires_at > now ? 'pending' : 'expired'
}

function credentialRecord(input) {
  if (!input || ![input.actor_id, input.actor_name, input.client].every(identifier)) throw new TypeError('凭据身份不能为空')
  if(input.actor_id==='instance-owner' || input.actor_id==='administrator') throw new TypeError('此标识由实例所有者使用')
  return {id:randomUUID(), actor_id:input.actor_id, actor_name:input.actor_name,
    client:input.client, grants:normalizeGrants(input.grants)}
}

export class TeamAccess {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700})
    fs.closeSync(fs.openSync(file, 'a', 0o600))
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA busy_timeout=5000')
    this.db.exec('CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, digest BLOB UNIQUE NOT NULL, record TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)')
    // 旧库中的凭据已激活。新库及旧库迁移使用同一个事务。
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const columns = this.db.prepare('PRAGMA table_info(credentials)').all()
      if (!columns.some(column => column.name === 'activation_digest')) {
        this.db.exec('ALTER TABLE credentials ADD COLUMN activation_digest BLOB; ALTER TABLE credentials ADD COLUMN expires_at INTEGER')
      }
      for (const [name, type] of [['issued_at','INTEGER'], ['activated_at','INTEGER'], ['revoked_at','INTEGER'], ['envelope_digest','BLOB']]) {
        if (!columns.some(column => column.name === name)) this.db.exec('ALTER TABLE credentials ADD COLUMN ' + name + ' ' + type)
      }
      this.key = instanceKey(this.db)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  issue(input) {
    const credential = credentialRecord(input)
    const token = randomBytes(32).toString('base64url')
    const now = Date.now()
    this.db.prepare('INSERT INTO credentials (id,digest,record,issued_at,activated_at) VALUES (?,?,?,?,?)').run(credential.id, tokenHash(token), JSON.stringify(credential), now, now)
    return {token, credential}
  }

  issueActivation(input, serverUrl) {
    if (!['data-agent', 'mcp', 'api'].includes(input?.client_type)) throw new TypeError('接入类型无效')
    const credential = {...credentialRecord(input), client_type:input.client_type}
    const duration = lifetime(input.valid_minutes)
    const code = randomBytes(32).toString('base64url')
    const envelope = sealActivation(this.key, serverUrl, {credential_id:credential.id, client_type:credential.client_type,
      activation_code:code, actor_id:credential.actor_id, actor_name:credential.actor_name, client:credential.client})
    const now = Date.now()
    this.db.prepare('INSERT INTO credentials (id,digest,record,activation_digest,envelope_digest,issued_at,expires_at) VALUES (?,randomblob(32),?,?,?,?,?)')
      .run(credential.id, JSON.stringify(credential), tokenHash(code), tokenHash(envelope.ciphertext), now, now + duration)
    return envelope
  }

  preview(envelope, origin) {
    const input = openActivation(this.key, origin, envelope)
    if (!identifier(input?.credential_id)) return null
    return this.db.prepare(`SELECT id AS credential_id,json_extract(record,'$.client_type') AS client_type
      FROM credentials WHERE id=? AND envelope_digest=? AND revoked=0 AND (activated_at IS NOT NULL OR expires_at>?)`)
      .get(input.credential_id, tokenHash(envelope.ciphertext), Date.now()) ?? null
  }

  activate(envelope, origin) {
    const token = randomBytes(32).toString('base64url')
    return this.consumeActivation(envelope,origin,tokenHash(token)) ? {token} : null
  }

  consumeActivation(envelope,origin,digest,requiredType) {
    const input = openActivation(this.key, origin, envelope)
    if (!identifier(input?.credential_id) || typeof input.activation_code !== 'string' ||
        (requiredType && input.client_type !== requiredType)) return false
    const now = Date.now()
    const result = this.db.prepare(`UPDATE credentials SET digest=?,activation_digest=NULL,activated_at=?
      WHERE id=? AND activation_digest=? AND envelope_digest=? AND revoked=0 AND expires_at>? AND json_extract(record,'$.client_type')=?`)
      .run(digest, now, input.credential_id, tokenHash(input.activation_code), tokenHash(envelope.ciphertext), now, input.client_type)
    return Boolean(result.changes)
  }

  list() {
    const now = Date.now()
    return this.db.prepare('SELECT record,revoked,activation_digest IS NOT NULL AS pending,issued_at,expires_at,activated_at,revoked_at FROM credentials ORDER BY rowid DESC').all()
      .map(row => ({...JSON.parse(row.record), revoked:Boolean(row.revoked), status:status(row, now),
        issued_at:row.issued_at, expires_at:row.expires_at, activated_at:row.activated_at, revoked_at:row.revoked_at}))
  }

  reissue(id, options, origin) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare('SELECT record,revoked,activation_digest IS NOT NULL AS pending,expires_at FROM credentials WHERE id=?').get(id)
      const current = row && status(row, Date.now())
      let result
      if (!row) result = {status:404, error:'授权不存在'}
      else if (current === 'revoked' || options?.expected_status !== current) result = {status:409, error:'授权状态已变化，请刷新后重试'}
      else if (current === 'active' && options.confirm_disconnect !== true) result = {status:409, error:'换发将断开当前连接，请先确认'}
      else {
        const envelope = this.issueActivation({...JSON.parse(row.record), valid_minutes:options.valid_minutes}, origin)
        this.revoke(id)
        result = {envelope}
      }
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  authenticate(token) {
    if (typeof token !== 'string' || token.length !== 43) return null
    const row = this.db.prepare('SELECT record FROM credentials WHERE digest=? AND revoked=0 AND activation_digest IS NULL').get(tokenHash(token))
    return row ? JSON.parse(row.record) : null
  }

  revoke(id) {
    return Boolean(this.db.prepare('UPDATE credentials SET revoked=1,revoked_at=?,activation_digest=NULL WHERE id=? AND revoked=0').run(Date.now(), id).changes)
  }

  update(id, grants) {
    const row = this.db.prepare("UPDATE credentials SET record=json_set(record,'$.grants',json(?)) WHERE id=? AND revoked=0 RETURNING record")
      .get(JSON.stringify(normalizeGrants(grants)), id)
    return row ? JSON.parse(row.record) : null
  }

  close() { this.db.close() }
}
