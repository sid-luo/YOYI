import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig(({ mode }) => {
	const workerName = mode === "preview" ? "lightscout-preview" : "yoyi";
	const previewDomain = process.env.YOYI_PREVIEW_DOMAIN?.trim();
	return {
		worker: {
			name: workerName,
			compatibilityDate: "2026-07-17",
			entrypoint: "src/index.ts",
			workersDev: true,
			previewUrls: false,
			...(mode === "preview" && previewDomain ? { domains: [previewDomain] } : {}),
			observability: {
				enabled: true,
				logs: {
					enabled: true,
					invocationLogs: true,
					headSamplingRate: 0.05,
				},
			},
			assets: {
				htmlHandling: "auto-trailing-slash",
				notFoundHandling: "single-page-application",
				runWorkerFirst: [
					"/api/*",
					"/pebble*",
					"/socket.io*",
					"/ws",
					"/healthz",
				],
			},
			env: {
				API_SECRET: bindings.secret(),
				AUTH_DEFAULT_ROLES: bindings.text("readable"),
				DISPLAY_UNITS: bindings.text("mmol"),
				CUSTOM_TITLE: bindings.text("YOYI"),
				STORE: bindings.durableObject({
					worker: workerName,
					exportName: "LightscoutStore",
				}),
				ASSETS: bindings.assets(),
			},
			exports: {
				LightscoutStore: exports.durableObject({
					storage: "sqlite",
				}),
			},
		},
	};
});
