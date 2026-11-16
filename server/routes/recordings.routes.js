import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import multer from "multer";
import { requireAuth } from "../auth.js";
import { RECORDINGS_DIR, db, nowIso } from "../db.js";
import { publish } from "../realtime.js";
import { canAccessTicket } from "../serialize.js";

const router = express.Router();

const MAX_RECORDING_BYTES = 200 * 1024 * 1024;
const KINDS = new Set(["call", "remote"]);

function baseMime(value) {
  return String(value ?? "").split(";")[0].trim().toLowerCase();
}

function isAllowedMime(mime) {
  return ["video/webm", "video/mp4", "audio/webm", "audio/mp4"].includes(baseMime(mime));
}

function extensionFor(mime) {
  return baseMime(mime).includes("mp4") ? ".mp4" : ".webm";
}

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, RECORDINGS_DIR),
  filename: (_req, file, callback) =>
    callback(null, `${crypto.randomUUID()}${extensionFor(file.mimetype)}`),
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_RECORDING_BYTES, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!isAllowedMime(file.mimetype)) {
      return callback(new Error("Only WebM and MP4 recordings are supported."));
    }
    callback(null, true);
  },
});

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function fail(res, status, message) {
  res.status(status).json({ error: message });
  return null;
}

function hasRecordingSignature(filePath) {
  const buffer = Buffer.alloc(16);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, buffer, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  // Matroska/WebM starts with the EBML header, MP4 has an ftyp box.
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return true;
  }
  return buffer.subarray(4, 8).toString() === "ftyp";
}

