import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  ArrowUp,
  Check,
  Circle,
  CircleDot,
  Copy,
  Download,
  Eye,
  EyeOff,
  Keyboard,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Square,
  TriangleAlert,
  Unplug,
  UserCheck,
  X,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useApi, useRealtime } from "../lib/hooks";
import { fileSize, firstName, formatSpan, relativeTime } from "../lib/format";
import { createPressedButtons, isRemoteButton } from "../lib/pointer-buttons";
import { recordingMimeType, uploadRecording } from "../lib/recordings";
import type {
  AgentServerInfo,
  RemoteAgentDevice,
  RemoteMonitor,
  RemoteSession,
  SessionTransfer,
  TicketDetail,
  TicketPerson,
} from "../lib/types";
import { Button, Card, ErrorNote } from "./ui";
import { useToast } from "./toast";

const OPEN_STATUSES = ["requested", "ready", "active"];
/** How long the browser holds a frame request open for the agent's next frame. */
const FRAME_WAIT_MS = 550;
/** Back-off when the agent has no newer frame yet (screen unchanged or asleep). */
const FRAME_RETRY_MS = 160;
const INPUT_FLUSH_MS = 16;
/** A technician's cursor fades out after this long without movement. */
const CURSOR_IDLE_MS = 8000;
const CURSOR_COLOR_PRIMARY = "#22d3ee";
const CURSOR_COLOR_DUAL = "#f59e0b";
const CURSOR_COLOR_OTHER = "#a78bfa";
const OPEN_STATUS_POLL_MS = 5000;
const IDLE_STATUS_POLL_MS = 15000;
/** Matches MAX_TRANSFER_BYTES on the server. */
const MAX_TRANSFER_BYTES = 100 * 1024 * 1024;

/**
 * Combinations the browser or Windows takes before the page ever sees them.
 * The viewer sends the key sequence to the agent instead, so these still work
 * on the customer's PC. Ctrl+Alt+Del cannot be injected by any desktop app and
 * is deliberately absent.
 */
const REMOTE_SHORTCUTS: { label: string; keys: { k: string; c: string }[] }[] = [
  {
    label: "Task Manager (Ctrl+Shift+Esc)",
    keys: [
      { k: "Control", c: "ControlLeft" },
      { k: "Shift", c: "ShiftLeft" },
      { k: "Escape", c: "Escape" },
    ],
  },
  {
    label: "Start menu (Ctrl+Esc)",
    keys: [
      { k: "Control", c: "ControlLeft" },
      { k: "Escape", c: "Escape" },
    ],
  },
  {
    label: "Switch app (Alt+Tab)",
    keys: [
      { k: "Alt", c: "AltLeft" },
      { k: "Tab", c: "Tab" },
    ],
  },
  {
    label: "Switch app back (Alt+Shift+Tab)",
    keys: [
      { k: "Alt", c: "AltLeft" },
      { k: "Shift", c: "ShiftLeft" },
      { k: "Tab", c: "Tab" },
    ],
  },
  {
    label: "Close window (Alt+F4)",
    keys: [
      { k: "Alt", c: "AltLeft" },
      { k: "F4", c: "F4" },
    ],
  },
  {
    label: "Show desktop (Win+D)",
    keys: [
      { k: "Meta", c: "MetaLeft" },
      { k: "d", c: "KeyD" },
    ],
  },
  {
    label: "File Explorer (Win+E)",
    keys: [
      { k: "Meta", c: "MetaLeft" },
      { k: "e", c: "KeyE" },
    ],
  },
  {
    label: "Run dialog (Win+R)",
    keys: [
      { k: "Meta", c: "MetaLeft" },
      { k: "r", c: "KeyR" },
    ],
  },
];

type PairingCode = {
  code: string;
  expiresAt: string;
  serverUrl: string;
  downloadAvailable: boolean;
};

type InputEvent =
  | { t: "m"; x: number; y: number }
  | { t: "md" | "mu"; b: number }
  | { t: "w"; d: number }
  | { t: "kd" | "ku"; k: string; c?: string };

type ActiveRemoteRecorder = {
  recorder: MediaRecorder;
  stream: MediaStream;
  canvas: HTMLCanvasElement;
  startedAt: number;
  stopped: Promise<Blob>;
};

function isOpen(session: RemoteSession | null): boolean {
  return Boolean(session && OPEN_STATUSES.includes(session.status));
}

/** Each technician gets a fixed colour so both viewers label cursors the same. */
function technicianCursorColor(session: RemoteSession, userId: number): string {
  if (session.dualTechnician?.id === userId) return CURSOR_COLOR_DUAL;
  if (session.requestedBy.id === userId) return CURSOR_COLOR_PRIMARY;
  return CURSOR_COLOR_OTHER;
}

function cursorStyle(color: string): CSSProperties {
  return { "--cursor-color": color } as CSSProperties;
}

/** mm:ss (or h:mm:ss) for the live REC timer. */
function formatClock(totalSeconds: number): string {
  const total = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const minuteLabel = hours ? String(minutes).padStart(2, "0") : String(minutes);
  return `${hours ? `${hours}:` : ""}${minuteLabel}:${String(seconds).padStart(2, "0")}`;
}

function expiryLabel(session: RemoteSession): string {
  const remaining = new Date(session.expiresAt).getTime() - Date.now();
  return remaining > 0 ? `expires in ${formatSpan(remaining)}` : "has expired";
}

/** Default to the primary display when IT has not picked one. */
function preferredMonitor(monitors: RemoteMonitor[]): RemoteMonitor | null {
  return monitors.find((monitor) => monitor.primary) ?? monitors[0] ?? null;
}

function closedOutcome(session: RemoteSession): string {
  switch (session.status) {
    case "declined":
      return "declined";
    case "expired":
      return "expired";
    default:
      return "ended";
  }
}

/**
 * Optional picker that lets the requesting technician pull another IT tech into
 * the same session. Renders as a menu button so it matches the rest of the app.
 */
function CoHelperMenu({
  session,
  agents,
  onChange,
}: {
  session: RemoteSession;
  agents: TicketPerson[];
  onChange?: () => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDetailsElement | null>(null);

  const options = agents.filter(
    (agent) => agent.id !== session.requestedBy.id && agent.id !== session.dualTechnician?.id,
  );

  if (!agents.length) return null;

  async function add(techId: number) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.post<{ remoteSession: RemoteSession }>(
        `/api/remote-sessions/${session.id}/dual-tech/join`,
        { dualTechId: techId },
      );
      toast(`${data.remoteSession.dualTechnician?.name ?? "Co-helper"} can now help on this session.`, "info");
      if (detailsRef.current) detailsRef.current.open = false;
      onChange?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="canned-menu" ref={detailsRef}>
      <summary
        className="btn btn-secondary btn-sm"
        title="Add another technician to help with this session"
      >
        <UserCheck size={14} /> {session.dualTechnician ? "Co-helper added" : "Add co-helper"}
      </summary>
      <div className="canned-pop">
        {session.dualTechnician ? (
          <div className="canned-item" style={{ cursor: "default" }}>
            <strong>{session.dualTechnician.name} is helping</strong>
            <span>They can also view and control this session.</span>
          </div>
        ) : options.length ? (
          options.map((agent) => (
            <button
              key={agent.id}
              type="button"
              className="canned-item"
              disabled={busy}
              onClick={() => void add(agent.id)}
            >
              <strong>{agent.name}</strong>
              <span>{agent.title ?? "IT technician"}</span>
            </button>
          ))
        ) : (
          <div className="canned-item" style={{ cursor: "default" }}>
            <strong>No other technicians available</strong>
            <span>Invite a teammate to the workspace first.</span>
          </div>
        )}
        {error ? <p className="error-text" style={{ padding: "6px 9px" }}>{error}</p> : null}
      </div>
    </details>
  );
}

/**
 * Ticket-scoped remote support driven by the SupportIQ Windows agent. IT asks
 * for access, the customer approves in a visible agent window, and screen
 * frames plus mouse/keyboard events flow through this app. Frames and input are
 * transient; only an explicitly started recording is saved to the request.
 */
