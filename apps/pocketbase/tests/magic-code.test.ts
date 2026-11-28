import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  magicCodeFor,
  pbAvailable,
  startPocketBase,
  type PocketBaseInstance,
} from './harness.js'

interface ApiOptions {
  method?: string
  token?: string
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
  const response = await fetch(`${pb.url}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  return { status: response.status, data: (text ? JSON.parse(text) : undefined) as T }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

let sequence = 0
function uniqueEmail(prefix: string): string {
  sequence += 1
  return `${prefix}-${Date.now()}-${sequence}@example.com`
}

async function createUser(pb: PocketBaseInstance, email: string): Promise<string> {
  const result = await api<{ id: string }>(pb, '/api/collections/users/records', {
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
  return result.data.id
}

async function requestCode(pb: PocketBaseInstance, email: string): Promise<string> {
  const before = pb.logs().length
  const result = await api(pb, '/api/auth/magic-link/request', { body: { email } })
  expect(result.status).toBe(200)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await sleep(50)
    if (pb.logs().length <= before) continue
    const code = magicCodeFor(pb.logs(), email)
    if (code) return code
  }
  throw new Error(`magic code not logged for ${email}`)
}

async function verify(
  pb: PocketBaseInstance,
  token: string,
  email: string,
): Promise<{ status: number; data: { token?: string; code?: string } }> {
  return api(pb, '/api/auth/magic-link/verify', {
    body: { token, email, deviceId: 'vitest' },
  })
}

async function meEmail(pb: PocketBaseInstance, token: string): Promise<string> {
  const me = await api<{ email: string }>(pb, '/api/auth/me', { token })
  return me.data.email
}

describe.skipIf(!pbAvailable)('magic code lifecycle (integration)', () => {
  let pb: PocketBaseInstance

  beforeAll(async () => {
    pb = await startPocketBase({ port: 19100 + Math.floor(Math.random() * 300) })
  }, 60_000)

  afterAll(async () => {
    if (pb) await pb.stop()
  })

  it('invalidates the previous code when resending', async () => {
    const email = uniqueEmail('resend')
    await createUser(pb, email)

    const first = await requestCode(pb, email)
    const second = await requestCode(pb, email)
    expect(second).not.toBe(first)

    const oldCode = await verify(pb, first, email)
    expect(oldCode.status).toBe(401)

    const newCode = await verify(pb, second, email)
    expect(newCode.status).toBe(200)
    expect(await meEmail(pb, newCode.data.token!)).toBe(email)
  })

  it('binds the code to the e-mail and never logs into another account', async () => {
    const alice = uniqueEmail('alice')
    const bob = uniqueEmail('bob')
    await createUser(pb, alice)
    await createUser(pb, bob)

    const aliceCode = await requestCode(pb, alice)
    const bobCode = await requestCode(pb, bob)

    const crossed = await verify(pb, aliceCode, bob)
    expect(crossed.status).toBe(401)

    const aliceLogin = await verify(pb, aliceCode, alice)
    expect(aliceLogin.status).toBe(200)
    expect(await meEmail(pb, aliceLogin.data.token!)).toBe(alice)

    const bobLogin = await verify(pb, bobCode, bob)
    expect(bobLogin.status).toBe(200)
    expect(await meEmail(pb, bobLogin.data.token!)).toBe(bob)
  })
})

describe.skipIf(!pbAvailable)('magic code expiration (integration)', () => {
  let pb: PocketBaseInstance

  beforeAll(async () => {
    pb = await startPocketBase({
      port: 19400 + Math.floor(Math.random() * 300),
      env: { CF_MAGIC_TTL_MINUTES: '0' },
    })
  }, 60_000)

  afterAll(async () => {
    if (pb) await pb.stop()
  })

  it('rejects a code after its ttl', async () => {
    const email = uniqueEmail('expired')
    await createUser(pb, email)

    const code = await requestCode(pb, email)
    await sleep(20)
    const result = await verify(pb, code, email)
    expect(result.status).toBe(401)
    expect(result.data.code).toBe('invalid_token')
  })
})
