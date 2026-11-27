import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, Check, Download, Headset, LoaderCircle, Lock, MessagesSquare, ShieldCheck, Smartphone, Sparkles, Users } from "lucide-react";
import { useAuth, homeForRole } from "../lib/auth";
import { api, errorMessage } from "../lib/api";
import { Button, ErrorNote } from "../components/ui";
import { useTitle } from "../lib/hooks";

const DEMO_ACCOUNTS = [
  {
    role: "Customer",
    name: "Maya Chen",
    email: "maya@northwind.co",
    detail: "Northwind Labs",
    icon: MessagesSquare,
  },
  {
    role: "IT support",
    name: "Alex Rivera",
    email: "alex@supportiq.app",
    detail: "Tier 2 Support Engineer",
    icon: Headset,
  },
  {
    role: "Administrator",
    name: "Jordan Blake",
    email: "admin@supportiq.app",
    detail: "Head of Customer Operations",
    icon: ShieldCheck,
  },
];

const PASSWORD = "support123";

type SocialProvider = { id: "google" | "facebook"; label: string; configured: boolean };

// Codes the OAuth callback redirects back with, turned into a sentence here.
const OAUTH_ERRORS: Record<string, string> = {
  not_configured: "That sign-in option isn't set up on this server yet. Use your email and password instead.",
  denied: "Sign-in was cancelled. Nothing was shared with SupportIQ.",
  state: "That sign-in link expired. Please try again.",
  email: "That account didn't share a verified email address, so we can't create a SupportIQ account.",
  inactive: "That account is disabled. Contact your administrator.",
  failed: "We couldn't finish signing you in. Please try again.",
};

function GoogleGlyph() {
  return (
    <svg viewBox="0 0 48 48" width="17" height="17" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M45.12 24.5c0-1.56-.14-3.06-.4-4.5H24v8.51h11.84c-.51 2.75-2.06 5.08-4.39 6.64v5.52h7.11c4.16-3.83 6.56-9.47 6.56-16.17z"
      />
      <path
        fill="#34A853"
        d="M24 46c5.94 0 10.92-1.97 14.56-5.33l-7.11-5.52c-1.97 1.32-4.49 2.1-7.45 2.1-5.73 0-10.58-3.87-12.31-9.07H4.34v5.7C7.96 41.07 15.4 46 24 46z"
      />
      <path
        fill="#FBBC05"
        d="M11.69 28.18c-.44-1.32-.69-2.73-.69-4.18s.25-2.86.69-4.18v-5.7H4.34A21.99 21.99 0 0 0 2 24c0 3.55.85 6.91 2.34 9.88l7.35-5.7z"
      />
      <path
        fill="#EA4335"
        d="M24 10.75c3.23 0 6.13 1.11 8.41 3.29l6.31-6.31C34.91 4.18 29.93 2 24 2 15.4 2 7.96 6.93 4.34 14.12l7.35 5.7c1.73-5.2 6.58-9.07 12.31-9.07z"
      />
    </svg>
  );
}

function FacebookGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
      <path
        fill="#1877F2"
        d="M22 12.06C22 6.5 17.52 2 12 2S2 6.5 2 12.06c0 5.02 3.66 9.18 8.44 9.94v-7.03H7.9v-2.91h2.54V9.85c0-2.5 1.49-3.89 3.77-3.89 1.09 0 2.23.2 2.23.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56v1.88h2.78l-.45 2.91h-2.33V22c4.78-.76 8.45-4.92 8.45-9.94z"
      />
    </svg>
  );
}

