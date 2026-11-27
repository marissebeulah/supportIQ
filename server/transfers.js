import crypto from "node:crypto";
import path from "node:path";
import { TRANSFERS_DIR, db, nowIso } from "./db.js";

/**
 * Files exchanged during a remote session.
 *
 * The two directions are named after who receives the file:
 *   to_customer   - a technician sends it; the SupportIQ Agent collects it.
 *   to_technician - the agent sends it; the technician downloads it in the browser.
 */
export const MAX_TRANSFER_BYTES = 100 * 1024 * 1024;

export const DIRECTIONS = new Set(["to_customer", "to_technician"]);

/** Keeps a display name safe for a header and for the customer's disk. */
export function safeFilename(name) {
  const cleaned = String(name ?? "")
    .replace(/[\\/\r\n"]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 160);
  return cleaned || "file";
}

/** Random on-disk name; the extension is cosmetic and never trusted. */
export function storedNameFor(originalName) {
  const extension = path
    .extname(String(originalName ?? ""))
    .toLowerCase()
    .replace(/[^.a-z0-9]/g, "")
    .slice(0, 12);
  return `${crypto.randomUUID()}${extension}`;
}

export function transferPath(row) {
  return path.join(TRANSFERS_DIR, path.basename(row.stored_name));
}

const transferSelect = `
  SELECT t.*, u.name AS sender_name, u.role AS sender_role
  FROM session_transfers t
  LEFT JOIN users u ON u.id = t.sender_id
`;

export function serializeTransfer(row) {
  if (!row) return null;
  return {
    id: row.id,
    sessionId: row.remote_session_id,
    ticketId: row.ticket_id,
    direction: row.direction,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    status: row.status,
    sender: row.sender_id
      ? {
          id: row.sender_id,
          name: row.sender_name ?? "SupportIQ user",
          role: row.sender_role ?? null,
        }
      : null,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at ?? null,
    url: `/api/remote-sessions/${row.remote_session_id}/transfers/${row.id}`,
  };
}

export function getTransfer(id) {
  if (!Number.isInteger(id) || id < 1) return null;
  return db.prepare(`${transferSelect} WHERE t.id = ?`).get(id);
}

export function listTransfers(sessionId) {
  return db
    .prepare(`${transferSelect} WHERE t.remote_session_id = ? ORDER BY t.created_at DESC, t.id DESC LIMIT 100`)
    .all(sessionId);
}

/** Transfers the customer's PC has not collected yet, oldest first. */
export function listPendingTransfers(sessionId) {
  return db
    .prepare(
      `${transferSelect}
       WHERE t.remote_session_id = ? AND t.direction = 'to_customer' AND t.status = 'pending'
       ORDER BY t.id ASC LIMIT 20`,
    )
    .all(sessionId);
}

export function recordTransfer({ session, direction, senderId, filename, storedName, mime, size }) {
  const createdAt = nowIso();
  const info = db
    .prepare(
      `INSERT INTO session_transfers
        (remote_session_id, ticket_id, direction, sender_id, filename, stored_name, mime, size, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    )
    .run(
      session.id,
      session.ticket_id,
      direction,
      senderId ?? null,
      filename,
      storedName,
      mime || "application/octet-stream",
      size,
      createdAt,
    );
  return getTransfer(Number(info.lastInsertRowid));
}

export function markDelivered(id) {
  const deliveredAt = nowIso();
  db.prepare(
    "UPDATE session_transfers SET status = 'delivered', delivered_at = ? WHERE id = ? AND status = 'pending'",
  ).run(deliveredAt, id);
  return getTransfer(id);
}

export function markFailed(id) {
  db.prepare("UPDATE session_transfers SET status = 'failed' WHERE id = ? AND status = 'pending'").run(id);
  return getTransfer(id);
}
