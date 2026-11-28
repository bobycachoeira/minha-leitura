import { test, expect, BOOKS, ESPOSA, MARIDO, type Backend, type Page } from './fixtures'

async function createInvite(backend: Backend, email: string): Promise<string> {
  const step = await backend.api<{ meta?: { stepUpToken?: string } }>('/api/auth/2fa/verify', {
    body: { userId: backend.ids.marido, code: backend.stepUpCode(MARIDO.email) },
  })
  const stepUp = step.data.meta?.stepUpToken
  expect(stepUp).toBeTruthy()
  const invite = await backend.api<{ token: string }>(`/api/spaces/${backend.space}/invites`, {
    token: backend.marido.token,
    stepUp,
    body: { email, role: 'viewer' },
  })
  expect(invite.status).toBe(201)
  return invite.data.token
}

async function loginWithCode(page: Page, backend: Backend, email: string): Promise<void> {
  await page.locator('input[type="email"]').fill(email)
  await page.getByRole('button', { name: /Enviar código/i }).click()
  await expect(page.getByText(/Se o e-mail existir/)).toBeVisible()

  let code: string | null = null
  for (let i = 0; i < 50 && !code; i += 1) {
    await page.waitForTimeout(100)
    code = backend.magicTokenFor(email)
  }
  expect(code).toBeTruthy()

  await page.locator('input[autocomplete="one-time-code"]').fill(code as string)
  await page.getByRole('button', { name: /Entrar com o código/i }).click()
}

test.describe('Convite por link', () => {
  test('avisa convite inválido sem mandar para o login', async ({ page, backend }) => {
    void backend
    await page.goto('/join?token=token-invalido')
    await expect(page.getByText(/Convite inválido/i)).toBeVisible({ timeout: 10_000 })
    await expect(page).toHaveURL(/\/join/)
  })

  test('convite válido valida o link e leva ao login', async ({ page, backend }) => {
    const token = await createInvite(backend, 'convidado-e2e@casal.test')
    await page.goto(`/join?token=${token}`)
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 })
    await expect(page).toHaveURL(/redirect=/)
  })

  test('mantém o convite mesmo reabrindo o login sem o redirect', async ({ page, backend }) => {
    const guest = `convidado-${Date.now()}@casal.test`
    const token = await createInvite(backend, guest)

    await page.goto(`/join?token=${token}`)
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 })

    // Simula reabrir o app/login direto (sem o redirect) para pegar o código.
    await page.goto('/login')
    await loginWithCode(page, backend, guest)

    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('ml.space')), { timeout: 15_000 })
      .toBe(backend.space)
    await expect(page).not.toHaveURL(/onboarding/)
  })

  test('entra no espaço só fazendo login, sem abrir o link', async ({ page, backend }) => {
    const guest = `convidado-${Date.now()}@casal.test`
    await createInvite(backend, guest)

    await page.goto('/login')
    await loginWithCode(page, backend, guest)

    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('ml.space')), { timeout: 15_000 })
      .toBe(backend.space)
    await expect(page).not.toHaveURL(/onboarding/)

    await page.goto('/space')
    await expect(page.getByText('Membros', { exact: true })).toBeVisible({ timeout: 15_000 })
  })

  test('convidado baixa e vê o acervo já cadastrado no espaço', async ({ page, backend }) => {
    const guest = `convidado-${Date.now()}@casal.test`
    await createInvite(backend, guest)
    // Simula um cursor global antigo (de outro espaço) que não pode esconder o histórico.
    await page.addInitScript(() => localStorage.setItem('ml.cursor', '999999'))

    await page.goto('/login')
    await loginWithCode(page, backend, guest)
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('ml.space')), { timeout: 15_000 })
      .toBe(backend.space)

    await page.goto('/library')
    await expect(page.getByText(BOOKS.domCasmurro.title).first()).toBeVisible({ timeout: 20_000 })
  })

  test('guarda leva ao convite em vez do onboarding', async ({ page, backend }) => {
    const token = await createInvite(backend, ESPOSA.email)
    await page.addInitScript(
      ({ session, invite }) => {
        localStorage.setItem('ml.token', session)
        localStorage.setItem('ml.pending.inviteToken', invite)
      },
      { session: backend.esposa.token, invite: token },
    )

    await page.goto('/onboarding')
    await expect(page).toHaveURL(/\/space\?invite=/, { timeout: 15_000 })
    await expect(page.getByText('Membros', { exact: true })).toBeVisible({ timeout: 15_000 })
  })
})
