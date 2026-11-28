const PENDING_INVITE_KEY = 'ml.pending.inviteToken'

/** Guarda o token do convite para não perder o fluxo se o login for reaberto. */
export function setPendingInvite(token: string): void {
  localStorage.setItem(PENDING_INVITE_KEY, token)
}

export function getPendingInvite(): string | null {
  return localStorage.getItem(PENDING_INVITE_KEY)
}

export function clearPendingInvite(): void {
  localStorage.removeItem(PENDING_INVITE_KEY)
}

/** Rota de aceite para onde o login deve voltar enquanto houver convite pendente. */
export function pendingInvitePath(): string | null {
  const token = getPendingInvite()
  return token ? `/space?invite=${token}` : null
}
