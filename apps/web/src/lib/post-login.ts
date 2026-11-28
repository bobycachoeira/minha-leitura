import { claimPendingInvite } from '../api/space-api.js'
import { useSessionStore } from '../stores/session.js'
import { clearPendingInvite, pendingInvitePath } from './pending-invite.js'

/**
 * Define para onde ir depois do login. Tenta aceitar um convite pendente pelo
 * e-mail da conta (assim não depende de abrir o link) e, se não houver, usa o
 * convite guardado no navegador ou o redirect original.
 */
export async function resolvePostLoginPath(redirect?: string): Promise<string> {
  try {
    const { spaceId } = await claimPendingInvite()
    if (spaceId) {
      useSessionStore().setSpace(spaceId)
      clearPendingInvite()
      return '/'
    }
  } catch {
    // Sem convite/rede: segue o fluxo normal.
  }
  return pendingInvitePath() ?? redirect ?? '/'
}
