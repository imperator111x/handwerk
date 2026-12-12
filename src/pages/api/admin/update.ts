import type { APIContext } from "astro";
import { requireSession } from "../../../lib/auth";
import { runAdminUpdate } from "../../../lib/admin-update";
import { cfEnv } from "../../../lib/cf";

export const prerender = false;

export async function POST(ctx: APIContext): Promise<Response> {
  const sessionOrRedirect = await requireSession(ctx);
  if (sessionOrRedirect instanceof Response) return sessionOrRedirect;

  const env = cfEnv();
  if (!env) {
    return new Response(JSON.stringify({ ok: false, error: "Env fehlt." }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (payload: unknown) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
      };
      try {
        for await (const entry of runAdminUpdate(env)) {
          write(entry);
        }
      } catch (err) {
        write({
          ts: new Date().toISOString(),
          level: "error",
          text: err instanceof Error ? err.message : "Update fehlgeschlagen",
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
