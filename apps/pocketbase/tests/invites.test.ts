import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { magicCodeFor, pbAvailable, startPocketBase, type PocketBaseInstance } from './harness.js'

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function base32Bytes(input: string): Buffer {
  const clean = input.replace(/=+$/, '').replace(/\s/g, '').toUpperCase()
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of clean) {
    const index = BASE32.indexOf(char)
    if (index === -1) continue
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

function totp(secret: string): string {
  const counter = Math.floor(Date.now() / 1000 / 30)
  const buffer = Buffer.alloc(8)
  buffer.writeBigUInt64BE(BigInt(counter))
  const hmac = createHmac('sha1', base32Bytes(secret)).update(buffer).digest()
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f
  const code =
    ((((hmac[offset] ?? 0) & 0x7f) << 24) |
      ((hmac[offset + 1] ?? 0) << 16) |
      ((hmac[offset + 2] ?? 0) << 8) |
      (hmac[offset + 3] ?? 0)) %
    1_000_000
  return String(code).padStart(6, '0')
}

interface ApiOptions {
  method?: string
  token?: string
  stepUp?: string
  body?: unknown
}

async function api<T>(
  pb: PocketBaseInstance,
  path: string,
  options: ApiOptions = {},
): Promise<{ status: number; data: T }> {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  if (options.stepUp) headers['X-Step-Up-Token'] = options.stepUp
  const response = await fetch(`${pb.url}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  return { status: response.status, data: (text ? JSON.parse(text) : undefined) as T }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let sequence = 0
function uniqueEmail(prefix: string): string {
  sequence += 1
  return `${prefix}-${Date.now()}-${sequence}@example.com`
}

async function createUser(pb: PocketBaseInstance, email: string): Promise<void> {
  const result = await api(pb, '/api/collections/users/records', {
    token: pb.adminToken,
    body: {
      email,
      name: email.split('@')[0],
      password: 'secret12345',
      passwordConfirm: 'secret12345',
      active: true,
    },
  })
  if (result.status >= 400) throw new Error(`createUser failed: ${JSON.stringify(result.data)}`)
}

async function requestCode(pb: PocketBaseInstance, email: string): Promise<string> {
  const result = await api(pb, '/api/auth/magic-link/request', { body: { email } })
  expect(result.status).toBe(200)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await sleep(50)
    const code = magicCodeFor(pb.logs(), email)
    if (code) return code
  }
  throw new Error(`magic code not logged for ${email}`)
}

async function login(pb: PocketBaseInstance, email: string): Promise<string> {
  const code = await requestCode(pb, email)
  const result = await api<{ token?: string }>(pb, '/api/auth/magic-link/verify', {
    body: { token: code, email, deviceId: 'vitest' },
  })
  if (result.status >= 400 || !result.data.token) {
    throw new Error(`login failed: ${JSON.stringify(result.data)}`)
  }
  return result.data.token
}

describe.skipIf(!pbAvailable)('invites (integration)', () => {
  let pb: PocketBaseInstance
  let ownerToken = ''
  let ownerId = ''
  let spaceId = ''
  let stepUp = ''

  async function createInvite(email: string, role: 'partner' | 'viewer' = 'partner') {
    const result = await api<{ inviteId: string; token: string; link?: string; expiresAt?: string }>(
      pb,
      `/api/spaces/${spaceId}/invites`,
      { token: ownerToken, stepUp, body: { email, role } },
    )
    if (result.status >= 400) throw new Error(`invite failed: ${JSON.stringify(result.data)}`)
    return result.data
  }

  beforeAll(async () => {
    pb = await startPocketBase({
      port: 19700 + Math.floor(Math.random() * 200),
      env: { CF_MAIL_HOST: '' },
    })
    const ownerEmail = uniqueEmail('owner')
    await createUser(pb, ownerEmail)
    ownerToken = await login(pb, ownerEmail)
    const me = await api<{ id: string }>(pb, '/api/auth/me', { token: ownerToken })
    ownerId = me.data.id
    const space = await api<{ id: string }>(pb, '/api/spaces', {
      token: ownerToken,
      body: { name: 'Invites' },
    })
    spaceId = space.data.id

    const setup = await api<{ secret: string }>(pb, '/api/auth/2fa/setup', {
      token: ownerToken,
      body: {},
    })
    await api(pb, '/api/auth/2fa/confirm', {
      token: ownerToken,
      body: { code: totp(setup.data.secret) },
    })
    const verify = await api<{ meta?: { stepUpToken?: string } }>(pb, '/api/auth/2fa/verify', {
      body: { userId: ownerId, code: totp(setup.data.secret) },
    })
    stepUp = verify.data.meta?.stepUpToken ?? ''
    if (!stepUp) throw new Error('missing step-up token')
  }, 60_000)

  afterAll(async () => {
    if (pb) await pb.stop()
  })

  it('valida o link, envia e-mail e aceita com o e-mail convidado', async () => {
    const email = uniqueEmail('guest')
    const invite = await createInvite(email, 'viewer')
    expect(invite.link).toContain('/join?token=' + invite.token)
    expect(pb.logs()).toContain('[mailer/dev] to=' + email)
    // TTL generoso por padrão (7 dias) para não expirar antes de ser lido.
    expect(new Date(invite.expiresAt as string).getTime()).toBeGreaterThan(
      Date.now() + 24 * 60 * 60 * 1000,
    )

    const status = await api<{ status: string }>(pb, `/api/invites/${invite.token}/status`)
    expect(status.status).toBe(200)
    expect(status.data.status).toBe('valid')

    const guestToken = await login(pb, email)
    const accepted = await api(pb, '/api/invites/accept', {
      token: guestToken,
      body: { token: invite.token },
    })
    expect(accepted.status).toBe(200)

    const used = await api<{ code?: string }>(pb, `/api/invites/${invite.token}/status`)
    expect(used.status).toBe(410)
    expect(used.data.code).toBe('invite_used')
  })

  it('aceita o convite pelo e-mail da conta no login, sem usar o link', async () => {
    const email = uniqueEmail('claim')
    const invite = await createInvite(email, 'viewer')
    const guestToken = await login(pb, email)

    const claimed = await api<{ spaceId?: string | null }>(pb, '/api/invites/claim', {
      token: guestToken,
      body: {},
    })
    expect(claimed.status).toBe(200)
    expect(claimed.data.spaceId).toBe(spaceId)

    const spaces = await api<Array<{ id: string }>>(pb, '/api/spaces', { token: guestToken })
    expect(spaces.data.some((space) => space.id === spaceId)).toBe(true)

    // O convite foi consumido: um segundo claim não encontra mais nada.
    const again = await api<{ spaceId?: string | null }>(pb, '/api/invites/claim', {
      token: guestToken,
      body: {},
    })
    expect(again.data.spaceId).toBeNull()

    const status = await api(pb, `/api/invites/${invite.token}/status`)
    expect(status.status).toBe(410)
  })

  it('recusa o aceite feito com outro e-mail', async () => {
    const invited = uniqueEmail('invited')
    const other = uniqueEmail('other')
    const invite = await createInvite(invited, 'viewer')
    await createUser(pb, other)
    const otherToken = await login(pb, other)

    const accepted = await api<{ code?: string }>(pb, '/api/invites/accept', {
      token: otherToken,
      body: { token: invite.token },
    })
    expect(accepted.status).toBe(403)
    expect(accepted.data.code).toBe('email_mismatch')
  })

  it('avisa convite expirado e ainda provisiona a conta para o login', async () => {
    const email = uniqueEmail('late')
    const invite = await createInvite(email, 'viewer')
    await api(pb, `/api/collections/invites/records/${invite.inviteId}`, {
      token: pb.adminToken,
      method: 'PATCH',
      body: { expires_at: new Date(Date.now() - 60_000).toISOString() },
    })

    const status = await api<{ code?: string }>(pb, `/api/invites/${invite.token}/status`)
    expect(status.status).toBe(410)
    expect(status.data.code).toBe('invite_expired')

    // O provisionamento ignora a expiração: o código de acesso é enviado.
    const guestToken = await login(pb, email)
    const claimed = await api<{ spaceId?: string | null }>(pb, '/api/invites/claim', {
      token: guestToken,
      body: {},
    })
    expect(claimed.data.spaceId).toBeNull()

    const accepted = await api<{ code?: string }>(pb, '/api/invites/accept', {
      token: guestToken,
      body: { token: invite.token },
    })
    expect(accepted.status).toBe(410)
    expect(accepted.data.code).toBe('invite_expired')
  })
})