export function RemoteSupportPanel({
  ticket,
  agents = [],
}: {
  ticket: TicketDetail;
  agents?: TicketPerson[];
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const isCustomer = user?.role === "customer";
  const isStaff = user?.role === "it" || user?.role === "admin";

  const history = useApi<{ remoteSessions: RemoteSession[] }>(
    () => api.get<{ remoteSessions: RemoteSession[] }>(`/api/remote-sessions/ticket/${ticket.id}`),
    [ticket.id],
  );
  const devices = useApi<{ devices: RemoteAgentDevice[] }>(
    () => api.get<{ devices: RemoteAgentDevice[] }>("/api/agent/devices"),
    [ticket.id],
    { enabled: isCustomer },
  );
  const download = useApi<{ available: boolean; version: string; size: number }>(
    () => api.get<{ available: boolean; version: string; size: number }>("/api/agent/download/info"),
    [],
    { enabled: isCustomer },
  );
  const ticketDevices = useApi<{ devices: RemoteAgentDevice[] }>(
    () =>
      api.get<{ devices: RemoteAgentDevice[] }>(
        `/api/remote-sessions/ticket/${ticket.id}/devices`,
      ),
    [ticket.id],
    { enabled: isStaff },
  );

  const realtimeStatus = useRealtime((event) => {
    // Pointer moves arrive many times a second and carry no session changes.
    if (!event.type.startsWith("remote:") || event.type === "remote:pointer") return;
    history.reload();
    if (event.type === "remote:requested" && isCustomer) {
      const requester = event.remoteSession?.requestedBy.name ?? "IT support";
      toast(`${requester} wants remote access to this computer. Approve it in the SupportIQ Agent.`, "info");
    }
    if (event.type === "remote:active" && isCustomer) {
      toast("Remote session is live. Everything stops when you click Stop.", "info");
    }
  }, Boolean(user));

  const sessions = history.data?.remoteSessions ?? [];
  const open = sessions.find((session) => OPEN_STATUSES.includes(session.status)) ?? null;
  const lastClosed = sessions.find((session) => !OPEN_STATUSES.includes(session.status)) ?? null;
  const pairedDevices = devices.data?.devices ?? [];
  const customerDevices = ticketDevices.data?.devices ?? [];

  /* Events can be missed (API restart, network blip), so also poll the session
     record. Without this, a missed "remote:active" event leaves the technician
     stuck on "Waiting for the customer to allow access" for a live session. */
  const reloadHistoryRef = useRef(history.reload);
  reloadHistoryRef.current = history.reload;
  const openKey = open ? `${open.id}:${open.status}` : "idle";
  const wasOfflineRef = useRef(false);

  useEffect(() => {
    const delay = open ? OPEN_STATUS_POLL_MS : IDLE_STATUS_POLL_MS;
    const timer = window.setInterval(() => reloadHistoryRef.current(), delay);
    return () => window.clearInterval(timer);
  }, [openKey]);

  useEffect(() => {
    if (realtimeStatus === "offline") {
      wasOfflineRef.current = true;
      return;
    }
    if (realtimeStatus === "live" && wasOfflineRef.current) {
      wasOfflineRef.current = false;
      reloadHistoryRef.current();
    }
  }, [realtimeStatus]);

  const [requesting, setRequesting] = useState(false);
  const [ending, setEnding] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [generating, setGenerating] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [recordingStopping, setRecordingStopping] = useState(false);

  async function requestRemote() {
    setRequesting(true);
    try {
      const response = await api.post<{ remoteSession: RemoteSession; reused?: boolean }>(
        "/api/remote-sessions",
        { ticketId: ticket.id },
      );
      toast(
        response.reused
          ? "A remote session is already open for this request."
          : `Remote request sent to ${ticket.customer.name}. Their agent will ask for approval.`,
        "info",
      );
      history.reload();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setRequesting(false);
    }
  }

  async function declineSession(session: RemoteSession) {
    setDeclining(true);
    try {
      await api.post(`/api/remote-sessions/${session.id}/decline`);
      toast("Remote session declined.", "info");
      history.reload();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setDeclining(false);
    }
  }

  async function endSession(session: RemoteSession) {
    setEnding(true);
    try {
      await api.post(`/api/remote-sessions/${session.id}/end`);
      toast("Remote session ended.", "info");
      history.reload();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setEnding(false);
    }
  }

  async function stopSessionRecording(session: RemoteSession) {
    setRecordingStopping(true);
    try {
      await api.post(`/api/remote-sessions/${session.id}/recording`, { enabled: false });
      toast("Recording stopped.", "info");
      history.reload();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setRecordingStopping(false);
    }
  }

  async function generateCode() {
    setGenerating(true);
    try {
      const data = await api.post<PairingCode>("/api/agent/pairing-codes");
      setPairing(data);
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setGenerating(false);
    }
  }

  // The browser's download UI is outside this page, so confirm the click with
  // a short-lived marker above the install button.
  useEffect(() => {
    if (!downloadStarted) return;
    const timer = window.setTimeout(() => setDownloadStarted(false), 12_000);
    return () => window.clearTimeout(timer);
  }, [downloadStarted]);

  async function downloadInstaller() {
    setInstalling(true);
    try {
      let current = pairing;
      if (!current) {
        const data = await api.post<PairingCode>("/api/agent/pairing-codes");
        setPairing(data);
        current = data;
      }
      const link = document.createElement("a");
      link.href = `/api/agent/installer?code=${encodeURIComponent(current.code)}`;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setDownloadStarted(true);
      toast("Installer downloaded. Run it on the customer's PC to install and pair the agent.", "info");
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setInstalling(false);
    }
  }

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast("Copied.");
    } catch {
      toast(value, "info");
    }
  }

  async function revokeDevice(device: RemoteAgentDevice) {
    setRevokingId(device.id);
    try {
      await api.del(`/api/agent/devices/${device.id}`);
      toast(`${device.name} is no longer paired.`);
      devices.reload();
      history.reload();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setRevokingId(null);
    }
  }

  if (history.error) return <ErrorNote message={history.error} />;
  if (!isStaff && !isCustomer) return null;

  /* ------------------------------------------------------------- IT support */
  if (isStaff) {
    if (!open) {
      return (
        <Card className="remote-card">
          <div className="remote-panel">
            <span className="remote-panel-icon">
              <Monitor size={18} />
            </span>
            <div className="remote-panel-copy">
              <strong>Remote desktop support</strong>
              <p>
                Ask to view and control {ticket.customer.name}'s computer from this browser.
                They approve the request inside the SupportIQ Agent.
              </p>
              {lastClosed ? (
                <p className="remote-last">
                  Last session {closedOutcome(lastClosed)} ·{" "}
                  {relativeTime(lastClosed.endedAt ?? lastClosed.createdAt)}
                </p>
              ) : null}
            </div>
            <Button size="sm" variant="soft" onClick={() => void requestRemote()} loading={requesting}>
              <Monitor size={14} /> Request session
            </Button>
          </div>
          <UnattendedConnect
            ticketId={ticket.id}
            customerName={ticket.customer.name}
            devices={customerDevices}
            loading={ticketDevices.loading}
            onConnected={history.reload}
            onChanged={ticketDevices.reload}
          />
          <ServerAddressHint onCopy={copyText} />
          <p className="remote-note">
            <Activity size={13} />
            <Link className="link-button" to="/agent/status">
              Connection check
            </Link>
            <span>tests this browser, the server and the customer's agent.</span>
          </p>
        </Card>
      );
    }

    if (open.status === "requested" || open.status === "ready") {
      return (
        <Card className="remote-card">
          <div className="remote-panel">
            <span className="remote-panel-icon is-pending">
              <LoaderCircle size={18} className="spin" />
            </span>
            <div className="remote-panel-copy">
              <strong>Waiting for {open.customer.name} to allow access</strong>
              <p>
                The request {expiryLabel(open)}.{" "}
                {open.customerPaired
                  ? "Approve the prompt in the SupportIQ Agent on their PC."
                  : "They need to install and pair the SupportIQ Agent from this page first."}
              </p>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <CoHelperMenu session={open} agents={agents} onChange={history.reload} />
              <Button size="sm" variant="secondary" onClick={() => void endSession(open)} loading={ending}>
                <X size={14} /> Cancel request
              </Button>
            </div>
          </div>
          <UnattendedConnect
            ticketId={ticket.id}
            customerName={ticket.customer.name}
            devices={customerDevices}
            loading={ticketDevices.loading}
            compact
            onConnected={history.reload}
            onChanged={ticketDevices.reload}
          />
          <p className="remote-note">
            <ShieldCheck size={13} />
            Nothing is shared until the customer clicks Allow in the agent, or you use the
            connect-anytime password saved for their PC.
          </p>
        </Card>
      );
    }

    const canControl =
      user?.role === "admin" ||
      open.requestedBy.id === user?.id ||
      open.dualTechnician?.id === user?.id;

    return (
      <Card className="remote-card remote-card-live">
                  <RemoteViewer
            session={open}
            canControl={canControl}
            agents={agents}
            device={
              customerDevices.find((device) => device.id === open.agent?.id) ?? null
            }
            onDevicesChanged={ticketDevices.reload}
            onSessionChange={history.reload}
            onEnd={() => void endSession(open)}
            ending={ending}
          />
      </Card>
    );
  }

  /* --------------------------------------------------------------- Customer */
  if (isCustomer && open?.status === "active") {
    return (
      <Card className="remote-card remote-card-live">
        <div className="remote-panel">
          <span className="remote-panel-icon is-live">
            <CircleDot size={18} />
          </span>
          <div className="remote-panel-copy">
            <strong>{open.requestedBy.name} is controlling this computer</strong>
            <p>
              They can see this screen and use your mouse and keyboard. Connected{" "}
              {relativeTime(open.startedAt ?? open.approvedAt)}.
            </p>
            <p className="remote-last">
              Every action happens live. If IT records this session, you'll see a REC notice and
              can stop the recording at any time.
            </p>
            {open.startedWith === "password" ? (
              <p className="remote-last">
                This session started with the unattended access password saved for this PC.
              </p>
            ) : null}
            <p className="remote-last">
              Use <b>Send file</b> on the red SupportIQ bar to share a file with IT. Files they send
              you are saved to Downloads\SupportIQ.
            </p>
          </div>
          {open.recordingBy ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void stopSessionRecording(open)}
              loading={recordingStopping}
            >
              <Square size={13} /> Stop recording
            </Button>
          ) : null}
          <Button size="sm" variant="danger" onClick={() => void endSession(open)} loading={ending}>
            <Unplug size={14} /> Stop sharing
          </Button>
        </div>
        {open.recordingBy ? (
          <p className="remote-recording-alert" role="status">
            <span className="remote-recording-dot" />
            {open.recordingBy.name} is recording this session. The recording is saved to this
            request.
          </p>
        ) : null}
        <p className="remote-note">
          <TriangleAlert size={13} />
          Stop here or use the red bar on your screen. Both disconnect immediately.
        </p>
      </Card>
    );
  }

  if (isCustomer && (open?.status === "requested" || open?.status === "ready")) {
    return (
      <Card className="remote-card remote-card-request">
        <div className="remote-head">
          <span className="remote-panel-icon is-pending">
            <Monitor size={18} />
          </span>
          <div className="remote-panel-copy">
            <p className="remote-eyebrow">Remote support request</p>
            <strong className="remote-title">
              {open.requestedBy.name} wants to control this computer
            </strong>
            <p>
              They can see your screen and use your mouse and keyboard until you stop. Approval
              happens in the SupportIQ Agent, not on this page.
            </p>
          </div>
        </div>

        {open.customerPaired ? (
          <div className="agent-prompt-note">
            <span className="agent-prompt-pulse" />
            <div>
              <strong>Check your PC for the approval prompt</strong>
              <p>
                The SupportIQ Agent is running. Click <b>Allow</b> in its window to start. If you
                don't see it, open the agent from the system tray.
              </p>
            </div>
          </div>
        ) : (
          <AgentSetup
            pairing={pairing}
            generating={generating}
            onGenerate={() => void generateCode()}
            onInstall={() => void downloadInstaller()}
            installing={installing}
            downloadStarted={downloadStarted}
            onDownloadStarted={() => setDownloadStarted(true)}
            onCopy={copyText}
            downloadAvailable={download.data?.available ?? false}
            devices={pairedDevices}
            onRevoke={(device) => void revokeDevice(device)}
            revokingId={revokingId}
          />
        )}

        <div className="remote-actions">
          <Button variant="secondary" onClick={() => void declineSession(open)} loading={declining}>
            <X size={15} /> Don't allow
          </Button>
        </div>

        <p className="remote-note">
          <ShieldCheck size={13} />
          Only approve if you asked SupportIQ for help and you recognize {open.requestedBy.name}.
        </p>
      </Card>
    );
  }

  // Customer idle state: let them set up the PC before the next request.
  return (
    <Card className="remote-card">
      <div className="remote-panel">
        <span className="remote-panel-icon">
          <Monitor size={18} />
        </span>
        <div className="remote-panel-copy">
          <strong>Remote desktop support</strong>
          <p>
            Pair this Windows PC once. IT support can then request access when you ask for help,
            and you approve each session in the agent.
          </p>
          {lastClosed ? (
            <p className="remote-last">
              Last session {closedOutcome(lastClosed)} ·{" "}
              {relativeTime(lastClosed.endedAt ?? lastClosed.createdAt)}
            </p>
          ) : null}
        </div>
        {pairedDevices.length === 0 ? (
          <Button size="sm" variant="soft" onClick={() => void generateCode()} loading={generating}>
            <Monitor size={14} /> Set up this PC
          </Button>
        ) : (
          <span className="agent-ready-pill">
            <Check size={12} /> {pairedDevices.length === 1 ? "PC paired" : `${pairedDevices.length} PCs paired`}
          </span>
        )}
      </div>

      {pairedDevices.length === 0 && pairing ? (
        <AgentSetup
          pairing={pairing}
          generating={generating}
          onGenerate={() => void generateCode()}
          onInstall={() => void downloadInstaller()}
          installing={installing}
          downloadStarted={downloadStarted}
          onDownloadStarted={() => setDownloadStarted(true)}
          onCopy={copyText}
          downloadAvailable={download.data?.available ?? false}
          devices={pairedDevices}
          onRevoke={(device) => void revokeDevice(device)}
          revokingId={revokingId}
        />
      ) : null}

      {pairedDevices.length > 0 ? (
        <div className="agent-devices">
          {pairedDevices.map((device) => (
            <DeviceCard
              key={device.id}
              device={device}
              forgetting={revokingId === device.id}
              onForget={() => void revokeDevice(device)}
              onChanged={devices.reload}
            />
          ))}
          <button className="link-button" onClick={() => void generateCode()} disabled={generating}>
            <RefreshCw size={12} /> Pair another PC
          </button>
        </div>
      ) : null}

      {pairedDevices.length === 0 && !pairing ? (
        <p className="remote-note">
          <LockKeyhole size={13} />
          Download the agent, enter the pairing code, and leave it running in the tray.
        </p>
      ) : null}

      {pairing ? null : <ServerAddressHint onCopy={copyText} />}
      <p className="remote-note">
        <Activity size={13} />
        <Link className="link-button" to="/portal/status">
          Connection check
        </Link>
        <span>tests this browser, the server and this PC's agent.</span>
      </p>
    </Card>
  );
}

