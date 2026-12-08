import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Deploy de produção (relatório item 10): o compose precisa validar, o
 * postgres precisa de healthcheck (depends_on: service_healthy), o VITE_API_URL
 * precisa ser ARG/ENV de build (o Vite injeta em build time), o Dockerfile do
 * front precisa buildar sem addgroup duplicado, e CSP/Tailwind não podem depender
 * de CDN externo.
 */

const cwd = process.cwd();
const repoRoot = fs.existsSync(path.join(cwd, 'docker-compose.prod.yml'))
    ? cwd
    : path.resolve(cwd, '..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.join(repoRoot, rel));

// Variáveis exigidas pelo compose (:?) — só para o `config` validar.
const composeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_PASSWORD: 'so-para-validar-o-config',
    JWT_SECRET: 'x'.repeat(64),
    JWT_REFRESH_SECRET: 'y'.repeat(64),
    CORS_ORIGIN: 'http://localhost',
    CERTIFICATE_ENCRYPTION_KEY: 'ab'.repeat(32)
};

const dockerAvailable = (() => {
    try {
        execFileSync('docker', ['compose', 'version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
})();

const loadCompose = (): any => {
    const out = execFileSync(
        'docker',
        ['compose', '-f', 'docker-compose.prod.yml', 'config', '--format', 'json'],
        { cwd: repoRoot, env: composeEnv, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }
    );
    return JSON.parse(out);
};

describe('docker-compose.prod.yml (relatório item 10)', () => {
    it.skipIf(!dockerAvailable)('config valida sem erro', () => {
        expect(() => loadCompose()).not.toThrow();
    });

    it.skipIf(!dockerAvailable)('postgres tem healthcheck (exigido por service_healthy)', () => {
        const cfg = loadCompose();

        const healthcheck = cfg.services?.postgres?.healthcheck;
        expect(healthcheck).toBeTruthy();
        expect(JSON.stringify(healthcheck.test)).toContain('pg_isready');

        // sem healthcheck no postgres/backend o compose aborta no `up`
        expect(cfg.services?.backend?.depends_on?.postgres?.condition).toBe('service_healthy');
        expect(cfg.services?.frontend?.depends_on?.backend?.condition).toBe('service_healthy');
    });

    it.skipIf(!dockerAvailable)('VITE_API_URL entra como ARG de build, não só environment', () => {
        const cfg = loadCompose();
        const build = cfg.services?.frontend?.build;
        expect(build?.args?.VITE_API_URL).toBeDefined();
    });
});

describe('frontend/Dockerfile (relatório item 10)', () => {
    it('estágio de build declara ARG/ENV VITE_API_URL', () => {
        const dockerfile = read('frontend/Dockerfile');
        const builderStage = dockerfile.split(/FROM\s+\S+\s+AS\s+builder/)[1] ?? '';
        // o trecho do builder vai até o próximo FROM
        const builder = builderStage.split(/\nFROM\s/)[0];

        expect(builder).toMatch(/ARG\s+VITE_API_URL/);
        expect(builder).toMatch(/ENV\s+VITE_API_URL/);
    });

    it('addgroup idempotente (nginx já traz o grupo)', () => {
        const dockerfile = read('frontend/Dockerfile');
        expect(dockerfile).not.toMatch(/addgroup\s+-g\s+1001/);
    });
});

describe('frontend/index.html + nginx.conf (relatório item 10)', () => {
    it('index.html não carrega Tailwind nem import map de CDN externo', () => {
        const html = read('frontend/index.html');
        expect(html).not.toContain('cdn.tailwindcss.com');
        expect(html).not.toContain('aistudiocdn.com');
    });

    it('CSP estrita: default-src self e script-src self', () => {
        const conf = read('frontend/nginx.conf');
        expect(conf).toMatch(/default-src 'self'/);
        // o curinga http: https: anula a CSP
        expect(conf).not.toMatch(/default-src 'self' http:/);
        expect(conf).toMatch(/script-src 'self'/);
    });

    it('Tailwind empacotado no build (devDependencies + config + CSS + import)', () => {
        const pkg = JSON.parse(read('frontend/package.json'));
        expect(pkg.devDependencies?.tailwindcss).toBeTruthy();
        expect(pkg.devDependencies?.postcss).toBeTruthy();
        expect(pkg.devDependencies?.autoprefixer).toBeTruthy();

        expect(exists('frontend/tailwind.config.js')).toBe(true);
        expect(exists('frontend/postcss.config.js')).toBe(true);

        // existe um CSS com as diretivas do Tailwind…
        const cssFile = fs.readdirSync(path.join(repoRoot, 'frontend'))
            .find((f) => f.endsWith('.css') && fs.readFileSync(path.join(repoRoot, 'frontend', f), 'utf8').includes('@tailwind'));
        expect(cssFile).toBeTruthy();

        // …e a entrada da aplicação importa esse CSS
        const entry = read('frontend/index.tsx');
        expect(entry).toMatch(/\.css['"]/);
    });
});

describe('arquitetura fiscal (relatório itens 11, 12)', () => {
    it.skipIf(!dockerAvailable)('compose: volume de certs, extra_hosts e env resolvidos', () => {
        const cfg = loadCompose();
        const backend = cfg.services?.backend ?? {};

        // item 12: .pfx montado do host em /app/certs (fora da imagem)
        expect(JSON.stringify(backend.volumes ?? [])).toContain('/app/certs');

        // item 11: ACBr na estação do lojista — host.docker.internal resolve
        // no Linux via host-gateway
        expect(JSON.stringify(backend.extra_hosts ?? [])).toContain('host.docker.internal');
        expect(backend.environment?.ACBR_HOST).toBeTruthy();
        expect(backend.environment?.ACBR_PORT).toBeTruthy();
        expect(backend.environment?.CERTIFICATE_PATH).toBeTruthy();

        // a chave de criptografia do certificado é exigida no boot (env.ts) —
        // sem ela no compose o backend não sobe
        expect(backend.environment?.CERTIFICATE_ENCRYPTION_KEY).toBeTruthy();
    });

    it('compose declara ACBr/certificado por env (fallback e chave obrigatória :?)', () => {
        // o `config` resolve as variáveis, então a declaração é checada no fonte
        const compose = read('docker-compose.prod.yml');
        expect(compose).toMatch(/ACBR_HOST:\s*\$\{ACBR_HOST:-/);
        expect(compose).toMatch(/ACBR_PORT:\s*\$\{ACBR_PORT:-/);
        expect(compose).toMatch(/CERTIFICATE_PATH:\s*\$\{CERTIFICATE_PATH:-/);
        expect(compose).toMatch(/CERTIFICATE_ENCRYPTION_KEY:\s*\$\{CERTIFICATE_ENCRYPTION_KEY:\?/);
    });

    it('Dockerfile do backend não embute certs/ na imagem', () => {
        const dockerfile = read('backend/Dockerfile');
        expect(dockerfile).not.toMatch(/COPY\s+[^\n]*certs/i);
    });
});

describe('infraestrutura ociosa (relatório itens 23, 25)', () => {
    it('nenhum compose declara `version:` obsoleto (warning do Compose v5)', () => {
        for (const file of ['docker-compose.yml', 'docker-compose.local.yml', 'docker-compose.prod.yml']) {
            expect(exists(file), `${file} deveria existir`).toBe(true);
            expect(read(file), `${file} ainda declara version:`).not.toMatch(/^version:/m);
        }
    });

    it.skipIf(!dockerAvailable)('produção não sobe redis que ninguém lê', () => {
        const cfg = loadCompose();
        expect(cfg.services?.redis).toBeUndefined();
        expect(JSON.stringify(cfg.services?.backend?.environment ?? {})).not.toContain('REDIS_URL');
    });

    it('env.ts não valida variáveis de cache ignoradas pelo código', () => {
        const envTs = read('backend/src/config/env.ts');
        expect(envTs).not.toContain('CACHE_ENABLED');
        expect(envTs).not.toContain('REDIS_URL');
    });
});

describe('arquivos públicos do frontend (relatório item 18)', () => {
    it('não há manifest.json estático duplicando o do VitePWA', () => {
        // o VitePWA já gera o manifest a partir de vite.config.ts; o
        // public/manifest.json estático nunca ficou em sync (nome/ícones) e
        // o link apontava para o arquivo morto
        expect(exists('frontend/public/manifest.json')).toBe(false);
        expect(read('frontend/index.html')).not.toMatch(/rel="?["']?manifest/i);
        expect(read('frontend/index.html')).not.toMatch(/<link[^>]+manifest/);
    });

    it('ícones do PWA existem no public (192 e 512, declarados no manifest gerado)', () => {
        // vite.config.ts declara os dois ícones; sem os arquivos o console
        // mostra 404 e o install do PWA quebra
        expect(exists('frontend/public/icon-192x192.png'), 'falta icon-192x192.png').toBe(true);
        expect(exists('frontend/public/icon-512x512.png'), 'falta icon-512x512.png').toBe(true);

        // PNG válido (não é um zero-byte): assinatura mágica
        for (const file of ['icon-192x192.png', 'icon-512x512.png']) {
            const bytes = fs.readFileSync(path.join(repoRoot, 'frontend/public', file));
            expect(bytes.length).toBeGreaterThan(100);
            expect(bytes.slice(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
        }
    });
});

describe('limpeza de órfãos (relatório item 29)', () => {
    it('raiz não tem logs de sessão de IA (buildlog/debug_output/POS_FIX)', () => {
        for (const file of ['buildlog.txt', 'debug_output.txt', 'debug_output_2.txt', 'POS_FIX.txt']) {
            expect(exists(file), `${file} deveria ter sido apagado`).toBe(false);
        }
    });

    it('o Compose inicializa apenas o schema, sem executar SQL avulso', () => {
        for (const file of ['docker-compose.yml', 'docker-compose.local.yml', 'docker-compose.prod.yml']) {
            const setup = read(file).split('\n').filter(line => !line.trimStart().startsWith('#') && line.includes(':/docker-entrypoint-initdb.d/'));
            expect(setup).toHaveLength(1);
            expect(setup[0]).toContain('./backend/database/schema.sql:');
        }
    });
});

describe('CI + lint + observabilidade (relatório itens 30, 31, 33)', () => {
    it('workflow de CI mínimo existe: typecheck dos dois lados + vitest + docker build', () => {
        const workflow = read('.github/workflows/ci.yml');

        // typecheck real (noEmit), não só "tsc install"
        expect(workflow).toMatch(/tsc\s+--noEmit/);
        // testes de ambos os workspaces empacotados por um comando único
        expect(workflow).toMatch(/npm run test:all/);
        // build de imagem é o mínimo de valida-deploy
        expect(workflow).toContain('docker build');
    });

    it('backend tem lint real (config presente) e o package.json o chama', () => {
        const pkg = JSON.parse(read('backend/package.json'));
        expect(pkg.scripts?.lint).toBeTruthy();

        const hasConfig =
            exists('backend/.eslintrc.json') ||
            exists('backend/.eslintrc.js') ||
            exists('backend/.eslintrc.cjs') ||
            exists('backend/eslint.config.js') ||
            exists('backend/eslint.config.cjs') ||
            exists('backend/eslint.config.mjs');

        expect(hasConfig, 'backend sem .eslintrc: lint é script morto').toBe(true);

        // as devDependencies dos plugins que o config declara
        expect(pkg.devDependencies?.eslint).toBeTruthy();
        expect(pkg.devDependencies?.['@typescript-eslint/parser']).toBeTruthy();
    });

    it('env.ts não valida variáveis de observabilidade sem uso (LOG_TO_FILE, METRICS)', () => {
        const envTs = read('backend/src/config/env.ts');

        // LOG_TO_FILE validava e nada escreveia em arquivo — variável-morta
        // (item 33: implementar filer de log ou removê-la; removida)
        expect(envTs).not.toContain('LOG_TO_FILE');
        expect(envTs).not.toContain('LOG_MAX');
        // nenhum dado em execução; monte elimina a mentira do /metrics
        expect(envTs).not.toContain('METRICS_ENDPOINT');
        expect(envTs).not.toContain('MONITORING_ENABLED');

        // HEALTH_CHECK_ENDPOINT é usado de verdade (skip do rate limit)
        expect(envTs).toContain('HEALTH_CHECK_ENDPOINT');
    });
});
