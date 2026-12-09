const { createHash, randomBytes } = require("node:crypto");
const pool = require("../config/database");

const providers = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    profile: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email profile",
    identity: (profile) => ({
      id: profile.sub,
      verified: profile.email_verified,
      name: profile.name,
    }),
  },
  discord: {
    authorize: "https://discord.com/oauth2/authorize",
    token: "https://discord.com/api/oauth2/token",
    profile: "https://discord.com/api/v10/users/@me",
    scope: "identify email",
    identity: (profile) => ({
      id: profile.id,
      verified: profile.verified,
      name: profile.global_name || profile.username,
    }),
  },
};
const randomToken = () => randomBytes(32).toString("base64url");
const hash = (value, encoding = "hex") =>
  createHash("sha256").update(value).digest(encoding);

function config(provider) {
  if (!Object.hasOwn(providers, provider)) return null;
  const prefix = provider.toUpperCase();
  const clientId = process.env[prefix + "_CLIENT_ID"];
  const clientSecret = process.env[prefix + "_CLIENT_SECRET"];
  const redirectUri = process.env[prefix + "_REDIRECT_URI"];
  const authPath = "/api/auth/" + provider;
  const url = URL.canParse(redirectUri) ? new URL(redirectUri) : null;
  if (!clientId || !clientSecret || url?.pathname !== authPath + "/callback") return null;
  const secure = url.protocol === "https:";
  if (!secure && (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname))) {
    return null;
  }
  return {
    ...providers[provider], clientId, clientSecret, redirectUri, secure, authPath,
    flowCookie: "myplaylist_" + provider + "_flow",
    exchangeCookie: "myplaylist_" + provider + "_exchange",
  };
}

function cookieOptions(secure, path) {
  return { httpOnly: true, secure, sameSite: "lax", path };
}

function readCookie(req, name) {
  const prefix = name + "=";
  return req.get("cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

function oauthRedirect(res, provider, result) {
  return res.redirect("/?" + new URLSearchParams({ oauth: result, provider }));
}

function startOAuth(req, res) {
  const provider = req.params.provider;
  const settings = config(provider);
  if (!settings) return oauthRedirect(res, provider, "unavailable");
  const { authPath, flowCookie } = settings;

  const state = randomToken();
  const verifier = randomToken();
  res.set("Cache-Control", "no-store");
  res.cookie(flowCookie, state + "." + verifier, {
    ...cookieOptions(settings.secure, authPath + "/callback"),
    maxAge: 10 * 60 * 1000,
  });
  const url = new URL(settings.authorize);
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    redirect_uri: settings.redirectUri,
    response_type: "code",
    scope: settings.scope,
    state,
    code_challenge: hash(verifier, "base64url"),
    code_challenge_method: "S256",
  }).toString();
  return res.redirect(url.toString());
}

