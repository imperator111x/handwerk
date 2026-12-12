export type MaintenanceState = {
  enabled: boolean;
  message: string;
};

export const DEFAULT_MAINTENANCE_MESSAGE =
  "Die Website ist vorübergehend nicht erreichbar. Bitte versuchen Sie es später erneut.";

const MAX_MESSAGE_LEN = 2000;

export function normalizeMaintenanceMessage(raw: string): string {
  return raw.replace(/\r\n/g, "\n").trim().slice(0, MAX_MESSAGE_LEN);
}

export async function getMaintenance(db: D1Database): Promise<MaintenanceState> {
  try {
    const row = await db
      .prepare(
        `SELECT maintenance_enabled, maintenance_message
         FROM business_profile
         WHERE id = 1`,
      )
      .first<{ maintenance_enabled: number; maintenance_message: string }>();
    const message = normalizeMaintenanceMessage(row?.maintenance_message ?? "");
    return {
      enabled: Number(row?.maintenance_enabled ?? 0) === 1,
      message: message || DEFAULT_MAINTENANCE_MESSAGE,
    };
  } catch {
    // Spalte fehlt noch (Migration nicht eingespielt) → kein Wartungsmodus.
    return { enabled: false, message: DEFAULT_MAINTENANCE_MESSAGE };
  }
}

export async function saveMaintenance(
  db: D1Database,
  enabled: boolean,
  message: string,
): Promise<void> {
  const normalized = normalizeMaintenanceMessage(message) || DEFAULT_MAINTENANCE_MESSAGE;
  await db
    .prepare(
      `INSERT INTO business_profile (id, tax_number, maintenance_enabled, maintenance_message)
       VALUES (1, '', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         maintenance_enabled = excluded.maintenance_enabled,
         maintenance_message = excluded.maintenance_message`,
    )
    .bind(enabled ? 1 : 0, normalized)
    .run();
}

/** Pfade, die im Wartungsmodus weiter erreichbar bleiben. */
export function isMaintenanceBypassPath(pathname: string): boolean {
  const path = pathname.split("?")[0] || "/";
  if (path === "/login" || path.startsWith("/login/")) return true;
  if (path.startsWith("/api/auth/")) return true;
  if (path === "/admin" || path.startsWith("/admin/")) return true;
  if (path.startsWith("/api/admin/")) return true;
  if (path === "/api/stripe/webhook") return true;
  if (path === "/admin-sw.js") return true;
  // Statische Assets für Login/Admin
  if (
    path.startsWith("/_astro/") ||
    path.startsWith("/fonts/") ||
    path === "/favicon.ico" ||
    path === "/favicon.svg" ||
    path === "/apple-touch-icon.png" ||
    path === "/site.webmanifest" ||
    path === "/og-image.png" ||
    path === "/robots.txt"
  ) {
    return true;
  }
  return false;
}

export function maintenanceJsonResponse(message: string): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      error: "maintenance",
      message: message || DEFAULT_MAINTENANCE_MESSAGE,
    }),
    {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "3600",
      },
    },
  );
}
