/**
 * Datenbank-Helfer rund um das D1-Binding `env.DB`.
 *
 * Alle Funktionen liefern null/[] zurück, wenn die D1-Datenbank nicht
 * gebunden ist – so bleibt die App auch ohne D1 lauffähig und das Admin-
 * Panel kann sinnvoll „leer" rendern.
 */

import type { APIContext } from "astro";
import { cfEnv } from "./cf";
import { formatUserSignature } from "./user-name";

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: string;
  first_name: string;
  last_name: string;
  created_at: number;
  last_login_at: number | null;
}

export type ContactStatus = "new" | "in_progress" | "done" | "archived" | "spam";

export interface ContactRequestRow {
  id: number;
  created_at: number;
  updated_at: number | null;
  name: string;
  email: string;
  phone: string | null;
  topic: string;
  message: string;
  status: ContactStatus;
  notes: string | null;
  ip: string | null;
  country: string | null;
  user_agent: string | null;
  source: string;
  customer_id: number | null;
  spam_reason: string | null;
}

export interface ContactInsert {
  name: string;
  email: string;
  phone?: string | null;
  topic: string;
  message: string;
  ip?: string | null;
  country?: string | null;
  user_agent?: string | null;
  source?: "web" | "portal" | "mail";
  customerId?: number | null;
  status?: ContactStatus;
  spamReason?: string | null;
}

export function getDb(_ctx: APIContext | { locals: App.Locals }): D1Database | null {
  return cfEnv().DB ?? null;
}

export async function findUserByUsername(
  db: D1Database,
  username: string,
): Promise<UserRow | null> {
  const row = await db
    .prepare(
      "SELECT id, username, password_hash, role, first_name, last_name, created_at, last_login_at FROM users WHERE username = ? LIMIT 1",
    )
    .bind(username)
    .first<UserRow>();
  return row ?? null;
}

export async function touchUserLogin(
  db: D1Database,
  userId: number,
): Promise<void> {
  await db
    .prepare("UPDATE users SET last_login_at = unixepoch() WHERE id = ?")
    .bind(userId)
    .run();
}

export async function insertContactRequest(
  db: D1Database,
  data: ContactInsert,
): Promise<number> {
  const customerId =
    Number.isInteger(data.customerId) && (data.customerId as number) > 0 ? data.customerId : null;
  const status = data.status ?? "new";
  const result = await db
    .prepare(
      `INSERT INTO contact_requests
         (name, email, phone, topic, message, ip, country, user_agent, source, customer_id, status, spam_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      data.name,
      data.email,
      data.phone ?? null,
      data.topic,
      data.message,
      data.ip ?? null,
      data.country ?? null,
      data.user_agent ?? null,
      data.source ?? "web",
      customerId,
      status,
      data.spamReason ?? null,
    )
    .run();
  return Number(result.meta.last_row_id ?? 0);
}

export async function linkContactRequestCustomer(
  db: D1Database,
  requestId: number,
  customerId: number,
): Promise<void> {
  if (!Number.isInteger(requestId) || requestId <= 0) return;
  if (!Number.isInteger(customerId) || customerId <= 0) return;
  await db
    .prepare(
      `UPDATE contact_requests
          SET customer_id = ?, updated_at = unixepoch()
        WHERE id = ? AND (customer_id IS NULL OR customer_id != ?)`,
    )
    .bind(customerId, requestId, customerId)
    .run();
}

/** Offene Kundenaufträge aus dem Portal (noch nicht erledigt). */
export async function listOpenPortalJobs(db: D1Database): Promise<ContactRequestRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, created_at, updated_at, name, email, phone, topic, message, status, notes,
              ip, country, user_agent, COALESCE(source, 'web') AS source, customer_id
         FROM contact_requests
        WHERE source = 'portal' AND status IN ('new', 'in_progress')
        ORDER BY created_at DESC, id DESC
        LIMIT 50`,
    )
    .all<ContactRequestRow>();
  return results ?? [];
}

export interface ContactRequestListItem extends ContactRequestRow {
  inbound_count: number;
  last_reply_direction: "inbound" | "outbound" | null;
}