async function oauthCallback(req, res) {
  const provider = req.params.provider;
  const settings = config(provider);
  if (!settings) return oauthRedirect(res, provider, "unavailable");
  const { authPath, flowCookie, exchangeCookie } = settings;
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  const [state, verifier] = (readCookie(req, flowCookie) || "").split(".");
  res.clearCookie(flowCookie, cookieOptions(settings.secure, authPath + "/callback"));
  if (!state || !verifier || state !== req.query.state || typeof req.query.code !== "string") {
    return oauthRedirect(res, provider, "failed");
  }

  try {
    const tokenResponse = await fetch(settings.token, {
      method: "POST",
      body: new URLSearchParams({
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        redirect_uri: settings.redirectUri,
        grant_type: "authorization_code",
        code: req.query.code,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenResponse.ok) return oauthRedirect(res, provider, "failed");
    const { access_token: accessToken } = await tokenResponse.json();
    if (typeof accessToken !== "string" || !accessToken) return oauthRedirect(res, provider, "failed");

    const profileResponse = await fetch(settings.profile, {
      headers: { Authorization: "Bearer " + accessToken },
      signal: AbortSignal.timeout(10_000),
    });
    if (!profileResponse.ok) return oauthRedirect(res, provider, "failed");
    const profile = await profileResponse.json();
    const { id, verified, name } = settings.identity(profile);
    const email = typeof profile.email === "string" ? profile.email.trim().toLowerCase() : "";
    if (verified !== true || !email || typeof id !== "string" || !id) {
      return oauthRedirect(res, provider, "failed");
    }
    const displayName = (typeof name === "string" && name.trim() || email.split("@")[0]).slice(0, 80);

    const handoff = randomToken();
    const result = await pool.query(
      `WITH known_user AS (
         SELECT user_id FROM oauth_accounts
         WHERE provider = $5 AND provider_account_id = $1
       ), new_user AS (
         INSERT INTO auth_users (email)
         SELECT $2 WHERE NOT EXISTS (SELECT 1 FROM known_user)
         ON CONFLICT DO NOTHING
         RETURNING id
       ), new_profile AS (
         INSERT INTO profiles (id, username, display_name)
         SELECT id, 'user-' || id::text, $3 FROM new_user
       ), new_identity AS (
         INSERT INTO oauth_accounts (user_id, provider, provider_account_id)
         SELECT id, $5, $1 FROM new_user
         RETURNING user_id
       ), eligible_user AS (
         SELECT u.id FROM auth_users u JOIN known_user k ON k.user_id = u.id
         WHERE u.is_active = true
         UNION ALL
         SELECT user_id FROM new_identity
       )
       INSERT INTO api_sessions (user_id, token_hash, expires_at)
       SELECT id, $4, now() + interval '2 minutes' FROM eligible_user
       RETURNING id`,
      [id, email, displayName, hash(provider + "-handoff:" + handoff), provider],
    );
    if (!result.rowCount) return oauthRedirect(res, provider, "account_conflict");
    res.cookie(exchangeCookie, handoff, {
      ...cookieOptions(settings.secure, authPath + "/exchange"),
      maxAge: 2 * 60 * 1000,
    });
    return oauthRedirect(res, provider, "complete");
  } catch (error) {
    console.error("Login OAuth gagal:", provider, error.code || error.name);
    return oauthRedirect(res, provider, "failed");
  }
}

async function exchangeOAuth(req, res) {
  const provider = req.params.provider;
  const settings = config(provider);
  const handoff = settings && readCookie(req, settings.exchangeCookie);
  res.set("Cache-Control", "no-store");
  if (!settings || !handoff || req.get("origin") !== new URL(settings.redirectUri).origin) {
    return res.status(401).json({ success: false, message: "Sesi login tidak valid." });
  }

  res.clearCookie(settings.exchangeCookie, cookieOptions(settings.secure, settings.authPath + "/exchange"));
  const token = randomToken();
  try {
    const result = await pool.query(
      `WITH activated AS (
         UPDATE api_sessions s
         SET token_hash = $2, expires_at = now() + interval '7 days'
         FROM auth_users u
         WHERE s.token_hash = $1 AND s.expires_at > now()
           AND u.id = s.user_id AND u.is_active = true
         RETURNING u.id, u.email
       ), logged_in AS (
         UPDATE auth_users SET last_login_at = now()
         WHERE id IN (SELECT id FROM activated)
       )
       SELECT a.id, a.email, p.username, p.display_name, p.avatar_url, p.bio, p.is_verified
       FROM activated a LEFT JOIN profiles p ON p.id = a.id`,
      [hash(provider + "-handoff:" + handoff), hash(token)],
    );
    if (!result.rowCount) {
      return res.status(401).json({ success: false, message: "Sesi login sudah berakhir." });
    }
    return res.json({ success: true, token, user: result.rows[0] });
  } catch (error) {
    console.error("Penyelesaian login OAuth gagal:", provider, error.code || error.name);
    return res.status(500).json({ success: false, message: "Login gagal. Coba lagi." });
  }
}

module.exports = { startOAuth, oauthCallback, exchangeOAuth };
