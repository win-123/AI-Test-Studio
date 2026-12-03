import Fastify from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import argon2 from 'argon2'
import pg from 'pg'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const { Pool } = pg
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? '0.0.0.0'
const accessTtlSeconds = Number(process.env.ACCESS_TOKEN_TTL_SECONDS ?? 900)
const refreshTtlDays = Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30)
const databaseUrl = process.env.DATABASE_URL
const allowedOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map(x => x.trim()).filter(Boolean)
if (!databaseUrl) throw new Error('DATABASE_URL is required')
if (!Number.isInteger(accessTtlSeconds) || accessTtlSeconds < 60 || accessTtlSeconds > 3600) throw new Error('ACCESS_TOKEN_TTL_SECONDS must be between 60 and 3600')
if (!Number.isInteger(refreshTtlDays) || refreshTtlDays < 1 || refreshTtlDays > 365) throw new Error('REFRESH_TOKEN_TTL_DAYS must be between 1 and 365')
if (process.env.NODE_ENV === 'production' && allowedOrigins.length === 0) throw new Error('CORS_ORIGINS must be configured in production')

const pool = new Pool({ connectionString: databaseUrl, max: 10, ssl: process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: true } : undefined })
const app = Fastify({ logger: true, bodyLimit: 16 * 1024 })
await app.register(cors, {
  credentials: false,
  origin(origin, callback) {
    if (!origin || process.env.NODE_ENV !== 'production' || allowedOrigins.includes(origin)) callback(null, true)
    else callback(new Error('Origin not allowed'), false)
  },
})
await app.register(rateLimit, { global: true, max: 120, timeWindow: '1 minute' })
await pool.query(await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8'))

const credentialsSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(12).max(256),
})
const registerSchema = credentialsSchema.extend({ displayName: z.string().trim().max(80).optional().default('') })
const tokenSchema = z.object({ refreshToken: z.string().min(40).max(200) })
const hashToken = value => createHash('sha256').update(value).digest('hex')
const newToken = () => randomBytes(48).toString('base64url')
const publicUser = row => ({ id: row.id, email: row.email, displayName: row.display_name, emailVerified: row.email_verified_at !== null })
const badRequest = (reply, message = 'Invalid request') => reply.code(400).send({ error: { code: 'INVALID_REQUEST', message } })

