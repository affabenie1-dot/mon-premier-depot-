// API de Magichands CI : comptes à code, ventes, suivi des livraisons.
// Le fuseau d'Abidjan est UTC+0 toute l'année : le jour UTC est le jour de la boutique.

const SELLERS = ["Nafolo", "Pamela", "Isabelle", "Alida Vincent", "Remplaçant"];
const PAYMENTS = ["Espèces", "Wave", "Orange Money", "MTN MoMo", "Moov Money", "Carte", "Autre"];
const SESSION_HOURS = 12;
const TRY_WINDOW = 15 * 60_000;
const TRIES_PER_DEVICE = 5;
const TRIES_PER_USER = 30;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('seller','admin')),
    code_hash TEXT, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts (
    key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sales (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL,
    piece TEXT NOT NULL, qty INTEGER NOT NULL, price INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    delivered_on TEXT, deleted_at TEXT, created_at TEXT NOT NULL)`,
  // Un versement par ligne. Celui fait à la vente porte le même identifiant que la vente.
  `CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, day TEXT NOT NULL,
    amount INTEGER NOT NULL, method TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sales_day ON sales (day)`,
  `CREATE INDEX IF NOT EXISTS payments_sale ON payments (sale_id)`,
  `CREATE INDEX IF NOT EXISTS payments_day ON payments (day)`,
];

class Refus extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const today = () => new Date().toISOString().slice(0, 10);
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

async function hashCode(code, salt = randomHex(16)) {
  const key = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
  // Peu d'itérations à cause de la limite de calcul de l'offre gratuite :
  // la vraie protection d'un code court est la limite d'essais dans login().
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 10_000 }, key, 256);
  return `${salt}:${hex(bits)}`;
}

function checkCode(code, role) {
  const min = role === "admin" ? 6 : 4;
  if (typeof code !== "string" || !/^\d+$/.test(code) || code.length < min || code.length > 10)
    throw new Refus(400, `Le code doit avoir entre ${min} et 10 chiffres.`);
  if (/^(\d)\1+$/.test(code) || "01234567890".includes(code) || "9876543210".includes(code))
    throw new Refus(400, "Ce code est trop facile à deviner. Choisis-en un autre.");
  return code;
}

function checkName(name) {
  const clean = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!clean || clean.length > 40) throw new Refus(400, "Écris un nom de 40 caractères maximum.");
  return clean;
}

function checkDay(day) {
  const d = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(day) : null;
  if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== day) throw new Refus(400, "La date n'est pas valable.");
  return day;
}

function checkMethod(method) {
  if (!PAYMENTS.includes(method)) throw new Refus(400, "Choisis le mode de paiement.");
  return method;
}

const checkId = (id) => {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new Refus(400, "Requête non valable.");
  return id;
};

function checkSale(b) {
  const piece = typeof b.piece === "string" ? b.piece.trim().replace(/\s+/g, " ") : "";
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (!piece || piece.length > 80) throw new Refus(400, "Écris le nom de la pièce (80 caractères maximum).");
  if (!Number.isInteger(b.qty) || b.qty < 1 || b.qty > 999) throw new Refus(400, "La quantité doit être entre 1 et 999.");
  if (!Number.isInteger(b.price) || b.price < 0 || b.price > 100_000_000) throw new Refus(400, "Le prix n'est pas valable.");
  const paid = b.paid;
  if (!Number.isInteger(paid) || paid < 0) throw new Refus(400, "Le montant payé n'est pas valable.");
  if (paid > b.qty * b.price) throw new Refus(400, "Le montant payé dépasse le total.");
  if (paid) checkMethod(b.method);
  if (note.length > 200) throw new Refus(400, "La note est trop longue (200 caractères maximum).");
  if (typeof b.delivered !== "boolean") throw new Refus(400, "Indique si la pièce est livrée ou pas.");
  return { piece, qty: b.qty, price: b.price, paid, method: b.method, note, delivered: b.delivered };
}

const cookie = (value, maxAge) =>
  `mh=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

async function openSession(db, userId) {
  const token = randomHex(32);
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()),
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)")
      .bind(await sha256(token), userId, Date.now() + SESSION_HOURS * 3600_000),
  ]);
  return cookie(token, SESSION_HOURS * 3600);
}

const readToken = (req) => /(?:^|;\s*)mh=([0-9a-f]{64})/.exec(req.headers.get("cookie") || "")?.[1];

async function whoIs(db, req) {
  const token = readToken(req);
  if (!token) return null;
  return db.prepare(
    `SELECT u.id, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`)
    .bind(await sha256(token), Date.now()).first();
}

