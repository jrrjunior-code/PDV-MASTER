import { env } from "cloudflare:workers";

/**
 * Worker mínimo de demonstração do binding Artifacts.
 *
 * POST /repos  { "name": "meu-repo" }
 *   Cria o repositório no namespace configurado e devolve:
 *   { name, remote, token }
 *
 * O `remote` não contém credenciais: o `token` deve ser enviado apenas no
 * header Authorization das operações Git. Este Worker é local e não deve ser
 * publicado sem colocar autenticação na rota que emite tokens.
 */
export default {
	async fetch(request): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "POST" && url.pathname === "/repos") {
			const body = (await request.json().catch(() => ({}))) as {
				name?: string;
				description?: string;
			};

			const repoName = body.name?.trim() || "starter-repo";

			try {
				const created = await env.ARTIFACTS.create(repoName, {
					description: body.description,
					setDefaultBranch: "main",
				});

				return Response.json(
					{
						name: created.name,
						remote: created.remote,
						token: created.token,
					},
					{ headers: { "Cache-Control": "no-store" } },
				);
			} catch (error) {
				const err = error as { code?: string; message?: string };
				const status = err.code === "ALREADY_EXISTS" ? 409 : 400;
				return Response.json(
					{ error: err.message ?? "Falha ao criar repositório", code: err.code },
					{ status, headers: { "Cache-Control": "no-store" } },
				);
			}
		}

		return new Response(
			"Use POST /repos com { \"name\": \"meu-repo\" } para criar um repositório.",
			{ status: 405, headers: { Allow: "POST" } },
		);
	},
} satisfies ExportedHandler;
