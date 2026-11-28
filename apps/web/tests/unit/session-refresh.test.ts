import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiFetch, onTokenRefresh, setAccessToken, tokenExpiresAt } from '../../src/api/client.js'

const DAY = 24 * 60 * 60 * 1000

function fakeJwt(expiresInMs: number): string {
  const payload = btoa(JSON.stringify({ exp: Math.floor((Date.now() + expiresInMs) / 1000) }))
  const base64url = payload.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `header.${base64url}.signature`
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockFetch(freshToken: string): string[] {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      calls.push(String(url))
      if (String(url).endsWith('/auth-refresh')) return Promise.resolve(json({ token: freshToken }))
      return Promise.resolve(json({ id: 'u1' }))
    }),
  )
  return calls
}

describe('session token refresh', () => {
  afterEach(() => {
    setAccessToken(null)
    onTokenRefresh(null)
    vi.unstubAllGlobals()
  })

  it('reads the expiry from the jwt', () => {
    const expiresAt = tokenExpiresAt(fakeJwt(60_000))
    expect(expiresAt).not.toBeNull()
    expect(expiresAt! - Date.now()).toBeGreaterThan(50_000)
  })

  it('renews the token before it expires', async () => {
    const fresh = fakeJwt(30 * DAY)
    setAccessToken(fakeJwt(60 * 60 * 1000))
    let persisted: string | null = null
    onTokenRefresh((next) => {
      persisted = next
    })
    const calls = mockFetch(fresh)

    await apiFetch('/api/auth/me')

    expect(calls[0]).toContain('/auth-refresh')
    expect(persisted).toBe(fresh)
  })

  it('does not renew a token that is still fresh', async () => {
    setAccessToken(fakeJwt(30 * DAY))
    const calls = mockFetch(fakeJwt(30 * DAY))

    await apiFetch('/api/auth/me')

    expect(calls.some((url) => url.endsWith('/auth-refresh'))).toBe(false)
  })
})
