/// <reference path="../../pb_data/types.d.ts" />
/**
 * T061 — Magic Link tokens: CSPRNG, hashed at rest, single-use, 10–15 min TTL.
 */

var stepup = require(__hooks + '/lib/stepup.js')

var store = {}

function ttlMs() {
  var minutes = Number($os.getenv('CF_MAGIC_TTL_MINUTES') || 15)
  return minutes * 60 * 1000
}

function create(email) {
  // A resend invalidates any previous code for the same e-mail.
  for (var hash in store) {
    if (store[hash].email === email) delete store[hash]
  }
  var code = ''
  var codeHash = ''
  for (var attempt = 0; attempt < 10; attempt += 1) {
    code = $security.randomStringWithAlphabet(6, '0123456789')
    codeHash = $security.sha256(code)
    if (!store[codeHash] || store[codeHash].email === email) break
  }
  store[codeHash] = { email: email, expiresAt: Date.now() + ttlMs(), used: false }
  return code
}

/** Consumes a code exactly once; returns the email or null. */
function consume(token, email) {
  if (!token) return null
  var hash = $security.sha256(token)
  var entry = store[hash]
  if (!entry || entry.used || entry.expiresAt < Date.now()) return null
  if (email && entry.email !== email) return null
  entry.used = true
  delete store[hash]
  return entry.email
}

/** Verifies a TOTP code during a step-up challenge and returns a token. */
function completeStepUp(userId, code, secret) {
  var totp = require(__hooks + '/lib/totp.js')
  if (!totp.verify(code, secret)) return null
  return stepup.issueStepUp(userId, stepup.stepUpTtl())
}

module.exports = { create: create, consume: consume, completeStepUp: completeStepUp }
