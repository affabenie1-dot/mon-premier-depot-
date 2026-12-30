const app = document.getElementById("app");
const sheet = document.getElementById("sheet");
const toastBox = document.getElementById("toast");

let state = {};
let data = { sales: [], pending: [], received: [], pieces: [] };
let users = [];
let tab = "ventes";
const filter = { from: "", to: "", user: "", status: "" };

// ---------- Outils ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (n) => `${new Intl.NumberFormat("fr-FR").format(n)} F`;
const total = (list) => list.reduce((t, s) => t + s.qty * s.price, 0);
const left = (s) => s.qty * s.price - s.paid;
const owed = (list) => list.reduce((t, s) => t + left(s), 0);
const cash = (list) => list.reduce((t, p) => t + p.amount, 0);
// Les montants sont souvent tapés « 25 000 » ou « 25.000 ».
const amount = (text) => {
  const raw = text.replace(/[\s.,]/g, "");
  return /^\d+$/.test(raw) ? Number(raw) : NaN;
};
const methods = (chosen) => `<option value="">Choisir</option>${state.payments.map((p) =>
  `<option ${chosen === p ? "selected" : ""}>${p}</option>`).join("")}`;
const pieces = (list) => list.reduce((t, s) => t + s.qty, 0);
const plural = (n, word) => `${n} ${word}${n > 1 ? "s" : ""}`;
const dayText = (d, opts = { weekday: "long", day: "numeric", month: "long" }) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("fr-FR", { ...opts, timeZone: "UTC" });
const shortDay = (d) => dayText(d, { day: "numeric", month: "short" });
const shift = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const paint = (name) => `<i class="paint" data-i="${esc([...name][0].toUpperCase())}" aria-hidden="true"></i>`;
const newId = () => crypto.randomUUID();

let toastTimer;
function toast(text, bad) {
  toastBox.textContent = text;
  toastBox.className = bad ? "show bad" : "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastBox.className = ""), 4000);
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error("Pas de connexion internet. Vérifie le réseau et réessaie.");
  }
  const out = await res.json().catch(() => ({ error: "Problème sur le site. Réessaie dans un instant." }));
  if (res.ok) return out;
  if (res.status === 401 && path !== "login") { sheet.close(); await start(); }
  throw new Error(out.error);
}

// Branche un formulaire : bouton bloqué pendant l'envoi, erreur affichée dedans.
function onSubmit(form, action) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("[type=submit]");
    const err = form.querySelector(".error");
    btn.disabled = true;
    err.textContent = "";
    try { await action(new FormData(form)); } catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  });
}

const header = (right = "") => `<header class="top"><div class="bar"><div class="brand"><img class="logo" src="/logo.svg" width="333" height="37" alt="Magichands CI">${right ? "" : "<p>Vous portez une histoire</p>"}</div>${right}</div></header>`;
const codeInput = (min, attrs = "required") =>
  `<input name="code" type="password" inputmode="numeric" pattern="[0-9]*" autocomplete="off" minlength="${min}" maxlength="10" ${attrs}>`;

// ---------- Première ouverture ----------
function showSetup() {
  app.innerHTML = `${header()}<main class="narrow">
    <h1>Crée l'accès gestionnaire</h1>
    <p class="lead">Cette étape se fait une seule fois. Cet accès voit toutes les ventes et donne leur code aux vendeuses.</p>
    <form class="stack">
      <label>Nom<input name="name" value="Gestionnaire" maxlength="40" required></label>
      <label>Code (6 chiffres minimum)${codeInput(6)}</label>
      <label>Le même code encore une fois<input name="again" type="password" inputmode="numeric" autocomplete="off" required></label>
      <p class="error" role="alert"></p>
      <button class="main" type="submit">Créer l'accès</button>
    </form></main>`;
  onSubmit(app.querySelector("form"), async (f) => {
    if (f.get("code") !== f.get("again")) throw new Error("Les deux codes ne sont pas pareils.");
    await api("POST", "setup", { name: f.get("name"), code: f.get("code") });
    tab = "equipe";
    await start();
  });
}

// ---------- Installer sur le téléphone ----------
let installEvent;
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; });
addEventListener("appinstalled", () => {
  installEvent = null;
  document.querySelector("[data-install]")?.remove();
  toast("Application installée");
});

