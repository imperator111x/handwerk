import type { APIContext } from "astro";
import { requireSession } from "../../../lib/auth";
import { getDb } from "../../../lib/db";
import { saveMaintenance } from "../../../lib/maintenance";

export const prerender = false;

export async function POST(ctx: APIContext): Promise<Response> {
  const sessionOrRedirect = await requireSession(ctx);
  if (sessionOrRedirect instanceof Response) return sessionOrRedirect;
  if (sessionOrRedirect.role !== "admin") {
    return ctx.redirect("/admin/einstellungen?wartung=forbidden", 303);
  }

  const db = getDb(ctx);
  if (!db) return ctx.redirect("/admin/einstellungen?wartung=db", 303);

  const form = await ctx.request.formData();
  const enabled = String(form.get("enabled") ?? "") === "1";
  const message = String(form.get("message") ?? "");
  try {
    await saveMaintenance(db, enabled, message);
  } catch {
    return ctx.redirect("/admin/einstellungen?wartung=error", 303);
  }
  return ctx.redirect("/admin/einstellungen?wartung=saved#wartungsmodus", 303);
}