const CONTACT_LIST_SELECT = `
  SELECT c.*,
    (
      SELECT COUNT(*) FROM contact_replies r
      WHERE r.request_id = c.id AND r.direction = 'inbound'
    ) AS inbound_count,
    (
      SELECT r.direction FROM contact_replies r
      WHERE r.request_id = c.id
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    ) AS last_reply_direction
  FROM contact_requests c
`;

export async function listContactRequests(
  db: D1Database,
  options: { status?: ContactStatus | "all"; limit?: number } = {},
): Promise<ContactRequestListItem[]> {
  const limit = Math.min(options.limit ?? 100, 500);
  const query =
    options.status && options.status !== "all"
      ? `${CONTACT_LIST_SELECT} WHERE c.status = ? ORDER BY c.created_at DESC LIMIT ?`
      : `${CONTACT_LIST_SELECT} WHERE c.status != 'spam' ORDER BY c.created_at DESC LIMIT ?`;
  const statement = db.prepare(query);
  const bound =
    options.status && options.status !== "all"
      ? statement.bind(options.status, limit)
      : statement.bind(limit);
  const { results } = await bound.all<ContactRequestListItem>();
  return (results ?? []).map(normalizeListItem);
}

function normalizeListItem(row: ContactRequestListItem): ContactRequestListItem {
  const direction = row.last_reply_direction;
  return {
    ...row,
    inbound_count: Number(row.inbound_count ?? 0),
    last_reply_direction:
      direction === "inbound" || direction === "outbound" ? direction : null,
  };
}

export async function countRequestsAwaitingReply(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM contact_requests c
       WHERE (
         SELECT r.direction FROM contact_replies r
         WHERE r.request_id = c.id
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT 1
       ) = 'inbound'`,
    )
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function countContactRequestsByStatus(
  db: D1Database,
): Promise<Record<ContactStatus, number>> {
  const empty: Record<ContactStatus, number> = {
    new: 0,
    in_progress: 0,
    done: 0,
    archived: 0,
    spam: 0,
  };
  const { results } = await db
    .prepare(
      `SELECT status, COUNT(*) AS cnt FROM contact_requests GROUP BY status`,
    )
    .all<{ status: ContactStatus; cnt: number }>();
  for (const row of results ?? []) {
    if (row.status in empty) empty[row.status] = row.cnt;
  }
  return empty;
}

export async function updateContactStatus(
  db: D1Database,
  id: number,
  status: ContactStatus,
): Promise<void> {
  await db
    .prepare(
      `UPDATE contact_requests
         SET status = ?, updated_at = unixepoch()
         WHERE id = ?`,
    )
    .bind(status, id)
    .run();
}

export async function deleteContactRequest(
  db: D1Database,
  id: number,
): Promise<void> {
  await db
    .prepare(`DELETE FROM contact_requests WHERE id = ?`)
    .bind(id)
    .run();
}

export async function deleteContactRequests(
  db: D1Database,
  ids: number[],
): Promise<number> {
  const clean = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (clean.length === 0) return 0;
  let deleted = 0;
  for (const id of clean) {
    await deleteContactRequest(db, id);
    deleted += 1;
  }
  return deleted;
}

/** Löscht Spam-Quarantäne älter als `maxAgeDays` (Default 14) und alte Dedup-Einträge. */
export async function purgeExpiredSpamQuarantine(
  db: D1Database,
  maxAgeDays = 14,
): Promise<{ spamDeleted: number; dedupDeleted: number }> {
  const cutoff = Math.floor(Date.now() / 1000) - Math.max(1, maxAgeDays) * 86_400;
  const spam = await db
    .prepare(`DELETE FROM contact_requests WHERE status = 'spam' AND created_at < ?`)
    .bind(cutoff)
    .run();
  let dedupDeleted = 0;
  try {
    const dedup = await db
      .prepare(`DELETE FROM inbound_dedup WHERE created_at < ?`)
      .bind(cutoff)
      .run();
    dedupDeleted = Number(dedup.meta.changes ?? 0);
  } catch {
    /* Tabelle fehlt lokal ggf. noch */
  }
  return {
    spamDeleted: Number(spam.meta.changes ?? 0),
    dedupDeleted,
  };
}

export async function listSpamRequestIds(db: D1Database): Promise<number[]> {
  const { results } = await db
    .prepare(`SELECT id FROM contact_requests WHERE status = 'spam' ORDER BY id DESC LIMIT 500`)
    .all<{ id: number }>();
  return (results ?? []).map((row) => row.id);
}

/**
 * Löscht Kunden ohne verbleibende Anfragen/Aufträge/Rechnungen/Angebote/Threads.
 * Typisch nach Spam-Bulk-Löschen.
 */
export async function deleteOrphanCustomersByEmails(
  db: D1Database,
  emails: string[],
): Promise<number> {
  const clean = [
    ...new Set(
      emails
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email.includes("@")),
    ),
  ];
  if (clean.length === 0) return 0;
  let removed = 0;
  for (const email of clean) {
    const row = await db
      .prepare(`SELECT id FROM customers WHERE lower(email) = ? LIMIT 1`)
      .bind(email)
      .first<{ id: number }>();
    if (!row?.id) continue;
    const refs = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM contact_requests WHERE customer_id = ? AND status != 'spam') +
           (SELECT COUNT(*) FROM quotes WHERE customer_id = ?) +
           (SELECT COUNT(*) FROM invoices WHERE customer_id = ?) +
           (SELECT COUNT(*) FROM recurring_services WHERE customer_id = ?) +
           (SELECT COUNT(*) FROM timesheets WHERE customer_id = ?) +
           (SELECT COUNT(*) FROM portal_accounts WHERE customer_id = ?) +
           (SELECT COUNT(*) FROM portal_invites WHERE customer_id = ?) AS cnt`,
      )
      .bind(row.id, row.id, row.id, row.id, row.id, row.id, row.id)
      .first<{ cnt: number }>();
    if (Number(refs?.cnt ?? 0) > 0) continue;
    await db.prepare(`UPDATE mail_threads SET customer_id = NULL WHERE customer_id = ?`).bind(row.id).run();
    await db
      .prepare(`UPDATE contact_requests SET customer_id = NULL WHERE customer_id = ?`)
      .bind(row.id)
      .run();
    await db.prepare(`DELETE FROM customers WHERE id = ?`).bind(row.id).run();
    removed += 1;
  }
  return removed;
}