async function install() {
  if (installEvent) {
    const e = installEvent;
    installEvent = null; // l'événement ne sert qu'une fois
    await e.prompt();
    return;
  }
  // Un iPad récent se présente comme un Mac, mais avec un écran tactile.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const steps = apple
    ? ["Ouvre ce site dans Safari.", "Appuie sur le bouton Partager (le carré avec une flèche vers le haut).", "Choisis « Sur l'écran d'accueil », puis « Ajouter »."]
    : ["Ouvre ce site dans Chrome.", "Appuie sur les trois points en haut à droite.", "Choisis « Ajouter à l'écran d'accueil » ou « Installer l'application »."];
  openSheet("Installer l'application", `<ol class="steps">${steps.map((x) => `<li>${x}</li>`).join("")}</ol>
    <p class="hint">Si tu as ouvert le lien depuis WhatsApp, ouvre-le d'abord dans ${apple ? "Safari" : "Chrome"}.</p>`);
}

// ---------- Connexion ----------
function showLogin() {
  const people = state.people;
  const button = (p) => `<button type="button" class="person" data-id="${p.id}">${paint(p.name)}${esc(p.name)}</button>`;
  app.innerHTML = `${header()}<main class="narrow">
    <h1>Qui es-tu ?</h1>
    <div class="people">${people.filter((p) => p.role === "seller").map(button).join("")}</div>
    <h2 class="sub">Gestion et comptabilité</h2>
    <div class="people">${people.filter((p) => p.role === "admin").map(button).join("")}</div>
    ${installed() ? "" : `<button type="button" class="install" data-install>Installer l'application</button>`}</main>`;
  app.querySelector("[data-install]")?.addEventListener("click", install);
  app.querySelectorAll(".person").forEach((b) => b.addEventListener("click", () => {
    const p = people.find((x) => x.id === Number(b.dataset.id));
    openSheet(p.name, `<form class="stack">
      <label>Ton code${codeInput(1, "required autofocus")}</label>
      <p class="error" role="alert"></p>
      <button class="main" type="submit">Entrer</button></form>`);
    onSubmit(sheet.querySelector("form"), async (f) => {
      await api("POST", "login", { id: p.id, code: f.get("code") });
      sheet.close();
      tab = "ventes";
      await start();
    });
  }));
}

// ---------- Fenêtre ----------
function openSheet(title, html) {
  sheet.innerHTML = `<div class="sheet-head"><h2>${esc(title)}</h2>
    <button type="button" class="quiet" data-close>Fermer</button></div>${html}`;
  sheet.querySelector("[data-close]").addEventListener("click", () => sheet.close());
  if (!sheet.open) sheet.showModal();
}