export default function LoginPage() {
  const { user, ready, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providers, setProviders] = useState<SocialProvider[]>([]);
  useTitle("Sign in");

  useEffect(() => {
    if (user) navigate(homeForRole(user.role), { replace: true });
  }, [user, navigate]);

  useEffect(() => {
    let active = true;
    api
      .get<{ providers: SocialProvider[] }>("/api/auth/oauth/providers")
      .then((data) => {
        if (active) setProviders(Array.isArray(data?.providers) ? data.providers : []);
      })
      .catch(() => {
        // The email form still works when the provider list can't be read.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const code = new URLSearchParams(location.search).get("oauth_error");
    if (code) setError(OAUTH_ERRORS[code] ?? OAUTH_ERRORS.failed);
  }, [location.search]);

  // A provider with no credentials on the server would only bounce back with an
  // error, so it is not offered at all.
  const availableProviders = providers.filter((provider) => provider.configured);

  if (ready && user) return <Navigate to={homeForRole(user.role)} replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const signedIn = await login(email.trim(), password);
      navigate(homeForRole(signedIn.role), { replace: true });
    } catch (loginError) {
      setError(errorMessage(loginError));
    } finally {
      setSubmitting(false);
    }
  };

  const startSocial = (provider: SocialProvider) => {
    setError(null);
    // A full navigation: the server redirects to the provider and back again.
    window.location.assign(`/api/auth/oauth/${provider.id}/start`);
  };

  const fillDemo = (demoEmail: string) => {
    setEmail(demoEmail);
    setPassword(PASSWORD);
    setError(null);
  };

  return (
    <div className="login">
      <section className="login-brand">
        <div className="login-top">
          <span className="brand-mark brand-mark-lg">
            <Headset size={20} strokeWidth={2.1} />
          </span>
          <div>
            <strong className="login-wordmark">SupportIQ</strong>
            <span className="login-wordmark-sub">Official support platform</span>
          </div>
        </div>

        <div className="login-pitch">
          <p className="login-eyebrow">One thread from question to resolution</p>
          <h1 className="login-headline">
            Every support request,
            <br />
            in one clear place.
          </h1>
          <p className="login-lede">
            Customers ask for help, IT support resolves it, and admins see the full picture — all inside
            SupportIQ. No side channels, no lost context.
          </p>

          <ul className="login-features">
            <li>
              <span className="login-feature-icon">
                <MessagesSquare size={16} />
              </span>
              <div>
                <strong>Customer portal</strong>
                <p>Ask the support assistant or IT, attach screenshots, follow every status change, and rate the service.</p>
              </div>
            </li>
            <li>
              <span className="login-feature-icon">
                <Users size={16} />
              </span>
              <div>
                <strong>IT support portal</strong>
                <p>A single queue with SLA context, canned replies, internal notes, and a clean resolution flow.</p>
              </div>
            </li>
            <li>
              <span className="login-feature-icon">
                <ShieldCheck size={16} />
              </span>
              <div>
                <strong>Admin monitoring</strong>
                <p>Response times, late tickets, satisfaction, reassignment, and control over automated replies.</p>
              </div>
            </li>
          </ul>
        </div>

        <p className="login-foot">
          <Lock size={13} />
          Support-only assistant. It never sends sales or promotional messages.
        </p>
      </section>

      <section className="login-panel">
        <div className="login-card">
          <p className="eyebrow">Welcome back</p>
          <h2 className="login-title">Sign in to SupportIQ</h2>
          <p className="login-sub">Use your work email to reach your support workspace.</p>

          <form className="login-form" onSubmit={submit}>
            {location.state?.accountCreated ? (
              <p className="success-note" role="status">Account created. Sign in to continue.</p>
            ) : null}
            {error ? <ErrorNote message={error} /> : null}
            <div className="field">
              <label className="label" htmlFor="email">
                Work email
              </label>
              <input
                id="email"
                className="input"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="password">
                Password
              </label>
              <input
                id="password"
                className="input"
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </div>
            <div style={{ textAlign: "right", marginTop: -8 }}>
              <Link to="/forgot-password" className="login-link" style={{ fontSize: "0.8rem" }}>
                Forgot password?
              </Link>
            </div>
            <Button type="submit" size="lg" className="btn-block" disabled={submitting}>
              {submitting ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}
              {submitting ? "Signing in…" : "Sign in"}
            </Button>
          </form>

          {availableProviders.length > 0 ? (
            <div className="oauth-block">
              <p className="oauth-divider">
                <span>or continue with</span>
              </p>
              <div className="oauth-buttons">
                {availableProviders.map((provider) => (
                  <button
                    key={provider.id}
                    type="button"
                    className="oauth-btn"
                    onClick={() => startSocial(provider)}
                    disabled={submitting}
                  >
                    {provider.id === "google" ? <GoogleGlyph /> : <FacebookGlyph />}
                    <span>Continue with {provider.label}</span>
                  </button>
                ))}
              </div>
              <p className="oauth-hint">
                We read your name, verified email address, and profile photo. Nothing else is shared.
              </p>
            </div>
          ) : null}

          <p className="login-legal">
            New to SupportIQ? <Link to="/register">Create account</Link>
          </p>

          <div className="demo-box">
            <div className="demo-head">
              <span className="demo-head-title">
                <Sparkles size={13} aria-hidden="true" />
                Explore a demo workspace
              </span>
              <span className="demo-password">password: {PASSWORD}</span>
            </div>
            <div className="demo-list" role="group" aria-label="Demo accounts">
              {DEMO_ACCOUNTS.map((account) => {
                const Icon = account.icon;
                const selected = email === account.email;
                return (
                  <button
                    key={account.email}
                    type="button"
                    className={`demo-option ${selected ? "is-selected" : ""}`.trim()}
                    onClick={() => fillDemo(account.email)}
                    aria-pressed={selected}
                  >
                    <span className="demo-option-icon" aria-hidden="true">
                      <Icon size={17} strokeWidth={2} />
                    </span>
                    <span className="demo-option-text">
                      <span className="demo-role">{account.role}</span>
                      <span className="demo-name">{account.name}</span>
                      <span className="demo-detail">{account.detail}</span>
                    </span>
                    <Check className="demo-option-check" size={15} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
            <p className="demo-hint">Pick a role to fill the form, then sign in to see that portal.</p>
          </div>

          <a className="android-download" href="/download/android" download>
            <span className="android-download-icon" aria-hidden="true">
              <Smartphone size={17} strokeWidth={2} />
            </span>
            <span className="android-download-text">
              <strong>Get the Android app</strong>
              <span>Raise and follow requests from your phone — APK download</span>
            </span>
            <Download className="android-download-arrow" size={15} strokeWidth={2.2} aria-hidden="true" />
          </a>

          <p className="login-legal">
            All customer and IT communication happens inside SupportIQ. Sessions are private to this workspace.
          </p>
        </div>
      </section>
    </div>
  );
}
