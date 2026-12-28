// Runs on pasit.site/admin. The password is the Worker secret ADMIN_PASSWORD.
const SESSION_SECONDS = 8 * 60 * 60;
const COOKIE = "__Secure-admin";
const enc = new TextEncoder();

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function signedIn(request, secret) {
  const match = (request.headers.get("cookie") || "").match(/(?:^|;\s*)__Secure-admin=(\d+)\.([0-9a-f]{64})/);
  if (!match || Number(match[1]) < Date.now() / 1000) return false;
  return same(match[2], await hmac(secret, match[1]));
}

function cookie(value, maxAge) {
  return `${COOKIE}=${value}; Path=/admin; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

function page(status, body) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Admin | pasit.site</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main>
<p class="running"><a href="/">pasit.site</a><span>Admin</span></p>
${body}
</main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
      "x-frame-options": "DENY",
      "referrer-policy": "same-origin",
    },
  });
}

const login = (status, error = "") => page(status, `<header><h1>Admin</h1></header>
<form class="login" method="post" action="/admin">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button>Sign in</button>
<p class="error" role="alert">${error}</p>
</form>`);

const row = (name, what, href, label) =>
  `<tr><th scope="row">${name}</th><td>${what}</td><td><a href="${href}">${label}</a></td></tr>`;

const shortcuts = () => page(200, `<header><h1>Admin</h1></header>
<table>
<caption>Shortcuts</caption>
<thead><tr><th scope="col">Name</th><th scope="col">What it is</th><th scope="col">Address</th></tr></thead>
<tbody>
${row("Traffic", "Visits and page views", "https://dash.cloudflare.com/?to=/:account/web-analytics", "Open traffic")}
${row("DNS", "Records for pasit.site", "https://dash.cloudflare.com/?to=/:account/pasit.site/dns/records", "Open DNS")}
${row("Builds", "Deployments of this site", "https://github.com/pxsit/pxsit.github.io/actions", "Open builds")}
${row("Pages", "Domain and HTTPS settings", "https://github.com/pxsit/pxsit.github.io/settings/pages", "Open settings")}
</tbody>
</table>
<form class="signout" method="post" action="/admin/logout"><button>Sign out</button></form>`);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/admin" && !url.pathname.startsWith("/admin/")) return fetch(request);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.href, 301);
    }
    // Fail closed if the secret is missing.
    if (!env.ADMIN_PASSWORD) return login(503, "The admin password is not set.");

    if (request.method === "POST") {
      if (request.headers.get("origin") !== url.origin) return login(403, "Sign in from this page.");
      if (url.pathname === "/admin/logout") {
        return new Response(null, { status: 303, headers: { location: "/admin", "set-cookie": cookie("", 0) } });
      }
      const ip = request.headers.get("cf-connecting-ip") || "unknown";
      const limiter = env.LOGIN_LIMIT.get(env.LOGIN_LIMIT.idFromName(ip));
      if ((await limiter.fetch("https://limit/")).status === 429) return login(429, "Too many tries. Wait a minute, then try again.");
      const form = await request.formData();
      if (!(await same(String(form.get("password") || ""), env.ADMIN_PASSWORD))) {
        return login(401, "That password is not right.");
      }
      const expires = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
      const value = `${expires}.${await hmac(env.ADMIN_PASSWORD, expires)}`;
      return new Response(null, { status: 303, headers: { location: "/admin", "set-cookie": cookie(value, SESSION_SECONDS) } });
    }

    return (await signedIn(request, env.ADMIN_PASSWORD)) ? shortcuts() : login(200);
  },
};

// Counts sign-in attempts exactly: one object per visitor IP, 5 tries a minute.
export class LoginLimit {
  constructor(state) {
    this.state = state;
  }
  async fetch() {
    const now = Date.now();
    let window = await this.state.storage.get("window");
    if (!window || now - window.start >= 60000) window = { start: now, count: 0 };
    window.count += 1;
    await this.state.storage.put("window", window);
    return new Response(null, { status: window.count > 5 ? 429 : 204 });
  }
}
