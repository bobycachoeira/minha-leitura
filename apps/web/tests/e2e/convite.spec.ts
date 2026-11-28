import { test, expect, MARIDO } from './fixtures'

test.describe('Convite por link', () => {
  test('avisa convite inválido sem mandar para o login', async ({ page, backend }) => {
    void backend
    await page.goto('/join?token=token-invalido')
    await expect(page.getByText(/Convite inválido/i)).toBeVisible({ timeout: 10_000 })
    await expect(page).toHaveURL(/\/join/)
  })

  test('convite válido valida o link e leva ao login', async ({ page, backend }) => {
    const step = await backend.api<{ meta?: { stepUpToken?: string } }>('/api/auth/2fa/verify', {
      body: { userId: backend.ids.marido, code: backend.stepUpCode(MARIDO.email) },
    })
    const stepUp = step.data.meta?.stepUpToken
    expect(stepUp).toBeTruthy()

    const invite = await backend.api<{ token: string }>(`/api/spaces/${backend.space}/invites`, {
      token: backend.marido.token,
      stepUp,
      body: { email: 'convidado-e2e@casal.test', role: 'viewer' },
    })
    expect(invite.status).toBe(201)

    await page.goto(`/join?token=${invite.data.token}`)
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 })
    await expect(page).toHaveURL(/redirect=/)
  })
})
