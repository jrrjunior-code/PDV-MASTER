import { Request, Response, NextFunction } from 'express';
import { validationResult } from 'express-validator';
import jwt from 'jsonwebtoken';
import { queryOne } from '../config/database.js';
import { env } from '../config/env.js';

// Extend Request type to include user
declare global {
    namespace Express {
        interface Request {
            user?: {
                id: string;
                name: string;
                email: string;
                role: 'ADMIN' | 'CASHIER';
            };
        }
    }
}

// JWT authentication middleware
export const authenticate = async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: 'Token de autenticação não fornecido' });

    let decoded: { id: string; version?: number };
    try {
        decoded = jwt.verify(authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader, env.JWT_SECRET, {
            algorithms: ['HS256'],
        }) as typeof decoded;
        if (!decoded?.id || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(decoded.id)) {
            return res.status(401).json({ error: 'Sessão inválida' });
        }
    } catch {
        return res.status(401).json({ error: 'Token inválido ou expirado' });
    }

    try {
        const user = await queryOne(
            'SELECT id, name, email, role, token_version, must_change_password FROM users WHERE id = $1 AND is_active',
            [decoded.id],
        );
        if (!user || user.token_version !== (decoded.version ?? 0)) {
            return res.status(401).json({ error: 'Sessão expirada ou revogada' });
        }
        const isPasswordAction = req.baseUrl.endsWith('/auth') && ['/change-password', '/logout'].includes(req.path);
        if (user.must_change_password && !isPasswordAction) {
            return res.status(403).json({ error: 'Troque a senha inicial antes de continuar.', code: 'PASSWORD_CHANGE_REQUIRED' });
        }
        req.user = { id: user.id, name: user.name, email: user.email, role: user.role };
        next();
    } catch (error) {
        next(error);
    }
};

// Require admin role middleware
export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
        return res.status(401).json({ error: 'Autenticação necessária' });
    }

    if (req.user.role !== 'ADMIN') {
        return res.status(403).json({
            error: 'Acesso negado. Função de administrador necessária.'
        });
    }

    next();
};

// Audit logging middleware
// Relatório item 22: audit_logs existia no schema e nunca recebia INSERT —
// o middleware anterior só fazia console.log. Agora mutações autenticadas
// (POST/PUT/PATCH/DELETE) são persistidas via query, fire-and-forget: a
// auditoria nunca deve quebrar a resposta (mas erros são registrados).
export const auditMiddleware = (req: Request, res: Response, next: NextFunction) => {
    const startTime = Date.now();

    res.on('finish', () => {
        const duration = Date.now() - startTime;
        const clientIP = req.ip || req.socket.remoteAddress || '';
        const userAgent = req.get('User-Agent') || '';

        console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} - User: ${req.user ? `${req.user.name} (${req.user.role})` : 'Anonymous'} - IP: ${clientIP} - ${res.statusCode} - ${duration}ms`);

        const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);

        if (!req.user || !isMutation) return;

        const action = `${req.method} ${req.originalUrl}`.slice(0, 50); // VARCHAR(50)

        // Fire-and-forget: import adiado para não criar ciclo de módulos e
        // para pegar o DATABASE_NAME definido em runtime pelos testes.
        import('../config/database.js')
            .then(({ query }) => query(
                `INSERT INTO audit_logs (user_id, user_role, action, details, ip_address, user_agent, severity)
                 VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'INFO')`,
                [
                    req.user!.id,
                    req.user!.role,
                    action,
                    JSON.stringify({
                        path: req.originalUrl,
                        method: req.method,
                        status: res.statusCode,
                        durationMs: duration
                    }),
                    clientIP.replace(/^::ffff:/, '') || null,
                    userAgent || null
                ]
            ))
            .catch((error) => console.error('Falha ao persistir audit_log:', error?.message || error));
    });

    next();
};

// Validation error handler
export const handleValidationErrors = (req: Request, res: Response, next: NextFunction) => {
    const errors = validationResult(req);

    if (!errors.isEmpty()) {
        return res.status(400).json({
            error: 'Dados inválidos',
            details: errors.array()
        });
    }

    next();
};

// Global error handler
export const errorHandler = (
    err: any,
    req: Request,
    res: Response,
    next: NextFunction
) => {
    void next; // assinatura do Express exige o 4º parâmetro
    console.error('Error:', err);

    // Database connection errors
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND') {
        return res.status(503).json({
            error: 'Erro de conexão com o banco de dados',
            message: 'Serviço temporariamente indisponível'
        });
    }

    // JWT errors
    if (err.name === 'JsonWebTokenError') {
        return res.status(401).json({
            error: 'Token inválido'
        });
    }

    // Validation errors
    if (err.name === 'ValidationError') {
        return res.status(400).json({
            error: 'Dados inválidos',
            details: err.errors
        });
    }

    // Default error
    res.status(500).json({
        error: 'Erro interno do servidor',
        message: process.env.NODE_ENV === 'development' ? err.message : 'Ocorreu um erro inesperado'
    });
};

// 404 handler
export const notFoundHandler = (req: Request, res: Response) => {
    res.status(404).json({
        error: 'Rota não encontrada',
        message: `A rota ${req.method} ${req.path} não existe`
    });
};

// Request logging middleware (simple version)
export const requestLogger = (req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();

    res.on('finish', () => {
        const duration = Date.now() - start;
        console.log(`${req.method} ${req.path} ${res.statusCode} - ${duration}ms`);
    });

    next();
};

// CORS headers middleware (additional cors setup)
export const corsOptions = (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');

    if (req.method === 'OPTIONS') {
        res.sendStatus(200);
    } else {
        next();
    }
};
