/**
 * ACBr Monitor service (ported to the D1/Workers tree).
 *
 * Transport uses `cloudflare:sockets` TCP stream instead of Node's net.Socket,
 * keeping the ACBr Monitor protocol identical: send `command + "\r\n.\r\n"` and
 * read until the `\r\n.\r\n` terminator with a 10s timeout.
 *
 * Endpoint resolution: `acbr` row in D1 `settings` (JSON) -> env ACBR_HOST /
 * ACBR_PORT -> default localhost:3434. The ACBr Monitor runs on the merchant's
 * machine, so from Cloudflare it is only reachable through a Cloudflare Tunnel
 * (or another public TCP endpoint); otherwise connect() fails and callers get a
 * controlled `{ success: false, message }` response.
 */
import { connect } from 'cloudflare:sockets';
import type { D1Database } from '@cloudflare/workers-types';

export interface ACBrResponse {
  success: boolean;
  message: string;
  data?: any;
}

export interface AcbrEndpoint {
  host: string;
  port: number;
}

export interface AcbrEnv {
  DB: D1Database;
  ACBR_HOST?: string;
  ACBR_PORT?: string | number;
  tenantId?: string;
}

interface StoredAcbrSettings {
  host?: string;
  port?: number;
}

/**
 * Resolve o endpoint do ACBr Monitor: linha `acbr` em settings (override por
 * instalacao) -> env ACBR_HOST/ACBR_PORT -> default localhost:3434.
 */
export function resolveAcbrEndpoint(
  stored: StoredAcbrSettings | null = null,
  fromEnv: { host?: string; port?: string | number } = {}
): AcbrEndpoint {
  const host = stored?.host || fromEnv.host || 'localhost';
  const port = Number(stored?.port) || Number(fromEnv.port) || 3434;

  return { host, port };
}

export class ACBrService {
  private db: D1Database;
  private fromEnv: { host?: string; port?: string | number };
  private tenantId: string;

  constructor(env: AcbrEnv) {
    this.db = env.DB;
    this.fromEnv = { host: env.ACBR_HOST, port: env.ACBR_PORT };
    this.tenantId = env.tenantId ?? 'tenant-default-001';
  }

  public async getSettings(): Promise<AcbrEndpoint> {
    let stored: StoredAcbrSettings | null = null;
    try {
      const row = await this.db
        .prepare("SELECT value FROM settings WHERE key = 'acbr' AND tenant_id = ?")
        .bind(this.tenantId)
        .first<{ value: string }>();
      if (row?.value) {
        // D1 stores JSONB as TEXT; support either already-parsed or string JSON.
        const raw = JSON.parse(row.value);
        stored = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? null);
      }
    } catch {
      // Sem linha/JSON invalido: segue para env/default.
      stored = null;
    }

    return resolveAcbrEndpoint(stored, this.fromEnv);
  }

  async sendCommand(command: string): Promise<string> {
    const { host, port } = await this.getSettings();

    // Transporte: cloudflare:sockets (equivalente ao new net.Socket()).
    const socket = connect({ hostname: host, port });
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    // Timeout de 10s (identico ao backend): rejeita e fecha o socket.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('ACBr Monitor timeout')), 10_000);
    });

    try {
      const opened = socket.opened;
      opened.catch(() => {});
      await Promise.race([opened, timeout]);

      const writer = socket.writable.getWriter();
      try {
        await Promise.race([
          writer.write(encoder.encode(command + '\r\n.\r\n')),
          timeout,
        ]);
      } finally {
        writer.releaseLock();
      }

      let response = '';
      const reader = socket.readable.getReader();
      try {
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
      } finally {
        try { reader.releaseLock(); } catch { /* already released */ }
      }
      throw new Error('ACBr Monitor timeout');
    } finally {
      if (timer) clearTimeout(timer);
      try { (Promise.resolve(socket.close()) as Promise<unknown>).catch(() => {}); }
      catch { /* socket already closed */ }
    }
  }

  async checkStatus(): Promise<ACBrResponse> {
    try {
      const response = await this.sendCommand('NFE.Ativo');
      return {
        success: response.toUpperCase().includes('OK'),
        message: response,
      };
    } catch (error: any) {
      return {
        success: false,
        message: error?.message ?? String(error),
      };
    }
  }

  async createNFe(iniContent: string): Promise<ACBrResponse> {
    try {
      const response = await this.sendCommand(`NFE.CriarEnviarNFe("${iniContent}", 1, "1", "1")`);
      return {
        success: response.toUpperCase().includes('OK'),
        message: response,
      };
    } catch (error: any) {
      return {
        success: false,
        message: error?.message ?? String(error),
      };
    }
  }

  async createNFCe(iniContent: string): Promise<ACBrResponse> {
    try {
      const response = await this.sendCommand(`NFE.CriarEnviarNFe("${iniContent}", 1, "1", "1")`);
      return {
        success: response.toUpperCase().includes('OK'),
        message: response,
      };
    } catch (error: any) {
      return {
        success: false,
        message: error?.message ?? String(error),
      };
    }
  }

  async imprimirDANFE(xmlPath: string): Promise<ACBrResponse> {
    try {
      const response = await this.sendCommand(`NFE.ImprimirDANFE("${xmlPath}")`);
      return {
        success: response.toUpperCase().includes('OK'),
        message: response,
      };
    } catch (error: any) {
      return {
        success: false,
        message: error?.message ?? String(error),
      };
    }
  }
}

export function createAcbrService(env: AcbrEnv): ACBrService {
  return new ACBrService(env);
}