// ---------- Une vente ----------
function saleForm(sale) {
  const admin = state.me.role === "admin";
  const id = sale?.id || newId();
  const sellers = users.filter((u) => u.role === "seller" && u.active);
  const whole = sale && sale.firstPaid === sale.qty * sale.price;
  const later = sale ? sale.paid - sale.firstPaid : 0;
  const radio = (v, text) => `<label><input type="radio" name="delivered" value="${v}" required
    ${sale && !!sale.deliveredOn === (v === "1") ? "checked" : ""}><span>${text}</span></label>`;
  openSheet(sale ? "Modifier la vente" : "Nouvelle vente", `<form class="stack">
    ${admin && !sale ? `<div class="pair">
      <label>Vendeuse<select name="userId" required><option value="">Choisir</option>
        ${sellers.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join("")}</select></label>
      <label>Date<input type="date" name="day" value="${state.today}" max="${state.today}" required></label></div>` : ""}
    <label>Nom de la pièce<input name="piece" list="pieces" maxlength="80" autocomplete="off" value="${esc(sale?.piece)}" required></label>
    <datalist id="pieces">${data.pieces.map((p) => `<option value="${esc(p)}">`).join("")}</datalist>
    <div class="pair">
      <label>Prix d'une pièce (FCFA)<input name="price" inputmode="numeric" autocomplete="off" value="${sale?.price ?? ""}" required></label>
      <label>Quantité<input name="qty" type="number" inputmode="numeric" min="1" max="999" value="${sale?.qty ?? 1}" required></label>
    </div>
    <fieldset><legend>Paiement</legend><div class="switch">
      <label><input type="radio" name="full" value="1" required ${sale && whole ? "checked" : ""}><span>Tout payé</span></label>
      <label><input type="radio" name="full" value="0" required ${sale && !whole ? "checked" : ""}><span>Acompte</span></label></div></fieldset>
    <label data-deposit hidden>Acompte reçu (0 si rien n'est payé)<input name="deposit" inputmode="numeric" autocomplete="off" value="${sale && !whole ? sale.firstPaid : ""}"></label>
    <p class="sum" aria-live="polite"></p>
    <label data-method>Payé par<select name="method">${methods(sale?.firstMethod)}</select></label>
    <fieldset><legend>Livraison</legend><div class="switch">${radio("1", "Livré")}${radio("0", "Pas livré")}</div></fieldset>
    <label>Note (facultatif)<input name="note" maxlength="200" autocomplete="off" placeholder="Taille, client, lieu de livraison…" value="${esc(sale?.note)}"></label>
    <p class="error" role="alert"></p>
    <button class="main" type="submit">${sale ? "Enregistrer les changements" : "Enregistrer la vente"}</button>
    ${sale ? `<button type="button" class="danger" data-delete>Supprimer cette vente</button>` : ""}
  </form>`);
  const form = sheet.querySelector("form");
  const el = form.elements;
  const price = () => amount(el.price.value);
  const due = () => price() * Number(el.qty.value);
  const paid = () => (el.full.value === "1" ? due() : amount(el.deposit.value));
  const sum = () => {
    const partial = el.full.value === "0";
    form.querySelector("[data-deposit]").hidden = !partial;
    el.deposit.required = partial;
    const none = partial && paid() === 0;
    form.querySelector("[data-method]").hidden = none;
    el.method.required = !none;
    const rest = due() - paid() - later;
    form.querySelector(".sum").textContent = !(due() > 0) ? "" : `Total : ${money(due())}${
      partial && rest >= 0 ? `. Reste à payer : ${money(rest)}` : ""}${later ? ` (dont ${money(later)} déjà versés ensuite)` : ""}`;
  };
  form.addEventListener("input", sum);
  sum();
  onSubmit(form, async (f) => {
    if (isNaN(price())) throw new Error("Écris le prix en chiffres, par exemple 25000.");
    if (isNaN(paid())) throw new Error("Écris l'acompte en chiffres, par exemple 10000.");
    const body = {
      id, piece: f.get("piece"), price: price(), qty: Number(f.get("qty")), paid: paid(), method: f.get("method"),
      note: f.get("note"), delivered: f.get("delivered") === "1", day: f.get("day"), userId: Number(f.get("userId")),
    };
    await api(sale ? "PUT" : "POST", sale ? `sales/${id}` : "sales", body);
    sheet.close();
    toast(sale ? "Vente modifiée" : "Vente enregistrée");
    await refresh();
  });
  const del = form.querySelector("[data-delete]");
  del?.addEventListener("click", async () => {
    if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = "Appuie encore pour supprimer"; return; }
    del.disabled = true;
    try {
      await api("DELETE", `sales/${id}`, {});
      sheet.close();
      toast("Vente supprimée");
      await refresh();
    } catch (x) { form.querySelector(".error").textContent = x.message; del.disabled = false; }
  });
}

// ---------- Encaisser un reste ----------
async function payForm(sale) {
  const { payments } = await api("GET", `sales/${sale.id}`);
  const admin = state.me.role === "admin";
  const id = newId();
  openSheet("Reste à payer", `<p><strong>${esc(sale.piece)}</strong></p>
    <p class="rest">${money(left(sale))}</p><p class="hint">Total ${money(sale.qty * sale.price)}, déjà payé ${money(sale.paid)}.</p>
    ${payments.length ? `<ul class="paid">${payments.map((p) => `<li><span>${shortDay(p.day)} · ${esc(p.method)}</span><b>${money(p.amount)}</b>
      ${!p.first && (admin || p.day === state.today) ? `<button type="button" class="danger" data-unpay="${p.id}" aria-label="Annuler ce versement de ${money(p.amount)}">Annuler</button>` : ""}</li>`).join("")}</ul>` : ""}
    <form class="stack">${left(sale) > 0 ? `
      <label>Montant reçu aujourd'hui (FCFA)<input name="amount" inputmode="numeric" autocomplete="off" value="${left(sale)}" required></label>
      <label>Payé par<select name="method" required>${methods()}</select></label>` : ""}
      <p class="error" role="alert"></p>
      ${left(sale) > 0 ? `<button class="main" type="submit">Enregistrer le versement</button>` : ""}</form>`);
  const form = sheet.querySelector("form");
  const done = async (text) => { sheet.close(); toast(text); await refresh(); };
  if (left(sale) > 0) onSubmit(form, async (f) => {
    const n = amount(f.get("amount"));
    if (isNaN(n)) throw new Error("Écris le montant en chiffres, par exemple 10000.");
    await api("PUT", `sales/${sale.id}/pay`, { id, amount: n, method: f.get("method") });
    await done("Versement enregistré");
  });
  sheet.querySelectorAll("[data-unpay]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await api("PUT", `sales/${sale.id}/unpay`, { id: b.dataset.unpay }); await done("Versement annulé"); }
    catch (x) { form.querySelector(".error").textContent = x.message; b.disabled = false; }
  }));
}