// Compte l'essai avant de vérifier le code, pour que des essais simultanés ne passent pas.
async function countTry(db, key, max) {
  const now = Date.now();
  const row = await db.prepare(
    `INSERT INTO attempts VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at < ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END
     RETURNING count, reset_at`).bind(key, now + TRY_WINDOW, now).first();
  if (row.count > max) {
    const min = Math.max(1, Math.ceil((row.reset_at - now) / 60_000));
    throw new Refus(429, `Trop d'essais. Réessaie dans ${min} min.`);
  }
}

async function login(db, req, b) {
  const user = Number.isInteger(b.id)
    ? await db.prepare("SELECT * FROM users WHERE id = ? AND active = 1").bind(b.id).first() : null;
  if (!user) throw new Refus(400, "Choisis ton nom.");
  if (!user.code_hash) throw new Refus(400, "Ton code n'est pas encore créé. Demande-le à la gestionnaire.");
  const device = `${user.id}|${req.headers.get("cf-connecting-ip") || "local"}`;
  await countTry(db, device, TRIES_PER_DEVICE);
  await countTry(db, `${user.id}`, TRIES_PER_USER);
  const given = typeof b.code === "string" ? b.code.slice(0, 20) : "";
  if (await hashCode(given, user.code_hash.split(":")[0]) !== user.code_hash)
    throw new Refus(401, "Ce n'est pas le bon code.");
  await db.batch([
    db.prepare("DELETE FROM attempts WHERE key = ?").bind(device),
    db.prepare("UPDATE attempts SET count = count - 1 WHERE key = ?").bind(`${user.id}`),
  ]);
  return openSession(db, user.id);
}

async function setup(db, b) {
  const name = checkName(b.name);
  const hash = await hashCode(checkCode(b.code, "admin"));
  if (SELLERS.some((s) => s.toLowerCase() === name.toLowerCase()))
    throw new Refus(400, "Ce nom est déjà celui d'une vendeuse.");
  const admin = await db.prepare(
    `INSERT INTO users (name, role, code_hash) SELECT ?, 'admin', ?
     WHERE NOT EXISTS (SELECT 1 FROM users) RETURNING id`).bind(name, hash).first();
  if (!admin) throw new Refus(409, "Le site est déjà configuré.");
  await db.batch(SELLERS.map((s) => db.prepare("INSERT INTO users (name, role) VALUES (?, 'seller')").bind(s)));
  return openSession(db, admin.id);
}

const SALE = `SELECT s.id, s.user_id AS userId, u.name AS seller, s.day, s.piece, s.qty, s.price,
  s.note, s.delivered_on AS deliveredOn, s.deleted_at IS NOT NULL AS deleted,
  (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE sale_id = s.id) AS paid,
  COALESCE(f.amount, 0) AS firstPaid, f.method AS firstMethod
  FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN payments f ON f.id = s.id`;

async function listSales(db, me, q) {
  const from = checkDay(q.get("from") || today());
  const to = checkDay(q.get("to") || today());
  const own = me.role === "seller" ? me.id : null;
  const [sales, pending, received, pieces] = await db.batch([
    db.prepare(`${SALE} WHERE s.day BETWEEN ?1 AND ?2 AND (?3 IS NULL OR (s.user_id = ?3 AND s.deleted_at IS NULL))
      ORDER BY s.day DESC, s.created_at DESC`).bind(from, to, own),
    db.prepare(`SELECT * FROM (${SALE} WHERE s.deleted_at IS NULL AND (?1 IS NULL OR s.user_id = ?1)
      ORDER BY s.day, s.created_at) WHERE deliveredOn IS NULL OR paid < qty * price`).bind(own),
    db.prepare(`SELECT p.day, p.amount, p.method, s.user_id AS userId, s.day AS saleDay
      FROM payments p JOIN sales s ON s.id = p.sale_id
      WHERE p.day BETWEEN ?1 AND ?2 AND s.deleted_at IS NULL AND (?3 IS NULL OR s.user_id = ?3)`).bind(from, to, own),
    db.prepare("SELECT piece FROM sales WHERE deleted_at IS NULL GROUP BY piece ORDER BY MAX(created_at) DESC LIMIT 200"),
  ]);
  return { today: today(), sales: sales.results, pending: pending.results, received: received.results, pieces: pieces.results.map((p) => p.piece) };
}