/** Löscht die gespeicherten Antworten einer Anfrage. Die Anfrage selbst bleibt. */
export async function deleteRequestMailHistory(
  db: D1Database,
  requestId: number,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT storage_key FROM mail_files
        WHERE reply_id IN (SELECT id FROM contact_replies WHERE request_id = ?)`,
    )
    .bind(requestId)
    .all<{ storage_key: string }>();
  await db.batch([
    db
      .prepare(
        `DELETE FROM mail_files
          WHERE reply_id IN (SELECT id FROM contact_replies WHERE request_id = ?)`,
      )
      .bind(requestId),
    db.prepare(`DELETE FROM contact_replies WHERE request_id = ?`).bind(requestId),
  ]);
  return (results ?? []).map((row) => row.storage_key);
}

export async function getContactRequest(
  db: D1Database,
  id: number,
): Promise<ContactRequestRow | null> {
  const row = await db
    .prepare(`SELECT * FROM contact_requests WHERE id = ? LIMIT 1`)
    .bind(id)
    .first<ContactRequestRow>();
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export type UserRole = "admin" | "editor";
export const USER_ROLES: UserRole[] = ["admin", "editor"];

export interface UserPublic {
  id: number;
  username: string;
  role: string;
  first_name: string;
  last_name: string;
  created_at: number;
  last_login_at: number | null;
}

export async function listUsers(db: D1Database): Promise<UserPublic[]> {
  const { results } = await db
    .prepare(
      `SELECT id, username, role, first_name, last_name, created_at, last_login_at
         FROM users ORDER BY created_at ASC`,
    )
    .all<UserPublic>();
  return results ?? [];
}

export async function findUserById(
  db: D1Database,
  id: number,
): Promise<UserRow | null> {
  const row = await db
    .prepare(
      `SELECT id, username, password_hash, role, first_name, last_name, created_at, last_login_at
         FROM users WHERE id = ? LIMIT 1`,
    )
    .bind(id)
    .first<UserRow>();
  return row ?? null;
}

export async function createUser(
  db: D1Database,
  data: {
    username: string;
    passwordHash: string;
    role: UserRole;
    firstName: string;
    lastName: string;
  },
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT INTO users (username, password_hash, role, first_name, last_name)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(data.username, data.passwordHash, data.role, data.firstName, data.lastName)
    .run();
  return Number(result.meta.last_row_id ?? 0);
}

export async function updateUserName(
  db: D1Database,
  userId: number,
  firstName: string,
  lastName: string,
): Promise<void> {
  await db
    .prepare(`UPDATE users SET first_name = ?, last_name = ? WHERE id = ?`)
    .bind(firstName, lastName, userId)
    .run();
}

export async function signatureNameForUser(
  db: D1Database,
  userId: number | undefined,
  fallbackUsername: string,
): Promise<string> {
  if (!userId) return fallbackUsername;
  const user = await findUserById(db, userId);
  if (!user) return fallbackUsername;
  return formatUserSignature(user.first_name, user.last_name, fallbackUsername);
}

export async function updateUserPassword(
  db: D1Database,
  userId: number,
  passwordHash: string,
): Promise<void> {
  await db
    .prepare(`UPDATE users SET password_hash = ? WHERE id = ?`)
    .bind(passwordHash, userId)
    .run();
}

export async function updateUserRole(
  db: D1Database,
  userId: number,
  role: UserRole,
): Promise<void> {
  await db
    .prepare(`UPDATE users SET role = ? WHERE id = ?`)
    .bind(role, userId)
    .run();
}

export async function deleteUser(
  db: D1Database,
  userId: number,
): Promise<void> {
  await db.prepare(`DELETE FROM users WHERE id = ?`).bind(userId).run();
}

export async function countUsers(db: D1Database): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM users`)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------

