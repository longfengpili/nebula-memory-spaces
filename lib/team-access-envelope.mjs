import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes } from 'node:crypto'

// 调用方在授权库的 BEGIN IMMEDIATE 事务中初始化实例密钥。
export function instanceKey(db) {
  db.exec('CREATE TABLE IF NOT EXISTS activation_key (id INTEGER PRIMARY KEY CHECK(id=1), private_pem TEXT NOT NULL)')
  const stored = db.prepare('SELECT private_pem FROM activation_key WHERE id=1').get()
  const privateKey = stored ? createPrivateKey(stored.private_pem) : generateKeyPairSync('rsa', {modulusLength:2048}).privateKey
  if (!stored) db.prepare('INSERT INTO activation_key VALUES (1,?)').run(privateKey.export({type:'pkcs8', format:'pem'}))
  const publicKey = createPublicKey(privateKey)
  const id = createHash('sha256').update(publicKey.export({type:'spki', format:'der'})).digest('base64url')
  return {id, privateKey, publicKey}
}

function header(origin, id) {
  return Buffer.from(JSON.stringify([2, origin, id]))
}

export function sealActivation(key, origin, payload) {
  const secret = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  cipher.setAAD(header(origin, key.id))
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  const wrapped = publicEncrypt({key:key.publicKey, oaepHash:'sha256'}, secret)
  return {version:2, server_url:origin, key_id:key.id,
    ciphertext:Buffer.concat([wrapped, iv, cipher.getAuthTag(), body]).toString('base64url')}
}

export function openActivation(key, origin, envelope) {
  if (!envelope || Object.keys(envelope).length !== 4 || envelope.version !== 2 ||
      envelope.server_url !== origin || envelope.key_id !== key.id || typeof envelope.ciphertext !== 'string' ||
      envelope.ciphertext.length > 16000 || !/^[a-zA-Z0-9_-]+$/.test(envelope.ciphertext)) return null
  const data = Buffer.from(envelope.ciphertext, 'base64url')
  if (data.length <= 284 || data.toString('base64url') !== envelope.ciphertext) return null
  try {
    const secret = privateDecrypt({key:key.privateKey, oaepHash:'sha256'}, data.subarray(0,256))
    const cipher = createDecipheriv('aes-256-gcm', secret, data.subarray(256,268))
    cipher.setAAD(header(origin, key.id))
    cipher.setAuthTag(data.subarray(268,284))
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(284)), cipher.final()]).toString('utf8'))
  } catch { return null }
}
