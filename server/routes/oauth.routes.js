import express from "express";
import { cookieOptions, createSession, parseCookies, rateLimit, SESSION_COOKIE } from "../auth.js";
import {
  beginFlow,
  clearStateCookieOptions,
  getProvider,
  listProviders,
  OAuthError,
  readStateCookie,
  signInWithProfile,
  STATE_COOKIE_MAX_AGE,
  STATE_COOKIE_NAME,
  stateMatches,
} from "../oauth.js";

const router = express.Router();

// Where the browser lands after a failed or refused sign-in. The login page
// turns these codes into a sentence, so no provider text is echoed back.
function redirectToLogin(res, code) {
  return res.redirect(302, `/login?oauth_error=${encodeURIComponent(code)}`);
}

router.get("/providers", (_req, res) => {
  res.json({ providers: listProviders() });
});

router.get(
  "/:provider/start",
  rateLimit({ limit: 20, windowMs: 5 * 60 * 1000, skipInDevelopment: true }),
  (req, res) => {
    const provider = getProvider(req.params.provider);
    if (!provider) return res.status(404).json({ error: "Unknown sign-in provider." });
    if (!provider.clientId() || !provider.clientSecret()) return redirectToLogin(res, "not_configured");

    const flow = beginFlow(provider, req);
    res.cookie(STATE_COOKIE_NAME, flow.cookie, {
      ...clearStateCookieOptions(),
      maxAge: STATE_COOKIE_MAX_AGE,
    });
    return res.redirect(302, flow.url);
  },
);

router.get(
  "/:provider/callback",
  rateLimit({ limit: 30, windowMs: 5 * 60 * 1000, skipInDevelopment: true }),
  async (req, res, next) => {
    const provider = getProvider(req.params.provider);
    if (!provider) return redirectToLogin(res, "failed");

    const stored = readStateCookie(parseCookies(req.headers.cookie || ""));
    res.clearCookie(STATE_COOKIE_NAME, clearStateCookieOptions());

    if (!provider.clientId() || !provider.clientSecret()) return redirectToLogin(res, "not_configured");
    if (req.query?.error) return redirectToLogin(res, "denied");
    if (!stored || stored.provider !== provider.id || !stateMatches(stored.state, req.query?.state)) {
      return redirectToLogin(res, "state");
    }
    const code = String(req.query?.code ?? "");
    if (!code) return redirectToLogin(res, "failed");

    try {
      const accessToken = await provider.exchange({
        code,
        redirectUri: stored.redirectUri,
        verifier: stored.verifier,
        clientId: provider.clientId(),
        clientSecret: provider.clientSecret(),
      });
      const profile = await provider.profile(accessToken);
      const result = signInWithProfile(provider.id, profile);
      if (result.error === "email") return redirectToLogin(res, "email");
      if (result.error === "inactive") return redirectToLogin(res, "inactive");

      const session = createSession(result.user.id);
      res.cookie(SESSION_COOKIE, session.token, cookieOptions());
      // The login page sees /api/auth/me and forwards to the right portal.
      return res.redirect(302, "/login?oauth=1");
    } catch (error) {
      if (error instanceof OAuthError) return redirectToLogin(res, error.code);
      return next(error);
    }
  },
);

export default router;