export interface ContactReplyRow {
  id: number;
  request_id: number;
  user_id: number | null;
  author_name: string;
  subject: string;
  body: string;
  email_sent_at: number | null;
  email_status: string | null;
  email_error: string | null;
  created_at: number;
  direction: "inbound" | "outbound";
  from_email: string | null;
  message_id: string | null;
}

export interface ReplyInsert {
  request_id: number;
  user_id: number | null;
  author_name: string;
  subject: string;
  body: string;
  email_sent_at?: number | null;
  email_status?: string | null;
  email_error?: string | null;
  direction?: "inbound" | "outbound";
  from_email?: string | null;
  message_id?: string | null;
}

export async function insertReply(
  db: D1Database,
  data: ReplyInsert,
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT INTO contact_replies
         (request_id, user_id, author_name, subject, body, email_sent_at, email_status, email_error, direction, from_email, message_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      data.request_id,
      data.user_id,
      data.author_name,
      data.subject,
      data.body,
      data.email_sent_at ?? null,
      data.email_status ?? null,
      data.email_error ?? null,
      data.direction ?? "outbound",
      data.from_email ?? null,
      data.message_id ?? null,
    )
    .run();
  return Number(result.meta.last_row_id ?? 0);
}

export async function insertInboundReply(
  db: D1Database,
  data: {
    request_id: number;
    author_name: string;
    from_email: string;
    subject: string;
    body: string;
    message_id: string | null;
  },
): Promise<{ id: number; duplicate: boolean }> {
  if (data.message_id) {
    const existing = await db
      .prepare(`SELECT id, request_id FROM contact_replies WHERE message_id = ? LIMIT 1`)
      .bind(data.message_id)
      .first<{ id: number; request_id: number }>();
    if (existing) return { id: existing.id, duplicate: true };
  }

  try {
    const id = await insertReply(db, {
      request_id: data.request_id,
      user_id: null,
      author_name: data.author_name,
      subject: data.subject,
      body: data.body,
      email_status: "received",
      direction: "inbound",
      from_email: data.from_email,
      message_id: data.message_id,
    });
    return { id, duplicate: false };
  } catch (err) {
    if (data.message_id && String(err).toLowerCase().includes("unique")) {
      const existing = await db
        .prepare(`SELECT id FROM contact_replies WHERE message_id = ? LIMIT 1`)
        .bind(data.message_id)
        .first<{ id: number }>();
      if (existing) return { id: existing.id, duplicate: true };
    }
    throw err;
  }
}

