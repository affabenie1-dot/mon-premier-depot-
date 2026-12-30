// Lance le vrai serveur sur une base vide et vérifie les règles d'accès.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { unstable_dev } from "wrangler";

const dir = mkdtempSync(join(tmpdir(), "mh-"));
const w = await unstable_dev("src/index.js", {
  config: "wrangler.jsonc", persistTo: dir, logLevel: "error",
  experimental: { disableExperimentalWarning: true, testMode: false },
});
const call = async (cookie, method, path, body) => {
  const r = await w.fetch(`/api/${path}`, {
    method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, cookie: r.headers.get("set-cookie")?.split(";")[0], ...(await r.json()) };
};
const sale = (x) => ({ id: randomUUID(), piece: "Chemise", qty: 2, price: 25000, paid: 50000, method: "Wave", note: "", delivered: false, ...x });

try {
  assert.equal((await call(null, "GET", "state")).setup, true);
  assert.equal((await call(null, "POST", "setup", { name: "Chef", code: "111111" })).status, 400);
  const both = await Promise.all([1, 2].map((n) => call(null, "POST", "setup", { name: `Chef${n}`, code: "482915" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], "un seul premier accès");
  const admin = both.find((r) => r.status === 200).cookie;

  const { people } = await call(null, "GET", "state");
  const [naf, pam] = ["Nafolo", "Pamela"].map((n) => people.find((p) => p.name === n));
  assert.equal(people.length, 6);
  assert.equal((await call(null, "POST", "login", { id: naf.id, code: "" })).status, 400, "pas de code, pas d'entrée");
  await call(admin, "PUT", `users/${naf.id}`, { name: "Nafolo", code: "4827", active: true });
  await call(admin, "PUT", `users/${pam.id}`, { name: "Pamela", code: "5938", active: true });
  const n = (await call(null, "POST", "login", { id: naf.id, code: "4827" })).cookie;
  const p = (await call(null, "POST", "login", { id: pam.id, code: "5938" })).cookie;

  assert.equal((await call(null, "GET", "sales")).status, 401);
  assert.equal((await call(n, "GET", "users")).status, 403);
  assert.equal((await call(n, "PUT", `users/${naf.id}`, { name: "x", code: "9999" })).status, 403);

  const s = sale({ userId: pam.id, day: "2020-01-01" });
  assert.equal((await call(n, "POST", "sales", s)).status, 200);
  await call(n, "POST", "sales", s);
  let mine = await call(n, "GET", "sales");
  assert.equal(mine.sales.length, 1, "double envoi = une vente");
  assert.equal(mine.sales[0].userId, naf.id, "une vendeuse ne vend que pour elle");
  assert.equal(mine.sales[0].day, mine.today);
  for (const bad of [{ qty: 0 }, { price: -1 }, { price: 1.5 }, { method: "x" }, { paid: 50001 }, { paid: -1 }, { piece: " " }, { delivered: null }])
    assert.equal((await call(n, "POST", "sales", sale(bad))).status, 400, JSON.stringify(bad));

  assert.equal((await call(p, "GET", "sales")).sales.length, 0);
  assert.equal((await call(p, "PUT", `sales/${s.id}`, s)).status, 404);
  assert.equal((await call(p, "DELETE", `sales/${s.id}`, {})).status, 404);

  const old = sale({ userId: naf.id, day: "2026-01-02" });
  assert.equal((await call(n, "POST", "sales", sale())).status, 200);
  assert.equal((await call(admin, "POST", "sales", old)).status, 200);
  assert.equal((await call(n, "PUT", `sales/${old.id}`, old)).status, 403, "journée passée bloquée");
  assert.equal((await call(n, "DELETE", `sales/${old.id}`, {})).status, 403);
  assert.equal((await call(n, "PUT", `sales/${old.id}/delivered`, { delivered: true })).status, 200);
  assert.equal((await call(admin, "PUT", `sales/${old.id}`, { ...old, price: 30000, delivered: true })).status, 200);
  assert.equal((await call(admin, "GET", "sales?from=2026-01-02&to=2026-01-02")).sales[0].price, 30000);
  assert.equal((await call(admin, "GET", "sales?from=2026-02-31")).status, 400);

  // Acompte et reste à payer
  const dep = sale({ userId: naf.id, day: "2026-01-02", qty: 1, paid: 10000, delivered: true });
  await call(admin, "POST", "sales", dep);
  const row = async () => (await call(admin, "GET", "sales?from=2026-01-02&to=2026-01-02")).sales.find((x) => x.id === dep.id);
  assert.equal((await row()).paid, 10000);
  assert.ok((await call(n, "GET", "sales")).pending.some((x) => x.id === dep.id), "reste à payer = à suivre");
  const pay = (who, amount, id = randomUUID()) => call(who, "PUT", `sales/${dep.id}/pay`, { id, amount, method: "Espèces" });
  assert.equal((await pay(p, 100)).status, 404);
  assert.equal((await pay(n, 15001)).status, 400);
  const pid = randomUUID();
  assert.equal((await pay(n, 5000, pid)).status, 200, "la vendeuse encaisse un reste d'un autre jour");
  await pay(n, 5000, pid);
  assert.equal((await row()).paid, 15000, "double envoi = un versement");
  const got = (await call(n, "GET", "sales")).received.filter((x) => x.saleDay === "2026-01-02");
  assert.deepEqual(got.map((x) => x.amount), [5000], "compté le jour où l'argent est reçu");
  assert.equal((await call(admin, "PUT", `sales/${dep.id}`, { ...dep, price: 12000 })).status, 400);
  assert.equal((await call(admin, "PUT", `sales/${dep.id}`, { ...dep, paid: 0 })).status, 200);
  assert.equal((await row()).paid, 5000);
  assert.equal((await call(p, "GET", `sales/${dep.id}`)).payments.length, 0);
  assert.equal((await call(n, "PUT", `sales/${dep.id}/unpay`, { id: pid })).status, 200);
  assert.equal((await pay(n, 25000)).status, 200);
  assert.ok(!(await call(n, "GET", "sales")).pending.some((x) => x.id === dep.id), "tout payé et livré = plus à suivre");

  await call(n, "DELETE", `sales/${s.id}`, {});
  assert.equal((await call(n, "GET", "sales")).sales.length, 1);
  assert.equal((await call(admin, "GET", "sales")).sales.filter((x) => x.deleted).length, 1, "l'admin voit la suppression");

  const tries = [];
  for (let i = 0; i < 6; i++) tries.push((await call(null, "POST", "login", { id: pam.id, code: "0001" })).status);
  assert.deepEqual(tries, [401, 401, 401, 401, 401, 429]);
  assert.equal((await call(null, "POST", "login", { id: pam.id, code: "5938" })).status, 429);
  await call(admin, "PUT", `users/${pam.id}`, { name: "Pamela", code: "7261", active: true });
  assert.equal((await call(p, "GET", "sales")).status, 401, "nouveau code = déconnexion");
  assert.equal((await call(null, "POST", "login", { id: pam.id, code: "7261" })).status, 200);
  await call(admin, "PUT", `users/${naf.id}`, { name: "Nafolo", active: false });
  assert.equal((await call(n, "GET", "sales")).status, 401, "accès coupé");
  console.log("Tout est bon.");
} finally {
  await w.stop();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
