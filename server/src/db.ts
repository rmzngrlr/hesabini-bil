import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

let adapterInstance: any = null;

export const getDb = async () => {
    if (adapterInstance) {
        return adapterInstance;
    }

    const pool = mysql.createPool({
        host: process.env.DB_HOST || '127.0.0.1',
        port: parseInt(process.env.DB_PORT || '3306'),
        user: process.env.DB_USER || 'budget_user',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'hesabini_bil',
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        dateStrings: true
    });

    // Initialize schema
    const connection = await pool.getConnection();
    try {
        await connection.query(`
            CREATE TABLE IF NOT EXISTS users (
                id INT AUTO_INCREMENT PRIMARY KEY,
                username VARCHAR(255) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                security_question VARCHAR(255),
                security_answer_hash VARCHAR(255),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        await connection.query(`
            CREATE TABLE IF NOT EXISTS budgets (
                user_id INT PRIMARY KEY,
                data LONGTEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // Check if is_admin and vault_order columns exist
        const [userColumns] = await connection.query<mysql.RowDataPacket[]>(`
            SELECT COLUMN_NAME
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_NAME = 'users' AND COLUMN_NAME IN ('is_admin', 'vault_order', 'avatar') AND TABLE_SCHEMA = DATABASE()
        `);

        const uColumnNames = userColumns.map((col: any) => col.COLUMN_NAME);

        if (!uColumnNames.includes('is_admin')) {
            await connection.query(`
                ALTER TABLE users
                ADD COLUMN is_admin BOOLEAN DEFAULT TRUE;
            `);
        }

        // Eski kurulumlarda is_admin kolonu DEFAULT FALSE ile olusturulmustu (f75f6e9). Sonradan
        // Kasa HERKESE acildi (hasVault = is_admin; gercek admin env ADMIN_USERNAMES'ten gelir),
        // migration DEFAULT TRUE'ya cevrildi AMA "ADD COLUMN ... DEFAULT TRUE" yalnizca kolon YOKKEN
        // calisir; kolon zaten var oldugundan eski FALSE default kaldi. Sonuc: yeni kullanicida
        // is_admin=0 -> login/profile'da hasVault=false -> Kasa (altin dahil) yuklenmezdi.
        // Kolon default'unu ve FALSE/NULL kalmis mevcut satirlari TRUE'ya cek (idempotent, zararsiz).
        try {
            await connection.query(`ALTER TABLE users ALTER COLUMN is_admin SET DEFAULT TRUE`);
            await connection.query(`UPDATE users SET is_admin = TRUE WHERE is_admin IS NULL OR is_admin = FALSE`);
        } catch (e) {
            console.error('is_admin (hasVault) default/backfill migration basarisiz:', e);
        }

        if (!uColumnNames.includes('vault_order')) {
            await connection.query(`
                ALTER TABLE users
                ADD COLUMN vault_order TEXT DEFAULT NULL;
            `);
        }

        if (!uColumnNames.includes('avatar')) {
            await connection.query(`
                ALTER TABLE users
                ADD COLUMN avatar MEDIUMTEXT DEFAULT NULL;
            `);
        }

        // Kullanici adi buyuk/kucuk harf DUYARLI olsun (utf8mb4_bin = byte-exact eslesme).
        // Boylece "Ahmet" ile "ahmet" farkli kullanicilardir ve giriste tam eslesme gerekir.
        const [unameCol] = await connection.query<mysql.RowDataPacket[]>(`
            SELECT COLLATION_NAME
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_NAME = 'users' AND COLUMN_NAME = 'username' AND TABLE_SCHEMA = DATABASE()
        `);
        if (unameCol[0] && unameCol[0].COLLATION_NAME !== 'utf8mb4_bin') {
            await connection.query(`
                ALTER TABLE users
                MODIFY username VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL
            `);
        }

        await connection.query(`
            CREATE TABLE IF NOT EXISTS gold_records (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                record_date DATE NOT NULL,
                owner VARCHAR(255) NOT NULL,
                gold_type VARCHAR(255) NOT NULL,
                amount DECIMAL(10, 4) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // Check if note column exists in gold_records
        const [grColumns] = await connection.query<mysql.RowDataPacket[]>(`
            SELECT COLUMN_NAME
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_NAME = 'gold_records' AND COLUMN_NAME IN ('note', 'transaction_type') AND TABLE_SCHEMA = DATABASE()
        `);

        const columnNames = grColumns.map((col: any) => col.COLUMN_NAME);

        if (!columnNames.includes('note')) {
            await connection.query(`
                ALTER TABLE gold_records
                ADD COLUMN note VARCHAR(1000) DEFAULT NULL;
            `);
        }

        if (!columnNames.includes('transaction_type')) {
            await connection.query(`
                ALTER TABLE gold_records
                ADD COLUMN transaction_type VARCHAR(50) DEFAULT 'Birikim';
            `);
        }

        // Altin emaneti (baska kullaniciya): owner_user_id = altinin gercek sahibi (kabul
        // edilince onun toplamina sayilir), owner_status = 'pending' | 'accepted' | 'rejected'.
        // Ikisi de NULL => bugunku davranis: kayit ekleyene (user_id) aittir.
        const [grOwnerCols] = await connection.query<mysql.RowDataPacket[]>(`
            SELECT COLUMN_NAME
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_NAME = 'gold_records' AND COLUMN_NAME IN ('owner_user_id', 'owner_status') AND TABLE_SCHEMA = DATABASE()
        `);
        const grOwnerColNames = grOwnerCols.map((col: any) => col.COLUMN_NAME);
        if (!grOwnerColNames.includes('owner_user_id')) {
            await connection.query(`
                ALTER TABLE gold_records
                ADD COLUMN owner_user_id INT DEFAULT NULL;
            `);
        }
        if (!grOwnerColNames.includes('owner_status')) {
            await connection.query(`
                ALTER TABLE gold_records
                ADD COLUMN owner_status VARCHAR(20) DEFAULT NULL;
            `);
        }

        // Migrate old transaction types to new naming convention
        await connection.query(`
            UPDATE gold_records
            SET transaction_type = 'Birikim'
            WHERE transaction_type = 'Giriş' OR transaction_type IS NULL;
        `);

        await connection.query(`
            UPDATE gold_records
            SET transaction_type = 'Düğün Hediyesi / Takı'
            WHERE transaction_type IN ('Çıkış', 'Düğün Hediyesi');
        `);

        // --- Web Push bildirimleri ---
        // VAPID anahtarları (sıfır-konfig): ilk açılışta üretilip buraya yazılır.
        // public_key gizli değil; private_key yalnız sunucuda kalır.
        await connection.query(`
            CREATE TABLE IF NOT EXISTS push_config (
                id INT PRIMARY KEY,
                public_key VARCHAR(255) NOT NULL,
                private_key VARCHAR(255) NOT NULL,
                subject VARCHAR(255) DEFAULT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // Tarayıcı/cihaz push abonelikleri (bir kullanıcının birden çok cihazı olabilir).
        await connection.query(`
            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                endpoint VARCHAR(512) NOT NULL,
                p256dh VARCHAR(255) NOT NULL,
                auth VARCHAR(255) NOT NULL,
                user_agent VARCHAR(255) DEFAULT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uniq_endpoint (endpoint(191)),
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // Zamanlanmış hatırlatıcılar (istemci hesaplar, sunucu vadesi gelince push atar).
        // fire_at / sent_at = epoch ms (BIGINT); kullanıcı+anahtar benzersiz (upsert).
        await connection.query(`
            CREATE TABLE IF NOT EXISTS push_reminders (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                reminder_key VARCHAR(191) NOT NULL,
                title VARCHAR(255) NOT NULL,
                body VARCHAR(500) NOT NULL,
                url VARCHAR(255) DEFAULT '/',
                fire_at BIGINT NOT NULL,
                sent_at BIGINT DEFAULT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uniq_user_key (user_id, reminder_key),
                KEY idx_due (sent_at, fire_at),
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

    } finally {
        connection.release();
    }

    // Return an adapter object that mimics the sqlite API
    // so we don't have to rewrite all our route controllers immediately.
    adapterInstance = {
        get: async (sql: string, params: any[] = []) => {
            const [rows] = await pool.execute<mysql.RowDataPacket[]>(sql, params);
            return rows.length > 0 ? rows[0] : undefined;
        },
        all: async (sql: string, params: any[] = []) => {
            const [rows] = await pool.execute<mysql.RowDataPacket[]>(sql, params);
            return rows;
        },
        run: async (sql: string, params: any[] = []) => {
            const [result] = await pool.execute<mysql.ResultSetHeader>(sql, params);
            return {
                lastID: result.insertId,
                changes: result.affectedRows
            };
        },
        // We will need the raw pool for migration scripts
        _pool: pool
    };
    return adapterInstance;
};