async function addSale(db, me, b) {
  const s = checkSale(b);
  checkId(b.id);
  let userId = me.id, day = today();
  if (me.role === "admin") {
    day = checkDay(b.day);
    if (day > today()) throw new Refus(400, "La date ne peut pas être dans le futur.");
    const seller = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'seller'").bind(b.userId ?? null).first();
    if (!seller) throw new Refus(400, "Choisis la vendeuse.");
    userId = seller.id;
  }
  // L'identifiant vient du téléphone : renvoyer deux fois la même vente n'en crée qu'une.
  const now = new Date().toISOString();
  const known = await db.prepare("SELECT 1 FROM sales WHERE id = ?").bind(b.id).first();
  if (known) return;
  const steps = [db.prepare(
    `INSERT INTO sales (id, user_id, day, piece, qty, price, note, delivered_on, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(b.id, userId, day, s.piece, s.qty, s.price, s.note, s.delivered ? today() : null, now)];
  if (s.paid) steps.push(db.prepare("INSERT INTO payments VALUES (?1, ?1, ?2, ?3, ?4, ?5)")
    .bind(b.id, day, s.paid, s.method, now));
  await db.batch(steps);
}

async function changeSale(db, me, id, action, b) {
  const sale = await db.prepare("SELECT * FROM sales WHERE id = ? AND deleted_at IS NULL").bind(id).first();
  if (!sale || (me.role === "seller" && sale.user_id !== me.id)) throw new Refus(404, "Cette vente n'existe plus.");

  if (action === "delivered") {
    if (typeof b.delivered !== "boolean") throw new Refus(400, "Indique si la pièce est livrée ou pas.");
    await db.prepare("UPDATE sales SET delivered_on = CASE WHEN ?1 THEN COALESCE(delivered_on, ?2) END WHERE id = ?3")
      .bind(b.delivered ? 1 : 0, today(), id).run();
    return;
  }
  if (action === "pay") {
    if (!Number.isInteger(b.amount) || b.amount < 1) throw new Refus(400, "Écris le montant reçu.");
    if (checkId(b.id) === id) throw new Refus(400, "Requête non valable.");
    if (await db.prepare("SELECT 1 FROM payments WHERE id = ?").bind(b.id).first()) return;
    // Le reste est vérifié dans l'insertion : deux versements simultanés ne le dépassent pas.
    const { meta } = await db.prepare(
      `INSERT INTO payments SELECT ?1, s.id, ?2, ?3, ?4, ?5 FROM sales s WHERE s.id = ?6 AND ?3 <=
       s.qty * s.price - (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE sale_id = s.id)`)
      .bind(b.id, today(), b.amount, checkMethod(b.method), new Date().toISOString(), id).run();
    if (!meta.changes) throw new Refus(400, "Ce montant dépasse le reste à payer.");
    return;
  }
  if (action === "unpay") {
    const p = await db.prepare("SELECT * FROM payments WHERE id = ? AND sale_id = ? AND id <> sale_id")
      .bind(b.id ?? null, id).first();
    if (!p) throw new Refus(404, "Ce versement n'existe plus.");
    if (me.role === "seller" && p.day !== today())
      throw new Refus(403, "Ce versement date d'un autre jour. Demande à la gestionnaire de corriger.");
    await db.prepare("DELETE FROM payments WHERE id = ?").bind(p.id).run();
    return;
  }
  if (me.role === "seller" && sale.day !== today())
    throw new Refus(403, "Cette journée est terminée. Demande à la gestionnaire de corriger.");
  if (action === "delete") {
    await db.prepare("UPDATE sales SET deleted_at = ? WHERE id = ?").bind(new Date().toISOString(), id).run();
    return;
  }
  const s = checkSale(b);
  const later = await db.prepare("SELECT COALESCE(SUM(amount), 0) AS t FROM payments WHERE sale_id = ?1 AND id <> ?1")
    .bind(id).first();
  if (s.paid + later.t > s.qty * s.price)
    throw new Refus(400, "Avec les versements déjà reçus, le montant payé dépasse le total.");
  await db.batch([
    db.prepare(
      `UPDATE sales SET piece = ?1, qty = ?2, price = ?3, note = ?4,
       delivered_on = CASE WHEN ?5 THEN COALESCE(delivered_on, ?6) END WHERE id = ?7`)
      .bind(s.piece, s.qty, s.price, s.note, s.delivered ? 1 : 0, today(), id),
    db.prepare("DELETE FROM payments WHERE id = ?").bind(id),
    ...(s.paid ? [db.prepare("INSERT INTO payments VALUES (?1, ?1, ?2, ?3, ?4, ?5)")
      .bind(id, sale.day, s.paid, s.method, sale.created_at)] : []),
  ]);
}

async function listPayments(db, me, id) {
  const { results } = await db.prepare(
    `SELECT p.id, p.day, p.amount, p.method, p.id = p.sale_id AS first FROM payments p JOIN sales s ON s.id = p.sale_id
     WHERE s.id = ?1 AND s.deleted_at IS NULL AND (?2 IS NULL OR s.user_id = ?2) ORDER BY p.created_at`)
    .bind(id, me.role === "seller" ? me.id : null).all();
  return results;
}

async function saveUser(db, me, id, b) {
  const name = checkName(b.name);
  const taken = await db.prepare("SELECT id FROM users WHERE name = ? AND id IS NOT ?").bind(name, id).first();
  if (taken) throw new Refus(409, "Ce nom existe déjà.");
  if (id === null) {
    const role = b.role === "admin" ? "admin" : "seller";
    await db.prepare("INSERT INTO users (name, role, code_hash) VALUES (?, ?, ?)")
      .bind(name, role, await hashCode(checkCode(b.code, role))).run();
    return;
  }
  const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
  if (!user) throw new Refus(404, "Cette personne n'existe pas.");
  if (id === me.id && b.active === false) throw new Refus(400, "Tu ne peux pas désactiver ton propre accès.");
  const hash = b.code ? await hashCode(checkCode(b.code, user.role)) : user.code_hash;
  const active = b.active === false ? 0 : 1;
  const steps = [db.prepare("UPDATE users SET name = ?, code_hash = ?, active = ? WHERE id = ?").bind(name, hash, active, id)];
  // Un nouveau code ou un accès coupé déconnecte tout de suite la personne.
  if ((b.code && id !== me.id) || !active) steps.push(db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id));
  if (b.code) steps.push(db.prepare("DELETE FROM attempts WHERE key = ?1 OR key LIKE ?1 || '|%'").bind(`${id}`));
  await db.batch(steps);
}

async function route(req, db) {
  const url = new URL(req.url);
  const [, , what, id, action] = url.pathname.split("/");
  const op = `${req.method} ${what}`;
  let b = {};
  if (req.method !== "GET") {
    if (!(req.headers.get("content-type") || "").startsWith("application/json")) throw new Refus(415, "Requête non valable.");
    b = await req.json().catch(() => null);
    if (!b || typeof b !== "object") throw new Refus(400, "Requête non valable.");
  }

  if (op === "POST setup") return [{ ok: true }, await setup(db, b)];
  if (op === "POST login") return [{ ok: true }, await login(db, req, b)];
  const me = await whoIs(db, req);
  if (op === "GET state") {
    const { results } = await db.prepare("SELECT id, name, role FROM users WHERE active = 1 ORDER BY role DESC, id").all();
    return [{ setup: !results.length, people: results, me, today: today(), payments: PAYMENTS }];
  }
  if (!me) throw new Refus(401, "Ta session est terminée. Entre ton code à nouveau.");
  if (op === "POST logout") {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(readToken(req))).run();
    return [{ ok: true }, cookie("", 0)];
  }
  if (op === "POST sales") return [{ ok: true }, await addSale(db, me, b)];
  if (op === "GET sales" && id) return [{ payments: await listPayments(db, me, id) }];
  if (op === "GET sales") return [await listSales(db, me, url.searchParams)];
  if (op === "PUT sales" && id && ["delivered", "pay", "unpay", undefined].includes(action)) {
    await changeSale(db, me, id, action || "edit", b);
    return [{ ok: true }];
  }
  if (op === "DELETE sales" && id) { await changeSale(db, me, id, "delete", b); return [{ ok: true }]; }

  if (what === "users") {
    if (me.role !== "admin") throw new Refus(403, "Réservé à la gestionnaire.");
    if (op === "GET users") {
      const { results } = await db.prepare(
        "SELECT id, name, role, active, code_hash IS NOT NULL AS hasCode FROM users ORDER BY role DESC, id").all();
      return [{ users: results }];
    }
    if (op === "POST users") { await saveUser(db, me, null, b); return [{ ok: true }]; }
    if (op === "PUT users" && /^\d+$/.test(id || "")) { await saveUser(db, me, Number(id), b); return [{ ok: true }]; }
  }
  throw new Refus(404, "Introuvable.");
}

let ready;
export default {
  async fetch(req, env) {
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    try {
      ready ??= env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
      await ready;
      const [body, setCookie] = await route(req, env.DB);
      if (setCookie) headers["set-cookie"] = setCookie;
      return new Response(JSON.stringify(body), { headers });
    } catch (e) {
      if (!(e instanceof Refus)) console.error(e);
      return new Response(
        JSON.stringify({ error: e instanceof Refus ? e.message : "Problème sur le site. Réessaie dans un instant." }),
        { status: e.status || 500, headers });
    }
  },
};
