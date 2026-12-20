/**
 * CashRegisterDurableObject — Coordenação de Caixa em Tempo Real
 * 
 * Resolve problemas de concorrência no caixa:
 * - Múltiplos terminais tentando abrir/fechar o mesmo caixa
 * - Sincronização de saldo em tempo real (WebSocket)
 * - Prevenção de race conditions em transações simultâneas
 * - Lock distribuído para operações críticas
 * 
 * Uso:
 *   const stub = env.CASH_REGISTER_DO.idFromName(registerId);
 *   const doObj = env.CASH_REGISTER_DO.get(stub);
 *   await doObj.fetch('https://do/lock', { method: 'POST', body: JSON.stringify({ operation: 'sale', amount: 100 }) });
 */

import { DurableObject } from 'cloudflare:workers';

export interface CashRegisterState {
  id: string;
  status: 'CLOSED' | 'OPEN' | 'COUNTING' | 'LOCKED';
  operator_id: string | null;
  opening_balance: number;
  current_balance: number;
  system_calculated: number | null;
  user_counted: number | null;
  difference: number | null;
  opened_at: string | null;
  closed_at: string | null;
  final_count: number | null;
  version: number; // Optimistic locking
  last_transaction_id: string | null;
  pending_transactions: PendingTransaction[];
}

export interface PendingTransaction {
  id: string;
  type: 'SALE' | 'SUPPLY' | 'BLEED' | 'ADJUSTMENT';
  amount: number;
  description: string;
  operator_id: string;
  timestamp: string;
  status: 'pending' | 'committed' | 'rolled_back';
}

export interface WebSocketMessage {
  type: 'balance_update' | 'status_change' | 'transaction_added' | 'lock_acquired' | 'lock_released' | 'error';
  payload: any;
  register_id: string;
  timestamp: string;
}

