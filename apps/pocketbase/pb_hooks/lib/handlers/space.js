/// <reference path="../../pb_data/types.d.ts" />
/**
 * US1 — spaces, membership and invites with RBAC. Sensitive actions (invite,
 * role change, member removal) require step-up 2FA (Constitution I).
 */

var http = require(__hooks + '/lib/http.js')
var auth = require(__hooks + '/lib/auth.js')
var audit = require(__hooks + '/lib/audit.js')
var ratelimit = require(__hooks + '/lib/ratelimit.js')
var mailer = require(__hooks + '/lib/mailer.js')

function body(c) {
  return http.requestBody(c) || {}
}

function uid() {
  return $security.randomString(15)
}

function h_space_get_api_spaces(c) {
  var userId = auth.requireAuth(c)
  if (!userId) return
  var memberships = $app.findRecordsByFilter(
    'space_members',
    'user = {:user} && deleted_at = null',
    '',
    0,
    0,
    { user: userId },
  )
  var spaces = []
  for (var i = 0; i < memberships.length; i++) {
    try {
      spaces.push($app.findRecordById('spaces', memberships[i].getString('space')).publicExport())
    } catch (e) {
      /* skip orphaned membership */
    }
  }
  return http.ok(c, spaces)
}

function h_space_post_api_spaces(c) {
  var userId = auth.requireAuth(c)
  if (!userId) return
  var data = body(c)
  if (!data.name) return http.fail(c, 422, 'invalid_name', 'nome do espaço é obrigatório')

  var spaceCollection = $app.findCollectionByNameOrId('spaces')
  var space = new Record(spaceCollection)
  space.set('name', data.name)
  space.set('settings', {})
  space.set('created_by', userId)
  space.set('sync_id', uid())
  $app.save(space)

  var memberCollection = $app.findCollectionByNameOrId('space_members')
  var member = new Record(memberCollection)
  member.set('space', space.id)
  member.set('user', userId)
  member.set('role', 'owner')
  member.set('invite_status', 'accepted')
  member.set('joined_at', new Date().toISOString())
  member.set('sync_id', uid())
  $app.save(member)

  audit.writeAudit($app, { space: space.id, actor: userId, action: 'space.create' })
  return http.ok(c, space.publicExport(), 201)
}

function h_space_get_api_spaces_id_members(c) {
  var spaceId = http.pathParam(c, 'id')
  var ctx = auth.requireSpace($app, c, spaceId)
  if (!ctx) return
  var members = $app.findRecordsByFilter(
    'space_members',
    'space = {:space} && deleted_at = null',
    'created',
    0,
    0,
    { space: spaceId },
  )
  return http.ok(c, members.map(function (m) {
    var memberId = m.getString('user')
    var display = memberId
    try {
      var u = $app.findRecordById('users', memberId)
      display = u.getString('name') || u.getString('email') || memberId
    } catch (e) {
      /* user record missing: fall back to id */
    }
    return { id: m.id, user: memberId, name: display, role: m.getString('role'), isSelf: memberId === ctx.userId }
  }))
}