async function issueSession(client, userId) {
  const accessToken = newToken()
  const refreshToken = newToken()
  const accessExpiresAt = new Date(Date.now() + accessTtlSeconds * 1000)
  const refreshExpiresAt = new Date(Date.now() + refreshTtlDays * 86400_000)
  const id = randomUUID()
  await client.query(
    `INSERT INTO app_sessions (id,user_id,access_token_hash,access_expires_at,refresh_token_hash,refresh_expires_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, userId, hashToken(accessToken), accessExpiresAt, hashToken(refreshToken), refreshExpiresAt],
  )
  return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn: accessTtlSeconds }
}

app.get('/health', async () => ({ ok: true, service: 'ai-test-studio-account' }))

app.post('/v1/auth/register', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (request, reply) => {
  const parsed = registerSchema.safeParse(request.body)
  if (!parsed.success) return badRequest(reply, 'Email or password does not meet requirements')
  const email = parsed.data.email.toLowerCase()
  const passwordHash = await argon2.hash(parsed.data.password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const inserted = await client.query(
      `INSERT INTO app_users (email,password_hash,display_name) VALUES ($1,$2,$3)
       ON CONFLICT DO NOTHING RETURNING id,email,display_name,email_verified_at`,
      [email, passwordHash, parsed.data.displayName],
    )
    if (inserted.rowCount !== 1) {
      await client.query('ROLLBACK')
      return reply.code(409).send({ error: { code: 'EMAIL_EXISTS', message: 'An account with this email already exists' } })
    }
    const tokens = await issueSession(client, inserted.rows[0].id)
    await client.query('COMMIT')
    return reply.code(201).send({ user: publicUser(inserted.rows[0]), ...tokens })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally { client.release() }
})

app.post('/v1/auth/login', { config: { rateLimit: { max: 8, timeWindow: '15 minutes' } } }, async (request, reply) => {
  const parsed = credentialsSchema.safeParse(request.body)
  if (!parsed.success) return badRequest(reply, 'Invalid email or password')
  const result = await pool.query('SELECT id,email,password_hash,display_name,email_verified_at,disabled_at FROM app_users WHERE lower(email)=lower($1)', [parsed.data.email])
  const user = result.rows[0]
  const valid = user ? await argon2.verify(user.password_hash, parsed.data.password).catch(() => false) : false
  if (!valid || user.disabled_at) return reply.code(401).send({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' } })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const tokens = await issueSession(client, user.id)
    await client.query('COMMIT')
    return { user: publicUser(user), ...tokens }
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error }
  finally { client.release() }
})

app.post('/v1/auth/refresh', { config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } }, async (request, reply) => {
  const parsed = tokenSchema.safeParse(request.body)
  if (!parsed.success) return badRequest(reply, 'Refresh token is required')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const found = await client.query(
      `SELECT s.id AS session_id,s.user_id AS id,s.refresh_expires_at,s.revoked_at,u.email,u.display_name,u.email_verified_at,u.disabled_at
       FROM app_sessions s JOIN app_users u ON u.id=s.user_id
       WHERE s.refresh_token_hash=$1 FOR UPDATE OF s`, [hashToken(parsed.data.refreshToken)],
    )
    const session = found.rows[0]
    if (!session || new Date(session.refresh_expires_at) <= new Date() || session.disabled_at) {
      await client.query('ROLLBACK')
      return reply.code(401).send({ error: { code: 'SESSION_INVALID', message: 'Session is invalid or expired' } })
    }
    if (session.revoked_at) {
      // A rotated refresh token was replayed. Revoke all active sessions for this user.
      await client.query('UPDATE app_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [session.id])
      await client.query('COMMIT')
      return reply.code(401).send({ error: { code: 'REFRESH_REUSE_DETECTED', message: 'Session security check failed; sign in again' } })
    }
    await client.query('UPDATE app_sessions SET revoked_at=now() WHERE id=$1', [session.session_id])
    const tokens = await issueSession(client, session.id)
    await client.query('COMMIT')
    return { user: publicUser(session), ...tokens }
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error }
  finally { client.release() }
})

async function authenticate(request, reply) {
  const header = request.headers.authorization ?? ''
  const match = /^Bearer ([A-Za-z0-9_-]{40,200})$/.exec(header)
  if (!match) return reply.code(401).send({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } })
  const result = await pool.query(
    `SELECT u.id,u.email,u.display_name,u.email_verified_at
     FROM app_sessions s JOIN app_users u ON u.id=s.user_id
     WHERE s.access_token_hash=$1 AND s.access_expires_at>now() AND s.revoked_at IS NULL AND u.disabled_at IS NULL`,
    [hashToken(match[1])],
  )
  if (!result.rows[0]) return reply.code(401).send({ error: { code: 'SESSION_EXPIRED', message: 'Session expired' } })
  request.appUser = result.rows[0]
  await pool.query('UPDATE app_sessions SET last_used_at=now() WHERE access_token_hash=$1', [hashToken(match[1])])
}

app.get('/v1/auth/me', { preHandler: authenticate }, async request => ({ user: publicUser(request.appUser) }))
app.post('/v1/auth/logout', async (request, reply) => {
  const header = request.headers.authorization ?? ''
  const match = /^Bearer ([A-Za-z0-9_-]{40,200})$/.exec(header)
  const parsed = tokenSchema.safeParse(request.body)
  const accessHash = match ? hashToken(match[1]) : null
  const refreshHash = parsed.success ? hashToken(parsed.data.refreshToken) : null
  if (accessHash || refreshHash) {
    await pool.query(
      `UPDATE app_sessions SET revoked_at=now() WHERE revoked_at IS NULL
       AND (($1::text IS NOT NULL AND access_token_hash=$1) OR ($2::text IS NOT NULL AND refresh_token_hash=$2))`,
      [accessHash, refreshHash],
    )
  }
  return reply.code(204).send()
})

app.setErrorHandler((error, request, reply) => {
  request.log.error({ err: error }, 'account service request failed')
  if (reply.sent) return
  reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'The account service could not complete the request' } })
})

const shutdown = async () => { await app.close(); await pool.end(); process.exit(0) }
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
await app.listen({ port, host })
