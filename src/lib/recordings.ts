import { api } from "./api";
import type { Recording } from "./types";

export type RecordingMeta = {
  ticketId: number;
  kind: "call" | "remote";
  callId?: number;
  remoteSessionId?: number;
  durationSeconds: number;
};

/** Picks a format the current browser can actually record. */
export function recordingMimeType(withAudio: boolean): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = withAudio
    ? [
        "video/webm;codecs=vp8,opus",
        "video/webm;codecs=vp9,opus",
        "video/webm",
        "video/mp4",
      ]
    : ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm", "video/mp4"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function extensionFor(blob: Blob): string {
  return blob.type.includes("mp4") ? "mp4" : "webm";
}

/**
 * Uploads a finished recording to the request. If the upload fails we hand the
 * file to the browser instead, so a long recording is never lost.
 */
export async function uploadRecording(blob: Blob, meta: RecordingMeta): Promise<Recording> {
  const extension = extensionFor(blob);
  const file = new File([blob], `recording.${extension}`, {
    type: blob.type.split(";")[0] || (extension === "mp4" ? "video/mp4" : "video/webm"),
  });
  const form = new FormData();
  form.append("file", file);
  form.append("ticketId", String(meta.ticketId));
  form.append("kind", meta.kind);
  if (meta.callId) form.append("callId", String(meta.callId));
  if (meta.remoteSessionId) form.append("remoteSessionId", String(meta.remoteSessionId));
  form.append("durationSeconds", String(Math.max(0, Math.round(meta.durationSeconds))));

  try {
    const response = await api.uploadForm<{ recording: Recording }>("/api/recordings", form);
    return response.recording;
  } catch (error) {
    downloadRecording(blob, meta);
    throw error;
  }
}

/** Browser fallback if saving to the request fails. */
export function downloadRecording(blob: Blob, meta: RecordingMeta): void {
  const extension = extensionFor(blob);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `SupportIQ ${meta.kind} recording ${new Date()
    .toISOString()
    .slice(0, 10)}.${extension}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}
