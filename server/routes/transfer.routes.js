import fs from "node:fs";
import express from "express";
import multer from "multer";
import { requireAuth } from "../auth.js";
import { TRANSFERS_DIR } from "../db.js";
import { publish } from "../realtime.js";
import { notifyUser } from "../remote-hub.js";
import { audience, getSessionRow, isParticipant } from "../remote-sessions.js";
import {
  MAX_TRANSFER_BYTES,
  getTransfer,
  listTransfers,
  recordTransfer,
  safeFilename,
  serializeTransfer,
  storedNameFor,
  transferPath,
} from "../transfers.js";

const router = express.Router();

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, TRANSFERS_DIR),
  filename: (_req, file, callback) => callback(null, storedNameFor(file.originalname)),
});

const upload = multer({
  storage,
  // Any file type is allowed, so the size limit is the only guard.
  limits: { fileSize: MAX_TRANSFER_BYTES, files: 1 },
});

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function fail(res, status, message) {
  res.status(status).json({ error: message });
  return null;
}

/** The session both sides share, or the error response already sent. */
function loadSession(req, res) {
  const sessionId = parseId(req.params.id);
  if (!sessionId) return fail(res, 404, "Remote session not found.");
  const session = getSessionRow(sessionId);
  if (!session) return fail(res, 404, "Remote session not found.");
  if (!isParticipant(session, req.user)) {
    return fail(res, 403, "You aren't part of this remote session.");
  }
  return session;
}

/**
 * Sends a file to the other side of an active session.
 *
 * The direction comes from the sender's role rather than the request body: a
 * customer can only send files to the technician, and a technician can only
 * send files to the customer's PC. That keeps a customer from dropping a file
 * onto their own computer and calling it a transfer.
 */
router.post("/remote-sessions/:id/transfers", requireAuth, (req, res) => {
  upload.single("file")(req, res, (error) => {
    if (error) {
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "That file is over the 100 MB limit."
          : error.message || "The file couldn't be sent.";
      return fail(res, 400, message);
    }

    const cleanup = () => {
      if (req.file) fs.rmSync(req.file.path, { force: true });
    };

    const session = loadSession(req, res);
    if (!session) {
      cleanup();
      return undefined;
    }
    if (session.status !== "active") {
      cleanup();
      return fail(res, 409, "Files can only be sent while the remote session is active.");
    }
    if (!req.file) return fail(res, 400, "Choose a file to send.");

    const direction = req.user.role === "customer" ? "to_technician" : "to_customer";
    const transfer = recordTransfer({
      session,
      direction,
      senderId: req.user.id,
      filename: safeFilename(req.file.originalname),
      storedName: req.file.filename,
      mime: req.file.mimetype,
      size: req.file.size,
    });

    publish("remote:transfer", { sessionId: session.id, transfer: serializeTransfer(transfer) }, audience(session));
    // Wake the customer's agent so it collects the file on this poll instead of
    // waiting out the long-poll timeout.
    if (direction === "to_customer") notifyUser(session.customer_id);

    return res.status(201).json({ transfer: serializeTransfer(transfer) });
  });
});

/** Everything exchanged in this session, newest first. */
router.get("/remote-sessions/:id/transfers", requireAuth, (req, res) => {
  const session = loadSession(req, res);
  if (!session) return undefined;
  return res.json({ transfers: listTransfers(session.id).map(serializeTransfer) });
});

/**
 * Downloads one file. The response is always an attachment with an opaque
 * content type: an uploaded HTML or SVG file must never render on this origin.
 */
router.get("/remote-sessions/:id/transfers/:transferId", requireAuth, (req, res) => {
  const session = loadSession(req, res);
  if (!session) return undefined;

  const transferId = parseId(req.params.transferId);
  const row = transferId ? getTransfer(transferId) : null;
  if (!row || row.remote_session_id !== session.id) {
    return fail(res, 404, "File not found in this session.");
  }

  const filePath = transferPath(row);
  if (!fs.existsSync(filePath)) return fail(res, 404, "That file is no longer available.");

  const fallback = row.filename.replace(/[^\x20-\x7e]/g, "_");
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
  );
  res.setHeader("Content-Length", String(row.size));
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.sendFile(filePath);
});

export default router;
