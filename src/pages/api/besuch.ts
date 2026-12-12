import { cfEnv } from "../../lib/cf";
import type { APIContext } from "astro";
import { getDb } from "../../lib/db";
import { createHumanPass, HUMAN_COOKIE, HUMAN_MAX_AGE } from "../../lib/human-pass";
import { verifyTurnstile } from "../../lib/turnstile";
import {
  deviceLabel,
  recordBotGateEvent,
  recordVisit,
  safeVisitPath,
  visitorKey,
  visitSource,
  visitSuspicionFlags,
} from "../../lib/visits";

export const prerender = false;

type CfGeo = {
  country?: string;
  region?: string;
  city?: string;
  asn?: number;
  asOrganization?: string;
};

function clipGeo(value: string | null | undefined, max = 80): string | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  return text.slice(0, max);
}

function visitGeoFrom(request: Request): {
  country: string | null;
  region: string | null;
  city: string | null;
  asn: number | null;
  asOrg: string | null;
} {
  const cf = (request as Request & { cf?: CfGeo }).cf;
  const rawCountry = (
    request.headers.get("x-zeus-country") ||
    cf?.country ||
    request.headers.get("cf-ipcountry") ||
    ""
  ).toUpperCase();
  const country = /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== "XX" && rawCountry !== "T1" ? rawCountry : null;
  const asnRaw = Number(request.headers.get("x-zeus-asn") || cf?.asn || 0);
  return {
    country,
    region: clipGeo(request.headers.get("x-zeus-region") ?? cf?.region),
    city: clipGeo(request.headers.get("x-zeus-city") ?? cf?.city),
    asn: Number.isFinite(asnRaw) && asnRaw > 0 ? Math.trunc(asnRaw) : null,
    asOrg: clipGeo(request.headers.get("x-zeus-asorg") ?? cf?.asOrganization, 120),
  };
}

export async function POST(ctx: APIContext): Promise<Response> {
  let body: {
    token?: unknown;
    path?: unknown;
    referrer?: unknown;
    utm?: unknown;
    record?: unknown;
    gate?: unknown;
    variant?: unknown;
    totalMs?: unknown;
    checkId?: unknown;
    ok?: unknown;
  };
  try {
    body = (await ctx.request.json()) as typeof body;
  } catch {
    return new Response(null, { status: 400 });
  }

  const env = cfEnv();
  const remoteIp = ctx.request.headers.get("cf-connecting-ip") ?? "";
  const passed = await verifyTurnstile(
    env,
    body.token,
    remoteIp,
    "page_load",
    env?.TURNSTILE_PAGE_SECRET,
  );
  if (!passed) return new Response(null, { status: 403 });

  const pass = await createHumanPass(env);
  if (!pass) return new Response(null, { status: 403 });
  ctx.cookies.set(HUMAN_COOKIE, pass, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: HUMAN_MAX_AGE,
  });

  const db = getDb(ctx);

  if (body.gate === true && db) {
    try {
      const totalMs = typeof body.totalMs === "number" ? body.totalMs : Number(body.totalMs);
      await recordBotGateEvent(db, {
        variant: typeof body.variant === "string" ? body.variant : "A",
        ok: body.ok !== false,
        totalMs: Number.isFinite(totalMs) ? totalMs : null,
        checkId: typeof body.checkId === "string" ? body.checkId : null,
      });
    } catch (err) {
      console.error("bot_gate_record_failed", err);
    }
  }

  if (body.record === true) {
    const path = typeof body.path === "string" ? safeVisitPath(body.path) : null;
    if (path && db) {
      try {
        const device = deviceLabel(ctx.request.headers.get("user-agent") ?? "");
        const pepper = env?.TURNSTILE_PAGE_SECRET || env?.SESSION_SECRET || "zeus-service-visits";
        const geo = visitGeoFrom(ctx.request);
        const flags = visitSuspicionFlags({ country: geo.country, asOrg: geo.asOrg });
        await recordVisit(db, {
          path,
          source: visitSource(
            typeof body.referrer === "string" ? body.referrer : "",
            typeof body.utm === "string" ? body.utm : "",
          ),
          country: geo.country,
          region: geo.region,
          city: geo.city,
          asn: geo.asn,
          asOrg: geo.asOrg,
          flags: flags.length > 0 ? flags.join(",") : null,
          device,
          visitorKey: await visitorKey(remoteIp, device, pepper),
        });
      } catch (err) {
        console.error("visit_record_failed", err);
      }
    }
  }

  return new Response(null, { status: 204 });
}
