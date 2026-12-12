/**
 * Kurzer Morgen-Digest: Anfragen, Spam, verdächtige Besuche.
 * Läuft über den 15-Minuten-Cron, einmal pro Berlin-Tag gegen 07:00.
 */

import { sendEmail } from "./email";
import { berlinLocalToUnix } from "./appointments";

function berlinParts(date = new Date()): { day: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    day: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minute: Number(get("minute")),
  };
}

function digestKey(day: string): string {
  return `admin-digest:${day}`;
}

export function shouldSendMorningDigest(date = new Date()): boolean {
  const { hour, minute } = berlinParts(date);
  // Cron alle 15 Minuten: Fenster 07:00–07:14 Berlin
  return hour === 7 && minute < 15;
}

export async function sendMorningDigestIfDue(env: Env): Promise<"sent" | "skip" | "missing"> {
  if (!env.DB || !env.SESSIONS || !env.CONTACT_TO_EMAIL) return "missing";
  if (!shouldSendMorningDigest()) return "skip";

  const { day } = berlinParts();
  const key = digestKey(day);
  const already = await env.SESSIONS.get(key);
  if (already) return "skip";

  const todayStart = berlinLocalToUnix(day, "00:00") ?? Math.floor(Date.now() / 1000) - 24 * 3600;
  const [newRequests, spamCount, suspiciousToday, visitsToday] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS count FROM contact_requests WHERE status = 'new' AND created_at >= ?`)
      .bind(todayStart)
      .first<{ count: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS count FROM contact_requests WHERE status = 'spam'`)
      .first<{ count: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM page_views
       WHERE created_at >= ? AND flags IS NOT NULL AND flags != ''`,
    )
      .bind(todayStart)
      .first<{ count: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS count FROM page_views WHERE created_at >= ?`)
      .bind(todayStart)
      .first<{ count: number }>(),
  ]);

  const lines = [
    `Morgen-Überblick ${day} (Europe/Berlin)`,
    "",
    `Neue Anfragen heute: ${Number(newRequests?.count ?? 0)}`,
    `Spam in Quarantäne: ${Number(spamCount?.count ?? 0)}`,
    `Besuche heute: ${Number(visitsToday?.count ?? 0)}`,
    `Verdächtige Besuche heute: ${Number(suspiciousToday?.count ?? 0)}`,
    "",
    `Admin: ${(env.SITE_URL || "https://zeus-service.de").replace(/\/$/, "")}/admin`,
  ];
  const text = lines.join("\n");
  const result = await sendEmail(env, {
    from: env.CONTACT_FROM_EMAIL ?? "website@zeus-service.de",
    fromName: env.SITE_NAME ?? "Zeus-Service",
    to: env.CONTACT_TO_EMAIL,
    subject: `Digest ${day}: ${Number(newRequests?.count ?? 0)} neu · ${Number(spamCount?.count ?? 0)} Spam`,
    text,
    html: `<pre style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;line-height:1.5;color:#1f2a44;">${text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")}</pre>`,
  });

  if (!result.ok) {
    console.error("admin_digest_failed", result.via, result.error);
    return "skip";
  }

  await env.SESSIONS.put(key, "1", { expirationTtl: 60 * 60 * 36 });
  console.log("admin_digest_sent", day);
  return "sent";
}
