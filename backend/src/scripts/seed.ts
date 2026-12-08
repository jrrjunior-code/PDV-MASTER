import { query, queryOne } from '../config/database';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';

const DEFAULT_ADMIN_EMAIL = 'admin@pdvmaster.br';

/**
 * Cria o admin no primeiro boot (relatório item 9).
 *
 * - Nunca semeia senha default conhecida: a senha vem de ADMIN_INITIAL_PASSWORD
 *   (env); sem env, uma senha aleatória é gerada e impressa uma única vez.
 * - Nunca reseta a senha de um admin já existente (o antigo "normalize"
 *   regravava admin123 a cada seed, reabrindo a brecha).
 * - must_change_password = true obriga a troca no primeiro acesso; a flag é
 *   limpa por /auth/change-password.
 */
async function ensureDefaultAdmin() {
    const existingUser = await queryOne(
        'SELECT id, password_hash, name, role, is_active FROM users WHERE email = $1',
        [DEFAULT_ADMIN_EMAIL]
    );

    if (existingUser) {
        // Admin já existe: nenhuma escrita em password_hash.
        console.log('✅ Default admin already present (password untouched)');
        return;
    }

    let initialPassword = process.env.ADMIN_INITIAL_PASSWORD;
    let generated = false;

    if (!initialPassword) {
        if (process.env.NODE_ENV === 'production') {
            throw new Error(
                'ADMIN_INITIAL_PASSWORD is required in production to create the first admin'
            );
        }
        initialPassword = crypto.randomBytes(18).toString('base64url');
        generated = true;
    }

    const passwordHash = await bcrypt.hash(initialPassword, 12);

    await query(`
        INSERT INTO users (name, email, password_hash, role, is_active, must_change_password)
        VALUES ($1, $2, $3, $4, $5, true)
    `, ['Administrador', DEFAULT_ADMIN_EMAIL, passwordHash, 'ADMIN', true]);

    if (generated) {
        console.log('⚠️  ADMIN_INITIAL_PASSWORD not set — generated a one-time admin password:');
        console.log(`   ${DEFAULT_ADMIN_EMAIL} / ${initialPassword}`);
        console.log('   (change it at first login; the value is not stored anywhere else)');
    } else {
        console.log('✅ Default admin created from ADMIN_INITIAL_PASSWORD');
    }
}

async function seed() {
    console.log('🌱 Starting database seed...');

    try {
        await ensureDefaultAdmin();

        // Create some sample products
        const products = [
            { code: '001', name: 'Coca Cola 2L', price: 10.00, stock: 100 },
            { code: '002', name: 'Arroz 5kg', price: 25.00, stock: 50 },
            { code: '003', name: 'Feijão 1kg', price: 8.00, stock: 80 },
        ];

        for (const p of products) {
            await query(`
                INSERT INTO products (code, name, price, stock, is_active)
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (code) DO NOTHING
            `, [p.code, p.name, p.price, p.stock, true]);
        }

        console.log('✅ Sample products created');

        console.log('🎉 Seed completed successfully!');
        return { success: true, message: 'Seed completed' };
    } catch (error) {
        console.error('❌ Seed failed:', error);
        throw error;
    }
}

if (require.main === module) {
    seed();
}

export { seed };