function h_space_post_api_spaces_id_invites(c) {
  var spaceId = http.pathParam(c, 'id')
  var ctx = auth.requireRole($app, c, spaceId, ['owner', 'partner'])
  if (!ctx) return
  if (!auth.requireStepUp(c, ctx.userId)) return

  var limit = ratelimit.invite(ctx.userId)
  if (!limit.allowed) return http.fail(c, 429, 'rate_limited', 'Muitos convites; aguarde')

  var data = body(c)
  var email = String(data.email || '').trim().toLowerCase()
  if (!email || email.indexOf('@') === -1) {
    return http.fail(c, 422, 'invalid_email', 'e-mail do convidado é obrigatório')
  }
  var role = data.role === 'viewer' ? 'viewer' : 'partner'

  // Convites de família podem ser lidos no dia seguinte; use um TTL generoso
  // (7 dias por padrão) e configurável por CF_INVITE_TTL_MINUTES.
  var ttlMinutes = Number($os.getenv('CF_INVITE_TTL_MINUTES') || 7 * 24 * 60)
  var expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000).toISOString()

  var token = $security.randomString(48)
  var collection = $app.findCollectionByNameOrId('invites')
  var invite = new Record(collection)
  invite.set('space', spaceId)
  invite.set('role', role)
  invite.set('email_invited', email)
  invite.set('token_hash', $security.sha256(token))
  invite.set('expires_at', expiresAt)
  invite.set('single_use', true)
  $app.save(invite)

  var appUrl = ($os.getenv('CF_APP_URL') || 'http://localhost:5173').replace(/\/$/, '')
  var inviteLink = appUrl + '/join?token=' + token
  try {
    mailer.send(
      $app,
      email,
      'Convite para o Minha Leitura',
      '<p>Você foi convidado(a) para acompanhar um espaço no Minha Leitura.</p>' +
        '<p><a href="' + inviteLink + '">Aceitar convite</a></p>' +
        '<p>Ou use o código: <strong>' + token + '</strong></p>' +
        '<p>O convite é de uso único e vinculado ao seu e-mail.</p>',
    )
  } catch (err) {
    http.logStructured('invite.mail_failed', { error: String(err) })
  }

  audit.writeAudit($app, { space: spaceId, actor: ctx.userId, action: 'member.invite', entity: 'invites', entityId: invite.id })
  return http.ok(c, { inviteId: invite.id, token: token, link: inviteLink, expiresAt: expiresAt }, 201)
}

// Verificação pública do link (sem autenticação): permite avisar o convidado
// antes de levá-lo ao login que o convite expirou, foi usado ou é inválido.
function h_invites_get_api_invites_token_status(c) {
  var token = http.pathParam(c, 'token') || ''
  if (!token) return http.fail(c, 404, 'invite_invalid', 'Convite inválido. Peça um novo ao titular.')
  var invite = null
  try {
    invite = $app.findFirstRecordByFilter('invites', 'token_hash = {:hash}', {
      hash: $security.sha256(token),
    })
  } catch (e) {
    invite = null
  }
  if (!invite) {
    return http.fail(c, 404, 'invite_invalid', 'Convite inválido. Peça um novo ao titular.')
  }
  if (invite.getString('used_at')) {
    return http.fail(c, 410, 'invite_used', 'Este convite já foi utilizado. Peça um novo ao titular.')
  }
  if (new Date(invite.getString('expires_at')).getTime() < Date.now()) {
    return http.fail(c, 410, 'invite_expired', 'Este convite expirou. Peça um novo ao titular.')
  }
  return http.ok(c, { status: 'valid', expiresAt: invite.getString('expires_at') })
}

// Aceita automaticamente o convite pendente do e-mail da conta logada.
// Assim o convidado entra no espaço só por fazer login, sem depender do link.
function h_invites_post_api_invites_claim(c) {
  var userId = auth.requireAuth(c)
  if (!userId) return
  var user = $app.findRecordById('users', userId)
  var email = String(user.email() || '').toLowerCase()
  if (!email) return http.ok(c, { spaceId: null })

  var invites = []
  try {
    invites = $app.findRecordsByFilter(
      'invites',
      'email_invited = {:email} && used_at = null',
      '-created',
      0,
      0,
      { email: email },
    )
  } catch (e) {
    invites = []
  }

  for (var i = 0; i < invites.length; i++) {
    var invite = invites[i]
    if (new Date(invite.getString('expires_at')).getTime() < Date.now()) continue
    var spaceId = invite.getString('space')
    var existing = auth.requireSpaceForUser($app, spaceId, userId)
    if (!existing) {
      var memberCollection = $app.findCollectionByNameOrId('space_members')
      var member = new Record(memberCollection)
      member.set('space', spaceId)
      member.set('user', userId)
      member.set('role', invite.getString('role'))
      member.set('invite_status', 'accepted')
      member.set('joined_at', new Date().toISOString())
      member.set('sync_id', uid())
      $app.save(member)
    }
    invite.set('used_at', new Date().toISOString())
    invite.set('used_by', userId)
    $app.save(invite)
    audit.writeAudit($app, { space: spaceId, actor: userId, action: 'member.claim' })
    return http.ok(c, { spaceId: spaceId })
  }

  return http.ok(c, { spaceId: null })
}