/* ----------------------------------------------------------- Server address */

/** The address to type into a PC that has to be paired or repaired by hand. */
function ServerAddressHint({ onCopy }: { onCopy: (value: string) => void }) {
  const info = useApi<AgentServerInfo>(() => api.get<AgentServerInfo>("/api/agent/server-info"), []);
  if (!info.data) return null;
  return (
    <div className="agent-code-server agent-server-hint">
      <span>Server address</span>
      <code>{info.data.serverUrl}</code>
      <Button size="sm" variant="ghost" onClick={() => onCopy(info.data?.serverUrl ?? "")}>
        <Copy size={12} /> Copy
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------ Pairing setup */

function AgentSetup({
  pairing,
  generating,
  onGenerate,
  onInstall,
  installing,
  downloadStarted,
  onDownloadStarted,
  onCopy,
  downloadAvailable,
  devices,
  onRevoke,
  revokingId,
}: {
  pairing: PairingCode | null;
  generating: boolean;
  onGenerate: () => void;
  onInstall: () => void;
  installing: boolean;
  downloadStarted: boolean;
  onDownloadStarted: () => void;
  onCopy: (value: string) => void;
  downloadAvailable: boolean;
  devices: RemoteAgentDevice[];
  onRevoke: (device: RemoteAgentDevice) => void;
  revokingId: number | null;
}) {
  const code = pairing?.code ?? "";
  const serverUrl = pairing?.serverUrl ?? "";
  const launchLink = pairing
    ? `supportiq-agent://pair?server=${encodeURIComponent(serverUrl)}&code=${encodeURIComponent(code)}`
    : "";

  return (
    <div className="agent-setup">
      <ol className="agent-steps">
        <li>
          <span>
            <b>Install the SupportIQ Agent</b>
            <small>Windows 10 or 11. One click, no admin rights needed.</small>
          </span>
          <div className="agent-install">
            {downloadStarted ? (
              <span className="agent-download-started" role="status" aria-live="polite">
                <ArrowUp size={12} aria-hidden="true" />
                Download started — check your browser
              </span>
            ) : null}
            <Button
              size="sm"
              onClick={onInstall}
              loading={installing}
              disabled={!downloadAvailable}
            >
              <Download size={14} /> Install automatically
            </Button>
            <a
              className={`link-button ${downloadAvailable ? "" : "is-disabled"}`}
              href={downloadAvailable ? "/api/agent/download" : undefined}
              aria-disabled={!downloadAvailable}
              onClick={downloadAvailable ? onDownloadStarted : undefined}
            >
              just the .exe
            </a>
          </div>
        </li>
        <li>
          <span>
            <b>Pairing is automatic</b>
            <small>The installer starts the agent and connects it with this code.</small>
          </span>
          {pairing ? (
            <Button size="sm" variant="soft" onClick={onGenerate} loading={generating}>
              <RefreshCw size={13} /> New code
            </Button>
          ) : (
            <Button size="sm" variant="soft" onClick={onGenerate} loading={generating}>
              Get code
            </Button>
          )}
        </li>
        <li>
          <span>
            <b>Leave the agent running</b>
            <small>Approve each remote session from its visible prompt.</small>
          </span>
        </li>
      </ol>

      {pairing ? (
        <div className="agent-code">
          <div className="agent-code-head">
            <span>Pairing code</span>
            <span className="muted">expires in {formatSpan(new Date(pairing.expiresAt).getTime() - Date.now())}</span>
          </div>
          <div className="agent-code-value">
            <strong>{pairing.code}</strong>
            <Button size="sm" variant="secondary" onClick={() => onCopy(pairing.code)}>
              <Copy size={13} /> Copy
            </Button>
          </div>
          <div className="agent-code-server">
            <span>Server</span>
            <code>{pairing.serverUrl}</code>
            <Button size="sm" variant="ghost" onClick={() => onCopy(pairing.serverUrl)}>
              <Copy size={12} />
            </Button>
          </div>
          <a className="link-button" href={launchLink}>
            <Monitor size={12} /> Open the agent with this code
          </a>
          <p className="agent-code-hint">
            The one-click installer pairs this PC automatically. Run it before the code expires.
            If you prefer, launch the .exe and enter the server and code manually.
          </p>
        </div>
      ) : (
        <div className="agent-code is-empty">
          <p>Generate a code when you're ready to install or repair the agent on this PC.</p>
        </div>
      )}

      {devices.length > 0 ? (
        <div className="agent-devices">
          {devices.map((device) => (
            <div className="agent-device" key={device.id}>
              <span className="agent-device-icon">
                <Monitor size={14} />
              </span>
              <div>
                <strong>{device.name}</strong>
                <p>Paired {relativeTime(device.createdAt)}</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onRevoke(device)}
                loading={revokingId === device.id}
              >
                Forget
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------- Monitor setup */

/* ---------------------------------------------------- Unattended access UI */

const DEVICE_ONLINE_MS = 90 * 1000;

function deviceIsOnline(device: RemoteAgentDevice): boolean {
  if (!device.lastSeenAt) return false;
  return Date.now() - new Date(device.lastSeenAt).getTime() < DEVICE_ONLINE_MS;
}

function UnattendedConnect({
  ticketId,
  customerName,
  devices,
  loading,
  compact = false,
  onConnected,
  onChanged,
}: {
  ticketId: number;
  customerName: string;
  devices: RemoteAgentDevice[];
  loading: boolean;
  compact?: boolean;
  onConnected: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const enabled = devices.filter((device) => device.unattendedEnabled);
  const [deviceId, setDeviceId] = useState<number | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [setupDeviceId, setSetupDeviceId] = useState<number | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [changing, setChanging] = useState(false);

  async function savePassword(targetId: number) {
    if (newPassword.length < 8) {
      toast("Use a connect-anytime password of at least 8 characters.", "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast("The passwords don't match.", "error");
      return;
    }
    setSaving(true);
    try {
      await api.put(`/api/remote-sessions/ticket/${ticketId}/devices/${targetId}/unattended`, {
        enabled: true,
        password: newPassword,
      });
      setPassword(newPassword);
      setNewPassword("");
      setConfirmPassword("");
      setChanging(false);
      toast(
        "Saved. Connect with this password any time — no Allow click needed on that PC.",
        "info",
      );
      onChanged();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setSaving(false);
    }
  }

  if (loading) return null;
  if (devices.length === 0) {
    return (
      <p className="remote-unattended-hint">
        <KeyRound size={12} />
        Pair the customer's computer first. Then you can set a connect-anytime password here.
      </p>
    );
  }

  const setupId =
    setupDeviceId !== null && devices.some((device) => device.id === setupDeviceId)
      ? setupDeviceId
      : devices[0].id;

  const setupForm = (
    <div className="device-unattended-form">
      {devices.length > 1 ? (
        <select
          className="select"
          aria-label="Customer PC"
          value={setupId}
          onChange={(event) => setSetupDeviceId(Number(event.target.value))}
        >
          {devices.map((device) => (
            <option key={device.id} value={device.id}>
              {device.name}
              {device.unattendedEnabled ? " (password set)" : ""}
            </option>
          ))}
        </select>
      ) : null}
      <input
        className="input"
        type="password"
        autoComplete="new-password"
        minLength={8}
        placeholder="Connect-anytime password (8+ characters)"
        aria-label="Connect-anytime password"
        value={newPassword}
        onChange={(event) => setNewPassword(event.target.value)}
      />
      <input
        className="input"
        type="password"
        autoComplete="new-password"
        minLength={8}
        placeholder="Repeat password"
        aria-label="Repeat connect-anytime password"
        value={confirmPassword}
        onChange={(event) => setConfirmPassword(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void savePassword(setupId);
        }}
      />
      <Button size="sm" onClick={() => void savePassword(setupId)} loading={saving}>
        <KeyRound size={14} /> Save password
      </Button>
    </div>
  );

  if (enabled.length === 0) {
    return (
      <div className={`remote-unattended ${compact ? "is-compact" : ""}`}>
        <div className="remote-unattended-head">
          <span className="remote-unattended-icon">
            <KeyRound size={14} />
          </span>
          <div>
            <strong>Connect anytime</strong>
            <p>Set a password once for {customerName}'s PC and skip the Allow prompt later.</p>
          </div>
        </div>
        {setupForm}
        <p className="remote-unattended-offline">
          <TriangleAlert size={12} /> {customerName} still sees the red Stop sharing bar and can turn
          this off from their portal at any time.
        </p>
      </div>
    );
  }

  const activeId =
    deviceId !== null && enabled.some((device) => device.id === deviceId)
      ? deviceId
      : enabled[0].id;
  const activeDevice = enabled.find((device) => device.id === activeId) ?? enabled[0];
  const activeOnline = deviceIsOnline(activeDevice);

  async function connect() {
    if (!password) {
      toast("Enter the unattended access password.", "error");
      return;
    }
    setBusy(true);
    try {
      await api.post("/api/remote-sessions/unattended", {
        ticketId,
        deviceId: activeId,
        password,
      });
      setPassword("");
      toast("Connected without a prompt. The customer can still stop sharing at any time.", "info");
      onConnected();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`remote-unattended ${compact ? "is-compact" : ""}`}>
      <div className="remote-unattended-head">
        <span className="remote-unattended-icon">
          <KeyRound size={14} />
        </span>
        <div>
          <strong>Connect anytime</strong>
          <p>Use the password saved for this PC to skip the Allow prompt.</p>
        </div>
        <button className="link-button" onClick={() => setChanging((open) => !open)}>
          <KeyRound size={12} /> {changing ? "Cancel" : "New password"}
        </button>
      </div>
      {changing ? setupForm : null}
      <div className="remote-unattended-form">
        <select
          className="select"
          aria-label="Customer PC"
          value={activeId}
          onChange={(event) => setDeviceId(Number(event.target.value))}
        >
          {enabled.map((device) => (
            <option key={device.id} value={device.id}>
              {device.name}
              {device.agentVersion ? ` · agent ${device.agentVersion}` : ""}
              {deviceIsOnline(device) ? "" : " (offline)"}
            </option>
          ))}
        </select>
        <input
          className="input"
          type="password"
          autoComplete="off"
          placeholder="Unattended access password"
          aria-label="Unattended access password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void connect();
          }}
        />
        <Button size="sm" onClick={() => void connect()} loading={busy}>
          <KeyRound size={14} /> Connect
        </Button>
      </div>
      {activeOnline ? null : (
        <p className="remote-unattended-offline">
          <TriangleAlert size={12} /> {activeDevice.name} hasn&apos;t checked in recently. Make sure
          the SupportIQ Agent is running on that PC before connecting.
        </p>
      )}
    </div>
  );
}

function DeviceCard({
  device,
  forgetting,
  onForget,
  onChanged,
}: {
  device: RemoteAgentDevice;
  forgetting: boolean;
  onForget: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  async function savePassword() {
    if (password.length < 8) {
      toast("Use an unattended access password of at least 8 characters.", "error");
      return;
    }
    if (password !== confirm) {
      toast("The passwords don't match.", "error");
      return;
    }
    setBusy(true);
    try {
      await api.put(`/api/agent/devices/${device.id}/unattended`, {
        enabled: true,
        password,
      });
      setPassword("");
      setConfirm("");
      setEditing(false);
      toast("Unattended access is on. Share the password with IT when you need help.", "info");
      onChanged();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      await api.put(`/api/agent/devices/${device.id}/unattended`, { enabled: false });
      setEditing(false);
      toast("Unattended access is off. IT will need your approval for each session.", "info");
      onChanged();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="agent-device-card">
      <div className="agent-device">
        <span className="agent-device-icon">
          <Monitor size={14} />
        </span>
        <div>
          <strong>{device.name}</strong>
          <p>
            Paired {relativeTime(device.createdAt)}
            {device.lastSeenAt ? ` · last seen ${relativeTime(device.lastSeenAt)}` : ""}
            {(device.monitors ?? []).length > 0
              ? ` · ${device.monitors.length} ${device.monitors.length === 1 ? "monitor" : "monitors"}`
              : ""}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onForget} loading={forgetting}>
          Forget
        </Button>
      </div>
      <div className={`device-unattended ${device.unattendedEnabled ? "is-on" : ""}`}>
        <div className="device-unattended-row">
          <span className="device-unattended-status">
            <KeyRound size={12} />
            Unattended access {device.unattendedEnabled ? "on" : "off"}
            {device.unattendedEnabled && device.unattendedUpdatedAt
              ? ` · updated ${relativeTime(device.unattendedUpdatedAt)}`
              : ""}
          </span>
          <div className="device-unattended-actions">
            {device.unattendedEnabled ? (
              <>
                <button
                  className="link-button"
                  onClick={() => {
                    setEditing(true);
                    setPassword("");
                    setConfirm("");
                  }}
                  disabled={busy}
                >
                  Change password
                </button>
                <button className="link-button" onClick={() => void turnOff()} disabled={busy}>
                  Turn off
                </button>
              </>
            ) : (
              <button className="link-button" onClick={() => setEditing(true)} disabled={busy}>
                Set password
              </button>
            )}
          </div>
        </div>
        <p className="device-unattended-note">
          {device.unattendedEnabled
            ? "IT can start a session with this password without asking. You still see the red bar and can stop sharing any time."
            : "Set a password once so IT can connect when you're away from the keyboard."}
        </p>
        {editing ? (
          <div className="device-unattended-form">
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              minLength={8}
              placeholder="New password (8+ characters)"
              aria-label="New unattended access password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              minLength={8}
              placeholder="Repeat password"
              aria-label="Repeat unattended access password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
            <div className="device-unattended-form-actions">
              <Button size="sm" onClick={() => void savePassword()} loading={busy}>
                Save password
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={busy}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* --------------------------------------------------------- Session files */

/**
 * Files exchanged during the live session. A technician sends files to the
 * customer's PC here; the SupportIQ Agent saves them under Downloads\SupportIQ.
 * The customer sends files the other way from the red bar on their screen, and
 * they show up here for the technician to download.
 */
function SessionFiles({ session }: { session: RemoteSession }) {
  const { toast } = useToast();
  const [transfers, setTransfers] = useState<SessionTransfer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  async function reload() {
    try {
      const data = await api.get<{ transfers: SessionTransfer[] }>(
        `/api/remote-sessions/${session.id}/transfers`,
      );
      if (mountedRef.current) setTransfers(data.transfers);
    } catch {
      // The session may have just ended; the parent then unmounts this panel.
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    void reload();
    const timer = window.setInterval(() => void reload(), 6000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  useRealtime((event) => {
    if (event.type === "remote:transfer" && event.sessionId === session.id) void reload();
  });

  async function send(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_TRANSFER_BYTES) {
      setError("That file is over the 100 MB limit.");
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setSending(true);
    setError(null);
    try {
      await api.upload(`/api/remote-sessions/${session.id}/transfers`, file);
      toast(`${file.name} is on its way to ${session.customer.name}'s PC.`, "info");
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="remote-files">
      <div className="remote-files-head">
        <strong>
          <ArrowUp size={13} /> Files
        </strong>
        <input
          ref={inputRef}
          type="file"
          hidden
          onChange={(event) => void send(event.target.files?.[0])}
        />
        <Button
          size="sm"
          variant="secondary"
          loading={sending}
          onClick={() => inputRef.current?.click()}
        >
          <ArrowUp size={13} /> Send file
        </Button>
      </div>
      {error ? <span className="error-text">{error}</span> : null}
      {transfers.length ? (
        <ul className="remote-files-list">
          {transfers.map((transfer) => (
            <li className="remote-file" key={transfer.id}>
              <span className="remote-file-copy">
                <strong title={transfer.filename}>{transfer.filename}</strong>
                <small>
                  {fileSize(transfer.size)} ·{" "}
                  {transfer.direction === "to_customer"
                    ? "sent to the customer"
                    : `sent by ${transfer.sender?.name ?? "the customer"}`}
                  {" · "}
                  {transfer.direction === "to_technician"
                    ? "ready to download"
                    : transfer.status === "delivered"
                      ? "delivered"
                      : transfer.status === "failed"
                        ? "not delivered"
                        : "waiting for the agent"}
                </small>
              </span>
              <a
                className="remote-file-get"
                href={transfer.url}
                download={transfer.filename}
                title={`Download ${transfer.filename}`}
              >
                <Download size={14} />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="remote-files-empty">
          Send a file to {session.customer.name}'s PC. Files they send from the SupportIQ Agent
          appear here.
        </p>
      )}
    </div>
  );
}

/* ----------------------------------------------------------- Live screen UI */

function RemoteViewer({
  session,
  canControl = true,
  agents = [],
  device = null,
  onDevicesChanged,
  onSessionChange,
  onEnd,
  ending,
}: {
  session: RemoteSession;
  canControl?: boolean;
  agents?: TicketPerson[];
  /** The paired PC behind this session, used for live display switching. */
  device?: RemoteAgentDevice | null;
  onDevicesChanged?: () => void;
  onSessionChange?: () => void;
  onEnd: () => void;
  ending: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const peerCursorRefs = useRef(new Map<number, HTMLDivElement>());
  const peerPointsRef = useRef(new Map<number, { x: number; y: number; at: number }>());
  const peerHideTimers = useRef(new Map<number, number>());
  const localPointRef = useRef<{ x: number; y: number } | null>(null);
  /** Remote mouse buttons currently held, so a lost pointer can release them. */
  const pressedButtons = useRef(createPressedButtons());
  /** Remote keys currently held, keyed by code, so focus loss can release them. */
  const heldKeys = useRef(new Map<string, { k: string; c: string }>());
  const pendingRef = useRef<InputEvent[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  const inputInflightRef = useRef(false);
  const lastFrameRef = useRef(0);
  const framesRef = useRef(0);
  const recordingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderRef = useRef<ActiveRemoteRecorder | null>(null);
  const recordingRef = useRef(false);
  const recordingBusyRef = useRef(false);
  const recordingStartedAtRef = useRef(0);
  const [status, setStatus] = useState<"waiting" | "live" | "stalled">("waiting");
  const [resolution, setResolution] = useState<{ width: number; height: number } | null>(null);
  const [fps, setFps] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  // Windows refused the agent's injected input (usually an elevated window).
  const [blockedInput, setBlockedInput] = useState(session.inputBlocked);
  const [privacyMode, setPrivacyMode] = useState(session.privacyMode);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [activeMonitor, setActiveMonitor] = useState<number | null>(session.monitorIndex);
  const [switchingMonitor, setSwitchingMonitor] = useState(false);
  const [scanningDisplays, setScanningDisplays] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [recordElapsed, setRecordElapsed] = useState(0);
  const [peerCursors, setPeerCursors] = useState<{ userId: number; name: string }[]>([]);
  const { user } = useAuth();
  const { toast } = useToast();

  // Follow server truth so a toggle from another admin tab stays in sync.
  useEffect(() => {
    setPrivacyMode(session.privacyMode);
  }, [session.id, session.privacyMode]);

  useEffect(() => {
    setBlockedInput(session.inputBlocked);
  }, [session.inputBlocked]);

  // Follow a display change, including one another technician made.
  useEffect(() => {
    setActiveMonitor(session.monitorIndex);
  }, [session.id, session.monitorIndex]);

  /* Displays --------------------------------------------------------------- */
  const displays = device?.monitors ?? [];
  const currentDisplay = displays.find((monitor) => monitor.index === activeMonitor) ??
    preferredMonitor(displays);

  async function switchMonitor(index: number) {
    if (switchingMonitor || index === activeMonitor) return;
    setSwitchingMonitor(true);
    setInputError(null);
    try {
      const data = await api.post<{ remoteSession: RemoteSession }>(
        `/api/remote-sessions/${session.id}/monitor`,
        { monitorIndex: index },
      );
      setActiveMonitor(data.remoteSession.monitorIndex);
      onSessionChange?.();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setSwitchingMonitor(false);
    }
  }

  async function scanDisplays() {
    const deviceId = device?.id ?? session.agent?.id ?? null;
    if (!deviceId || scanningDisplays) return;
    setScanningDisplays(true);
    try {
      await api.post(
        `/api/remote-sessions/ticket/${session.ticketId}/devices/${deviceId}/detect-monitors`,
      );
      // The agent answers on its next poll, so give it a moment before reloading.
      await new Promise((resolve) => window.setTimeout(resolve, 900));
      onDevicesChanged?.();
    } catch (error) {
      toast(errorMessage(error), "error");
    } finally {
      setScanningDisplays(false);
    }
  }

  async function togglePrivacyMode() {
    if (privacyBusy) return;
    setPrivacyBusy(true);
    setInputError(null);
    try {
      const data = await api.post<{ remoteSession: RemoteSession }>(
        `/api/remote-sessions/${session.id}/privacy`,
        { enabled: !privacyMode },
      );
      setPrivacyMode(data.remoteSession.privacyMode);
      toast(
        data.remoteSession.privacyMode
          ? `Privacy screen is on for ${session.customer.name}. You can still work normally.`
          : "Privacy screen is off. The customer can see this desktop again.",
        "info",
      );
    } catch (error) {
      setInputError(errorMessage(error));
    } finally {
      setPrivacyBusy(false);
    }
  }

  /* Recording ------------------------------------------------------------- */
  function paintRecordingFrame() {
    const live = canvasRef.current;
    const target = recordingCanvasRef.current;
    if (!live || !target || !live.width || !live.height) return;
    const context = target.getContext("2d");
    if (!context) return;
    context.fillStyle = "#0b1513";
    context.fillRect(0, 0, target.width, target.height);
    const scale = Math.min(target.width / live.width, target.height / live.height);
    const width = live.width * scale;
    const height = live.height * scale;
    context.drawImage(
      live,
      (target.width - width) / 2,
      (target.height - height) / 2,
      width,
      height,
    );
  }

  async function finishRemoteRecording(upload = true) {
    const active = recorderRef.current;
    if (!active) return;
    recorderRef.current = null;
    recordingRef.current = false;
    setRecording(false);
    const durationSeconds = (Date.now() - active.startedAt) / 1000;
    try {
      if (active.recorder.state !== "inactive") active.recorder.stop();
    } catch {
      // The recorder may already be stopped by the browser.
    }
    const blob = await active.stopped.catch(() => new Blob());
    active.stream.getTracks().forEach((track) => track.stop());
    if (recordingCanvasRef.current === active.canvas) recordingCanvasRef.current = null;
    if (!upload || blob.size === 0) return;
    try {
      await uploadRecording(blob, {
        ticketId: session.ticketId,
        kind: "remote",
        remoteSessionId: session.id,
        durationSeconds,
      });
      toast("Remote session recording saved to this request.");
    } catch {
      toast(
        "The session recording couldn't be uploaded, so SupportIQ downloaded it to this device instead.",
        "error",
      );
    }
  }

  async function startRemoteRecording() {
    if (!canControl || recordingRef.current || recordingBusyRef.current) return;
    const live = canvasRef.current;
    if (typeof MediaRecorder === "undefined" || !live) {
      setInputError("This browser can't record the remote screen.");
      return;
    }
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    setInputError(null);
    let serverEnabled = false;
    let capture: MediaStream | null = null;
    try {
      await api.post(`/api/remote-sessions/${session.id}/recording`, { enabled: true });
      serverEnabled = true;
      onSessionChange?.();

      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser can't prepare the recording canvas.");
      context.fillStyle = "#0b1513";
      context.fillRect(0, 0, canvas.width, canvas.height);
      if (live.width && live.height) {
        const scale = Math.min(canvas.width / live.width, canvas.height / live.height);
        const width = live.width * scale;
        const height = live.height * scale;
        context.drawImage(live, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      }

      const stream = canvas.captureStream(10);
      capture = stream;
      const mimeType = recordingMimeType(false);
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      const stopped = new Promise<Blob>((resolve) => {
        recorder.onstop = () =>
          resolve(new Blob(chunks, { type: recorder.mimeType || "video/webm" }));
      });
      recorder.start(1000);

      recordingCanvasRef.current = canvas;
      recorderRef.current = {
        recorder,
        stream,
        canvas,
        startedAt: Date.now(),
        stopped,
      };
      recordingStartedAtRef.current = Date.now();
      recordingRef.current = true;
      setRecording(true);
      toast(
        `Recording started — ${session.customer.name} can see a REC notice and stop it at any time.${
          privacyMode ? " The privacy screen is on, so this recording includes the desktop they can't see." : ""
        }`,
        "info",
      );
    } catch (error) {
      capture?.getTracks().forEach((track) => track.stop());
      if (serverEnabled) {
        void api
          .post(`/api/remote-sessions/${session.id}/recording`, { enabled: false })
          .catch(() => undefined);
      }
      toast(errorMessage(error), "error");
    } finally {
      recordingBusyRef.current = false;
      setRecordingBusy(false);
    }
  }

  async function stopRemoteRecording() {
    if (!recordingRef.current || recordingBusyRef.current) return;
    recordingBusyRef.current = true;
    setRecordingBusy(true);
    try {
      await api
        .post(`/api/remote-sessions/${session.id}/recording`, { enabled: false })
        .catch(() => undefined);
      await finishRemoteRecording(true);
    } finally {
      recordingBusyRef.current = false;
      setRecordingBusy(false);
    }
  }

  useEffect(() => {
    if (!session.recordingStartedAt) {
      setRecordElapsed(0);
      return;
    }
    const start = new Date(session.recordingStartedAt).getTime();
    const tick = () => setRecordElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [session.recordingStartedAt]);

  useRealtime((event) => {
    if (event.sessionId !== session.id) return;

    if (event.type === "remote:pointer" && event.pointer) {
      const pointer = event.pointer;
      // Your own pointer is drawn instantly by the local mouse handler.
      if (pointer.userId === user?.id) return;
      peerPointsRef.current.set(pointer.userId, {
        x: pointer.x,
        y: pointer.y,
        at: Date.now(),
      });
      setPeerCursors((current) =>
        current.some((peer) => peer.userId === pointer.userId)
          ? current
          : [...current, { userId: pointer.userId, name: pointer.name }],
      );
      positionPeerCursor(pointer.userId);
      const timers = peerHideTimers.current;
      const existing = timers.get(pointer.userId);
      if (existing) window.clearTimeout(existing);
      timers.set(
        pointer.userId,
        window.setTimeout(() => hidePeerCursor(pointer.userId), CURSOR_IDLE_MS),
      );
      return;
    }

    if (event.type === "remote:recording") {
      // The customer (or an admin) stopped the recording from their side.
      if (!event.remoteSession?.recordingBy && recordingRef.current) {
        void finishRemoteRecording(true);
      }
    }
  }, Boolean(user));

  // Place cursors that arrived before their DOM node existed.
  useEffect(() => {
    for (const peer of peerCursors) positionPeerCursor(peer.userId);
  }, [peerCursors]);

  // Resizing or going fullscreen moves the screen inside the viewer, so the
  // shared pointer overlays have to be measured again.
  useEffect(() => {
    const relocate = () => {
      for (const userId of peerPointsRef.current.keys()) positionPeerCursor(userId);
      const point = localPointRef.current;
      if (point) placePointCursor(point.x, point.y);
    };
    window.addEventListener("resize", relocate);
    document.addEventListener("fullscreenchange", relocate);
    return () => {
      window.removeEventListener("resize", relocate);
      document.removeEventListener("fullscreenchange", relocate);
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const timer of peerHideTimers.current.values()) window.clearTimeout(timer);
      peerHideTimers.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!recordingRef.current) return;
    if (session.status !== "active") {
      void finishRemoteRecording(true);
      return;
    }
    const recorderId = session.recordingBy?.id ?? null;
    if (recorderId === user?.id) return;
    if (!recorderId && Date.now() - recordingStartedAtRef.current > 4000) {
      void finishRemoteRecording(true);
    }
  }, [session.status, session.recordingBy?.id, user?.id]);

  useEffect(() => {
    return () => {
      if (recordingRef.current) void finishRemoteRecording(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Frames ---------------------------------------------------------------- */
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    let after: number | null = null;
    let running = false;

    const schedule = (delay: number) => {
      if (cancelled) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void tick(), delay);
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") schedule(0);
    };

    const tick = async () => {
      if (cancelled || running) return;
      // Nobody is looking at a background tab, so don't pull 15 frames a
      // second through the relay. The visibility listener resumes instantly.
      if (document.visibilityState === "hidden") return;
      running = true;
      let retryDelay = 0;
      try {
        // Hold the request until the agent has a newer frame, then draw it at
        // once. This removes the polling gap that made the screen feel behind.
        const query = new URLSearchParams();
        if (after !== null) query.set("after", String(after));
        query.set("wait", String(FRAME_WAIT_MS));
        const response = await fetch(
          `/api/remote-sessions/${session.id}/frame?${query.toString()}`,
          { credentials: "same-origin", cache: "no-store" },
        );
        if (response.status === 200) {
          const sequence = Number(response.headers.get("X-Frame-Sequence")) || 0;
          const blob = await response.blob();
          const bitmap = await createImageBitmap(blob);
          const canvas = canvasRef.current;
          if (canvas) {
            if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
              canvas.width = bitmap.width;
              canvas.height = bitmap.height;
              setResolution({ width: bitmap.width, height: bitmap.height });
            }
            const context = canvas.getContext("2d");
            if (context) context.drawImage(bitmap, 0, 0);
            paintRecordingFrame();
            lastFrameRef.current = Date.now();
            framesRef.current += 1;
            setStatus((current) => (current === "live" ? current : "live"));
          }
          bitmap.close();
          after = sequence > 0 ? sequence : null;
        } else if (response.status === 204) {
          // No new frame yet: retry, but not in a hot loop.
          retryDelay = FRAME_RETRY_MS;
        } else if (response.status === 401 || response.status === 403) {
          setStatus("stalled");
          retryDelay = FRAME_RETRY_MS;
        } else {
          retryDelay = FRAME_RETRY_MS;
        }
      } catch {
        if (!cancelled) setStatus("stalled");
        retryDelay = 500;
      } finally {
        running = false;
      }
      schedule(retryDelay);
    };

    void tick();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(timer);
    };
  }, [session.id]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      const now = Date.now();
      setStatus((current) =>
        lastFrameRef.current > 0 && now - lastFrameRef.current < 2500 ? "live" : current === "live" ? "stalled" : "waiting",
      );
      const frames = framesRef.current;
      framesRef.current = 0;
      setFps(frames);
    }, 1000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Keep an approved session alive while the technician is watching.
  useEffect(() => {
    const interval = window.setInterval(() => {
      void api.post(`/api/remote-sessions/${session.id}/keepalive`).catch(() => undefined);
    }, 5 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [session.id]);

  /* Input batching -------------------------------------------------------- */
  useEffect(() => {
    return () => {
      if (flushTimerRef.current) window.clearTimeout(flushTimerRef.current);
      const events = pendingRef.current;
      pendingRef.current = [];
      if (events.length > 0) {
        void fetch(`/api/remote-sessions/${session.id}/input`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ events }),
          keepalive: true,
        }).catch(() => undefined);
      }
    };
  }, [session.id]);

  function scheduleFlush(delay = INPUT_FLUSH_MS) {
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = window.setTimeout(() => void flushInput(), delay);
  }

  /**
   * Clicks, key presses and wheel steps bypass the pointer-move batch. Waiting
   * 16ms plus a round trip between the two halves of a double-click pushed it
   * past Windows' double-click time, which made files and folders open as two
   * separate selections instead of a double-click.
   */
  function flushNow() {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    scheduleFlush(0);
  }

  async function flushInput() {
    flushTimerRef.current = null;
    // Only one request at a time: piling them up made the agent work through
    // stale moves long after the technician had stopped moving.
    if (inputInflightRef.current) return;
    const events = pendingRef.current;
    if (events.length === 0) return;
    pendingRef.current = [];
    inputInflightRef.current = true;
    try {
      const response = await fetch(`/api/remote-sessions/${session.id}/input`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events }),
      });
      if (response.ok) {
        setInputError(null);
        // The agent reports on every poll whether Windows accepted its injected
        // input, so a blocked desktop is explained the moment we send anything.
        const payload = (await response.json().catch(() => null)) as
          | { inputBlocked?: boolean }
          | null;
        setBlockedInput(Boolean(payload?.inputBlocked));
        return;
      }
      if (response.status === 409) {
        setInputError("The session ended. Ask for a new session to keep controlling this PC.");
        return;
      }
      let message = response.status === 403
        ? `Only ${session.requestedBy.name} can control this session.`
        : "Input couldn't reach the customer's PC.";
      try {
        const payload = (await response.json()) as { error?: string };
        if (payload?.error) message = payload.error;
      } catch {
        // Keep the status-based message when the body isn't JSON.
      }
      setInputError(message);
    } catch {
      setInputError("Input couldn't reach the customer's PC.");
    } finally {
      inputInflightRef.current = false;
      if (pendingRef.current.length > 0) scheduleFlush();
    }
  }

  function enqueue(event: InputEvent) {
    if (!canControl) return;
    const pending = pendingRef.current;
    if (event.t === "m") {
      // Keep only the newest position between other events, so fast moves never
      // queue a backlog of already-stale pointer positions.
      const last = pending[pending.length - 1];
      if (last && last.t === "m") pending[pending.length - 1] = event;
      else pending.push(event);
    } else {
      pending.push(event);
    }
    if (pending.length > 64) pending.splice(0, pending.length - 64);
    if (event.t === "m") scheduleFlush();
    else flushNow();
  }

  /* Pointer --------------------------------------------------------------- */
  function contentPoint(clientX: number, clientY: number) {
    const canvas = canvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const aspect = canvas.width / canvas.height;
    let width = rect.width;
    let height = rect.height;
    if (rect.width / rect.height > aspect) width = rect.height * aspect;
    else height = rect.width / aspect;
    const left = rect.left + (rect.width - width) / 2;
    const top = rect.top + (rect.height - height) / 2;
    const x = (clientX - left) / width;
    const y = (clientY - top) / height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }

  /** Where a normalised (0–1) screen point lands inside the letterboxed view. */
  function pointerOffset(x: number, y: number) {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || canvas.width === 0 || canvas.height === 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const aspect = canvas.width / canvas.height;
    let width = rect.width;
    let height = rect.height;
    if (rect.width / rect.height > aspect) width = rect.height * aspect;
    else height = rect.width / aspect;
    const left = rect.left + (rect.width - width) / 2;
    const top = rect.top + (rect.height - height) / 2;
    const wrapRect = wrap.getBoundingClientRect();
    return { left: left - wrapRect.left + x * width, top: top - wrapRect.top + y * height };
  }

  /** Moves the local cursor to a normalised screen point. */
  function placePointCursor(x: number, y: number) {
    const node = cursorRef.current;
    if (!node) return;
    const offset = pointerOffset(x, y);
    if (!offset) return;
    node.style.transform = `translate(${offset.left}px, ${offset.top}px)`;
    node.style.opacity = "1";
  }

  function placeCursor(clientX: number, clientY: number) {
    const point = contentPoint(clientX, clientY);
    if (!point) {
      hideCursor();
      return;
    }
    localPointRef.current = point;
    placePointCursor(point.x, point.y);
  }

  /** Draws another technician's pointer (both can control the same screen). */
  function positionPeerCursor(userId: number) {
    const node = peerCursorRefs.current.get(userId);
    const point = peerPointsRef.current.get(userId);
    if (!node || !point) return;
    const offset = pointerOffset(point.x, point.y);
    if (!offset) return;
    node.style.transform = `translate(${offset.left}px, ${offset.top}px)`;
    // A resize re-measures every peer, but one that already went idle has to
    // stay hidden instead of popping back at its last position.
    const idle = Date.now() - point.at >= CURSOR_IDLE_MS;
    node.style.opacity = idle ? "0" : "1";
  }

  function hidePeerCursor(userId: number) {
    const node = peerCursorRefs.current.get(userId);
    if (node) node.style.opacity = "0";
  }

  function hideCursor() {
    localPointRef.current = null;
    if (cursorRef.current) cursorRef.current.style.opacity = "0";
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    placeCursor(event.clientX, event.clientY);
    const point = contentPoint(event.clientX, event.clientY);
    if (point) enqueue({ t: "m", ...point });
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    // Capture the pointer so a drag that leaves the viewer still ends with a
    // mouse-up instead of leaving the customer's PC stuck in a drag.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    wrapRef.current?.focus();
    placeCursor(event.clientX, event.clientY);
    const point = contentPoint(event.clientX, event.clientY);
    if (point) enqueue({ t: "m", ...point });
    if (pressedButtons.current.press(event.button)) {
      enqueue({ t: "md", b: event.button });
    }
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    pressedButtons.current.release(event.button);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    if (isRemoteButton(event.button)) {
      enqueue({ t: "mu", b: event.button });
    }
  }

  /** The browser took the pointer away mid-drag: release anything still down. */
  function onPointerCancel(event: React.PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    for (const button of pressedButtons.current.takeAll()) enqueue({ t: "mu", b: button });
    hideCursor();
  }

  /* Scrolling is bound outside React, so re-bind when control or the session
     changes: a co-helper added mid-session must not keep the previous
     canControl/session closure, which silently dropped every wheel event. */
  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      enqueue({ t: "w", d: Math.sign(event.deltaY) });
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, canControl]);

  /* Keyboard -------------------------------------------------------------- */
  function keyToken(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key.length === 1) {
      const printable = event.ctrlKey || event.altKey || event.metaKey ? event.key.toLowerCase() : event.key;
      return { k: printable, c: event.code };
    }
    if (event.key.startsWith("Arrow")) return { k: event.key, c: event.code };
    if (/^F([1-9]|1[0-2])$/.test(event.key)) return { k: event.key, c: event.code };
    const named = new Set([
      "Enter",
      "Backspace",
      "Tab",
      "Escape",
      "Delete",
      "Insert",
      "Home",
      "End",
      "PageUp",
      "PageDown",
      "Control",
      "Shift",
      "Alt",
      "Meta",
      "CapsLock",
      "NumLock",
      "ScrollLock",
      "Pause",
      "ContextMenu",
      "PrintScreen",
    ]);
    return named.has(event.key) ? { k: event.key, c: event.code } : null;
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const token = keyToken(event);
    if (!token) return;
    event.preventDefault();
    // Remember what is down so focus loss can't leave Ctrl/Alt/Shift stuck on
    // the customer's PC, which turns every later key into a shortcut.
    heldKeys.current.set(token.c ?? token.k, token);
    enqueue({ t: "kd", ...token });
  }

  function onKeyUp(event: React.KeyboardEvent<HTMLDivElement>) {
    const token = keyToken(event);
    if (!token) return;
    event.preventDefault();
    heldKeys.current.delete(token.c ?? token.k);
    enqueue({ t: "ku", ...token });
  }

  /** Releases every key and mouse button still held on the customer's PC. */
  function releaseHeldInput() {
    for (const token of heldKeys.current.values()) {
      enqueue({ t: "ku", ...token });
    }
    heldKeys.current.clear();
    for (const button of pressedButtons.current.takeAll()) {
      enqueue({ t: "mu", b: button });
    }
  }

  /** Sends a browser-reserved combination to the customer's PC. */
  function sendShortcut(keys: { k: string; c: string }[]) {
    for (const key of keys) enqueue({ t: "kd", ...key });
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      enqueue({ t: "ku", ...keys[index] });
    }
    wrapRef.current?.focus();
  }

  /* Leaving the page or switching windows must not leave keys held remotely. */
  useEffect(() => {
    if (!canControl) return undefined;
    const release = () => releaseHeldInput();
    const onHidden = () => {
      if (document.visibilityState === "hidden") release();
    };
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onHidden);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, canControl]);

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void viewerRef.current?.requestFullscreen?.();
  }

  const aspect = resolution ? resolution.width / resolution.height : 16 / 9;

  return (
    <div className={`remote-viewer ${fullscreen ? "is-fullscreen" : ""}`} ref={viewerRef}>
      <div className="remote-viewer-bar">
        <span className={`remote-live ${status === "live" ? "is-live" : ""}`}>
          <span className="remote-live-dot" />
          {status === "live" ? "Live" : status === "stalled" ? "Reconnecting" : "Waiting for screen"}
        </span>
        <span className="remote-viewer-meta">
          {resolution ? `${resolution.width} × ${resolution.height}` : "—"}
          {fps > 0 ? ` · ~${fps} fps` : ""}
        </span>
        <span className="remote-viewer-spacer" />
        {canControl && device ? (
          <details className="canned-menu remote-tool-menu">
            <summary title="Switch the display being controlled">
              <Monitor size={14} />
              {currentDisplay
                ? currentDisplay.primary
                  ? "Primary display"
                  : `Display ${currentDisplay.index + 1}`
                : "Displays"}
              {switchingMonitor ? <LoaderCircle size={12} className="spin" /> : null}
            </summary>
            <div className="canned-pop">
              <div className="canned-item" style={{ cursor: "default" }}>
                <strong>Display to control</strong>
                <span>Switch screens without ending the session.</span>
              </div>
              {displays.map((monitor) => {
                const selected = currentDisplay?.index === monitor.index;
                return (
                  <button
                    key={monitor.index}
                    type="button"
                    className="canned-item"
                    disabled={switchingMonitor}
                    onClick={(event) => {
                      void switchMonitor(monitor.index);
                      event.currentTarget.closest("details")?.removeAttribute("open");
                    }}
                  >
                    <strong>
                      {monitor.primary ? "Primary display" : `Display ${monitor.index + 1}`}
                      {selected ? " · current" : ""}
                    </strong>
                    <span>
                      {monitor.width} × {monitor.height}
                    </span>
                  </button>
                );
              })}
              {displays.length === 0 ? (
                <div className="canned-item" style={{ cursor: "default" }}>
                  <strong>No displays reported yet</strong>
                  <span>Scan once the SupportIQ Agent is running.</span>
                </div>
              ) : null}
              <button
                type="button"
                className="canned-item"
                disabled={scanningDisplays}
                onClick={(event) => {
                  void scanDisplays();
                  event.currentTarget.closest("details")?.removeAttribute("open");
                }}
              >
                <strong>
                  <RefreshCw size={12} className={scanningDisplays ? "spin" : undefined} />{" "}
                  {scanningDisplays ? "Scanning…" : "Scan for displays"}
                </strong>
                <span>Pick up a monitor that was just connected.</span>
              </button>
            </div>
          </details>
        ) : null}
        {canControl ? (
          <details className="canned-menu remote-tool-menu">
            <summary title="Send a shortcut the browser can't forward">
              <Keyboard size={14} /> Shortcuts
            </summary>
            <div className="canned-pop">
              <div className="canned-item" style={{ cursor: "default" }}>
                <strong>Send to the customer&apos;s PC</strong>
                <span>For combinations this browser keeps for itself.</span>
              </div>
              {REMOTE_SHORTCUTS.map((shortcut) => (
                <button
                  key={shortcut.label}
                  type="button"
                  className="canned-item"
                  onClick={(event) => {
                    sendShortcut(shortcut.keys);
                    event.currentTarget.closest("details")?.removeAttribute("open");
                  }}
                >
                  <strong>{shortcut.label}</strong>
                </button>
              ))}
            </div>
          </details>
        ) : null}
        {session.recordingBy ? (
          <span className="remote-recording" role="status">
            <span className="remote-recording-dot" />
            REC {formatClock(recordElapsed)}
          </span>
        ) : null}
        {canControl ? (
          <button
            className={`remote-icon-btn remote-record-btn ${recording ? "is-active" : ""}`.trim()}
            onClick={() => void (recording ? stopRemoteRecording() : startRemoteRecording())}
            disabled={recordingBusy}
            aria-pressed={recording}
            title={
              recording
                ? "Stop recording this remote session"
                : "Record this remote session — the customer sees a REC notice"
            }
          >
            {recordingBusy ? (
              <LoaderCircle size={15} className="spin" />
            ) : recording ? (
              <Square size={14} />
            ) : (
              <Circle size={15} />
            )}
          </button>
        ) : null}
        <CoHelperMenu session={session} agents={agents} onChange={onSessionChange} />
        <span className="remote-viewer-agent">
          <Monitor size={13} /> {session.agent?.name ?? session.customer.name}
        </span>
        <button className="remote-icon-btn" onClick={toggleFullscreen} title="Fullscreen">
          {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        {canControl ? (
          <button
            className={`remote-icon-btn ${privacyMode ? "is-active" : ""}`.trim()}
            onClick={() => void togglePrivacyMode()}
            disabled={privacyBusy}
            aria-pressed={privacyMode}
            title={
              privacyMode
                ? "Privacy screen is on — click to show this desktop to the customer"
                : "Hide this desktop behind a secure-session screen on the customer's display"
            }
          >
            {privacyBusy ? (
              <LoaderCircle size={15} className="spin" />
            ) : privacyMode ? (
              <EyeOff size={15} />
            ) : (
              <Eye size={15} />
            )}
          </button>
        ) : null}
        <Button size="sm" variant="danger" onClick={onEnd} loading={ending}>
          <Unplug size={14} /> End
        </Button>
      </div>

      <div
        className={`remote-screen ${canControl ? "" : "is-view-only"}`}
        ref={wrapRef}
        tabIndex={canControl ? 0 : -1}
        onPointerMove={canControl ? onPointerMove : undefined}
        onPointerDown={canControl ? onPointerDown : undefined}
        onPointerUp={canControl ? onPointerUp : undefined}
        onPointerCancel={canControl ? onPointerCancel : undefined}
        onPointerEnter={
          canControl
            ? (event) => placeCursor(event.clientX, event.clientY)
            : undefined
        }
        onPointerLeave={canControl ? hideCursor : undefined}
        onBlur={canControl ? releaseHeldInput : undefined}
        onKeyDown={canControl ? onKeyDown : undefined}
        onKeyUp={canControl ? onKeyUp : undefined}
        onContextMenu={(event) => event.preventDefault()}
        style={{ aspectRatio: `${aspect}` }}
        aria-label={canControl ? "Remote screen" : "Remote screen (view only)"}
      >
        <canvas ref={canvasRef} width={1280} height={720} />
        {canControl ? (
          <div
            ref={cursorRef}
            className="remote-cursor"
            style={cursorStyle(technicianCursorColor(session, user?.id ?? session.requestedBy.id))}
            aria-hidden="true"
          >
            <svg width="16" height="24" viewBox="0 0 16 24" fill="none">
              <path
                d="M1 1L14.2 12.1L8.1 13.2L11.3 20.5L8.9 21.6L5.7 14.2L1 18.6V1Z"
                fill="var(--cursor-color)"
                stroke="#0b1513"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
            <span className="remote-cursor-name">{firstName(user?.name ?? "You")}</span>
          </div>
        ) : null}
        {peerCursors.map((peer) => (
          <div
            key={peer.userId}
            ref={(node) => {
              if (node) peerCursorRefs.current.set(peer.userId, node);
              else peerCursorRefs.current.delete(peer.userId);
            }}
            className="remote-cursor is-peer"
            style={cursorStyle(technicianCursorColor(session, peer.userId))}
            aria-hidden="true"
          >
            <svg width="16" height="24" viewBox="0 0 16 24" fill="none">
              <path
                d="M1 1L14.2 12.1L8.1 13.2L11.3 20.5L8.9 21.6L5.7 14.2L1 18.6V1Z"
                fill="var(--cursor-color)"
                stroke="#0b1513"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
            <span className="remote-cursor-name">{firstName(peer.name)}</span>
          </div>
        ))}
        {status !== "live" ? (
          <div className="remote-screen-empty">
            <LoaderCircle size={22} className="spin" />
            <strong>
              {status === "stalled" ? "Reconnecting to the agent…" : "Waiting for the first frame…"}
            </strong>
            <p>Ask {session.customer.name} to keep the SupportIQ Agent open.</p>
          </div>
        ) : null}
        <div className={`remote-screen-hint ${canControl ? "" : "is-hidden"}`}>
          <Keyboard size={12} /> Click the screen to send keyboard input
        </div>
        {!canControl ? (
          <div className="remote-screen-viewonly">
            <LockKeyhole size={18} />
            <strong>View only</strong>
            <p>Only {session.requestedBy.name} can control this computer.</p>
          </div>
        ) : null}
      </div>

      <div className="remote-viewer-foot">
        <span>
          <ShieldCheck size={13} />
          {session.recordingBy
            ? `This session is being recorded by ${session.recordingBy.name}. ${session.customer.name} can stop the recording at any time.`
            : privacyMode
              ? `Privacy screen is on. ${session.customer.name} sees a secure-session animation, while you keep seeing and controlling the real desktop.`
              : canControl
                ? `You are controlling ${session.customer.name}'s computer. This session is visible to them and can be stopped at any time.`
                : `You are viewing ${session.customer.name}'s computer. ${session.requestedBy.name} controls the mouse and keyboard.`}
        </span>
        {inputError ? (
          <span className="error-text">{inputError}</span>
        ) : blockedInput ? (
          <span className="error-text">
            Windows is blocking this PC's mouse and keyboard. If an administrator app is open, run the
            SupportIQ Agent as administrator too.
          </span>
        ) : null}
      </div>

      <SessionFiles session={session} />
    </div>
  );
}
