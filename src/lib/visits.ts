import { berlinLocalToUnix } from "./appointments";

const OWN_HOSTS = new Set([
  "zeus-service.de",
  "www.zeus-service.de",
  "zeus-service-web.imperator111x.workers.dev",
]);

const countryNames =
  typeof Intl !== "undefined" && "DisplayNames" in Intl
    ? new Intl.DisplayNames(["de"], { type: "region" })
    : null;

export function visitSource(referrer: string, utm: string): string {
  const campaign = utm.trim().slice(0, 40);
  if (/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(campaign)) return campaign;
  const raw = referrer.trim();
  if (!raw) return "Direkt";
  try {
    const host = new URL(raw).hostname.toLowerCase();
    if (OWN_HOSTS.has(host) || host.endsWith(".zeus-service.de")) return "Direkt";
    if (host === "google.com" || host.endsWith(".google.com") || host.endsWith(".google.de")) {
      return "Google";
    }
    if (host === "bing.com" || host.endsWith(".bing.com")) return "Bing";
    if (host === "instagram.com" || host.endsWith(".instagram.com")) return "Instagram";
    if (
      host === "facebook.com" ||
      host.endsWith(".facebook.com") ||
      host === "fb.com" ||
      host.endsWith(".fb.com") ||
      host === "l.facebook.com"
    ) {
      return "Facebook";
    }
    if (host === "t.co" || host.endsWith(".twitter.com") || host === "x.com" || host.endsWith(".x.com")) {
      return "X";
    }
    return host.replace(/^www\./, "").slice(0, 80);
  } catch {
    return "Direkt";
  }
}

export function safeVisitPath(value: string): string | null {
  const path = value.trim();
  if (!path.startsWith("/") || path.startsWith("//") || path.length > 160) return null;
  if (path.startsWith("/admin") || path.startsWith("/api") || path.startsWith("/login")) return null;
  if (!/^\/[A-Za-z0-9/_\-.]*$/.test(path)) return null;
  return path;
}

export function deviceLabel(userAgent: string): string {
  const ua = userAgent.slice(0, 400);
  let device = "Unbekanntes Gerät";
  if (/iPad/i.test(ua)) device = "iPad";
  else if (/iPhone/i.test(ua)) device = "iPhone";
  else if (/Android/i.test(ua) && /Mobile/i.test(ua)) device = "Android-Telefon";
  else if (/Android/i.test(ua)) device = "Android-Tablet";
  else if (/Windows/i.test(ua)) device = "Windows-PC";
  else if (/Macintosh|Mac OS/i.test(ua)) device = "Mac";
  else if (/CrOS/i.test(ua)) device = "Chromebook";
  else if (/Linux/i.test(ua)) device = "Linux-PC";

  let browser = "";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";
  return browser ? `${device} · ${browser}` : device;
}