export async function findLatestRequestIdBySender(
  db: D1Database,
  email: string,
): Promise<number | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes("@")) return null;
  const row = await db
    .prepare(
      `SELECT id FROM contact_requests
       WHERE lower(email) = ?
         AND status != 'spam'
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
    .bind(normalized)
    .first<{ id: number }>();
  return row?.id ?? null;
}

export async function findRequestIdByMessageIds(
  db: D1Database,
  messageIds: string[],
): Promise<number | null> {
  const ids = [
    ...new Set(
      messageIds.flatMap((id) => {
        const bare = id.trim().replace(/^<|>$/g, "");
        return bare ? [bare, `<${bare}>`] : [];
      }),
    ),
  ].slice(0, 40);
  if (ids.length === 0) return null;
  const placeholders = ids.map(() => "?").join(", ");
  const row = await db
    .prepare(
      `SELECT request_id FROM contact_replies
       WHERE message_id IN (${placeholders})
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .bind(...ids)
    .first<{ request_id: number }>();
  return row?.request_id ?? null;
}

export async function latestInboundMessageId(
  db: D1Database,
  requestId: number,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT message_id FROM contact_replies
       WHERE request_id = ? AND direction = 'inbound' AND message_id IS NOT NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
    .bind(requestId)
    .first<{ message_id: string }>();
  return row?.message_id ?? null;
}

export interface MailboxRow {
  id: number;
  local_part: string;
  display_name: string;
  created_at: number;
  memberIds: number[];
  memberNames: string;
  thread_count: number;
}

interface MailboxQueryRow {
  id: number;
  local_part: string;
  display_name: string;
  created_at: number;
  member_ids: string;
  member_names: string;
  thread_count: number;
}

const MAILBOX_SELECT = `
  SELECT m.id, m.local_part, m.display_name, m.created_at,
         COALESCE((
           SELECT group_concat(mm.user_id, ',')
             FROM mailbox_members mm
            WHERE mm.mailbox_id = m.id
         ), '') AS member_ids,
         COALESCE((
           SELECT group_concat(label, ', ')
             FROM (
               SELECT CASE
                        WHEN trim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) != ''
                        THEN trim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, ''))
                        ELSE u.username
                      END AS label
                 FROM mailbox_members mm
                 JOIN users u ON u.id = mm.user_id
                WHERE mm.mailbox_id = m.id
             )
         ), '') AS member_names,
         (SELECT COUNT(*) FROM mail_threads t WHERE t.mailbox_id = m.id) AS thread_count
    FROM mailboxes m
`;

function asMailbox(row: MailboxQueryRow): MailboxRow {
  return {
    id: row.id,
    local_part: row.local_part,
    display_name: row.display_name,
    created_at: row.created_at,
    memberIds: String(row.member_ids ?? "")
      .split(",")
      .map((part) => Number.parseInt(part, 10))
      .filter((id) => Number.isInteger(id) && id > 0),
    memberNames: String(row.member_names ?? ""),
    thread_count: Number(row.thread_count ?? 0),
  };
}

export interface MailThreadRow {
  id: number;
  mailbox_id: number;
  peer_email: string;
  peer_name: string;
  subject: string;
  updated_at: number;
  customer_id: number | null;
  local_part: string;
  display_name: string;
  preview: string;
  last_direction: "inbound" | "outbound" | null;
}

export interface MailMessageRow {
  id: number;
  thread_id: number;
  direction: "inbound" | "outbound";
  from_email: string;
  to_email: string;
  subject: string;
  body: string;
  message_id: string | null;
  email_sent_at: number | null;
  email_status: string | null;
  email_error: string | null;
  user_id: number | null;
  author_name: string;
  created_at: number;
}

export async function listMailboxes(
  db: D1Database,
  onlyUserId?: number,
): Promise<MailboxRow[]> {
  const scoped = Number.isInteger(onlyUserId);
  const { results } = await db
    .prepare(
      `${MAILBOX_SELECT}
        ${scoped ? `WHERE EXISTS (
           SELECT 1 FROM mailbox_members mm
            WHERE mm.mailbox_id = m.id AND mm.user_id = ?
         )` : ""}
        ORDER BY m.local_part ASC`,
    )
    .bind(...(scoped ? [onlyUserId] : []))
    .all<MailboxQueryRow>();
  return (results ?? []).map(asMailbox);
}

