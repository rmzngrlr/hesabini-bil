import dotenv from 'dotenv';

dotenv.config();

/**
 * GERÇEK ADMİN listesi — gizli yönetim paneline (/api/admin) erişebilen kullanıcılar.
 *
 * DİKKAT — iki ayrı kavram:
 *   - isAdmin  (BU DOSYA): gerçek yönetici. Yalnız profilleri listeleyip silen /admin
 *     panelinin sahibi. Sunucudaki ortam değişkeninden gelir.
 *   - hasVault (DB users.is_admin sütunu): KASA (vault) erişimi. Herkeste açık
 *     (sütun DEFAULT TRUE). Bununla KARIŞTIRILMAMALI.
 *
 * Kimler admin, sunucudaki ortam değişkeni ile belirlenir:
 *   ADMIN_USERNAMES=rgurler            (tek kullanıcı)
 *   ADMIN_USERNAMES=rgurler,ikinci     (virgülle birden fazla)
 * Boş/tanımsızsa HİÇ KİMSE admin değildir (güvenli varsayılan).
 *
 * Yetki, istemcinin iddiasına değil, doğrulanmış JWT'den gelen username'e göre bu
 * listeden türetilir (spoof edilemez; eski tokenlardaki isAdmin iddiasına güvenilmez).
 * Kullanıcı adı eşleşmesi tam/harf-duyarlıdır (DB collation utf8mb4_bin ile tutarlı).
 */
const RAW = process.env.ADMIN_USERNAMES || '';
const SET = new Set(RAW.split(',').map(s => s.trim()).filter(Boolean));

export const isAdminUser = (username: string | undefined | null): boolean =>
  !!username && SET.has(username);

export const adminUsernames = (): string[] => Array.from(SET);
