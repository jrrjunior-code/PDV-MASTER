/**
 * Serviço ACBr Monitor (porta de backend/src/services/acbrService.ts).
 *
 * Única mudança: o transporte TCP. `net.Socket` (Node) → `connect` de
 * `cloudflare:sockets` (TCP bruta do runtime Workers via streams). O protocolo
 * do ACBr Monitor permanece IDÊNTICO: escreve `command + "\r\n.\r\n"` e lê a
 * resposta até encontrar o terminador `\r\n.\r\n`, com timeout de 10s.
 *
 * Observação (fase 2): o ACBr roda na máquina do lojista — do Cloudflare só é
 * alcançável via Cloudflare Tunnel. Sem túnel, connect() falha e o erro sobe
 * controlado pelos try/catch das rotas (mesmo comportamento do backend).
 */
import { connect } from 'cloudflare:sockets';
import { queryOne } from '../config/database';
import { env } from '../config/env';

export interface ACBrResponse {
    success: boolean;
    message: string;
    data?: any;
}

export interface AcbrEndpoint {
    host: string;
    port: number;
}

/**
 * Resolve o endpoint do ACBr Monitor (relatório item 11): a cadeia é
 * linha `acbr` em settings (override por instalação) → env ACBR_HOST/ACBR_PORT
 * (definido no compose para apontar para a estação) → default documentado
 * localhost:3434 (backend rodando na mesma máquina do ACBr, em dev).
 */
export function resolveAcbrEndpoint(
    stored: { host?: string; port?: number } | null = null,
    fromEnv: { host?: string; port?: string | number } = {}
): AcbrEndpoint {
    const host = stored?.host || fromEnv.host || 'localhost';
    const port =
        Number(stored?.port) || Number(fromEnv.port) || 3434;

    return { host, port };
}

class ACBrService {
    public async getSettings(): Promise<AcbrEndpoint> {
        const acbrSetting = await queryOne("SELECT value FROM settings WHERE key = 'acbr'");
        // settings.value é JSONB: o driver já devolve objeto — JSON.parse só
        // se vier string (ex.: SELECT ::text).
        const raw = acbrSetting?.value;
        const stored = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? null);

        return resolveAcbrEndpoint(stored, { host: env.ACBR_HOST, port: env.ACBR_PORT });
    }

    async sendCommand(command: string): Promise<string> {
        const { host, port } = await this.getSettings();

        // Transporte: cloudflare:sockets (equivalente ao new net.Socket()).
        const socket = connect({ hostname: host, port });
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();

        // Timeout de 10s (idêntico ao backend): rejeita e "destrói" o socket.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('ACBr Monitor timeout')), 10_000);
        });

        try {
            // client.connect(port, host, cb) → socket.opened.
            // .catch no-op: se o timeout vencer a corrida e fecharmos o socket,
            // a rejeição tardia de `opened` não vira unhandled rejection.
            const opened = socket.opened;
            opened.catch(() => {});
            await Promise.race([opened, timeout]);

            // client.write(command + '\r\n.\r\n')
            const writer = socket.writable.getWriter();
            await Promise.race([
                writer.write(encoder.encode(command + '\r\n.\r\n')),
                timeout,
            ]);
            writer.releaseLock();

            let response = '';
            const reader = socket.readable.getReader();
            for (;;) {
                const read = reader.read();
                read.catch(() => {});
                const { done, value } = await Promise.race([read, timeout]);
                if (done) break;
                response += decoder.decode(value, { stream: true });
                // ACBr Monitor responses end with \r\n.\r\n
                if (response.includes('\r\n.\r\n')) {
                    return response.replace('\r\n.\r\n', '').trim();
                }
            }
            // Backend não tinha handler de 'close': sem o terminador, a Promise
            // só rejeitava no timeout de 10s — mesmo resultado aqui, sem esperar.
            throw new Error('ACBr Monitor timeout');
        } finally {
            if (timer) clearTimeout(timer);
            // destroy() do backend (close pode ser sync throw OU Promise rejeitada)
            try { (Promise.resolve(socket.close()) as Promise<unknown>).catch(() => {}); }
            catch { /* socket já fechado */ }
        }
    }

    async checkStatus(): Promise<ACBrResponse> {
        try {
            const response = await this.sendCommand('NFE.Ativo');
            return {
                success: response.toUpperCase().includes('OK'),
                message: response
            };
        } catch (error: any) {
            return {
                success: false,
                message: error.message
            };
        }
    }

    async createNFe(iniContent: string): Promise<ACBrResponse> {
        try {
            // ACBr uses INI format for creating NFe
            const response = await this.sendCommand(`NFE.CriarEnviarNFe("${iniContent}", 1, "1", "1")`);
            return {
                success: response.toUpperCase().includes('OK'),
                message: response
            };
        } catch (error: any) {
            return {
                success: false,
                message: error.message
            };
        }
    }

    async createNFCe(iniContent: string): Promise<ACBrResponse> {
        try {
            // NFCe is similar to NFe in ACBr Monitor
            const response = await this.sendCommand(`NFE.CriarEnviarNFe("${iniContent}", 1, "1", "1")`);
            return {
                success: response.toUpperCase().includes('OK'),
                message: response
            };
        } catch (error: any) {
            return {
                success: false,
                message: error.message
            };
        }
    }

    async imprimirDANFE(xmlPath: string): Promise<ACBrResponse> {
        try {
            const response = await this.sendCommand(`NFE.ImprimirDANFE("${xmlPath}")`);
            return {
                success: response.toUpperCase().includes('OK'),
                message: response
            };
        } catch (error: any) {
            return {
                success: false,
                message: error.message
            };
        }
    }
}

export const acbrService = new ACBrService();