export async function countMailboxes(db: D1Database): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM mailboxes`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function findMailboxById(
  db: D1Database,
  id: number,
): Promise<MailboxRow | null> {
  const row = await db
    .prepare(`${MAILBOX_SELECT} WHERE m.id = ? LIMIT 1`)
    .bind(id)
    .first<MailboxQueryRow>();
  return row ? asMailbox(row) : null;
}

export async function findMailboxByLocalPart(
  db: D1Database,
  localPart: string,
): Promise<MailboxRow | null> {
  const row = await db
    .prepare(
      `${MAILBOX_SELECT} WHERE m.local_part = ? LIMIT 1`,
    )
    .bind(localPart)
    .first<MailboxQueryRow>();
  return row ? asMailbox(row) : null;
}

export async function createMailbox(
  db: D1Database,
  localPart: string,
  displayName: string,
  userIds: number[],
): Promise<number> {
  const members = uniqueUserIds(userIds);
  const result = await db
    .prepare(`INSERT INTO mailboxes (local_part, display_name, user_id) VALUES (?, ?, ?)`)
    .bind(localPart, displayName, members[0] ?? null)
    .run();
  const id = Number(result.meta.last_row_id ?? 0);
  if (id) await setMailboxMembers(db, id, members);
  return id;
}

export async function updateMailboxDisplayName(
  db: D1Database,
  mailboxId: number,
  displayName: string,
): Promise<void> {
  await db
    .prepare(`UPDATE mailboxes SET display_name = ? WHERE id = ?`)
    .bind(displayName, mailboxId)
    .run();
}

export async function setMailboxMembers(
  db: D1Database,
  mailboxId: number,
  userIds: number[],
): Promise<void> {
  const members = uniqueUserIds(userIds);
  await db.batch([
    db.prepare(`DELETE FROM mailbox_members WHERE mailbox_id = ?`).bind(mailboxId),
    db.prepare(`UPDATE mailboxes SET user_id = ? WHERE id = ?`).bind(members[0] ?? null, mailboxId),
    ...members.map((userId) =>
      db.prepare(`INSERT INTO mailbox_members (mailbox_id, user_id) VALUES (?, ?)`).bind(mailboxId, userId),
    ),
  ]);
}

function uniqueUserIds(userIds: number[]): number[] {
  const seen = new Set<number>();
  const unique: number[] = [];
  for (const userId of userIds) {
    if (!Number.isInteger(userId) || userId <= 0 || seen.has(userId)) continue;
    seen.add(userId);
    unique.push(userId);
  }
  return unique;
}

export async function listMailThreads(
  db: D1Database,
  mailboxId: number,
): Promise<MailThreadRow[]> {
  const { results } = await db
    .prepare(
      `SELECT t.id, t.mailbox_id, t.peer_email, t.peer_name, t.subject, t.updated_at, t.customer_id,
              m.local_part, m.display_name,
              COALESCE((
                SELECT body FROM mail_messages
                 WHERE thread_id = t.id
                 ORDER BY created_at DESC, id DESC
                 LIMIT 1
              ), '') AS preview,
              (
                SELECT direction FROM mail_messages
                 WHERE thread_id = t.id
                 ORDER BY created_at DESC, id DESC
                 LIMIT 1
              ) AS last_direction
         FROM mail_threads t
         JOIN mailboxes m ON m.id = t.mailbox_id
        WHERE t.mailbox_id = ?
        ORDER BY t.updated_at DESC
        LIMIT 200`,
    )
    .bind(mailboxId)
    .all<MailThreadRow>();
  return (results ?? []).map((row) => ({
    ...row,
    preview: row.preview ?? "",
    last_direction:
      row.last_direction === "inbound" || row.last_direction === "outbound"
        ? row.last_direction
        : null,
  }));
}

export async function getMailThread(
  db: D1Database,
  threadId: number,
): Promise<MailThreadRow | null> {
  const row = await db
    .prepare(
      `SELECT t.id, t.mailbox_id, t.peer_email, t.peer_name, t.subject, t.updated_at, t.customer_id,
              m.local_part, m.display_name,
              '' AS preview,
              NULL AS last_direction
         FROM mail_threads t
         JOIN mailboxes m ON m.id = t.mailbox_id
        WHERE t.id = ?
        LIMIT 1`,
    )
    .bind(threadId)
    .first<MailThreadRow>();
  return row ?? null;
}

export async function upsertMailThread(
  db: D1Database,
  data: {
    mailboxId: number;
    peerEmail: string;
    peerName: string;
    subject: string;
    customerId?: number | null;
  },
): Promise<number> {
  const customerId =
    Number.isInteger(data.customerId) && (data.customerId as number) > 0 ? data.customerId : null;
  const row = await db
    .prepare(
      `INSERT INTO mail_threads (mailbox_id, peer_email, peer_name, subject, updated_at, customer_id)
       VALUES (?, ?, ?, ?, unixepoch(), ?)
       ON CONFLICT(mailbox_id, peer_email) DO UPDATE SET
         updated_at = unixepoch(),
         peer_name = CASE
           WHEN excluded.peer_name != '' THEN excluded.peer_name
           ELSE mail_threads.peer_name
         END,
         subject = CASE
           WHEN excluded.subject != '' THEN excluded.subject
           ELSE mail_threads.subject
         END,
         customer_id = COALESCE(excluded.customer_id, mail_threads.customer_id)
       RETURNING id`,
    )
    .bind(data.mailboxId, data.peerEmail, data.peerName, data.subject, customerId)
    .first<{ id: number }>();
  return Number(row?.id ?? 0);
}

export async function linkMailThreadCustomer(
  db: D1Database,
  threadId: number,
  customerId: number,
): Promise<void> {
  if (!Number.isInteger(threadId) || threadId <= 0) return;
  if (!Number.isInteger(customerId) || customerId <= 0) return;
  await db
    .prepare(
      `UPDATE mail_threads
          SET customer_id = ?
        WHERE id = ? AND (customer_id IS NULL OR customer_id != ?)`,
    )
    .bind(customerId, threadId, customerId)
    .run();
}

export async function listMailMessages(
  db: D1Database,
  threadId: number,
): Promise<MailMessageRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM mail_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC`,
    )
    .bind(threadId)
    .all<MailMessageRow>();
  return results ?? [];
}

