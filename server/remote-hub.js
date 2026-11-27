/**
 * In-memory relay between the browser and the native SupportIQ Agent.
 *
 * Screen frames and input commands are deliberately transient: they live only
 * in this process while a session is active and are dropped when it ends.
 */

const MAX_FRAME_BYTES = 3 * 1024 * 1024;
const MAX_QUEUED_EVENTS = 500;

const frames = new Map();
const queues = new Map();
const waiters = new Map();
const frameWaiters = new Map();
const pointers = new Map();
// Session ids where the agent reported that Windows refused its injected input.
const inputBlocked = new Map();
// Paired devices that should re-detect their displays on the next poll.
const monitorRequests = new Set();
// Active sessions whose agent must re-read the session record now (for example
// after the technician switched to another display).
const sessionSyncs = new Set();

export function setFrame(sessionId, buffer, meta = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_FRAME_BYTES) {
    return false;
  }
  frames.set(sessionId, {
    buffer,
    width: Number(meta.width) || 0,
    height: Number(meta.height) || 0,
    sequence: Number(meta.sequence) || 0,
    at: new Date().toISOString(),
  });
  // Wake any browser long-poll waiting to draw the next frame.
  const pending = frameWaiters.get(sessionId);
  if (pending) {
    frameWaiters.delete(sessionId);
    for (const finish of pending) finish();
  }
  return true;
}

/**
 * Waits until the agent uploads a newer frame or the timeout elapses, so the
 * browser can draw the screen the moment it arrives instead of polling on a
 * fixed timer (which added a full frame interval of latency).
 */
export function waitForFrame(sessionId, timeoutMs = 500) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const entries = frameWaiters.get(sessionId);
      if (entries) {
        entries.delete(finish);
        if (entries.size === 0) frameWaiters.delete(sessionId);
      }
      resolve();
    };

    const entries = frameWaiters.get(sessionId) ?? new Set();
    entries.add(finish);
    frameWaiters.set(sessionId, entries);
    timer = setTimeout(finish, Math.max(0, timeoutMs));
    if (timer.unref) timer.unref();
  });
}

/** Asks one paired PC to re-detect its displays on its next poll. */
export function requestMonitors(deviceId) {
  if (deviceId) monitorRequests.add(deviceId);
}

/** True once, so a detection request is delivered exactly one time. */
export function takeMonitorRequest(deviceId) {
  return monitorRequests.delete(deviceId);
}

/**
 * Wakes a session's agent immediately so it re-reads the session record. The
 * long poll otherwise stays open for its full wait, which made a mid-session
 * monitor switch take up to 20 seconds to appear.
 */
export function requestSessionSync(sessionId) {
  if (sessionId) sessionSyncs.add(sessionId);
}

export function takeSessionSync(sessionId) {
  return sessionSyncs.delete(sessionId);
}

export function getFrame(sessionId) {
  return frames.get(sessionId) ?? null;
}

export function getFrameMeta(sessionId) {
  const frame = frames.get(sessionId);
  if (!frame) return null;
  return { width: frame.width, height: frame.height, updatedAt: frame.at };
}

export function queueInput(sessionId, events) {
  if (!Array.isArray(events) || events.length === 0) return 0;
  const queue = queues.get(sessionId) ?? [];
  for (const event of events) queue.push(event);
  if (queue.length > MAX_QUEUED_EVENTS) {
    queue.splice(0, queue.length - MAX_QUEUED_EVENTS);
  }
  queues.set(sessionId, queue);
  return queue.length;
}

export function takeInput(sessionId) {
  const queue = queues.get(sessionId);
  if (!queue || queue.length === 0) return [];
  queues.delete(sessionId);
  return queue;
}

/**
 * Records whether the agent's last injected input was refused by Windows
 * (UIPI, e.g. an elevated window). Cleared as soon as injection works again.
 */
export function setInputBlocked(sessionId, blocked) {
  if (!sessionId) return;
  if (blocked) inputBlocked.set(sessionId, true);
  else inputBlocked.delete(sessionId);
}

export function isInputBlocked(sessionId) {
  return inputBlocked.get(sessionId) === true;
}

/** Latest normalised pointer position for one controlling technician. */
export function setPointer(sessionId, userId, x, y) {
  pointers.set(`${sessionId}:${userId}`, { x, y, at: Date.now() });
}

export function getPointers(sessionId) {
  const prefix = `${sessionId}:`;
  const result = [];
  for (const [key, pointer] of pointers) {
    if (!key.startsWith(prefix)) continue;
    result.push({ userId: Number(key.slice(prefix.length)), ...pointer });
  }
  return result;
}

export function clearSession(sessionId) {
  frames.delete(sessionId);
  queues.delete(sessionId);
  inputBlocked.delete(sessionId);
  const prefix = `${sessionId}:`;
  for (const key of [...pointers.keys()]) {
    if (key.startsWith(prefix)) pointers.delete(key);
  }
  const pending = frameWaiters.get(sessionId);
  if (pending) {
    frameWaiters.delete(sessionId);
    for (const finish of pending) finish();
  }
}

/** Resolves every long-poll held for this user (a new invite or input arrived). */
export function notifyUser(userId) {
  const entries = waiters.get(userId);
  if (!entries) return;
  waiters.delete(userId);
  for (const finish of entries) finish();
}

/** Waits until notifyUser(userId) runs or the timeout elapses. */
export function waitForUser(userId, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const entries = waiters.get(userId);
      if (entries) {
        entries.delete(finish);
        if (entries.size === 0) waiters.delete(userId);
      }
      resolve();
    };

    const entries = waiters.get(userId) ?? new Set();
    entries.add(finish);
    waiters.set(userId, entries);
    timer = setTimeout(finish, Math.max(0, timeoutMs));
    if (timer.unref) timer.unref();
  });
}

export function hubStats() {
  return {
    frames: frames.size,
    queues: queues.size,
    waiters: waiters.size,
    frameWaiters: frameWaiters.size,
    pointers: pointers.size,
  };
}
