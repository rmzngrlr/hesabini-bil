import express, { Response, NextFunction } from 'express';
import { getDb } from '../db';
import { authenticate, AuthRequest } from '../middleware/authMiddleware';
import { isAdminUser } from '../admins';

/**
 * /api/admin — gizli yönetim paneli uç noktaları. Yalnız GERÇEK adminler
 * (ADMIN_USERNAMES env listesi) erişir. Profilleri listeler ve siler;
 * kullanıcıların bütçe VERİSİNİ döndürmez. (Buradaki isAdmin, Kasa'yı açan
 * hasVault ile karıştırılmamalı.)
 */
const router = express.Router();

// Doğrulanmış JWT'deki username'e göre admin kontrolü (istemci iddiasına/eski token
// isAdmin alanına değil — env listesinden yeniden türetilir, spoof edilemez).
const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!isAdminUser(req.user?.username)) {
        return res.status(403).json({ error: 'Bu işlem için yönetici yetkisi gerekir.' });
    }
    next();
};

// GET /api/admin/users — tüm profiller (yalnız meta: ad/avatar/kayıt/admin).
router.get('/users', authenticate, requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
        const db = await getDb();
        const rows = await db.all(
            'SELECT username, avatar, created_at FROM users ORDER BY created_at ASC',
            []
        );
        const users = (rows as any[]).map(u => ({
            username: u.username,
            avatar: u.avatar || null,
            createdAt: u.created_at || null,
            isAdmin: isAdminUser(u.username),
        }));
        res.json(users);
    } catch (error) {
        console.error('Admin kullanıcı listesi hatası:', error);
        res.status(500).json({ error: 'Sunucu hatası oluştu.' });
    }
});

// DELETE /api/admin/users/:username — kullanıcıyı sil. FK ON DELETE CASCADE sayesinde
// budgets / gold_records / push_* kayıtları da otomatik silinir.
router.delete('/users/:username', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
    // Express 5'te req.params.username tipi string | string[]; isAdminUser string ister -> sabitle.
    const target = String(req.params.username);
    try {
        if (target === req.user?.username) {
            return res.status(400).json({ error: 'Kendi hesabınızı buradan silemezsiniz.' });
        }
        if (isAdminUser(target)) {
            return res.status(400).json({ error: 'Bir yöneticiyi buradan silemezsiniz.' });
        }

        const db = await getDb();
        const existing = await db.get('SELECT id FROM users WHERE username = ?', [target]);
        if (!existing) {
            return res.status(404).json({ error: 'Kullanıcı bulunamadı.' });
        }

        await db.run('DELETE FROM users WHERE username = ?', [target]);
        res.status(204).end();
    } catch (error) {
        console.error('Admin kullanıcı silme hatası:', error);
        res.status(500).json({ error: 'Sunucu hatası oluştu.' });
    }
});

export default router;
