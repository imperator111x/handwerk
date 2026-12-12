import { handle } from "@astrojs/cloudflare/handler";
import { deleteExpiredFreeSlots } from "./lib/appointments";
import PostalMime from "postal-mime";
import { blockedKinds, normalizeBlockEmail } from "./lib/blocks";
import { sendMorningDigestIfDue } from "./lib/admin-digest";
import { purgeExpiredSpamQuarantine } from "./lib/db";
import { ingestInboundEmail, type IngestResult } from "./lib/inbound-mail";
import { scanStoredFiles, storeInboundFiles, type RawAttachment } from "./lib/mail-files";
import { isExternalMailboxAddress } from "./lib/mailbox";
import {
  getMaintenance,
  isMaintenanceBypassPath,
  maintenanceJsonResponse,
} from "./lib/maintenance";
import { mailNotice, replyNotice, requestNotice } from "./lib/notice-copy";
import { loadGooglePlaceReviews } from "./lib/google-reviews";
import { notifyStaff } from "./lib/notify";

interface InboundMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

const MAX_INBOUND_BYTES = 20_000_000;

/** Astro kann request.cf verlieren; Geo/ASN als eigene Header durchreichen (Client-Werte verwerfen). */
function requestWithVisitGeo(request: Request): Request {
  const cf = (
    request as Request & {
      cf?: { city?: string; region?: string; country?: string; asn?: number; asOrganization?: string };
    }
  ).cf;
  if (!cf) return request;
  const headers = new Headers(request.headers);
  headers.delete("x-zeus-city");
  headers.delete("x-zeus-region");
  headers.delete("x-zeus-country");
  headers.delete("x-zeus-asn");
  headers.delete("x-zeus-asorg");
  const city = (cf.city ?? "").trim().slice(0, 80);
  const region = (cf.region ?? "").trim().slice(0, 80);
  const country = (cf.country ?? "").trim().toUpperCase().slice(0, 2);
  const asOrg = (cf.asOrganization ?? "").trim().slice(0, 120);
  const asn = Number(cf.asn);
  if (city) headers.set("x-zeus-city", city);
  if (region) headers.set("x-zeus-region", region);
  if (/^[A-Z]{2}$/.test(country) && country !== "XX" && country !== "T1") {
    headers.set("x-zeus-country", country);
  }
  if (Number.isFinite(asn) && asn > 0) headers.set("x-zeus-asn", String(Math.trunc(asn)));
  if (asOrg) headers.set("x-zeus-asorg", asOrg);
  return new Request(request, { headers });
}

function mailboxAddress(address: { address?: string; group?: Array<{ address?: string }> }): string[] {
  if (address.address) return [address.address];
  return (address.group ?? []).flatMap((member) => (member.address ? [member.address] : []));
}

async function emailIsBlocked(db: D1Database, email: string | null): Promise<boolean> {
  if (!email) return false;
  try {
    return (await blockedKinds(db, { email })).email;
  } catch (err) {
    console.error("inbound_block_check_failed", err);
    return false;
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === "www.zeus-service.de") {
      url.hostname = "zeus-service.de";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/admin-sw.js") {
      const asset = await env.ASSETS.fetch(new Request(new URL("/admin-sw.js", url.origin)));
      const headers = new Headers(asset.headers);
      headers.set("content-type", "application/javascript; charset=utf-8");
      headers.set("cache-control", "no-cache");
      return new Response(asset.body, { status: asset.status, headers });
    }
    const maintenance =
      env.DB && !isMaintenanceBypassPath(url.pathname)
        ? await getMaintenance(env.DB)
        : { enabled: false, message: "" };

    // Öffentliche APIs im Wartungsmodus sperren; Admin/Login/Stripe bleiben offen.
    if (maintenance.enabled && url.pathname.startsWith("/api/")) {
      return maintenanceJsonResponse(maintenance.message);
    }

    // Nur für die Besuch-API: Stadt/Bundesland aus request.cf als Header,
    // falls Astro das cf-Objekt am Request nicht durchreicht.
    const inbound = url.pathname === "/api/besuch" ? requestWithVisitGeo(request) : request;
    const response = await handle(inbound, env, ctx);
    if (!response) return new Response(null, { status: 500 });

    // Astro setzt den Status nicht zuverlässig → 503 erzwingen, Inhalt bleibt.
    if (maintenance.enabled && response.status < 400) {
      const headers = new Headers(response.headers);
      headers.set("Retry-After", "3600");
      headers.set("Cache-Control", "no-store");
      return new Response(response.body, {
        status: 503,
        statusText: "Service Unavailable",
        headers,
      });
    }
    return response;
  },
  async email(message: InboundMessage, env: Env, ctx: ExecutionContext) {
    await receiveEmail(message, env, ctx);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (env.DB) {
      ctx.waitUntil(
        deleteExpiredFreeSlots(env.DB).catch((err) => {
          console.error("expired_slots_delete_failed", err);
        }),
      );
      ctx.waitUntil(
        purgeExpiredSpamQuarantine(env.DB, 14)
          .then((result) => {
            if (result.spamDeleted > 0 || result.dedupDeleted > 0) {
              console.log("spam_quarantine_purged", result);
            }
          })
          .catch((err) => {
            console.error("spam_quarantine_purge_failed", err);
          }),
      );
      ctx.waitUntil(
        sendMorningDigestIfDue(env).catch((err) => {
          console.error("admin_digest_failed", err);
        }),
      );
    }
    if (env.GOOGLE_PLACES_API_KEY && env.GOOGLE_PLACE_ID) {
      ctx.waitUntil(
        loadGooglePlaceReviews(env, { force: true }).catch((err) => {
          console.error("google_reviews_refresh_failed", err);
        }),
      );
    }
  },
} satisfies ExportedHandler<Env>;

