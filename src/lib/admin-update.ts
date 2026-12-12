import { sendMorningDigestIfDue } from "./admin-digest";
import { BUILD_INFO } from "./build-info";
import { purgeExpiredSpamQuarantine } from "./db";
import { loadGooglePlaceReviews } from "./google-reviews";

export type UpdateLogLine = {
  ts: string;
  level: "info" | "ok" | "warn" | "error" | "cmd";
  text: string;
};

function nowIso(): string {
  return new Date().toISOString();
}

function line(level: UpdateLogLine["level"], text: string): UpdateLogLine {
  return { ts: nowIso(), level, text };
}

/** Führt Wartungs-/Update-Schritte aus und liefert CLI-ähnliche Logzeilen. */
export async function* runAdminUpdate(env: Env): AsyncGenerator<UpdateLogLine> {
  yield line("cmd", "$ zeus-admin update");
  yield line(
    "info",
    `Build ${BUILD_INFO.gitBranch}@${BUILD_INFO.gitSha} · ${BUILD_INFO.builtAt}`,
  );

  yield line("cmd", "$ check bindings");
  if (!env.DB) {
    yield line("error", "D1 (DB) fehlt – Abbruch.");
    return;
  }
  yield line("ok", "DB verbunden");
  yield line(env.SESSIONS ? "ok" : "warn", env.SESSIONS ? "SESSIONS (KV) ok" : "SESSIONS fehlt");
  yield line(env.FILES ? "ok" : "warn", env.FILES ? "FILES (KV) ok" : "FILES fehlt");
  yield line(env.EMAIL ? "ok" : "warn", env.EMAIL ? "EMAIL Binding ok" : "EMAIL Binding fehlt");

  yield line("cmd", "$ d1 probe");
  try {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM contact_requests`).first<{
      count: number;
    }>();
    yield line("ok", `contact_requests: ${Number(row?.count ?? 0)} Zeilen`);
  } catch (err) {
    yield line("error", `D1-Abfrage fehlgeschlagen: ${err instanceof Error ? err.message : "error"}`);
  }

  yield line("cmd", "$ spam quarantine purge --days 14");
  try {
    const purged = await purgeExpiredSpamQuarantine(env.DB, 14);
    yield line(
      "ok",
      `Spam gelöscht: ${purged.spamDeleted}, Dedup: ${purged.dedupDeleted}`,
    );
  } catch (err) {
    yield line("warn", `Spam-Purge: ${err instanceof Error ? err.message : "error"}`);
  }

  if (env.GOOGLE_PLACES_API_KEY && env.GOOGLE_PLACE_ID) {
    yield line("cmd", "$ google reviews refresh --force");
    try {
      await loadGooglePlaceReviews(env, { force: true });
      yield line("ok", "Google-Bewertungen aktualisiert");
    } catch (err) {
      yield line("warn", `Google-Reviews: ${err instanceof Error ? err.message : "error"}`);
    }
  } else {
    yield line("info", "Google-Reviews übersprungen (Keys fehlen)");
  }

  if (env.CONTACT_TO_EMAIL && env.SESSIONS) {
    yield line("cmd", "$ digest status");
    try {
      const digest = await sendMorningDigestIfDue(env);
      if (digest === "sent") yield line("ok", "Morgen-Digest gerade gesendet");
      else if (digest === "missing") yield line("info", "Digest nicht konfiguriert");
      else yield line("info", "Digest nicht fällig (nur ~07:00 Berlin)");
    } catch (err) {
      yield line("warn", `Digest: ${err instanceof Error ? err.message : "error"}`);
    }
  }

  const hook = env.DEPLOY_HOOK_URL?.trim();
  if (hook) {
    yield line("cmd", "$ curl -X POST $DEPLOY_HOOK_URL");
    try {
      const response = await fetch(hook, { method: "POST" });
      yield line(
        response.ok ? "ok" : "warn",
        `Deploy-Hook HTTP ${response.status}`,
      );
    } catch (err) {
      yield line("error", `Deploy-Hook: ${err instanceof Error ? err.message : "error"}`);
    }
  } else {
    yield line("info", "Kein DEPLOY_HOOK_URL – Code-Deploy weiter per CLI: npm run cf:deploy");
  }

  yield line("ok", "Update fertig.");
}