export function countryLabel(code: string | null | undefined): string | null {
  if (!code || !/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
  try {
    return countryNames?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Stadt, Bundesland, Land – leere Teile weglassen. */
export function visitOriginLabel(input: {
  city?: string | null;
  region?: string | null;
  country?: string | null;
}): string | null {
  const parts = [
    input.city?.trim() || null,
    input.region?.trim() || null,
    countryLabel(input.country ?? null),
  ].filter(Boolean) as string[];
  return parts.length > 0 ? parts.join(", ") : null;
}

const DATACENTER_ORG =
  /\b(amazon|aws|google cloud|microsoft|azure|digitalocean|hetzner|ovh|linode|akamai|cloudflare|contabo|vultr|oracle cloud|alibaba|tencent|leaseweb|choopa|m247|psychz|hostinger|ionos|datacamp|serverius|quadranet)\b/i;

/** Flags: abroad (nicht DE), datacenter (Hosting-/Cloud-ASN). */
export function visitSuspicionFlags(input: {
  country?: string | null;
  asOrg?: string | null;
}): string[] {
  const flags: string[] = [];
  const country = (input.country ?? "").toUpperCase();
  if (country && country !== "DE") flags.push("abroad");
  if (DATACENTER_ORG.test(input.asOrg ?? "")) flags.push("datacenter");
  return flags;
}

export function visitFlagsLabel(flags: string | null | undefined): string | null {
  if (!flags) return null;
  const parts = flags
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((flag) => (flag === "abroad" ? "Ausland" : flag === "datacenter" ? "Rechenzentrum" : flag));
  return parts.length > 0 ? parts.join(" · ") : null;
}

function berlinDateString(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function visitorKey(ip: string, device: string, pepper: string): Promise<string> {
  const material = new TextEncoder().encode(`${pepper}|${berlinDateString()}|${ip}|${device}`);
  const digest = await crypto.subtle.digest("SHA-256", material);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export async function recordVisit(
  db: D1Database,
  input: {
    path: string;
    source: string;
    country: string | null;
    region: string | null;
    city: string | null;
    asn: number | null;
    asOrg: string | null;
    flags: string | null;
    device: string;
    visitorKey: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO page_views (created_at, path, source, country, region, city, asn, as_org, flags, device, visitor_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(visitor_key) DO UPDATE SET
         country = COALESCE(page_views.country, excluded.country),
         region = COALESCE(page_views.region, excluded.region),
         city = COALESCE(page_views.city, excluded.city),
         asn = COALESCE(page_views.asn, excluded.asn),
         as_org = COALESCE(page_views.as_org, excluded.as_org),
         flags = COALESCE(page_views.flags, excluded.flags)`,
    )
    .bind(
      Math.floor(Date.now() / 1000),
      input.path,
      input.source,
      input.country,
      input.region,
      input.city,
      input.asn,
      input.asOrg,
      input.flags,
      input.device,
      input.visitorKey,
    )
    .run();
}

export async function recordBotGateEvent(
  db: D1Database,
  input: { variant: string; ok: boolean; totalMs: number | null; checkId: string | null },
): Promise<void> {
  const variant = input.variant === "B" ? "B" : "A";
  await db
    .prepare(
      `INSERT INTO bot_gate_events (created_at, variant, ok, total_ms, check_id)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(
      Math.floor(Date.now() / 1000),
      variant,
      input.ok ? 1 : 0,
      input.totalMs != null && Number.isFinite(input.totalMs) ? Math.max(0, Math.round(input.totalMs)) : null,
      input.checkId?.slice(0, 32) || null,
    )
    .run();
}

export interface VisitRecentRow {
  created_at: number;
  path: string;
  source: string;
  country: string | null;
  region: string | null;
  city: string | null;
  flags: string | null;
  as_org: string | null;
  device: string | null;
}

export interface VisitStats {
  today: number;
  week: number;
  month: number;
  suspicious: number;
  suspiciousToday: number;
  pages: Array<{ path: string; count: number }>;
  sources: Array<{ source: string; count: number }>;
  locations: Array<{ label: string; count: number }>;
  cities: Array<{ city: string; count: number }>;
  devices: Array<{ device: string; count: number }>;
  botGate: Array<{ variant: string; ok: number; fail: number; avgMs: number | null }>;
  recent: VisitRecentRow[];
}

function berlinDayStart(): number {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return berlinLocalToUnix(today, "00:00") ?? Math.floor(Date.now() / 1000) - 24 * 3600;
}

export async function visitOverview(db: D1Database): Promise<VisitStats> {
  const now = Math.floor(Date.now() / 1000);
  const today = berlinDayStart();
  const week = now - 7 * 24 * 3600;
  const month = now - 30 * 24 * 3600;
  const [
    todayRow,
    weekRow,
    monthRow,
    suspiciousRow,
    suspiciousTodayRow,
    pages,
    sources,
    locationRows,
    cityRows,
    devices,
    recent,
    botGateRows,
  ] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS count FROM page_views WHERE created_at >= ?`).bind(today).first<{ count: number }>(),
    db.prepare(`SELECT COUNT(*) AS count FROM page_views WHERE created_at >= ?`).bind(week).first<{ count: number }>(),
    db.prepare(`SELECT COUNT(*) AS count FROM page_views WHERE created_at >= ?`).bind(month).first<{ count: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM page_views
         WHERE created_at >= ? AND flags IS NOT NULL AND flags != ''`,
      )
      .bind(month)
      .first<{ count: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM page_views
         WHERE created_at >= ? AND flags IS NOT NULL AND flags != ''`,
      )
      .bind(today)
      .first<{ count: number }>(),
    db
      .prepare(
        `SELECT path, COUNT(*) AS count FROM page_views WHERE created_at >= ? GROUP BY path ORDER BY count DESC LIMIT 8`,
      )
      .bind(month)
      .all<{ path: string; count: number }>(),
    db
      .prepare(
        `SELECT source, COUNT(*) AS count
         FROM page_views
         WHERE created_at >= ?
         GROUP BY source
         ORDER BY count DESC
         LIMIT 8`,
      )
      .bind(month)
      .all<{ source: string; count: number }>(),
    db
      .prepare(
        `SELECT city, region, country, COUNT(*) AS count
         FROM page_views
         WHERE created_at >= ?
           AND (country IS NOT NULL OR region IS NOT NULL OR city IS NOT NULL)
         GROUP BY city, region, country
         ORDER BY count DESC
         LIMIT 8`,
      )
      .bind(month)
      .all<{ city: string | null; region: string | null; country: string | null; count: number }>(),
    db
      .prepare(
        `SELECT city, COUNT(*) AS count
         FROM page_views
         WHERE created_at >= ? AND city IS NOT NULL AND city != ''
         GROUP BY city
         ORDER BY count DESC
         LIMIT 8`,
      )
      .bind(month)
      .all<{ city: string; count: number }>(),
    db
      .prepare(
        `SELECT COALESCE(device, 'Unbekanntes Gerät') AS device, COUNT(*) AS count
         FROM page_views
         WHERE created_at >= ?
         GROUP BY device
         ORDER BY count DESC
         LIMIT 8`,
      )
      .bind(month)
      .all<{ device: string; count: number }>(),
    db
      .prepare(
        `SELECT created_at, path, source, country, region, city, flags, as_org, device
         FROM page_views
         ORDER BY created_at DESC
         LIMIT 40`,
      )
      .all<VisitRecentRow>(),
    db
      .prepare(
        `SELECT variant,
                SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS ok,
                SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS fail,
                AVG(CASE WHEN ok = 1 THEN total_ms END) AS avg_ms
         FROM bot_gate_events
         WHERE created_at >= ?
         GROUP BY variant
         ORDER BY variant`,
      )
      .bind(month)
      .all<{ variant: string; ok: number; fail: number; avg_ms: number | null }>()
      .catch(() => ({ results: [] as Array<{ variant: string; ok: number; fail: number; avg_ms: number | null }> })),
  ]);

  const locations = (locationRows.results ?? [])
    .map((row) => ({
      label: visitOriginLabel(row) ?? "Unbekannt",
      count: Number(row.count ?? 0),
    }))
    .filter((row) => row.label !== "Unbekannt" || row.count > 0);

  return {
    today: Number(todayRow?.count ?? 0),
    week: Number(weekRow?.count ?? 0),
    month: Number(monthRow?.count ?? 0),
    suspicious: Number(suspiciousRow?.count ?? 0),
    suspiciousToday: Number(suspiciousTodayRow?.count ?? 0),
    pages: pages.results ?? [],
    sources: sources.results ?? [],
    locations,
    cities: (cityRows.results ?? []).map((row) => ({
      city: row.city,
      count: Number(row.count ?? 0),
    })),
    devices: devices.results ?? [],
    botGate: (botGateRows.results ?? []).map((row) => ({
      variant: row.variant,
      ok: Number(row.ok ?? 0),
      fail: Number(row.fail ?? 0),
      avgMs: row.avg_ms == null ? null : Math.round(Number(row.avg_ms)),
    })),
    recent: recent.results ?? [],
  };
}
