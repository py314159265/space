import { GameTable } from "./table.js";

export { GameTable };

function originAllowed(origin, env) {
  if (!origin) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  const list = String(env.ALLOWED_ORIGINS || "").split(",").map((item) => item.trim()).filter(Boolean);
  return list.includes(origin);
}

function reject(status, message) {
  return new Response(message, { status });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin && !originAllowed(origin, env)) return reject(403, "This table is not open to that site.");
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (request.headers.get("Upgrade") !== "websocket") return reject(426, "Connect with a websocket.");
    const key = url.searchParams.get("key") || "";
    if (!/^[0-9a-f]{64}$/.test(key)) return reject(400, "Missing table key.");
    const id = env.TABLES.idFromName(key);
    return env.TABLES.get(id).fetch(request);
  },
};