export async function findMailThreadIdByMessageIds(
  db: D1Database,
  messageIds: string[],
): Promise<number | null> {
  const ids = [...new Set(messageIds.map((id) => id.trim()).filter(Boolean))].slice(0, 20);
  if (ids.length === 0) return null;
  const placeholders = ids.map(() => "?").join(", ");
  const row = await db
    .prepare(
      `SELECT thread_id FROM mail_messages
        WHERE message_id IN (${placeholders})
        ORDER BY created_at DESC
        LIMIT 1`,
    )
    .bind(...ids)
    .first<{ thread_id: number }>();
  return row?.thread_id ?? null;
}

export async function findMailMessageByMessageId(
  db: D1Database,
  messageId: string,
): Promise<{ id: number; thread_id: number } | null> {
  const row = await db
    .prepare(`SELECT id, thread_id FROM mail_messages WHERE message_id = ? LIMIT 1`)
    .bind(messageId)
    .first<{ id: number; thread_id: number }>();
  return row ?? null;
}

export async function latestInboundMailMessageId(
  db: D1Database,
  threadId: number,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT message_id FROM mail_messages
        WHERE thread_id = ? AND direction = 'inbound' AND message_id IS NOT NULL
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
    )
    .bind(threadId)
    .first<{ message_id: string }>();
  return row?.message_id ?? null;
}