function saleRows(list, { seller, day } = {}) {
  const admin = state.me.role === "admin";
  return `<ul class="sales">${list.map((s) => {
    const editable = !s.deleted && (admin || s.day === state.today);
    const bits = [
      day && shortDay(s.day), `${s.qty} × ${money(s.price)}`, left(s) > 0 && `payé ${money(s.paid)}`,
    ].filter(Boolean).map(esc).join(" · ");
    return `<li class="${s.deleted ? "gone" : ""}">
      <div class="what">
        ${seller ? `<span class="who">${paint(s.seller)}${esc(s.seller)}</span>` : ""}
        <strong>${esc(s.piece)}</strong><span class="bits">${bits}</span>
        ${s.note ? `<span class="bits">${esc(s.note)}</span>` : ""}
      </div>
      <div class="amount">${money(s.qty * s.price)}</div>
      <div class="acts">${s.deleted ? `<span class="tag">Supprimée</span>` : `
        <button type="button" class="tag ${s.deliveredOn ? "yes" : "no"}" data-deliver="${s.id}"
          aria-label="${esc(s.piece)} : ${s.deliveredOn ? "livré, remettre en pas livré" : "pas livré, marquer comme livré"}">
          ${s.deliveredOn ? "Livré" : "Pas livré"}</button>
        ${left(s) > 0 ? `<button type="button" class="tag owe" data-pay="${s.id}">Reste ${money(left(s))}</button>`
          : s.paid > s.firstPaid ? `<button type="button" class="quiet" data-pay="${s.id}">Versements</button>` : ""}`}
        ${editable ? `<button type="button" class="quiet" data-edit="${s.id}" aria-label="Modifier ${esc(s.piece)}">Modifier</button>` : ""}
      </div></li>`;
  }).join("")}</ul>`;
}

function bindRows(root) {
  const find = (id) => data.sales.find((s) => s.id === id) || data.pending.find((s) => s.id === id);
  root.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => saleForm(find(b.dataset.edit))));
  root.querySelectorAll("[data-pay]").forEach((b) => b.addEventListener("click", () =>
    payForm(find(b.dataset.pay)).catch((x) => toast(x.message, true))));
  root.querySelectorAll("[data-deliver]").forEach((b) => b.addEventListener("click", async () => {
    const s = find(b.dataset.deliver);
    b.disabled = true;
    try {
      await api("PUT", `sales/${s.id}/delivered`, { delivered: !s.deliveredOn });
      toast(s.deliveredOn ? "Remis en « Pas livré »" : `${s.piece} : livré`);
      await refresh();
    } catch (x) { toast(x.message, true); b.disabled = false; }
  }));
}

// ---------- Page connectée ----------
function showApp() {
  const admin = state.me.role === "admin";
  const tabs = [["ventes", "Ventes"], ["livrer", "À suivre"], ...(admin ? [["equipe", "Équipe"]] : [])];
  app.innerHTML = `${header(`<div class="me">${paint(state.me.name)}<span>${esc(state.me.name)}</span>
      <button type="button" class="quiet light" data-out>Sortir</button></div>`)}
    <nav class="tabs">${tabs.map(([k, t]) => `<button type="button" data-tab="${k}" ${k === tab ? 'aria-current="page"' : ""}>${t}<b data-count="${k}"></b></button>`).join("")}</nav>
    <main id="page"></main>
    <div class="add"><button type="button" class="main" data-add>Ajouter une vente</button></div>`;
  app.querySelector("[data-out]").addEventListener("click", async () => {
    try { await api("POST", "logout", {}); await start(); } catch (x) { toast(x.message, true); }
  });
  app.querySelector("[data-add]").addEventListener("click", () => saleForm());
  app.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => {
    tab = b.dataset.tab;
    app.querySelectorAll("[data-tab]").forEach((x) =>
      x === b ? x.setAttribute("aria-current", "page") : x.removeAttribute("aria-current"));
    renderPage();
  }));
  renderPage();
}

