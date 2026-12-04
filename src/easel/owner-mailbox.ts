// The auth completion hook runs before it returns the cookie. Recheck the
// actual consumed magic link and live original-owner session at the write.
export async function recordOwnerMailbox(db: D1Database, sessionId: string, email: string) {
 await db.prepare(`
  INSERT INTO oa_owner_mailboxes(operator_id, operator_version, email)
  SELECT owner.id, owner.version, owner.email FROM oa_sessions session
  JOIN oa_tokens link ON link.id=session.source_token_id AND link.operator_id=session.operator_id
  JOIN oa_mail_proof_owner owner ON owner.id=session.operator_id AND owner.version=session.operator_version
  WHERE session.id=? AND session.kind='native' AND session.revoked_at IS NULL
    AND session.expires_at>? AND owner.email=?
    AND link.kind='magic' AND link.consumed_at IS NOT NULL
  ON CONFLICT(operator_id) DO UPDATE SET operator_version=excluded.operator_version, email=excluded.email
 `).bind(sessionId, Date.now(), email).run()
}