async function receiveEmail(message: InboundMessage, env: Env, ctx: ExecutionContext): Promise<void> {
  const domain = env.REPLY_DOMAIN || "zeus-service.de";
  if (isExternalMailboxAddress(message.to, domain)) {
    const target = env.INFO_FORWARD_TO?.trim();
    if (!target) {
      message.setReject("info@ ist gerade nicht erreichbar.");
      return;
    }
    try {
      await message.forward(target);
      console.log("info_forwarded");
    } catch (err) {
      console.error("info_forward_failed", err);
      message.setReject("info@ ist gerade nicht erreichbar.");
    }
    return;
  }
  if (!env.DB) {
    message.setReject("Postfach vorübergehend nicht erreichbar.");
    return;
  }
  const envelopeFrom = normalizeBlockEmail(message.from);
  if (await emailIsBlocked(env.DB, envelopeFrom)) {
    console.log("inbound_blocked");
    return;
  }
  if (message.rawSize > MAX_INBOUND_BYTES) {
    console.log("inbound_too_large", message.rawSize);
    message.setReject("Die Nachricht ist zu groß.");
    return;
  }

  let parsed;
  try {
    const raw = await new Response(message.raw).arrayBuffer();
    parsed = await PostalMime.parse(raw);
  } catch (err) {
    console.error("inbound_parse_failed", err);
    message.setReject("Nachricht konnte nicht gelesen werden.");
    return;
  }

  const fromMailbox = parsed.from && "address" in parsed.from ? parsed.from : null;
  const headerFrom = normalizeBlockEmail(fromMailbox && "address" in fromMailbox ? fromMailbox.address ?? "" : "");
  if (headerFrom && headerFrom !== envelopeFrom && (await emailIsBlocked(env.DB, headerFrom))) {
    console.log("inbound_blocked");
    return;
  }
  const headerRecipients = [
    message.headers.get("delivered-to"),
    message.headers.get("x-original-to"),
    message.headers.get("to"),
    message.headers.get("cc"),
    parsed.deliveredTo,
    ...(parsed.to ?? []).flatMap(mailboxAddress),
    ...(parsed.cc ?? []).flatMap(mailboxAddress),
  ];

  const fromLabel = fromMailbox?.name || message.from;
  const subject = (parsed.subject ?? message.headers.get("subject") ?? "Ohne Betreff").slice(0, 120);
  const result = await ingestInboundEmail(env.DB, env.SESSION_SECRET ?? "", {
    envelopeFrom: message.from,
    recipients: [message.to, ...headerRecipients],
    subject: parsed.subject ?? message.headers.get("subject"),
    messageId: parsed.messageId ?? message.headers.get("message-id"),
    inReplyTo: parsed.inReplyTo ?? message.headers.get("in-reply-to"),
    references: parsed.references ?? message.headers.get("references"),
    text: parsed.text ?? null,
    html: typeof parsed.html === "string" ? parsed.html : null,
    fromName: fromMailbox?.name || null,
    autoSubmitted: message.headers.get("auto-submitted"),
  }, domain);

  if (result.action === "reject") {
    message.setReject(result.reason);
    return;
  }
  if (result.action === "spam" || result.action === "ignore") {
    console.log("inbound_email", result.action, "requestId" in result ? result.requestId : result.reason);
    return;
  }
  const detail =
    "threadId" in result ? result.threadId : "requestId" in result ? result.requestId : result.reason;
  console.log("inbound_email", result.action, detail);
  await keepInboundAttachments(env, ctx, parsed.attachments ?? [], result);
  if (result.action === "mailbox") {
    await notifyStaff(env, { ...mailNotice(fromLabel, subject), url: "/admin/postfach" });
  } else if (result.action === "created") {
    await notifyStaff(env, {
      ...requestNotice(fromLabel, subject || "E-Mail"),
      url: `/admin/anfragen/${result.requestId}`,
    });
  } else if (result.action === "stored") {
    await notifyStaff(env, {
      ...replyNotice(fromLabel, subject),
      url: `/admin/anfragen/${result.requestId}`,
    });
  }
}

async function keepInboundAttachments(
  env: Env,
  ctx: ExecutionContext,
  attachments: RawAttachment[],
  result: IngestResult,
): Promise<void> {
  if (!env.DB || !env.FILES || attachments.length === 0) return;
  const link =
    result.action === "mailbox"
      ? { mailMessageId: result.messageRowId }
      : result.action === "stored"
        ? { replyId: result.replyId, requestId: result.requestId }
        : result.action === "created"
          ? { requestId: result.requestId }
          : null;
  if (!link) return;
  try {
    const stored = await storeInboundFiles(env.DB, env.FILES, link, attachments);
    if (stored.length === 0) return;
    ctx.waitUntil(
      scanStoredFiles(env, stored, { poll: true }).catch((err: unknown) => {
        console.error("virus_total_failed", err instanceof Error ? err.name : "error");
      }),
    );
  } catch (err) {
    console.error("mail_files_failed", err instanceof Error ? err.name : "error");
  }
}
