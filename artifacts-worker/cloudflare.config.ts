import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "artifacts-worker",
		compatibilityDate: "2026-12-13",
		entrypoint,
		env: {
			ARTIFACTS: bindings.artifacts({
				namespace: "default",
				// `remote: true` faz o Worker rodando na máquina falar com o
				// Artifacts de verdade da conta Cloudflare (e não com o simulador
				// local, cujos repos não existem fora da máquina).
				dev: { remote: true },
			}),
		},
	},
});
