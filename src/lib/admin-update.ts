import { sendMorningDigestIfDue } from "./admin-digest";
import { BUILD_INFO } from "./build-info";
import { purgeExpiredSpamQuarantine } from "./db";
import { loadGooglePlaceReviews } from "./google-reviews";

export type UpdateLogLine = {
  ts: string;
  level: "info" | "ok" | "warn" | "error" | "cmd";
  text: string;
};

const ASTRO_PACKAGES = [
  { name: "astro", key: "astro" as const },
  { name: "@astrojs/cloudflare", key: "cloudflare" as const },
  { name: "@astrojs/sitemap", key: "sitemap" as const },
  { name: "@astrojs/check", key: "check" as const },
];

function nowIso(): string {
  return new Date().toISOString();
}

function line(level: UpdateLogLine["level"], text: string): UpdateLogLine {
  return { ts: nowIso(), level, text };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function npmLatest(name: string): Promise<string | null> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const json = (await response.json()) as { version?: string };
    return json.version ?? null;
  } catch {
    return null;
  }
}

function githubRepo(env: Env): { owner: string; repo: string } | null {
  const raw = (env.GITHUB_REPO || "imperator111x/handwerk").trim();
  const [owner, repo] = raw.split("/");
  if (!owner || !repo) return null;
  return { owner, repo };
}

function ghHeaders(token: string): HeadersInit {
  return {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
    "user-agent": "zeus-service-admin-update",
  };
}

/** Astro-Update (GitHub Action) + Wartung, CLI-Logzeilen. */
export async function* runAdminUpdate(env: Env): AsyncGenerator<UpdateLogLine> {
  yield line("cmd", "$ zeus-admin update");
  yield line(
    "info",
    `Build ${BUILD_INFO.gitBranch}@${BUILD_INFO.gitSha} · ${BUILD_INFO.builtAt}`,
  );

  yield line("cmd", "$ npm view astro version");
  const installed = BUILD_INFO.packages ?? {
    astro: "unknown",
    cloudflare: "unknown",
    sitemap: "unknown",
    check: "unknown",
  };
  let needsAstroUpdate = false;
  for (const pkg of ASTRO_PACKAGES) {
    const current = installed[pkg.key] ?? "unknown";
    const latest = await npmLatest(pkg.name);
    if (!latest) {
      yield line("warn", `${pkg.name}: Registry nicht erreichbar (installiert ${current})`);
      continue;
    }
    if (current === latest) {
      yield line("ok", `${pkg.name}: ${current} (aktuell)`);
    } else {
      needsAstroUpdate = true;
      yield line("warn", `${pkg.name}: ${current} → ${latest}`);
    }
  }

  yield line("cmd", "$ gh workflow run astro-update.yml --ref main");
  const token = env.GITHUB_TOKEN?.trim();
  const repo = githubRepo(env);
  if (!token || !repo) {
    yield line(
      "error",
      "GITHUB_TOKEN fehlt – Astro-Update aus dem Admin braucht das Worker-Secret (und optional GITHUB_REPO).",
    );
  } else if (!needsAstroUpdate) {
    yield line("ok", "Astro schon aktuell – kein Workflow nötig.");
  } else {
    const dispatch = await fetch(
      `https://api.github.com/repos/${repo.owner}/${repo.repo}/actions/workflows/astro-update.yml/dispatches`,
      {
        method: "POST",
        headers: { ...ghHeaders(token), "content-type": "application/json" },
        body: JSON.stringify({ ref: "main", inputs: { force: true } }),
      },
    );
    if (dispatch.status !== 204 && !dispatch.ok) {
      const body = await dispatch.text();
      yield line("error", `Workflow-Start fehlgeschlagen: HTTP ${dispatch.status} ${body.slice(0, 180)}`);
    } else {
      yield line("ok", "Astro-Update-Workflow gestartet (install + build + deploy)");
      await sleep(3000);
      const runsRes = await fetch(
        `https://api.github.com/repos/${repo.owner}/${repo.repo}/actions/workflows/astro-update.yml/runs?per_page=3`,
        { headers: ghHeaders(token) },
      );
      if (runsRes.ok) {
        const runsJson = (await runsRes.json()) as {
          workflow_runs?: Array<{
            id: number;
            html_url: string;
            status: string;
            conclusion: string | null;
            display_title?: string;
          }>;
        };
        const run = runsJson.workflow_runs?.[0];
        if (run) {
          yield line("info", `Run #${run.id}: ${run.html_url}`);
          for (let i = 0; i < 36; i += 1) {
            const one = await fetch(
              `https://api.github.com/repos/${repo.owner}/${repo.repo}/actions/runs/${run.id}`,
              { headers: ghHeaders(token) },
            );
            if (!one.ok) {
              yield line("warn", `Status nicht lesbar (HTTP ${one.status})`);
              break;
            }
            const detail = (await one.json()) as {
              status: string;
              conclusion: string | null;
            };
            yield line(
              "info",
              `… status=${detail.status}${detail.conclusion ? ` conclusion=${detail.conclusion}` : ""}`,
            );
            if (detail.status === "completed") {
              if (detail.conclusion === "success") {
                yield line("ok", "Astro-Update + Deploy erfolgreich");
              } else {
                yield line("error", `Workflow Ende: ${detail.conclusion ?? "unbekannt"}`);
              }
              break;
            }
            await sleep(5000);
          }
        }
      } else {
        yield line("warn", "Workflow gestartet, Runs-Liste nicht lesbar");
      }
    }
  }

  yield line("cmd", "$ check bindings");
  if (!env.DB) {
    yield line("error", "D1 (DB) fehlt – Wartung übersprungen.");
    yield line("ok", "Update fertig.");
    return;
  }
  yield line("ok", "DB verbunden");
  yield line(env.SESSIONS ? "ok" : "warn", env.SESSIONS ? "SESSIONS (KV) ok" : "SESSIONS fehlt");
  yield line(env.FILES ? "ok" : "warn", env.FILES ? "FILES (KV) ok" : "FILES fehlt");
  yield line(env.EMAIL ? "ok" : "warn", env.EMAIL ? "EMAIL Binding ok" : "EMAIL Binding fehlt");

  yield line("cmd", "$ spam quarantine purge --days 14");
  try {
    const purged = await purgeExpiredSpamQuarantine(env.DB, 14);
    yield line("ok", `Spam gelöscht: ${purged.spamDeleted}, Dedup: ${purged.dedupDeleted}`);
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

  yield line("ok", "Update fertig.");
}