export async function countUnreadMailThreads(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT thread_id) AS n
         FROM mail_messages
        WHERE direction = 'inbound' AND seen_at IS NULL`,
    )
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** Löscht einen Postfach-Verlauf samt Nachrichten. Anhänge-Schlüssel zum Entfernen aus dem Speicher. */
export async function deleteMailbox(db: D1Database, mailboxId: number): Promise<string[] | null> {
  const owned = await db
    .prepare(`SELECT id FROM mailboxes WHERE id = ? LIMIT 1`)
    .bind(mailboxId)
    .first<{ id: number }>();
  if (!owned) return null;
  const { results } = await db
    .prepare(
      `SELECT f.storage_key
         FROM mail_files f
         JOIN mail_messages m ON m.id = f.mail_message_id
         JOIN mail_threads t ON t.id = m.thread_id
        WHERE t.mailbox_id = ?`,
    )
    .bind(mailboxId)
    .all<{ storage_key: string }>();
  await db.batch([
    db
      .prepare(
        `DELETE FROM mail_files
          WHERE mail_message_id IN (
            SELECT m.id FROM mail_messages m
              JOIN mail_threads t ON t.id = m.thread_id
             WHERE t.mailbox_id = ?
          )`,
      )
      .bind(mailboxId),
    db
      .prepare(
        `DELETE FROM mail_messages
          WHERE thread_id IN (SELECT id FROM mail_threads WHERE mailbox_id = ?)`,
      )
      .bind(mailboxId),
    db.prepare(`DELETE FROM mail_threads WHERE mailbox_id = ?`).bind(mailboxId),
    db.prepare(`DELETE FROM mailbox_members WHERE mailbox_id = ?`).bind(mailboxId),
    db.prepare(`DELETE FROM mailboxes WHERE id = ?`).bind(mailboxId),
  ]);
  return (results ?? []).map((row) => row.storage_key);
}

export async function deleteMailThread(
  db: D1Database,
  threadId: number,
  mailboxId: number,
): Promise<string[] | null> {
  const owned = await db
    .prepare(`SELECT id FROM mail_threads WHERE id = ? AND mailbox_id = ? LIMIT 1`)
    .bind(threadId, mailboxId)
    .first<{ id: number }>();
  if (!owned) return null;
  const { results } = await db
    .prepare(
      `SELECT f.storage_key
         FROM mail_files f
         JOIN mail_messages m ON m.id = f.mail_message_id
        WHERE m.thread_id = ?`,
    )
    .bind(threadId)
    .all<{ storage_key: string }>();
  await db.batch([
    db
      .prepare(
        `DELETE FROM mail_files
          WHERE mail_message_id IN (SELECT id FROM mail_messages WHERE thread_id = ?)`,
      )
      .bind(threadId),
    db.prepare(`DELETE FROM mail_messages WHERE thread_id = ?`).bind(threadId),
    db.prepare(`DELETE FROM mail_threads WHERE id = ? AND mailbox_id = ?`).bind(threadId, mailboxId),
  ]);
  return (results ?? []).map((row) => row.storage_key);
}

export async function markThreadInboundSeen(db: D1Database, threadId: number): Promise<void> {
  await db
    .prepare(
      `UPDATE mail_messages
          SET seen_at = unixepoch()
        WHERE thread_id = ? AND direction = 'inbound' AND seen_at IS NULL`,
    )
    .bind(threadId)
    .run();
}

export async function insertMailMessage(
  db: D1Database,
  data: {
    thread_id: number;
    direction: "inbound" | "outbound";
    from_email: string;
    to_email: string;
    subject: string;
    body: string;
    message_id?: string | null;
    email_sent_at?: number | null;
    email_status?: string | null;
    email_error?: string | null;
    user_id?: number | null;
    author_name: string;
  },
): Promise<number> {
  const result = await db
    .prepare(
      `INSERT INTO mail_messages
         (thread_id, direction, from_email, to_email, subject, body, message_id,
          email_sent_at, email_status, email_error, user_id, author_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      data.thread_id,
      data.direction,
      data.from_email,
      data.to_email,
      data.subject,
      data.body,
      data.message_id ?? null,
      data.email_sent_at ?? null,
      data.email_status ?? null,
      data.email_error ?? null,
      data.user_id ?? null,
      data.author_name,
    )
    .run();
  await db
    .prepare(`UPDATE mail_threads SET updated_at = unixepoch(), subject = ? WHERE id = ?`)
    .bind(data.subject, data.thread_id)
    .run();
  return Number(result.meta.last_row_id ?? 0);
}

export async function listReplies(
  db: D1Database,
  requestId: number,
): Promise<ContactReplyRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM contact_replies
         WHERE request_id = ?
         ORDER BY created_at ASC`,
    )
    .bind(requestId)
    .all<ContactReplyRow>();
  return results ?? [];
}
