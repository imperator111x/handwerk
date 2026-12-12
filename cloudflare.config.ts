import { bindings, defineConfig, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .env.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "zeus-service-web",
		compatibilityDate: "2026-10-19",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "./src/worker.ts",
		workersDev: true,
		previewUrls: true,
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				invocationLogs: true,
			},
			traces: {
				enabled: true,
			},
		},
		assets: {
			notFoundHandling: "single-page-application",
		},
		domains: [
			"zeus-service.de",
			"www.zeus-service.de",
		],
		triggers: [
			triggers.scheduled({
				schedule: "*/15 * * * *",
			}),
		],
		env: {
			SITE_NAME: bindings.text("Zeus-Service"),
			SITE_URL: bindings.text("https://zeus-service.de"),
			ADMIN_USERNAME: bindings.text("admin"),
			CONTACT_FROM_EMAIL: bindings.text("website@zeus-service.de"),
			REPLY_DOMAIN: bindings.text("zeus-service.de"),
			TURNSTILE_SITEKEY: bindings.text("0x4AAAAAAFbQmcogsMf7jRJx"),
			TURNSTILE_PAGE_SITEKEY: bindings.text("0x4AAAAAAFbUcfcsc327engw"),
			TURNSTILE_HOSTNAMES: bindings.text("zeus-service.de,www.zeus-service.de,zeus-service-web.imperator111x.workers.dev"),
			VAPID_PUBLIC_KEY: bindings.text("BJARykY_MvAoxehtBX-EZx64PoL9nzU0AccYvLx1_KPU-8ALxl-b7bNE-BPL6r1QIyPiC92JWTpbWiFNAx5K0bw"),
			DB: bindings.d1({
				name: "zeus-service-db",
				id: "34213140-a7f1-4579-9c3f-33b7fe584028",
			}),
			SESSIONS: bindings.kv({
				id: "bec99176f19f47fc93c548a378e7e0b2",
			}),
			FILES: bindings.kv({
				id: "6b28115b487e4ccab5eb71d1be4c3b06",
			}),
			EMAIL: bindings.sendEmail({}),
			ASSETS: bindings.assets(),
		},
	},
});
