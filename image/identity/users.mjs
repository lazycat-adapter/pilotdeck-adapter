const matchActiveIdentity = 'oidc_issuer COLLATE BINARY = ? AND oidc_sub COLLATE BINARY = ? AND is_active = 1';

function columns(db) {
  return new Set(db.prepare('PRAGMA table_info(users)').all().map(column => column.name));
}

function hasLegacyColumns(names) {
  return names.has('oidc_issuer') && names.has('oidc_sub');
}

export function hasLegacyUsers(db, issuer) {
  return hasLegacyColumns(columns(db)) && Boolean(db.prepare(
    'SELECT 1 FROM users WHERE oidc_issuer COLLATE BINARY = ? AND length(oidc_sub) > 0 AND is_active = 1 LIMIT 1'
  ).get(issuer));
}

export function findLegacyUser(db, issuer, subject) {
  if (!issuer || !subject) return null;
  const names = columns(db);
  if (!hasLegacyColumns(names)) return null;
  const enrolled = names.has('lazycat_password_enrolled') ? 'lazycat_password_enrolled' : '0';
  const rows = db.prepare(`SELECT id, username, ${enrolled} AS enrolled FROM users WHERE ${matchActiveIdentity} LIMIT 2`).all(issuer, subject);
  if (rows.length !== 1) return null;
  return { id: rows[0].id, username: rows[0].username, canEnroll: rows[0].enrolled === 0 };
}

// Adding one column retains the historical schema, primary keys and workspace references.
// All database work in this transaction is synchronous, including the enrollment guard.
export function enablePassword(db, id, issuer, subject, hash) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const user = findLegacyUser(db, issuer, subject);
    if (!user?.canEnroll || user.id !== id) {
      db.exec('ROLLBACK');
      return false;
    }
    if (!columns(db).has('lazycat_password_enrolled')) {
      db.exec('ALTER TABLE users ADD COLUMN lazycat_password_enrolled INTEGER NOT NULL DEFAULT 0');
    }
    const result = db.prepare(`UPDATE users SET password_hash = ?, lazycat_password_enrolled = 1
      WHERE id = ? AND ${matchActiveIdentity} AND lazycat_password_enrolled = 0`).run(hash, id, issuer, subject);
    db.exec('COMMIT');
    return result.changes === 1;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