export class CashRegisterDurableObject extends DurableObject<Env> {
  private state: CashRegisterState;
  private websockets: Set<WebSocket> = new Set();
  private lockHolder: string | null = null;
  private lockTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.state = this.initializeState();
    this.loadState();
  }

  private initializeState(): CashRegisterState {
    return {
      id: '',
      status: 'CLOSED',
      operator_id: null,
      opening_balance: 0,
      current_balance: 0,
      system_calculated: null,
      user_counted: null,
      difference: null,
      opened_at: null,
      closed_at: null,
      final_count: null,
      version: 0,
      last_transaction_id: null,
      pending_transactions: []
    };
  }

  private async loadState() {
    const stored = await this.ctx.storage.get<CashRegisterState>('register_state');
    if (stored) {
      this.state = stored;
    }
  }

  private async saveState() {
    await this.ctx.storage.put('register_state', this.state);
  }

  private broadcast(message: WebSocketMessage) {
    const data = JSON.stringify(message);
    for (const ws of this.websockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    }
  }

  private notifyBalanceUpdate() {
    this.broadcast({
      type: 'balance_update',
      payload: {
        current_balance: this.state.current_balance,
        system_calculated: this.state.system_calculated,
        difference: this.state.difference
      },
      register_id: this.state.id,
      timestamp: new Date().toISOString()
    });
  }

  private notifyStatusChange() {
    this.broadcast({
      type: 'status_change',
      payload: { status: this.state.status, operator_id: this.state.operator_id },
      register_id: this.state.id,
      timestamp: new Date().toISOString()
    });
  }

  private notifyTransactionAdded(tx: PendingTransaction) {
    this.broadcast({
      type: 'transaction_added',
      payload: tx,
      register_id: this.state.id,
      timestamp: new Date().toISOString()
    });
  }

  // ============================================================================
  // HTTP HANDLERS (para operações REST)
  // ============================================================================

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      switch (path) {
        case '/open':
          return this.handleOpen(request);
        case '/close':
          return this.handleClose(request);
        case '/transaction':
          return this.handleTransaction(request);
        case '/lock':
          return this.handleLock(request);
        case '/unlock':
          return this.handleUnlock(request);
        case '/state':
          return this.handleGetState(request);
        case '/websocket':
          return this.handleWebSocket(request);
        default:
          return new Response('Not Found', { status: 404 });
      }
    } catch (error) {
      return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Erro interno' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }

  private async handleOpen(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    
    const { operator_id, opening_balance, description } = await request.json() as { operator_id: string; opening_balance: number; description?: string };
    
    if (this.state.status !== 'CLOSED') {
      return this.errorResponse('Caixa não está fechado', 409);
    }

    const now = new Date().toISOString();
    this.state = {
      ...this.state,
      id: this.ctx.id.toString(),
      status: 'OPEN',
      operator_id,
      opening_balance,
      current_balance: opening_balance,
      system_calculated: opening_balance,
      opened_at: now,
      closed_at: null,
      final_count: null,
      version: this.state.version + 1,
      pending_transactions: []
    };

    // Registra transação de abertura
    const openingTx: PendingTransaction = {
      id: crypto.randomUUID(),
      type: 'ADJUSTMENT', // Usado como OPENING internamente
      amount: opening_balance,
      description: description || 'Abertura de caixa',
      operator_id,
      timestamp: now,
      status: 'committed'
    };
    this.state.last_transaction_id = openingTx.id;

    await this.saveState();
    this.notifyStatusChange();
    this.notifyBalanceUpdate();

    return this.jsonResponse({ success: true, state: this.getPublicState() });
  }

  private async handleClose(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    
    const { operator_id, user_counted, description } = await request.json() as { operator_id: string; user_counted: number; description?: string };
    
    if (this.state.status !== 'OPEN' && this.state.status !== 'COUNTING') {
      return this.errorResponse('Caixa não está aberto', 409);
    }

    if (this.state.operator_id !== operator_id) {
      return this.errorResponse('Apenas o operador que abriu pode fechar', 403);
    }

    const systemCalculated = this.state.current_balance;
    const difference = user_counted - systemCalculated;
    const now = new Date().toISOString();

    // Registra transação de fechamento
    const closingTx: PendingTransaction = {
      id: crypto.randomUUID(),
      type: 'ADJUSTMENT',
      amount: user_counted,
      description: description || 'Fechamento de caixa',
      operator_id,
      timestamp: now,
      status: 'committed'
    };
    this.state.last_transaction_id = closingTx.id;

    this.state = {
      ...this.state,
      status: 'CLOSED',
      closed_at: now,
      final_count: user_counted,
      system_calculated: systemCalculated,
      user_counted,
      difference,
      version: this.state.version + 1
    };

    await this.saveState();
    this.notifyStatusChange();
    this.notifyBalanceUpdate();

    return this.jsonResponse({ success: true, state: this.getPublicState(), closing: closingTx });
  }

  private async handleTransaction(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    
    const { type, amount, description, operator_id } = await request.json() as { type: PendingTransaction['type']; amount: number; description: string; operator_id: string; reference_id?: string };
    
    if (this.state.status !== 'OPEN') {
      return this.errorResponse('Caixa não está aberto', 409);
    }

    if (this.state.operator_id !== operator_id) {
      return this.errorResponse('Apenas o operador do caixa pode registrar transações', 403);
    }

    // Validações de negócio
    if (type === 'BLEED' && amount > this.state.current_balance) {
      return this.errorResponse('Saldo insuficiente para sangria', 400);
    }

    const delta = this.calculateDelta(type, amount);
    const newBalance = this.state.current_balance + delta;

    const now = new Date().toISOString();
    const tx: PendingTransaction = {
      id: crypto.randomUUID(),
      type,
      amount,
      description,
      operator_id,
      timestamp: now,
      status: 'committed'
    };

    this.state = {
      ...this.state,
      current_balance: newBalance,
      system_calculated: newBalance,
      last_transaction_id: tx.id,
      pending_transactions: [...this.state.pending_transactions, tx],
      version: this.state.version + 1
    };

    await this.saveState();
    this.notifyTransactionAdded(tx);
    this.notifyBalanceUpdate();

    return this.jsonResponse({ success: true, transaction: tx, new_balance: newBalance });
  }

  private async handleLock(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    
    const { operator_id, ttl = 30000 } = await request.json() as { operator_id: string; operation?: string; ttl?: number }; // TTL default 30s
    
    if (this.lockHolder && this.lockHolder !== operator_id) {
      return this.errorResponse('Caixa bloqueado por outro operador', 409);
    }

    this.lockHolder = operator_id;
    this.state.status = 'LOCKED';
    this.state.version += 1;

    // Auto-release after TTL
    if (this.lockTimeout) clearTimeout(this.lockTimeout);
    this.lockTimeout = setTimeout(() => {
      if (this.lockHolder === operator_id) {
        this.lockHolder = null;
        this.state.status = 'OPEN';
        this.state.version += 1;
        this.saveState();
        this.broadcast({
          type: 'lock_released',
          payload: { reason: 'timeout', operator_id },
          register_id: this.state.id,
          timestamp: new Date().toISOString()
        });
      }
    }, ttl);

    await this.saveState();
    this.notifyStatusChange();

    return this.jsonResponse({ 
      success: true, 
      lock_id: crypto.randomUUID(),
      expires_at: new Date(Date.now() + ttl).toISOString()
    });
  }

  private async handleUnlock(request: Request): Promise<Response> {
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
    
    const { operator_id } = await request.json() as { operator_id: string };
    
    if (this.lockHolder !== operator_id) {
      return this.errorResponse('Não é o detentor do lock', 403);
    }

    this.lockHolder = null;
    if (this.lockTimeout) {
      clearTimeout(this.lockTimeout);
      this.lockTimeout = null;
    }
    this.state.status = 'OPEN';
    this.state.version += 1;

    await this.saveState();
    this.notifyStatusChange();

    this.broadcast({
      type: 'lock_released',
      payload: { reason: 'manual', operator_id },
      register_id: this.state.id,
      timestamp: new Date().toISOString()
    });

    return this.jsonResponse({ success: true });
  }

  private async handleGetState(_request: Request): Promise<Response> {
    return this.jsonResponse({ state: this.getPublicState() });
  }

  // ============================================================================
  // WEBSOCKET HANDLER
  // ============================================================================

  private async handleWebSocket(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader !== 'websocket') {
      return new Response('Expected WebSocket', { status: 400 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

    server.accept();
    this.websockets.add(server);

    // Envia estado inicial
    server.send(JSON.stringify({
      type: 'initial_state',
      payload: this.getPublicState(),
      register_id: this.state.id,
      timestamp: new Date().toISOString()
    }));

    server.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data as string);
        this.handleWebSocketMessage(server, msg);
      } catch {
        server.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid JSON' } }));
      }
    });

    server.addEventListener('close', () => {
      this.websockets.delete(server);
    });

    server.addEventListener('error', () => {
      this.websockets.delete(server);
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  private handleWebSocketMessage(ws: WebSocket, msg: any) {
    switch (msg.type) {
      case 'ping':
        ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
        break;
      case 'get_state':
        ws.send(JSON.stringify({
          type: 'state',
          payload: this.getPublicState(),
          register_id: this.state.id,
          timestamp: new Date().toISOString()
        }));
        break;
      case 'lock':
        // Handle via HTTP /lock endpoint instead
        break;
      default:
        ws.send(JSON.stringify({ type: 'error', payload: { message: 'Unknown message type' } }));
    }
  }

  // ============================================================================
  // ALARM HANDLER (para auto-close, cleanup, etc.)
  // ============================================================================

  async alarm(): Promise<void> {
    // Auto-close caixas abertos há mais de 24h (configurável)
    if (this.state.status === 'OPEN' && this.state.opened_at) {
      const openedAt = new Date(this.state.opened_at).getTime();
      const now = Date.now();
      const hoursOpen = (now - openedAt) / (1000 * 60 * 60);

      if (hoursOpen >= 24) {
        // Força fechamento com contagem do sistema
        await this.forceClose('Auto-close após 24h');
      }
    }

    // Reagenda alarme para daqui 1 hora
    await this.ctx.storage.setAlarm(Date.now() + 60 * 60 * 1000);
  }

  private async forceClose(reason: string) {
    const now = new Date().toISOString();
    const closingTx: PendingTransaction = {
      id: crypto.randomUUID(),
      type: 'ADJUSTMENT',
      amount: this.state.current_balance,
      description: `Fechamento forçado: ${reason}`,
      operator_id: this.state.operator_id || 'system',
      timestamp: now,
      status: 'committed'
    };

    this.state = {
      ...this.state,
      status: 'CLOSED',
      closed_at: now,
      final_count: this.state.current_balance,
      system_calculated: this.state.current_balance,
      user_counted: this.state.current_balance,
      difference: 0,
      last_transaction_id: closingTx.id,
      version: this.state.version + 1
    };

    await this.saveState();
    this.notifyStatusChange();
    this.notifyBalanceUpdate();
  }

  // ============================================================================
  // HELPERS
  // ============================================================================

  private calculateDelta(type: string, amount: number): number {
    switch (type) {
      case 'SALE':
      case 'SUPPLY':
        return amount;
      case 'BLEED':
        return -amount;
      case 'ADJUSTMENT':
        return amount; // Positivo ou negativo conforme amount
      default:
        return 0;
    }
  }

  private getPublicState() {
    return {
      id: this.state.id,
      status: this.state.status,
      operator_id: this.state.operator_id,
      opening_balance: this.state.opening_balance,
      current_balance: this.state.current_balance,
      system_calculated: this.state.system_calculated,
      user_counted: this.state.user_counted,
      difference: this.state.difference,
      opened_at: this.state.opened_at,
      closed_at: this.state.closed_at,
      final_count: this.state.final_count,
      version: this.state.version,
      last_transaction_id: this.state.last_transaction_id,
      pending_count: this.state.pending_transactions.length
    };
  }

  private jsonResponse(data: any, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  private errorResponse(message: string, status = 400) {
    return new Response(JSON.stringify({ error: message }), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// ============================================================================
// TYPES PARA O WORKER
// ============================================================================

export interface Env {
  CASH_REGISTER_DO: DurableObjectNamespace<CashRegisterDurableObject>;
  DB: D1Database;
  // ... outros bindings
}