function safeFilename(name) {
  return (
    String(name)
      .replace(/[\\/\r\n"]/g, "_")
      .replace(/[\u0000-\u001f]/g, "")
      .slice(0, 160) || "recording"
  );
}

function serializeRecording(row) {
  if (!row) return null;
  return {
    id: row.id,
    ticketId: row.ticket_id,
    ticketRef: row.ticket_ref ?? null,
    kind: row.kind,
    callId: row.call_id ?? null,
    remoteSessionId: row.remote_session_id ?? null,
    recordedBy: {
      id: row.recorded_by,
      name: row.recorder_name ?? "SupportIQ user",
      role: row.recorder_role ?? null,
    },
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    durationSeconds: row.duration_seconds ?? null,
    createdAt: row.created_at,
    url: `/api/recordings/${row.id}`,
  };
}

const recordingSelect = `
  SELECT r.*, t.ref AS ticket_ref, u.name AS recorder_name, u.role AS recorder_role
  FROM recordings r
  JOIN tickets t ON t.id = r.ticket_id
  JOIN users u ON u.id = r.recorded_by
`;

function ticketAudience(ticket) {
  return (user) => canAccessTicket(ticket, user);
}

function durationLabel(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${rest}s`;
  return `${rest}s`;
}

router.use(requireAuth);

/** Recordings saved against a request, visible to everyone who can open it. */
router.get("/recordings/ticket/:ticketId", (req, res) => {
  const ticketId = parseId(req.params.ticketId);
  if (!ticketId) return fail(res, 404, "Request not found.");
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
  if (!ticket) return fail(res, 404, "Request not found.");
  if (!canAccessTicket(ticket, req.user)) {
    return fail(res, 403, "You don't have access to this request.");
  }

  const rows = db
    .prepare(`${recordingSelect} WHERE r.ticket_id = ? ORDER BY r.created_at DESC, r.id DESC LIMIT 50`)
    .all(ticketId);
  return res.json({ recordings: rows.map(serializeRecording) });
});

/**
 * Receives a finished browser recording. Media is kept out of the normal
 * attachment pipeline because call and screen recordings are much larger than
 * the 5 MB chat-attachment limit.
 */
router.post("/recordings", (req, res) => {
  upload.single("file")(req, res, (error) => {
    if (error) {
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "That recording is over the 200 MB limit."
          : error.message || "The recording couldn't be uploaded.";
      return res.status(400).json({ error: message });
    }
    if (!req.file) return res.status(400).json({ error: "No recording was received." });

    const cleanup = () => fs.rmSync(req.file.path, { force: true });
    const ticketId = parseId(req.body?.ticketId);
    const kind = String(req.body?.kind ?? "");
    const callId = req.body?.callId ? parseId(req.body.callId) : null;
    const remoteSessionId = req.body?.remoteSessionId ? parseId(req.body.remoteSessionId) : null;
    const durationSeconds = Math.min(
      24 * 60 * 60,
      Math.max(0, Math.round(Number(req.body?.durationSeconds) || 0)),
    );

    if (!ticketId || !KINDS.has(kind)) {
      cleanup();
      return fail(res, 400, "Choose a request and a recording type.");
    }

    const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
    if (!ticket) {
      cleanup();
      return fail(res, 404, "Request not found.");
    }
    if (!canAccessTicket(ticket, req.user)) {
      cleanup();
      return fail(res, 403, "You don't have access to this request.");
    }

    if (kind === "call") {
      if (!callId) {
        cleanup();
        return fail(res, 400, "Choose the call this recording belongs to.");
      }
      const call = db.prepare("SELECT * FROM calls WHERE id = ? AND ticket_id = ?").get(callId, ticketId);
      if (!call) {
        cleanup();
        return fail(res, 404, "Call not found on this request.");
      }
      const isParticipant =
        req.user.role === "admin" || req.user.id === call.caller_id || req.user.id === call.callee_id;
      if (!isParticipant) {
        cleanup();
        return fail(res, 403, "You weren't part of that call.");
      }
    } else {
      if (!remoteSessionId) {
        cleanup();
        return fail(res, 400, "Choose the remote session this recording belongs to.");
      }
      const session = db
        .prepare("SELECT * FROM remote_sessions WHERE id = ? AND ticket_id = ?")
        .get(remoteSessionId, ticketId);
      if (!session) {
        cleanup();
        return fail(res, 404, "Remote session not found on this request.");
      }
      const isParticipant =
        req.user.role === "admin" ||
        req.user.id === session.customer_id ||
        req.user.id === session.requested_by ||
        req.user.id === session.dual_technician_id;
      if (!isParticipant) {
        cleanup();
        return fail(res, 403, "You weren't part of that remote session.");
      }
    }

    if (!hasRecordingSignature(req.file.path)) {
      cleanup();
      return fail(res, 400, "The recording file contents don't match its type.");
    }

    const createdAt = nowIso();
    const extension = extensionFor(req.file.mimetype);
    const filename = safeFilename(
      `SupportIQ ${kind === "call" ? "call" : "remote session"} recording ${ticket.ref} ${createdAt.slice(0, 10)}${extension}`,
    );

    const info = db
      .prepare(
        `INSERT INTO recordings
          (ticket_id, kind, call_id, remote_session_id, recorded_by, filename, stored_name, mime, size, duration_seconds, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ticketId,
        kind,
        kind === "call" ? callId : null,
        kind === "remote" ? remoteSessionId : null,
        req.user.id,
        filename,
        req.file.filename,
        baseMime(req.file.mimetype),
        req.file.size,
        durationSeconds,
        createdAt,
      );

    const note = `${kind === "call" ? "Call" : "Remote session"} recording saved (${durationLabel(durationSeconds)})`;
    db.prepare(
      "INSERT INTO activity (ticket_id, actor_id, type, note, created_at) VALUES (?, ?, 'recording', ?, ?)",
    ).run(ticketId, req.user.id, note, createdAt);

    const row = db.prepare(`${recordingSelect} WHERE r.id = ?`).get(Number(info.lastInsertRowid));
    const recording = serializeRecording(row);
    publish("recording:saved", { ticketId, recording }, ticketAudience(ticket));
    return res.status(201).json({ recording });
  });
});

/** Streams a saved recording back to anyone who can open its request. */
router.get("/recordings/:id", (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return fail(res, 404, "Recording not found.");
  const recording = db.prepare(`${recordingSelect} WHERE r.id = ?`).get(id);
  if (!recording) return fail(res, 404, "Recording not found.");

  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(recording.ticket_id);
  if (!ticket || !canAccessTicket(ticket, req.user)) {
    return fail(res, 403, "You don't have access to this recording.");
  }

  const filePath = path.join(RECORDINGS_DIR, path.basename(recording.stored_name));
  if (!fs.existsSync(filePath)) return fail(res, 404, "That recording is no longer available.");

  const fallback = recording.filename.replace(/[^\x20-\x7e]/g, "_");
  res.setHeader("Content-Type", recording.mime);
  res.setHeader(
    "Content-Disposition",
    `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(recording.filename)}`,
  );
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.sendFile(filePath);
});

export default router;
