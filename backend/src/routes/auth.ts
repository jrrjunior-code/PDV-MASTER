import express, { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { body } from 'express-validator';
import { authenticate } from '../middleware/index.js';
import { queryOne } from '../config/database.js';
import { env } from '../config/env.js';
import { handleValidationErrors } from '../middleware/index.js';

const router = express.Router();

// Login route
router.post('/login', [
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 4 })
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { email, password } = req.body;

        // Get user from database
        const user = await queryOne(
            'SELECT id, name, email, password_hash, role, is_active, must_change_password, token_version FROM users WHERE email = $1',
            [email]
        );

        if (!user || !user.is_active) {
            return res.status(401).json({ error: 'Usuário ou senha inválidos' });
        }

        // Verify password
        const isValidPassword = await bcrypt.compare(password, user.password_hash);
        if (!isValidPassword) {
            return res.status(401).json({ error: 'Usuário ou senha inválidos' });
        }

        // Generate JWT token
        const token = jwt.sign({
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            version: user.token_version,
        }, env.JWT_SECRET, {
            expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn']
        });

        // Return user data (without sensitive info)
        res.json({
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role,
                // Admin criado no primeiro boot precisa trocar a senha (item 9)
                mustChangePassword: user.must_change_password === true
            },
            token
        });

    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ error: 'Erro interno ao fazer login' });
    }
});

// Get current user profile
router.get('/profile', authenticate, async (req: Request, res: Response) => {
    try {
        const user = await queryOne(
            'SELECT id, name, email, role, created_at FROM users WHERE id = $1',
            [req.user!.id]
        );

        if (!user) {
            return res.status(404).json({ error: 'Usuário não encontrado' });
        }

        res.json({ user });
    } catch (error) {
        console.error('Profile error:', error);
        res.status(500).json({ error: 'Erro ao buscar perfil' });
    }
});

// Change password
router.post('/change-password', [
    authenticate,
    body('currentPassword').isLength({ min: 4 }),
    body('newPassword').isLength({ min: 8 }),
    body('confirmPassword').custom((value, { req }) => {
        if (value !== req.body.newPassword) {
            throw new Error('Senhas não conferem');
        }
        return true;
    })
], handleValidationErrors, async (req: Request, res: Response) => {
    try {
        const { currentPassword, newPassword } = req.body;

        // Get current user password
        const user = await queryOne(
            'SELECT password_hash FROM users WHERE id = $1',
            [req.user!.id]
        );

        if (!user) {
            return res.status(404).json({ error: 'Usuário não encontrado' });
        }

        // Verify current password
        const isValidCurrentPassword = await bcrypt.compare(currentPassword, user.password_hash);
        if (!isValidCurrentPassword) {
            return res.status(400).json({ error: 'Senha atual incorreta' });
        }

        // Hash new password
        const hashedPassword = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);

        // Update password (limpa a flag de troca obrigatória do primeiro acesso)
        await queryOne(
            'UPDATE users SET password_hash = $1, must_change_password = false, token_version = token_version + 1, updated_at = NOW() WHERE id = $2',
            [hashedPassword, req.user!.id]
        );

        res.json({ message: 'Senha alterada com sucesso' });

    } catch (error) {
        console.error('Change password error:', error);
        res.status(500).json({ error: 'Erro ao alterar senha' });
    }
});

// Logout (for blacklisting tokens if needed - simple version just returns ok)
router.post('/logout', authenticate, async (req: Request, res: Response, next) => {
    try {
        await queryOne('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [req.user!.id]);
        res.json({ message: 'Logout realizado com sucesso' });
    } catch (error) {
        next(error);
    }
});

// Validate token
router.get('/validate', authenticate, (req: Request, res: Response) => {
    res.json({
        valid: true,
        user: req.user
    });
});

export { router as authRoutes };