async function refresh() {
  const asked = `${filter.from}|${filter.to}`;
  const out = await api("GET", `sales?from=${filter.from}&to=${filter.to}`);
  if (asked !== `${filter.from}|${filter.to}`) return; // la période a changé entre-temps
  // Le site est resté ouvert après minuit : on passe au nouveau jour.
  if (out.today !== state.today) {
    const wasToday = filter.from === state.today && filter.to === state.today;
    state.today = out.today;
    if (wasToday) { filter.from = filter.to = out.today; return refresh(); }
  }
  data = out;
  if (state.me.role === "admin") users = (await api("GET", "users")).users;
  renderPage();
}

function renderPage() {
  const page = document.getElementById("page");
  if (!page) return;
  app.querySelector('[data-count="livrer"]').textContent = data.pending.length || "";
  app.querySelector(".add").hidden = tab === "equipe";
  if (tab === "equipe") return showTeam(page);
  if (tab === "livrer") return showPending(page);
  return state.me.role === "admin" ? showAdmin(page) : showSeller(page);
}

function setPeriod(from, to) {
  filter.from = from;
  filter.to = to;
  refresh().catch((x) => toast(x.message, true));
}

function showSeller(page) {
  const day = filter.from;
  const isToday = day === state.today;
  const older = cash(data.received.filter((p) => p.saleDay !== p.day));
  page.innerHTML = `
    <div class="daynav">
      <button type="button" class="quiet" data-day="-1">Jour d'avant</button>
      <h1>${isToday ? "Aujourd'hui" : esc(dayText(day))}</h1>
      <button type="button" class="quiet" data-day="1" ${isToday ? "disabled" : ""}>Jour d'après</button>
    </div>
    <section class="total"><p>${money(total(data.sales))}</p><span>${plural(pieces(data.sales), "pièce")} vendue${pieces(data.sales) > 1 ? "s" : ""}</span>
      <span>Argent reçu ce jour : <b>${money(cash(data.received))}</b>${older ? `, dont ${money(older)} sur d'anciennes ventes` : ""}</span></section>
    ${data.sales.length ? saleRows(data.sales)
      : `<p class="empty">${isToday ? "Aucune vente pour l'instant. Appuie sur « Ajouter une vente » dès la première pièce vendue." : "Aucune vente ce jour-là."}</p>`}
    ${isToday ? "" : `<p class="hint">Journée terminée : tu peux seulement changer la livraison et encaisser un reste. Pour corriger le reste, demande à la gestionnaire.</p>`}`;
  page.querySelectorAll("[data-day]").forEach((b) => b.addEventListener("click", () => {
    const d = shift(day, Number(b.dataset.day));
    setPeriod(d, d);
  }));
  bindRows(page);
}

function showPending(page) {
  const admin = state.me.role === "admin";
  page.innerHTML = `<h1>À suivre</h1>
    ${data.pending.length
      ? `<p class="lead">Pièces à livrer : <b>${pieces(data.pending.filter((s) => !s.deliveredOn))}</b>. Reste à payer : <b>${money(owed(data.pending))}</b>. Appuie sur une étiquette quand c'est fait.</p>
         ${saleRows(data.pending, { seller: admin, day: true })}`
      : `<p class="empty">Tout est livré et tout est payé.</p>`}`;
  bindRows(page);
}

function group(list, key) {
  const m = new Map();
  for (const s of list) m.set(s[key], [...(m.get(s[key]) || []), s]);
  return [...m.values()].sort((a, b) => cash(b) - cash(a));
}

function showAdmin(page) {
  const t = state.today;
  const ranges = [["Aujourd'hui", t, t], ["Hier", shift(t, -1), shift(t, -1)], ["7 jours", shift(t, -6), t], ["Ce mois", `${t.slice(0, 8)}01`, t]];
  const shown = data.sales.filter((s) =>
    (!filter.user || s.userId === Number(filter.user)) &&
    (!filter.status || (!s.deleted && !!s.deliveredOn === (filter.status === "1"))));
  const live = shown.filter((s) => !s.deleted);
  const waiting = live.filter((s) => !s.deliveredOn);
  const received = data.received.filter((p) => !filter.user || p.userId === Number(filter.user));
  const sellers = users.filter((u) => u.role === "seller");
  const multiDay = filter.from !== filter.to;
  // Les vendeuses actives sans vente apparaissent aussi, à zéro.
  const bySeller = sellers
    .map((u) => ({ u, list: live.filter((s) => s.userId === u.id) }))
    .filter(({ u, list }) => list.length || (u.active && !filter.user && !filter.status))
    .sort((a, b) => total(b.list) - total(a.list));
  page.innerHTML = `
    <div class="chips">${ranges.map(([n, a, b], i) => `<button type="button" data-range="${i}" aria-pressed="${a === filter.from && b === filter.to}">${n}</button>`).join("")}</div>
    <div class="filters">
      <label>Du<input type="date" data-f="from" value="${filter.from}" max="${t}"></label>
      <label>Au<input type="date" data-f="to" value="${filter.to}" max="${t}"></label>
      <label>Vendeuse<select data-f="user"><option value="">Toutes</option>${sellers.map((u) => `<option value="${u.id}" ${filter.user === String(u.id) ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select></label>
      <label>Livraison<select data-f="status"><option value="">Tout</option><option value="1" ${filter.status === "1" ? "selected" : ""}>Livré</option><option value="0" ${filter.status === "0" ? "selected" : ""}>Pas livré</option></select></label>
    </div>
    <section class="total"><p>${money(total(live))}</p><span>${plural(live.length, "vente")}, ${plural(pieces(live), "pièce")}${waiting.length ? `. Pas encore livré : ${money(total(waiting))}` : ""}</span></section>
    <dl class="facts"><div><dt>Argent reçu sur la période</dt><dd>${money(cash(received))}</dd></div>
      <div><dt>Reste à payer sur ces ventes</dt><dd>${money(owed(live))}</dd></div></dl>
    <div class="cols">
      <section><h2>Par vendeuse</h2><table><thead><tr><th>Nom</th><th>Pièces</th><th>Total</th></tr></thead><tbody>
        ${bySeller.map(({ u, list }) => `<tr><td>${paint(u.name)}${esc(u.name)}</td><td>${pieces(list)}</td><td>${money(total(list))}</td></tr>`).join("")}</tbody></table></section>
      <section><h2>Argent reçu, par mode</h2>${received.length ? `<table><thead><tr><th>Mode</th><th>Versements</th><th>Total</th></tr></thead><tbody>
        ${group(received, "method").map((l) => `<tr><td>${esc(l[0].method)}</td><td>${l.length}</td><td>${money(cash(l))}</td></tr>`).join("")}</tbody></table>` : `<p class="hint">Rien pour cette période.</p>`}</section>
    </div>
    <div class="row"><h2>Détail des ventes</h2>${live.length ? `<button type="button" class="quiet" data-csv>Télécharger pour Excel</button>` : ""}</div>
    ${shown.length ? saleRows(shown, { seller: true, day: multiDay }) : `<p class="empty">Aucune vente pour cette sélection.</p>`}`;
  page.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => {
    const r = ranges[b.dataset.range];
    setPeriod(r[1], r[2]);
  }));
  page.querySelectorAll("[data-f]").forEach((i) => i.addEventListener("change", () => {
    const k = i.dataset.f;
    if (k === "user" || k === "status") { filter[k] = i.value; return renderPage(); }
    if (!i.value) return renderPage();
    const next = { from: filter.from, to: filter.to, [k]: i.value };
    if (next.from > next.to) next.from = next.to = i.value;
    setPeriod(next.from, next.to);
  }));
  page.querySelector("[data-csv]")?.addEventListener("click", () => downloadCsv(live));
  bindRows(page);
}

