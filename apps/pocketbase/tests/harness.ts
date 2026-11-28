import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'

const BINARY = resolve(import.meta.dirname, '../pocketbase')
const ADMIN_EMAIL = 'admin@test.local'
const ADMIN_PASSWORD = 'secret12345'

/** True when a PocketBase binary is available for integration tests. */
export const pbAvailable = existsSync(BINARY)

export interface PocketBaseInstance {
  url: string
  dataDir: string
  adminToken: string
  logs: () => string
  stop: () => Promise<void>
}

export interface StartOptions {
  port?: number
  env?: Record<string, string>
}

/**
 * Boots an ephemeral PocketBase instance against a temporary data dir and runs
 * the migrations in `pb_migrations/`. Integration tests are skipped when the
 * binary is absent so the suite stays green on machines without it.
 */
export async function startPocketBase(options: StartOptions = {}): Promise<PocketBaseInstance> {
  if (!pbAvailable) throw new Error('PocketBase binary not found')
  const dataDir = mkdtempSync(resolve(tmpdir(), 'ml-pb-'))
  const hooksDir = resolve(import.meta.dirname, '../pb_hooks')
  const migrationsDir = resolve(import.meta.dirname, '../pb_migrations')
  const port = options.port ?? 8099
  const baseUrl = `http://127.0.0.1:${port}`

  spawnSync(BINARY, ['superuser', 'upsert', ADMIN_EMAIL, ADMIN_PASSWORD, `--dir=${dataDir}`], {
    encoding: 'utf8',
  })

  const child: ChildProcess = spawn(
    BINARY,
    ['serve', `--http=127.0.0.1:${port}`, `--dir=${dataDir}`, `--hooksDir=${hooksDir}`, `--migrationsDir=${migrationsDir}`],
    { env: { ...process.env, ...(options.env ?? {}) }, stdio: ['ignore', 'pipe', 'pipe'] },
  )

  let output = ''
  child.stdout?.on('data', (chunk) => (output += chunk.toString()))
  child.stderr?.on('data', (chunk) => (output += chunk.toString()))

  await waitForHttp(`${baseUrl}/api/health`, 20_000)

  const authResponse = await fetch(`${baseUrl}/api/collections/_superusers/auth-with-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  })
  const authJson = (await authResponse.json()) as { token: string }

  return {
    url: baseUrl,
    dataDir,
    adminToken: authJson.token,
    logs: () => output,
    stop: async () => {
      child.kill('SIGTERM')
      await new Promise((r) => child.once('exit', r))
    },
  }
}

/** Latest code logged for an e-mail (used because SMTP is disabled in tests). */
export function magicCodeFor(logs: string, email: string): string | null {
  const lines = logs.split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? ''
    if (!line.includes('MAGIC_CODE')) continue
    const start = line.indexOf('{')
    if (start === -1) continue
    try {
      const parsed = JSON.parse(line.slice(start)) as { email?: string; code?: string }
      if (parsed.email === email && parsed.code) return parsed.code
    } catch {
      // ignore malformed lines
    }
  }
  return null
}

async function waitForHttp(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`PocketBase did not start within ${timeoutMs}ms`)
}