function h_space_post_api_invites_accept(c) {
  var userId = auth.requireAuth(c)
  if (!userId) return
  var data = body(c)
  if (!data.token) return http.fail(c, 422, 'invalid_token', 'token do convite é obrigatório')

  var hash = $security.sha256(data.token)
  var invite = null
  try {
    invite = $app.findFirstRecordByFilter('invites', 'token_hash = {:hash}', { hash: hash })
  } catch (e) {
    return http.fail(c, 404, 'invite_invalid', 'Convite inválido. Peça um novo ao titular.')
  }
  if (!invite) {
    return http.fail(c, 404, 'invite_invalid', 'Convite inválido. Peça um novo ao titular.')
  }
  if (invite.getString('used_at')) {
    return http.fail(c, 410, 'invite_used', 'Este convite já foi utilizado. Peça um novo ao titular.')
  }
  if (new Date(invite.getString('expires_at')).getTime() < Date.now()) {
    return http.fail(c, 410, 'invite_expired', 'Este convite expirou. Peça um novo ao titular.')
  }

  // O link só vale para o e-mail convidado.
  var user = $app.findRecordById('users', userId)
  var userEmail = String(user.email() || '').toLowerCase()
  if (String(invite.getString('email_invited')).toLowerCase() !== userEmail) {
    return http.fail(c, 403, 'email_mismatch', 'Este convite foi enviado para outro e-mail. Entre com a conta convidada.')
  }

  var spaceId = invite.getString('space')
  var existing = auth.requireSpaceForUser($app, spaceId, userId)
  if (!existing) {
    var memberCollection = $app.findCollectionByNameOrId('space_members')
    var member = new Record(memberCollection)
    member.set('space', spaceId)
    member.set('user', userId)
    member.set('role', invite.getString('role'))
    member.set('invite_status', 'accepted')
    member.set('joined_at', new Date().toISOString())
    member.set('sync_id', uid())
    $app.save(member)
  }

  invite.set('used_at', new Date().toISOString())
  invite.set('used_by', userId)
  $app.save(invite)
  audit.writeAudit($app, { space: spaceId, actor: userId, action: 'member.accept' })
  return http.ok(c, { spaceId: spaceId })
}

function h_space_patch_api_spaces_id_members_userId(c) {
  var spaceId = http.pathParam(c, 'id')
  var ctx = auth.requireRole($app, c, spaceId, ['owner'])
  if (!ctx) return
  if (!auth.requireStepUp(c, ctx.userId)) return
  var data = body(c)
  var target = http.pathParam(c, 'userId')
  var member = auth.requireSpaceForUser($app, spaceId, target)
  if (!member) return http.fail(c, 404, 'member_not_found', 'Membro não encontrado')
  var record = $app.findFirstRecordByFilter(
    'space_members',
    'space = {:space} && user = {:user} && deleted_at = null',
    { space: spaceId, user: target },
  )
  var before = record.getString('role')
  record.set('role', data.role === 'viewer' ? 'viewer' : data.role === 'partner' ? 'partner' : 'owner')
  $app.save(record)
  audit.writeAudit($app, {
    space: spaceId,
    actor: ctx.userId,
    action: 'member.role_change',
    entity: 'space_members',
    entityId: record.id,
    before: { role: before },
    after: { role: record.getString('role') },
  })
  return http.ok(c, record.publicExport())
}

module.exports = {
  h_space_get_api_spaces: h_space_get_api_spaces,
  h_space_post_api_spaces: h_space_post_api_spaces,
  h_space_get_api_spaces_id_members: h_space_get_api_spaces_id_members,
  h_space_post_api_spaces_id_invites: h_space_post_api_spaces_id_invites,
  h_invites_get_api_invites_token_status: h_invites_get_api_invites_token_status,
  h_invites_post_api_invites_claim: h_invites_post_api_invites_claim,
  h_space_post_api_invites_accept: h_space_post_api_invites_accept,
  h_space_patch_api_spaces_id_members_userId: h_space_patch_api_spaces_id_members_userId
}