function downloadCsv(list) {
  // L'apostrophe empêche Excel d'exécuter un texte qui commence comme une formule.
  const cell = (v) => {
    const s = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v ?? "");
    return `"${s.replace(/"/g, '""')}"`;
  };
  const rows = [["Date", "Vendeuse", "Pièce", "Quantité", "Prix unitaire", "Total", "Payé", "Reste à payer", "Paiement à la vente", "Livraison", "Livré le", "Note"],
    ...list.map((s) => [s.day, s.seller, s.piece, s.qty, s.price, s.qty * s.price, s.paid, left(s), s.firstMethod, s.deliveredOn ? "Livré" : "Pas livré", s.deliveredOn, s.note])];
  const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `magichands-ci-${filter.from}${filter.to === filter.from ? "" : `-au-${filter.to}`}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Équipe ----------
function showTeam(page) {
  const missing = users.filter((u) => u.active && !u.hasCode).length;
  page.innerHTML = `<div class="row"><h1>Équipe</h1><button type="button" class="quiet" data-new>Ajouter une personne</button></div>
    ${missing ? `<p class="lead">${plural(missing, "personne")} sans code. Appuie sur « Créer le code » pour leur ouvrir l'accès.</p>` : ""}
    <ul class="team">${users.map((u) => `<li class="${u.active ? "" : "off"}">${paint(u.name)}
      <div><strong>${esc(u.name)}</strong><span class="bits">${u.role === "admin" ? "Voit tout" : "Vend"}${u.active ? "" : " · Accès coupé"}</span></div>
      <button type="button" class="quiet" data-user="${u.id}" aria-label="${u.hasCode ? "Modifier" : "Créer le code de"} ${esc(u.name)}">${u.hasCode ? "Modifier" : "Créer le code"}</button></li>`).join("")}</ul>`;
  page.querySelector("[data-new]").addEventListener("click", () => userForm());
  page.querySelectorAll("[data-user]").forEach((b) =>
    b.addEventListener("click", () => userForm(users.find((u) => u.id === Number(b.dataset.user)))));
}

function userForm(u) {
  const min = u?.role === "admin" ? 6 : 4;
  openSheet(u ? u.name : "Nouvelle personne", `<form class="stack">
    <label>Nom<input name="name" maxlength="40" autocomplete="off" value="${esc(u?.name)}" required></label>
    ${u ? "" : `<label>Accès<select name="role"><option value="seller">Vendeuse ou vendeur : ses propres ventes</option><option value="admin">Gestion ou comptabilité : tout</option></select></label>`}
    <label>${u?.hasCode ? "Nouveau code (vide pour garder l'actuel)" : "Code"}
      <input name="code" inputmode="numeric" autocomplete="off" maxlength="10" ${u?.hasCode ? "" : "required"}></label>
    <p class="hint">${u ? `${min} chiffres minimum.` : "4 chiffres minimum pour vendre, 6 pour la gestion."} Note-le avant d'enregistrer : il ne sera plus affiché.</p>
    ${u && u.id !== state.me.id ? `<label class="check"><input type="checkbox" name="active" ${u.active ? "checked" : ""}>Peut se connecter</label>` : ""}
    <p class="error" role="alert"></p>
    <button class="main" type="submit">Enregistrer</button></form>`);
  onSubmit(sheet.querySelector("form"), async (f) => {
    const active = u && u.id !== state.me.id ? f.has("active") : true;
    await api(u ? "PUT" : "POST", u ? `users/${u.id}` : "users", { name: f.get("name"), role: f.get("role"), code: f.get("code"), active });
    sheet.close();
    toast("Enregistré");
    if (u?.id === state.me.id) return start();
    await refresh();
  });
}

// ---------- Démarrage ----------
async function start() {
  try {
    state = await api("GET", "state");
  } catch (x) {
    app.innerHTML = `${header()}<main class="narrow"><p class="lead">${esc(x.message)}</p><button type="button" class="main">Réessayer</button></main>`;
    app.querySelector("button").addEventListener("click", start);
    return;
  }
  data = { sales: [], pending: [], received: [], pieces: [] };
  users = [];
  if (state.setup) return showSetup();
  if (!state.me) return showLogin();
  Object.assign(filter, { from: state.today, to: state.today, user: "", status: "" });
  if (state.me.role !== "admin" && tab === "equipe") tab = "ventes";
  try { await refresh(); } catch (x) { toast(x.message, true); }
  if (state.me) showApp();
}

// Mise à jour automatique, sauf si quelqu'un est en train de remplir quelque chose.
const auto = () => {
  if (!state.me || document.hidden || sheet.open || document.activeElement?.matches("input, select")) return;
  refresh().catch(() => {});
};
setInterval(auto, 20_000);
document.addEventListener("visibilitychange", auto);

start();
