// The site: sign in with Telegram, then the dashboard (searches, applications, account, admin).
// Everything comes from the API (/api/*) and options.json (the choices the search understands).
import { LANGS, lang, nameOf, setLang, t } from "./i18n.js?v=__V__";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
// links come from postings and agencies too: only web, mail, Telegram, file downloads and the site's own pages
const SAFE_LINK = /^(https?:|mailto:|tg:|blob:|\/|#|\?)/i;
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "href") node.setAttribute("href", SAFE_LINK.test(String(v).trim()) ? v : "#");
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "checked" || k === "value" || k === "selected") node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of [].concat(children)) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}
const store = {
  get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window: nothing to remember */ } },
};

const state = { brand: {}, options: null, me: null, settings: null, dirty: false, apps: [], tab: "searches",
  login: { token: "", pushed: false, timer: 0 } };

async function api(method, path, body) {
  const r = await fetch(path, { method, credentials: "same-origin", headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || "error"), { code: data.error || "default", status: r.status });
  return data;
}
const errText = (code) => t(`err.${code}`) === `err.${code}` ? t("err.default") : t(`err.${code}`);

// ---------- language and static texts ----------
function paintStatic() {
  document.documentElement.lang = lang();
  $$("[data-t]").forEach((n) => { n.textContent = t(n.dataset.t, { brand: state.brand.name || "" }); });
  $$("[data-brand-name]").forEach((n) => { n.textContent = state.brand.name || ""; });
  const tag = state.brand.tagline || "";
  $$("[data-brand-tagline]").forEach((n) => { n.textContent = typeof tag === "string" ? tag : (tag[lang()] || tag.en || ""); });
  document.title = state.brand.name || "";
  $$("[data-lang-switch]").forEach((box) => box.replaceChildren(...LANGS.map((l) => el("button", {
    class: `small ${l === lang() ? "" : "ghost"}`, text: l.toUpperCase(),
    onclick: () => changeLang(l) }))));
}
// the language is saved at once (the header switch is its only place), never as an "unsaved change"
function changeLang(l) {
  setLang(l);
  store.set("lang", l);
  if (state.settings) state.settings.language = l;
  if (state.me && state.me.settings?.language !== l) {
    state.me.settings = { ...state.me.settings, language: l };
    api("PUT", "/api/me/settings", { language: l }).then((r) => { state.me.settings = { ...r.settings }; }).catch(() => {});
  }
  paintStatic();
  if (state.me) renderApp();
  else $("#where").textContent = state.login.pushed ? t("where_device") : t("where_link");
}

// ---------- sign in ----------
function showLogin(step = "start") {
  clearTimeout(state.login.timer);
  $("#loader").classList.add("hidden");
  $("#app").classList.add("hidden");
  $("#welcome").classList.remove("hidden");
  $("#consent").classList.add("hidden");
  $("#login").classList.remove("hidden");
  $("#step-start").classList.toggle("hidden", step !== "start");
  $("#step-wait").classList.toggle("hidden", step !== "wait");
  $("#step-confirm").classList.toggle("hidden", step !== "confirm");
  $("#login-error").textContent = "";
}
const loginError = (code) => { $("#login-error").textContent = errText(code); };
const invite = new URLSearchParams(location.search).get("invite") || "";

$("#start").addEventListener("click", async () => {
  try {
    const r = await api("POST", "/api/auth/telegram/start", { invite });
    Object.assign(state.login, { token: r.token, pushed: r.pushed });
    $("#match").textContent = r.match;
    $("#chat-code").textContent = r.chat_code ? `${r.chat_code.slice(0, 3)} ${r.chat_code.slice(3)}` : "";
    $("#chat-code-copy").onclick = (e) => navigator.clipboard.writeText(r.chat_code).then(() => { e.target.textContent = "✅"; });
    $("#where").textContent = r.pushed ? t("where_device") : t("where_link");
    // a remembered browser: the numbers are already in Telegram; this sends them again if needed
    $("#resend").classList.toggle("hidden", !r.known);
    $("#resend").textContent = t("resend");
    $("#bot-link").classList.toggle("ghost", Boolean(r.known));
    $("#bot-link").href = r.link;
    $("#bot-link").dataset.app = r.app_link;
    $("#code").value = "";
    $("#code-box").open = false;
    showLogin("wait");
    poll();
  } catch (e) { loginError(e.code); }
});
// asks every 2 seconds whether the number was tapped in Telegram
async function poll() {
  try {
    const r = await api("POST", "/api/auth/poll", { token: state.login.token });
    if (r.pending) { state.login.timer = setTimeout(poll, 2000); return; }
    if (r.confirm) { askWho(r); return; }
    await boot();
  } catch (e) {
    loginError(e.code);
    if (e.code === "login_expired") setTimeout(() => showLogin("start"), 2500);
  }
}
$("#verify").addEventListener("click", async () => {
  try {
    const r = await api("POST", "/api/auth/verify", { token: state.login.token, code: $("#code").value });
    clearTimeout(state.login.timer);
    if (r.confirm) { askWho(r); return; }
    await boot();
  } catch (e) {
    loginError(e.code);
    if (["login_expired", "too_many_attempts"].includes(e.code)) setTimeout(() => showLogin("start"), 2500);
  }
});
// a browser new to this Telegram account: the person at it says whether that's them
function askWho(r) {
  clearTimeout(state.login.timer);
  $("#confirm-name").textContent = r.label || "?";
  $("#confirm-new").classList.toggle("hidden", !r.new_account);
  showLogin("confirm");
}
async function answerWho(yes) {
  $("#confirm-yes").disabled = $("#confirm-no").disabled = true;
  try {
    const r = await api("POST", "/api/auth/confirm", { token: state.login.token, yes });
    if (r.cancelled) { showLogin("start"); loginError("refused"); return; }
    await boot();
  } catch (e) {
    loginError(e.code);
    setTimeout(() => showLogin("start"), 2500);
  } finally { $("#confirm-yes").disabled = $("#confirm-no").disabled = false; }
}
$("#confirm-yes").addEventListener("click", () => answerWho(true));
$("#confirm-no").addEventListener("click", () => answerWho(false));
$("#code").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#verify").click(); });
$("#restart").addEventListener("click", () => showLogin("start"));
$("#resend").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  try {
    await api("POST", "/api/auth/resend", { token: state.login.token });
    b.textContent = t("resent");
    $("#where").textContent = t("where_device");
  } catch (err) { loginError(err.code); }
  setTimeout(() => { b.disabled = false; b.textContent = t("resend"); }, 5000);
});
// Phones: the t.me link itself opens the app when it is installed (and the web page when not).
// Computers: try the Telegram app first; if nothing takes over the page, open the web page in a new tab.
const phone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
$("#bot-link").addEventListener("click", (e) => {
  const app = e.currentTarget.dataset.app, web = e.currentTarget.href;
  e.preventDefault();
  if (phone || !app) { location.href = web; return; }
  let left = false;
  const away = () => { left = true; };
  window.addEventListener("blur", away, { once: true });
  location.href = app;
  setTimeout(() => {
    window.removeEventListener("blur", away);
    if (!left && !document.hidden) window.open(web, "_blank", "noopener");
  }, 1500);
});
$("#sign-out").addEventListener("click", async () => {
  await api("POST", "/api/auth/logout").catch(() => {});
  Object.assign(state, { me: null, settings: null, dirty: false });
  showLogin("start");
});

// ---------- the app ----------
const TABS = ["searches", "applications", "agencies", "account", "admin"];
const STATUSES = ["pending", "approved", "ready", "sent", "test", "interview", "offer", "rejected", "skipped", "no_reply", "closed"];
// finished applications move to the archive tab (rejected, skipped, no reply, posting taken down)
const ARCHIVED = new Set(["rejected", "skipped", "no_reply", "closed"]);
const DEALBREAKERS = ["language", "residency", "citizenship", "clearance"];
// the language most people in a country speak natively: a new person starts with it and English, both easy to change
const NATIVE = { RS: "Serbian", HR: "Croatian", BA: "Bosnian", ME: "Montenegrin", MK: "Macedonian", SI: "Slovenian", HU: "Hungarian",
  RO: "Romanian", BG: "Bulgarian", PL: "Polish", CZ: "Czech", AT: "German", DE: "German", NL: "Dutch", ES: "Spanish", PT: "Portuguese",
  GB: "English", US: "English" };
const LEVELS = ["native", "advanced", "intermediate", "basic", "understood"];
const langLabel = (name) => (lang() === "sr" ? opt().languages.find((l) => l.name === name)?.label : null) || name;
function startingLanguages(country) {
  const list = [{ name: "English", level: "advanced" }];
  const own = NATIVE[country];
  if (own === "English") list[0].level = "native";
  else if (own) list.unshift({ name: own, level: "native" });
  return list;
}
const INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24];
// a dropdown of times (every half hour) looks and works the same in every browser, unlike <input type=time>
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => {
  const hm = `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`;
  return [hm, hm];
}).concat([["23:59", "23:59"]]);

async function boot() {
  try {
    state.me = await api("GET", "/api/me");
  } catch {
    showLogin("start");
    return;
  }
  // nothing is shown, and the search doesn't run, before the privacy notice is accepted (again, when it changes)
  if (state.me.consent_version !== state.me.privacy_version) { showConsent(); return; }
  // the job sites are listed only for signed-in users
  state.options.sources = (await api("GET", "/api/sources").catch(() => ({ sources: [] }))).sources;
  state.settings = structuredClone(state.me.settings || {});
  const draft = store.get(draftKey());
  if (draft) {
    try { state.settings = JSON.parse(draft); } catch { clearDraft(); }
    state.restored = draftDiffers();
    if (!state.restored) { state.settings = structuredClone(state.me.settings || {}); clearDraft(); }
  }
  if (state.settings.language && state.settings.language !== lang()) { setLang(state.settings.language); store.set("lang", lang()); }
  state.settings.language = lang();
  state.dirty = Boolean(state.restored);
  $("#loader").classList.add("hidden");
  $("#welcome").classList.add("hidden");
  $("#app").classList.remove("hidden");
  paintStatic();
  renderApp();
  if (state.restored) showRestored();
  else if (!(state.settings.searches || []).length) openOnboarding();
}

function showConsent() {
  $("#loader").classList.add("hidden");
  $("#login").classList.add("hidden");
  $("#app").classList.add("hidden");
  $("#welcome").classList.remove("hidden");
  $("#consent").classList.remove("hidden");
  paintStatic();
  const check = $("#consent-check"), accept = $("#consent-accept");
  check.onchange = () => { accept.disabled = !check.checked; };
  accept.onclick = async () => {
    accept.disabled = true;
    try {
      await api("POST", "/api/me/consent", { version: state.me.privacy_version });
      const panel = $(".consent-panel");
      panel.classList.add("leaving");
      await new Promise((done) => setTimeout(done, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 420));
      $("#consent").classList.add("hidden");
      panel.classList.remove("leaving");
      boot();
    } catch (e) { $("#consent-error").textContent = errText(e.code); accept.disabled = false; }
  };
  $("#consent-out").onclick = () => $("#sign-out").click();
}

function renderApp() {
  const tabs = TABS.filter((x) => x !== "admin" || state.me.role === "admin");
  if (!tabs.includes(state.tab)) state.tab = "searches";
  $("#tabs").replaceChildren(...tabs.map((x) => el("button", { class: `tab ${x === state.tab ? "active" : ""}`, text: t(`tab.${x}`),
    onclick: () => { state.tab = x; saveView(); scrollTo(0, 0); renderApp(); } })));
  TABS.forEach((x) => $(`#tab-${x}`).classList.toggle("hidden", x !== state.tab));
  if (state.tab === "account") state.accountVisit = Date.now();
  ({ searches: renderSearches, applications: renderApplications, agencies: renderAgencies, account: renderAccount, admin: renderAdmin })[state.tab]();
  paintSaveStatus();
}

// unsaved edits are kept in this browser, so a reload or a closed tab doesn't lose them
const draftKey = () => `draft:${state.me?.id}`;

// The settings as they'd look with the same defaults the form fills in, compared without caring about order
// (ticking a box off and on again is no change), so only real edits count as unsaved.
function normalized(src) {
  const s = structuredClone(src || {});
  delete s.language; // saved on its own by the header switch: never an "unsaved change"
  s.country ||= "RS";
  s.searches ||= [];
  s.schedule = { interval_hours: 2, active_from: "08:00", active_to: "22:00", ...(s.schedule || {}) };
  s.max_messages_per_run ??= 8;
  s.max_age_days ??= 3;
  s.profile = { ...(s.profile || {}) };
  s.profile.languages ||= [];
  s.profile.skills = (s.profile.skills || []).filter((x) => x.level);
  s.dealbreakers = Object.fromEntries(Object.entries(s.dealbreakers || {}).filter(([, v]) => v !== "drop"));
  const defaults = Object.fromEntries((state.options?.sources || []).map((x) => [x.id, x.default]));
  s.sources_enabled = Object.fromEntries(Object.entries(s.sources_enabled || {}).filter(([k, v]) => v !== (defaults[k] ?? true)));
  s.searches = s.searches.map((x) => ({ include_keywords: [], exclude_keywords: [], ...x }));
  return s;
}
const canon = (v) => JSON.stringify(v, (k, x) => {
  if (Array.isArray(x)) {
    if (x.every((i) => typeof i === "string")) return [...x].sort();
    if (k !== "searches" && x.every((i) => i && typeof i === "object" && "name" in i)) return [...x].sort((a, b) => a.name.localeCompare(b.name));
    return x;
  }
  return x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x;
});
const unchanged = () => canon(normalized(state.settings)) === canon(normalized(state.me.settings));

// fields that differ from what is saved get a highlight; each tracked node knows how to read its value
let tracked = [];
function track(node, get) {
  tracked.push([node, get]);
  return node;
}
function paintDiffs() {
  const now = normalized(state.settings), saved = normalized(state.me?.settings);
  const read = (get, src) => { try { return canon(get(src)); } catch { return "?"; } };
  tracked = tracked.filter(([node]) => node.isConnected);
  for (const [node, get] of tracked) node.classList.toggle("changed", read(get, now) !== read(get, saved));
}

function markDirty() {
  state.dirty = !unchanged();
  if (state.dirty) store.set(draftKey(), JSON.stringify(state.settings));
  else { clearDraft(); state.restored = false; } // everything was put back as it was
  paintSaveStatus();
  paintDiffs();
}
function clearDraft() {
  try { localStorage.removeItem(draftKey()); } catch { /* nothing kept */ }
}
// changes left unsaved last time are back: the save bar says so; its own Discard button throws them away
function showRestored() {
  paintSaveStatus();
  $("#save-status").textContent = t("restored");
}
// the draft from last time is shown only if it really differs from what is saved
function draftDiffers() {
  return !unchanged();
}
// the bar at the bottom shows only while settings (Searches, Account) have changes, on whichever tab; a message
// (saved, an error) keeps it up for a moment
let saveBarTimer = 0;
function paintSaveStatus(text, cls = "") {
  const s = $("#save-status");
  s.textContent = text ?? (state.dirty ? t("unsaved") : "");
  s.className = text ? cls : "warn";
  clearTimeout(saveBarTimer);
  const show = state.dirty || Boolean(text);
  $("#savebar").classList.toggle("hidden", !show);
  $("#save").classList.toggle("hidden", !state.dirty);
  $("#discard").classList.toggle("hidden", !state.dirty);
  if (text && !state.dirty) saveBarTimer = setTimeout(() => $("#savebar").classList.add("hidden"), 2500);
  refreshSearchAll();
}

// ---------- searches & settings ----------
const opt = () => state.options;
const family = (id) => opt().families.find((f) => f.id === id) || opt().families[0];
const country = () => opt().countries.find((c) => c.code === (state.settings.country || "RS")) || opt().countries[0];

// get(settings) → the list this group edits (for highlighting ticks that differ from what is saved)
function chipGroup(title, items, selected, onChange, get) {
  return el("div", {}, [
    el("div", { class: "group-title", text: title }),
    el("div", { class: "chips" }, items.map((it) => {
      const chip = el("label", { class: "chip" }, [
        el("input", { type: "checkbox", checked: selected.includes(it.id), onchange: (e) => onChange(it.id, e.target.checked) }),
        it.label,
      ]);
      return get ? track(chip, (src) => (get(src) || []).includes(it.id)) : chip;
    })),
  ]);
}
const toggle = (list, id, on) => {
  const i = list.indexOf(id);
  if (on && i < 0) list.push(id);
  if (!on && i >= 0) list.splice(i, 1);
};
function selectEl(items, value, onChange, attrs = {}) {
  const s = el("select", attrs, items.map(([v, label]) => el("option", { value: v, text: label })));
  s.value = value;
  s.addEventListener("change", () => onChange(s.value));
  return s;
}
function wordsInput(list, onChange) {
  const i = el("input", { type: "text", placeholder: t("s.comma"), value: list.join(", ") });
  i.addEventListener("input", () => onChange(i.value.split(",").map((w) => w.trim()).filter(Boolean)));
  return i;
}

// "Where": remote, the cities of the user's country, and any town they type themselves ("place:<name>")
function placesBlock(s, redraw, get) {
  const typed = s.locations.filter((l) => l.startsWith("place:"));
  const items = [{ id: "remote", label: t("remote") }, ...country().cities.map((c) => ({ id: c.id, label: c.name })),
    ...typed.map((p) => ({ id: p, label: p.slice(6) }))];
  const input = el("input", { type: "text", placeholder: t("s.place_ph"), maxlength: 60, style: "min-width:240px" });
  const add = () => {
    const name = input.value.trim().replace(/\s+/g, " ");
    if (!name) return;
    const known = country().cities.find((c) => c.name.toLowerCase() === name.toLowerCase());
    const id = known ? known.id : `place:${name}`;
    if (!s.locations.includes(id)) s.locations.push(id);
    markDirty();
    redraw();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  return el("div", {}, [
    chipGroup(t("s.locations"), items, s.locations, (id, on) => {
      toggle(s.locations, id, on);
      markDirty();
      if (!on && id.startsWith("place:")) redraw(); // a typed town disappears when unticked
    }, get),
    el("div", { class: "row", style: "justify-content:flex-start;margin:-4px 0 12px" }, [input,
      el("button", { class: "ghost small", type: "button", text: t("s.add_place"), onclick: add })]),
  ]);
}

function newSearch() {
  const f = opt().families[0];
  return { id: `s-${Date.now().toString(36)}`, name: nameOf(f), family: f.id, specializations: f.specializations.map((s) => s.id),
    seniority: ["medior", "senior"], employment_types: ["full_time", "contract"], locations: ["remote"],
    include_keywords: [], exclude_keywords: [] };
}

function searchCard(s, idx) {
  const st = state.settings;
  const f = family(s.family);
  const mine = (src) => src.searches.find((x) => x.id === s.id);
  return track(el("div", { class: "search" }, [
    el("div", { class: "row" }, [
      el("h3", { text: s.name || nameOf(f) }),
      el("button", { class: "danger small", text: t("s.remove"), onclick: () => { st.searches.splice(idx, 1); markDirty(); renderSearches(); } }),
    ]),
    el("div", { class: "grid" }, [
      track(el("label", {}, [t("s.name"), el("input", { type: "text", value: s.name || "", oninput: (e) => { s.name = e.target.value; markDirty(); } })]),
        (src) => mine(src)?.name),
      track(el("label", {}, [t("s.family"), selectEl(opt().families.map((x) => [x.id, nameOf(x)]), s.family, (v) => {
        s.family = v; s.specializations = family(v).specializations.map((x) => x.id); s.name = nameOf(family(v)); markDirty(); renderSearches();
      })]), (src) => mine(src)?.family),
    ]),
    chipGroup(t("s.specializations"), f.specializations.map((x) => ({ id: x.id, label: nameOf(x) })), s.specializations,
      (id, on) => { toggle(s.specializations, id, on); markDirty(); }, (src) => mine(src)?.specializations),
    chipGroup(t("s.seniority"), opt().seniority.map((x) => ({ id: x.id, label: x.name })), s.seniority,
      (id, on) => { toggle(s.seniority, id, on); markDirty(); }, (src) => mine(src)?.seniority),
    chipGroup(t("s.types"), opt().employment_types.map((x) => ({ id: x.id, label: x.name })), s.employment_types,
      (id, on) => { toggle(s.employment_types, id, on); markDirty(); }, (src) => mine(src)?.employment_types),
    placesBlock(s, renderSearches, (src) => mine(src)?.locations),
    el("div", { class: "grid" }, [
      track(el("label", {}, [t("s.include"), wordsInput(s.include_keywords || [], (w) => { s.include_keywords = w; markDirty(); })]),
        (src) => mine(src)?.include_keywords),
      track(el("label", {}, [t("s.exclude"), wordsInput(s.exclude_keywords || [], (w) => { s.exclude_keywords = w; markDirty(); })]),
        (src) => mine(src)?.exclude_keywords),
    ]),
  ]), (src) => Boolean(mine(src))); // a whole new (or removed) search
}

function renderSearches() {
  tracked = [];
  const st = state.settings;
  st.searches ||= [];
  st.schedule ||= { interval_hours: 2, active_from: "08:00", active_to: "22:00" };
  st.sources_enabled ||= {};
  st.profile ||= { languages: [], skills: [] };
  st.profile.languages ||= [];
  st.profile.skills ||= [];
  st.dealbreakers ||= {};
  const general = null; // language is in the header, country in the Account tab
  const searches = el("div", { class: "card" }, [
    el("div", { class: "row" }, [el("h2", { text: t("s.searches") }),
      el("button", { class: "ghost small", text: t("s.add_search"), onclick: () => { st.searches.push(newSearch()); markDirty(); renderSearches(); } })]),
    ...st.searches.map(searchCard),
  ]);
  const sched = st.schedule;
  const schedule = el("div", { class: "card" }, [el("h2", { text: t("s.schedule") }), el("div", { class: "grid" }, [
    track(el("label", {}, [t("s.every"), selectEl(INTERVALS.map((h) => [String(h), t("s.every_h", { n: h })]), String(sched.interval_hours),
      (v) => { sched.interval_hours = Number(v); markDirty(); })]), (src) => src.schedule.interval_hours),
    track(el("label", {}, [t("s.from"), selectEl(HALF_HOURS, sched.active_from, (v) => { sched.active_from = v; markDirty(); })]),
      (src) => src.schedule.active_from),
    track(el("label", {}, [t("s.to"), selectEl(HALF_HOURS, sched.active_to, (v) => { sched.active_to = v; markDirty(); })]),
      (src) => src.schedule.active_to),
    track(el("label", {}, [t("s.max_messages"), selectEl(range(1, 30), String(st.max_messages_per_run ?? 8),
      (v) => { st.max_messages_per_run = Number(v); markDirty(); })]), (src) => src.max_messages_per_run),
    track(el("label", {}, [t("s.max_age"), selectEl(range(1, 60), String(st.max_age_days ?? 3),
      (v) => { st.max_age_days = Number(v); markDirty(); })]), (src) => src.max_age_days),
  ])]);
  const mine = opt().sources.filter((s) => !s.countries.length || s.countries.includes(st.country || "RS"));
  const sources = el("div", { class: "card" }, [el("h2", { text: t("s.sources") }),
    el("div", { class: "chips" }, mine.map((s) => track(el("label", { class: "chip" }, [
      el("input", { type: "checkbox", checked: st.sources_enabled[s.id] ?? s.default,
        onchange: (e) => { st.sources_enabled[s.id] = e.target.checked; markDirty(); } }),
      s.name, el("small", { text: `min. ${s.min_interval_hours}h` })]), (src) => src.sources_enabled[s.id] ?? s.default))),
    el("p", { class: "muted", text: t("s.sources_note") })]);
  renderProfileAndRules(general, searches, schedule, sources);
}

const range = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => [String(lo + i), String(lo + i)]);

// "Fill in from my CV": the CV is read in this browser only (cvscan.js); the person sees what was found and applies it
function cvBlock() {
  const st = state.settings;
  const sug = state.cvSuggestion;
  const status = el("p", { class: "muted", text: t("cv.private") });
  const input = el("input", { type: "file", accept: ".pdf,.docx,.txt", class: "hidden", onchange: async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    status.textContent = t("cv.reading");
    try {
      const { fileText, scan } = await import("./cvscan.js?v=__V__");
      state.cvSuggestion = scan(await fileText(file), opt(), st.country || "RS");
      if (state.cvSuggestion.words < 30) throw new Error("empty");
    } catch (err) {
      state.cvSuggestion = null;
      status.textContent = t(err.message === "unsupported_file" ? "cv.unsupported" : err.message === "empty" ? "cv.empty" : "cv.failed");
      status.className = "error";
      return;
    }
    renderSearches();
  } });
  const pickBtn = el("button", { class: "ghost small", type: "button", text: t("cv.choose"), onclick: () => input.click() });
  const parts = [el("div", { class: "row" }, [el("strong", { text: t("cv.title") }), el("span", {}, [input, pickBtn])]), status];
  if (sug) {
    const fam = sug.field && family(sug.field.id);
    const pick = { field: Boolean(fam && !st.searches.some((s) => s.family === fam.id)), languages: true, skills: true, place: false }; // a city in a CV is often just where someone studied
    const line = (key, label, value) => value && el("label", { class: "inline" }, [
      el("input", { type: "checkbox", checked: pick[key], onchange: (e) => { pick[key] = e.target.checked; } }),
      el("span", {}, [el("strong", { text: `${label}: ` }), value])]);
    const levelName = (l) => t(`lvl.${l}`);
    parts.push(el("div", { class: "search" }, [
      el("div", { class: "group-title", text: t("cv.found") }),
      line("field", t("s.family"), fam && `${nameOf(fam)} · ${fam.specializations.filter((x) => sug.field.specializations.includes(x.id)).map(nameOf).join(", ")}` +
        (sug.seniority.length ? ` · ${sug.seniority.map((x) => opt().seniority.find((y) => y.id === x)?.name).join("/")} (${t("cv.years", { n: sug.years })})` : "")),
      line("languages", t("s.languages"), sug.languages.map((l) => `${l.name} (${levelName(l.level)})`).join(", ")),
      line("skills", t("s.skills"), sug.skills.map((x) => x.name).join(", ")),
      line("place", t("s.locations"), sug.cities.map((c) => country().cities.find((x) => x.id === c)?.name).join(", ")),
      !fam && el("p", { class: "muted", text: t("cv.no_field") }),
      el("div", { class: "row", style: "justify-content:flex-start" }, [
        el("button", { class: "small", text: t("cv.apply"), onclick: () => {
          if (pick.field && fam) {
            const s = newSearch();
            Object.assign(s, { family: fam.id, name: nameOf(fam), specializations: sug.field.specializations,
              seniority: sug.seniority.length ? sug.seniority : s.seniority, locations: ["remote", ...(pick.place ? sug.cities : [])] });
            st.searches.push(s);
          } else if (pick.place) {
            st.searches.forEach((s) => sug.cities.forEach((c) => { if (!s.locations.includes(c)) s.locations.push(c); }));
          }
          if (pick.languages) sug.languages.forEach((l) => { if (!st.profile.languages.some((k) => k.name === l.name)) st.profile.languages.push(l); });
          if (pick.skills) sug.skills.forEach((x) => { if (!st.profile.skills.some((k) => k.name === x.name)) st.profile.skills.push(x); });
          state.cvSuggestion = null;
          markDirty();
          renderSearches();
          paintSaveStatus(t("cv.applied"), "warn");
        } }),
        el("button", { class: "ghost small", text: t("cv.discard"), onclick: () => { state.cvSuggestion = null; renderSearches(); } }),
      ]),
    ]));
  }
  return el("div", { class: "search", style: "margin:0 0 14px" }, parts);
}

// a plain list of languages with levels (the welcome steps; the Searches tab has its own, tracked for unsaved changes)
function languagesEditor(known, changed) {
  const add = selectEl([["", t("s.pick_language")], ...opt().languages.filter((l) => !known.some((k) => k.name === l.name))
    .map((l) => [l.name, langLabel(l.name)]).sort((a, b) => a[1].localeCompare(b[1]))], "", (v) => {
    if (v) { known.push({ name: v, level: "intermediate" }); changed(); }
  });
  return el("div", {}, [
    el("div", { class: "list" }, known.map((k, i) => el("div", { class: "item" }, [
      el("span", { class: "grow", text: langLabel(k.name) }),
      selectEl(LEVELS.map((l) => [l, t(`lvl.${l}`)]), k.level, (v) => { k.level = v; changed(); }),
      el("button", { class: "danger small", text: t("s.remove"), onclick: () => { known.splice(i, 1); changed(); } }),
    ]))),
    el("div", { class: "row", style: "justify-content:flex-start;margin-top:8px" }, [add]),
  ]);
}

function renderProfileAndRules(...before) {
  const st = state.settings;
  const known = st.profile.languages;
  const levels = LEVELS;
  const addLang = selectEl([["", t("s.pick_language")], ...opt().languages.filter((l) => !known.some((k) => k.name === l.name))
    .map((l) => [l.name, langLabel(l.name)]).sort((a, b) => a[1].localeCompare(b[1]))], "", () => {});
  const skillNames = [...new Set(st.searches.flatMap((s) => family(s.family).skills))].sort((a, b) => a.localeCompare(b));
  const level = (name) => st.profile.skills.find((s) => s.name === name)?.level || "";
  const profile = el("div", { class: "card" }, [
    el("h2", { text: t("s.profile") }),
    cvBlock(),
    el("div", { class: "group-title", text: t("s.languages") }),
    known.length ? null : el("p", { class: "warn", text: t("s.no_languages") }),
    el("div", { class: "list" }, known.map((k, i) => track(el("div", { class: "item" }, [
      el("span", { class: "grow", text: langLabel(k.name) }),
      selectEl(levels.map((l) => [l, t(`lvl.${l}`)]), k.level, (v) => { k.level = v; markDirty(); }),
      el("button", { class: "danger small", text: t("s.remove"), onclick: () => { known.splice(i, 1); markDirty(); renderSearches(); } }),
    ]), (src) => src.profile.languages.find((l) => l.name === k.name)?.level))),
    el("div", { class: "row", style: "justify-content:flex-start;margin-top:8px" }, [addLang,
      el("button", { class: "ghost small", text: t("s.add_language"), onclick: () => {
        if (addLang.value) { known.push({ name: addLang.value, level: "intermediate" }); markDirty(); renderSearches(); }
      } })]),
    el("div", { class: "group-title", text: t("s.skills") }),
    el("div", { class: "grid" }, skillNames.map((name) => track(el("label", { class: "inline" }, [
      selectEl([["", "—"], ["basic", t("s.level.basic")], ["strong", t("s.level.strong")]], level(name), (v) => {
        st.profile.skills = st.profile.skills.filter((s) => s.name !== name);
        if (v) st.profile.skills.push({ name, level: v });
        markDirty();
      }), name]), (src) => src.profile.skills.find((x) => x.name === name)?.level || ""))),
    el("p", { class: "muted", text: t("s.skills_note") }),
  ]);
  const rules = el("div", { class: "card" }, [el("h2", { text: t("s.dealbreakers") }),
    ...DEALBREAKERS.map((k) => track(el("label", { class: "inline", style: "justify-content:space-between" }, [t(`db.${k}`),
      selectEl([["drop", t("s.drop")], ["warn", t("s.warn")]], st.dealbreakers[k] || "drop", (v) => { st.dealbreakers[k] = v; markDirty(); })]),
      (src) => src.dealbreakers[k] || "drop"))]);
  $("#tab-searches").replaceChildren(searchAllCard(), ...before.filter(Boolean), profile, rules);
  paintDiffs();
}

// ---- "search everything for me": the whole archive against the saved settings ----
let searchAllTimer = 0, searchAllLast = null;
function refreshSearchAll() {
  const box = $(".search-all");
  if (box && searchAllLast) loadSearchAll(box, searchAllLast);
}
function searchAllCard() {
  const box = el("div", { class: "card search-all" }, [el("p", { class: "muted", text: t("loading") })]);
  loadSearchAll(box);
  return box;
}
async function loadSearchAll(box, posted = null) {
  clearTimeout(searchAllTimer);
  let s = posted;
  try { s ||= await api("GET", "/api/search-all"); } catch { return; }
  searchAllLast = s;
  if (!box.isConnected) return;
  const busy = ["waiting", "running"].includes(s.state);
  const note = el("p", { role: "status" });
  const button = el("button", { text: t("sa.button"), disabled: Boolean(s.blocked) || state.dirty, onclick: async () => {
    button.disabled = true;
    try { await loadSearchAll(box, await api("POST", "/api/search-all")); }
    catch (e) { note.textContent = t(`sa.err.${e.code}`) !== `sa.err.${e.code}` ? t(`sa.err.${e.code}`) : errText(e.code); note.className = "error"; button.disabled = false; }
  } });
  if (!(state.me.settings?.searches || []).length) {
    box.replaceChildren(el("h2", { text: t("sa.title") }), el("p", { class: "muted", text: t("sa.no_searches") }));
    return;
  }
  const why = busy ? "" : s.blocked === "limit_day" ? t("sa.limit_day", { n: s.per_day })
    : s.blocked === "cooldown" ? t("sa.cooldown", { at: clock(s.next_at) }) : state.dirty ? t("sa.save_first") : "";
  const r = s.result || {};
  box.replaceChildren(...[
    el("div", { class: "row" }, [el("h2", { text: t("sa.title") }), button]),
    el("p", { class: "muted", text: t("sa.intro", { days: s.days, n: s.send }) }),
    busy ? el("p", { class: "warn" }, [el("span", { class: "hourglass", text: "⏳" }), " ", t(s.state === "running" ? "sa.running" : "sa.waiting")])
      : s.state === "done" && el("p", { class: "ok", text: r.found ? t("sa.done", { at: clock(s.last_at), found: r.found, sent: r.sent, waiting: r.waiting })
        : t("sa.done_none", { at: clock(s.last_at) }) }),
    why && el("p", { class: "muted", text: why }),
    el("p", { class: "muted small", text: t("sa.left", { used: s.count_today, of: s.per_day, min: s.cooldown_min }) }),
    note,
  ].filter(Boolean));
  if (busy) searchAllTimer = setTimeout(() => loadSearchAll(box), 5000);
  else if (s.blocked === "cooldown") searchAllTimer = setTimeout(() => loadSearchAll(box), Math.max(5000, new Date(s.next_at) - Date.now() + 1000));
}

$("#discard").addEventListener("click", () => {
  state.settings = structuredClone(state.me.settings || {});
  state.dirty = false;
  state.restored = false;
  clearDraft();
  renderApp();
});
$("#save").addEventListener("click", async () => {
  const st = state.settings;
  if (!(st.name || "").trim()) return paintSaveStatus(t("acc.need_name"), "error");
  const empty = st.searches.find((s) => !s.specializations.length || !s.seniority.length || !s.locations.length);
  if (empty) return paintSaveStatus(t("s.need_one", { name: empty.name }), "error");
  paintSaveStatus(t("saving"));
  try {
    const r = await api("PUT", "/api/me/settings", st);
    state.me.settings = r.settings;
    state.dirty = false;
    state.restored = false;
    clearDraft();
    paintDiffs();
    paintSaveStatus(t("saved"), "ok");
  } catch (e) {
    if (e.status === 401) return showLogin("start");
    paintSaveStatus(errText(e.code), "error");
  }
});

// ---------- onboarding ----------
// demo: the admin's preview of what a new person sees – the same steps, nothing saved
function openOnboarding(demo = false) {
  const st = demo ? structuredClone(state.settings) : state.settings;
  if (demo) st.name = "";
  const s = newSearch();
  st.profile ||= { languages: [], skills: [] };
  // nobody chose languages yet: English and the country's own, changed below; until touched they follow the country
  let langsTouched = Boolean(st.profile.languages?.length);
  if (!langsTouched) st.profile.languages = startingLanguages(st.country || "RS");
  let step = 1;
  const box = $("#onboarding");
  const draw = () => {
    const f = family(s.family);
    const body = {
      1: [el("label", {}, [t("ob.name"), el("input", { type: "text", maxlength: 80, value: st.name || "", placeholder: t("ob.name_ph"),
          oninput: (e) => { st.name = e.target.value; } })]),
        el("h2", { text: t("ob.where") }), el("div", { class: "grid" }, [
        el("label", {}, [t("language"), selectEl(LANGS.map((l) => [l, l === "sr" ? "Srpski" : "English"]), lang(), (v) => { changeLang(v); draw(); })]),
        el("label", {}, [t("country"), selectEl(opt().countries.map((c) => [c.code, c.name]), st.country || "RS", (v) => {
          st.country = v; s.locations = ["remote"];
          if (!langsTouched) st.profile.languages = startingLanguages(v);
          draw(); })]),
      ]),
        el("h2", { text: t("ob.languages") }), el("p", { class: "muted", text: t("ob.languages_why") }),
        languagesEditor(st.profile.languages, () => { langsTouched = true; draw(); })],
      2: [el("h2", { text: t("ob.what") }),
        el("label", {}, [t("s.family"), selectEl(opt().families.map((x) => [x.id, nameOf(x)]), s.family, (v) => {
          s.family = v; s.name = nameOf(family(v)); s.specializations = family(v).specializations.map((x) => x.id); draw(); })]),
        chipGroup(t("s.specializations"), f.specializations.map((x) => ({ id: x.id, label: nameOf(x) })), s.specializations, (id, on) => toggle(s.specializations, id, on)),
        chipGroup(t("s.seniority"), opt().seniority.map((x) => ({ id: x.id, label: x.name })), s.seniority, (id, on) => toggle(s.seniority, id, on)),
        placesBlock(s, draw)],
      3: [el("h2", { text: t("ob.how") }),
        el("p", {}, [el("strong", { text: `${t("n.telegram")}: ` }), st.channels?.telegram?.chat_id ? t("n.telegram_on") : t("n.telegram_off")]),
        el("p", { class: "muted" }, [el("strong", { text: `${t("n.email")}: ` }), t("n.email_soon")]),
        el("p", { text: t("ob.done") })],
    }[step];
    box.replaceChildren(el("div", { class: "wizard" }, [
      el("div", { class: "row" }, [el("h1", { text: t("ob.title") }), el("span", { class: "muted", text: t("ob.step", { n: step }) })]),
      ...body,
      el("p", { class: "error", id: "ob-error" }),
      el("div", { class: "actions" }, [
        step > 1 ? el("button", { class: "ghost", text: t("back"), onclick: () => { step--; draw(); } }) : el("span"),
        el("button", { text: step < 3 ? t("next") : t("finish"), onclick: async () => {
          if (step === 1 && !(st.name || "").trim()) {
            $("#ob-error").textContent = t("ob.need_name");
            return;
          }
          if (step === 2 && (!s.specializations.length || !s.seniority.length || !s.locations.length)) {
            $("#ob-error").textContent = t("s.need_one", { name: s.name });
            return;
          }
          if (step < 3) { step++; draw(); return; }
          if (demo) { box.classList.add("hidden"); alert(t("ob.demo_done")); return; }
          st.name = st.name.trim();
          st.searches = [s];
          st.schedule = { interval_hours: 2, active_from: "08:00", active_to: "22:00" };
          st.notify_via = ["telegram"];
          try {
            state.me.settings = (await api("PUT", "/api/me/settings", st)).settings;
            state.dirty = false;
            clearDraft();
            box.classList.add("hidden");
            // the first postings right away, from the archive, instead of waiting for the next search
            await api("POST", "/api/search-all").catch(() => {});
            renderApp();
          } catch (e) { $("#ob-error").textContent = errText(e.code); }
        } }),
      ]),
    ]));
  };
  box.classList.remove("hidden");
  draw();
}

// ---------- applications ----------
async function renderApplications() {
  const root = $("#tab-applications");
  root.replaceChildren(el("div", { class: "card" }, [el("p", { class: "muted", text: t("loading") })]));
  try {
    state.apps = (await api("GET", "/api/applications")).applications;
  } catch (e) {
    if (e.status === 401) return showLogin("start");
    root.replaceChildren(el("div", { class: "card error", text: errText(e.code) }));
    return;
  }
  drawApplications();
}
function drawApplications(filter = state.appsFilter || "") {
  state.appsFilter = filter;
  state.appsTab ||= "active";
  const root = $("#tab-applications");
  const inTab = (a) => ARCHIVED.has(a.status) === (state.appsTab === "archive");
  const tabStatuses = STATUSES.filter((s) => ARCHIVED.has(s) === (state.appsTab === "archive"));
  if (filter && !tabStatuses.includes(filter)) filter = state.appsFilter = "";
  const rows = state.apps.filter(inTab).filter((a) => !filter || a.status === filter);
  const count = (archive) => state.apps.filter((a) => ARCHIVED.has(a.status) === archive).length;
  const tabs = el("div", { class: "subtabs" }, [["active", false], ["archive", true]].map(([id, archive]) =>
    el("button", { class: `subtab ${state.appsTab === id ? "active" : ""}`, text: `${t(`a.tab.${id}`)} (${count(archive)})`,
      onclick: () => { state.appsTab = id; state.appsFilter = ""; state.appOpen = null; drawApplications(""); } })));
  const statusSelect = (a) => selectEl(STATUSES.map((s) => [s, t(`st.${s}`)]), a.status, async (v) => {
    try { Object.assign(a, (await api("PATCH", `/api/applications/${encodeURIComponent(a.id)}`, { status: v })).application); }
    catch (e) { alertRow(e); }
  }, { class: "status" });
  const noteCell = (a) => el("td", { class: "notes" }, [
    (a.notes || []).map((n) => n.text).join("\n"),
    el("input", { type: "text", placeholder: t("a.add_note"), onkeydown: async (e) => {
      if (e.key !== "Enter" || !e.target.value.trim()) return;
      try {
        Object.assign(a, (await api("PATCH", `/api/applications/${encodeURIComponent(a.id)}`, { note: e.target.value })).application);
        drawApplications(filter);
      } catch (err) { alertRow(err); }
    } }),
  ]);
  const head = ["a.date", "a.company", "a.title", "a.source", "a.score", "a.status", "a.telegram_col", "a.cv", "a.letter_col", "a.followup_col", "a.deadline", "a.notes"]
    .map((k) => el("th", { text: t(k) }));
  root.replaceChildren(el("div", { class: "card" }, [
    el("div", { class: "row" }, [el("h2", { text: t("tab.applications") }),
      selectEl([["", t("a.all")], ...tabStatuses.map((s) => [s, t(`st.${s}`)])], filter, (v) => drawApplications(v))]),
    tabs,
    el("p", { class: "error", id: "apps-error" }),
    rows.length ? el("div", { class: "table-wrap tall" }, [el("table", {}, [el("thead", {}, [el("tr", {}, head)]),
      el("tbody", {}, rows.flatMap((a) => [el("tr", {}, [
        el("td", { text: (a.created_at || "").slice(0, 10) }), el("td", { text: a.company || "" }),
        el("td", {}, [el("a", { href: a.url, target: "_blank", rel: "noopener noreferrer", text: a.title || "—" })]),
        el("td", { text: a.source || "" }), el("td", { text: a.score ? `${a.score}/10` : "" }),
        el("td", {}, [statusSelect(a)]), el("td", { class: "files" }, [telegramButton(a)].filter(Boolean)), el("td", { class: "files" }, cvCell(a)), el("td", { class: "files" }, letterCell(a)),
        el("td", { class: "files" }, followupCell(a)), el("td", { text: a.deadline || "" }), noteCell(a),
      ]), state.appOpen === a.id && el("tr", { class: "detail" }, [el("td", { colspan: 12 }, [
        a.status === "sent" && appFollowup(a), (a.status !== "sent" || a.cv_state === "ready") && cvDetail(a)].filter(Boolean))])].filter(Boolean)))])])
      : el("p", { class: "muted", text: t(state.appsTab === "archive" ? "a.empty_archive" : "a.empty") }),
  ]));
}
// the posting's card sent to Telegram again, e.g. after clearing the chat there (the bot can't tell it was cleared)
function telegramButton(a) {
  if (!a.refs?.telegram || ARCHIVED.has(a.status)) return null;
  return el("button", { class: "ghost small", text: `📲 ${t("a.resend")}`, title: t("a.resend_card"), onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await api("POST", `/api/applications/${encodeURIComponent(a.id)}/telegram`); b.textContent = `✓ ${t("a.resent")}`; }
    catch (err) { alertRow(err); b.textContent = `📲 ${t("a.resend")}`; }
    setTimeout(() => { b.disabled = false; b.textContent = `📲 ${t("a.resend")}`; }, 30000);
  } });
}

// ---- a tailored CV (and cover letter) for one posting ----
const NO_CV = new Set(["pending", "skipped", "rejected", "no_reply"]);
const toggleOpen = (a) => { state.appOpen = state.appOpen === a.id ? null : a.id; drawApplications(); };
function cvCell(a) {
  if (a.status === "closed" || (a.closed_on && ["pending", "approved", "ready"].includes(a.status))) {
    return [el("span", { class: "warn", title: t("a.closed_hint", { d: a.closed_on }), text: t("a.closed") })];
  }
  if (a.cv_state === "waiting") return [el("span", { class: "warn" }, [el("span", { class: "hourglass", text: "⏳" }), ` ${t("a.cv_waiting")}`])];
  if (a.cv_state === "ready") {
    // on a sent application the Follow-up button opens the same panel (downloads, earlier versions), so no "more" here
    return [el("button", { class: "ghost small", text: t("a.view_cv"), onclick: () => previewFile(a.cv_file_id, "", (txt) => askJobChange(a, txt)).catch(() => {}) }),
      a.status !== "sent" && el("button", { class: "ghost small", text: state.appOpen === a.id ? "▴" : "⋯", title: t("a.more"), onclick: () => toggleOpen(a) })]
      .filter(Boolean);
  }
  if (a.status === "sent" || NO_CV.has(a.status)) return [];
  return [el("button", { class: "small", text: t("a.make_cv"), onclick: () => toggleOpen(a) })];
}
// the cover letter: the one made, or what the application form says about it
function letterCell(a) {
  if (a.letter_file_id) {
    return [el("button", { class: "ghost small", text: t("a.view_letter"), onclick: () => previewFile(a.letter_file_id, "", (txt) => askJobChange(a, txt)).catch(() => {}) })];
  }
  if (["required", "optional"].includes(a.cover_letter) && !ARCHIVED.has(a.status) && a.status !== "sent") {
    return [el("span", { class: "muted small", text: t(`a.letter.${a.cover_letter}`) })];
  }
  return [];
}
const followupCell = (a) => (a.status === "sent" ? [followupButton(a)] : []);
const sentDays = (a) => (a.applied_on ? daysAgo(a.applied_on) : 0);
function followupButton(a) {
  const due = sentDays(a) >= FOLLOWUP_DAYS && !a.followup_sent_on && a.followup_state !== "waiting";
  const label = a.followup_sent_on ? t("fu.done_short") : a.followup_state === "waiting" ? `⏳ ${t("fu.short")}`
    : a.followup_state === "ready" ? `✅ ${t("fu.short")}` : due ? `⏰ ${t("fu.short")}` : t("fu.short");
  return el("button", { class: due || a.followup_state === "ready" ? "small" : "ghost small", text: label, onclick: () => toggleOpen(a) });
}
async function askJobChange(a, text) {
  try {
    await api("POST", "/api/requests", { kind: "job_cv", target: a.id, change: text });
    Object.assign(a, { cv_state: "waiting", change: text });
    state.appOpen = null;
    drawApplications();
  } catch (e) { alertRow(e); }
}
function cvDetail(a) {
  if (a.cv_state === "ready") {
    const text = el("textarea", { rows: 3, maxlength: 2000, placeholder: t("ag.change_ph") });
    const count = el("span", { class: "muted counter" });
    countChars(text, count);
    return el("div", { class: "app-detail" }, [
      el("div", { class: "actions" }, [
        el("button", { class: "ghost small", text: t("a.download_cv"), onclick: () => downloadFile(a.cv_file_id).catch(() => {}) }),
        a.letter_file_id && el("button", { class: "ghost small", text: t("a.download_letter"), onclick: () => downloadFile(a.letter_file_id).catch(() => {}) }),
        el("a", { class: "button ghost small", href: a.company_url || a.url, target: "_blank", rel: "noopener noreferrer", text: t("a.apply_link") }),
      ].filter(Boolean)),
      el("label", {}, [t("ag.change_label"), text]),
      el("div", { class: "row", style: "justify-content:flex-start" }, [
        el("button", { class: "small", text: t("ag.send_change"), onclick: () => { if (text.value.trim()) askJobChange(a, text.value.trim()); } }), count]),
      (a.history || []).length && historyBlock(a),
    ].filter(Boolean));
  }
  const note = el("textarea", { rows: 3, maxlength: 2000, placeholder: t("a.cv_note_ph") });
  note.value = a.note || "";
  const files = state.files || [];
  const pick = selectEl([["", t("a.cv_pick")], ...files.map((f) => [f.id, f.name])], a.file_id || files[0]?.id || "", () => {});
  const letter = el("input", { type: "checkbox", checked: a.cover_letter === "required" || a.cover_letter === "optional" || Boolean(a.want_letter) });
  const upload = el("input", { type: "file", accept: ".pdf,.docx,.txt", class: "hidden", onchange: async (e) => {
    try { const f = await uploadFile(e.target.files[0]); await loadFiles(); a.file_id = f.id; drawApplications(); } catch (err) { alertRow(err); }
  } });
  if (!state.files) loadFiles().then(() => drawApplications()).catch(() => {});
  return el("div", { class: "app-detail" }, [
    el("label", {}, [t("a.cv_note"), note]),
    el("label", {}, [t("ag.cv_from"), el("div", { class: "row", style: "justify-content:flex-start" }, [pick, upload,
      el("button", { class: "ghost small", type: "button", text: t("f.add"), onclick: () => upload.click() })])]),
    el("label", { class: "inline" }, [letter, t("a.with_letter")]),
    a.cover_letter && el("p", { class: "muted", text: t("a.letter_hint", { what: t(`a.letter.${a.cover_letter}`) }) }),
    el("div", { class: "actions" }, [
      el("button", { text: t("a.request_cv"), onclick: async () => {
        if (!pick.value) { alertRow({ code: "need_cv" }); return; }
        try {
          await api("POST", "/api/requests", { kind: "job_cv", target: a.id, note: note.value, file_id: pick.value, letter: letter.checked });
          Object.assign(a, { cv_state: "waiting" });
          state.appOpen = null;
          drawApplications();
        } catch (e) { alertRow(e); }
      } }),
      el("button", { class: "ghost", text: t("cancel"), onclick: () => toggleOpen(a) })]),
  ].filter(Boolean));
}
function alertRow(e) {
  if (e.status === 401) return showLogin("start");
  $("#apps-error").textContent = errText(e.code);
}

// taps in Telegram change statuses on the site at once; an open Applications tab asks whether anything changed
// (a tiny request) and loads the list only when it did. It asks every 3 seconds while the person is active on the
// page, slowing down to 30 seconds while the page just sits there: each question counts against Cloudflare's
// free 100,000 API requests a day. (With many users, a WebSocket push replaces this – see docs/PLAN.md.)
const FAST_MS = 3000, SLOW_MS = 30000, ACTIVE_FOR_MS = 120000;
let appsVersion = "", lastActive = Date.now(), lastAsked = 0;
["pointermove", "keydown", "scroll", "touchstart", "focus"].forEach((ev) =>
  window.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true }));
async function refreshApplications(force = false) {
  if (state.tab !== "applications" || document.visibilityState !== "visible" || !state.me) return;
  if (document.activeElement?.closest?.("#tab-applications")) return; // someone is typing a note or picking a status
  const every = Date.now() - lastActive < ACTIVE_FOR_MS ? FAST_MS : SLOW_MS;
  if (!force && Date.now() - lastAsked < every) return;
  lastAsked = Date.now();
  try {
    const { version } = await api("GET", "/api/applications/version");
    if (version === appsVersion) return;
    const fresh = (await api("GET", "/api/applications")).applications;
    appsVersion = version;
    if (JSON.stringify(fresh) !== JSON.stringify(state.apps)) { state.apps = fresh; drawApplications(); }
  } catch { /* offline or signed out: the next round or a click will tell */ }
}
setInterval(refreshApplications, 1000);
document.addEventListener("visibilitychange", () => { lastActive = Date.now(); refreshApplications(true); });

// ---------- files on the account (CVs) ----------
const toBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1]);
  r.onerror = reject;
  r.readAsDataURL(file);
});
async function uploadFile(file, kind = "cv") {
  if (file.size > 1_500_000) throw Object.assign(new Error("file_too_large"), { code: "file_too_large" });
  return api("POST", "/api/files", { name: file.name, kind, data: await toBase64(file) });
}
async function downloadFile(id) {
  const r = await fetch(`/api/files/${encodeURIComponent(id)}`, { credentials: "same-origin" });
  if (!r.ok) throw Object.assign(new Error("download"), { code: "default" });
  const name = (r.headers.get("content-disposition") || "").match(/filename="([^"]+)"/)?.[1] || "file";
  const url = URL.createObjectURL(await r.blob());
  const a = el("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
// a PDF opens on the page in the browser's viewer; other files (Word) are downloaded
let previewId = "", previewFeedback = null;
async function previewFile(id, name = "", onFeedback = null) {
  previewId = id;
  previewFeedback = onFeedback;
  $("#preview-feedback").classList.toggle("hidden", !onFeedback);
  $("#preview-text").value = "";
  countChars($("#preview-text"), $("#preview-count"));
  const r = await fetch(`/api/files/${encodeURIComponent(id)}`, { credentials: "same-origin" });
  if (!r.ok) return;
  const blob = await r.blob();
  if (!blob.type.includes("pdf")) return downloadFile(id);
  $("#preview-title").textContent = name || (r.headers.get("content-disposition") || "").match(/filename="([^"]+)"/)?.[1] || "CV";
  const pages = $("#preview-pages");
  pages.replaceChildren(el("div", { class: "spinner" }));
  $("#preview").showModal();
  try {
    const { renderPdf } = await import("./cvscan.js?v=__V__");
    await renderPdf(pages, new Uint8Array(await blob.arrayBuffer()));
  } catch {
    pages.replaceChildren(el("p", { class: "error", text: t("f.preview_failed") }));
  }
}
// "123 / 2000" under a text box with a limit
function countChars(box, out) {
  const paint = () => { out.textContent = `${box.value.length} / ${box.maxLength}`; };
  box.oninput = paint;
  paint();
}
$("#preview-download").addEventListener("click", () => previewId && downloadFile(previewId).catch(() => {}));
$("#preview-close").addEventListener("click", () => $("#preview").close());
$("#preview-send").addEventListener("click", async () => {
  const text = $("#preview-text").value.trim();
  if (!text || !previewFeedback) return;
  $("#preview").close();
  await previewFeedback(text);
});
$("#preview").addEventListener("click", (e) => { if (e.target.id === "preview") e.target.close(); }); // a click beside it
async function loadFiles() {
  state.files = (await api("GET", "/api/files")).files;
  return state.files;
}
// which application or agency each file was made for, from their CV / letter links (also earlier versions)
function fileOwners() {
  const owners = {};
  const add = (id, label, role) => { if (id && !owners[id]) owners[id] = { label, role }; };
  for (const a of state.apps || []) {
    const label = `${a.company || "?"} – ${a.title || "?"}`;
    add(a.cv_file_id, label, "cv");
    add(a.letter_file_id, label, "letter");
    for (const h of a.history || []) { add(h.cv_file_id, label, "cv"); add(h.letter_file_id, label, "letter"); }
  }
  const catalog = Object.fromEntries((state.agencies?.catalog || []).map((c) => [c.id, c.name]));
  for (const [id, m] of Object.entries(state.agencies?.mine || {})) {
    const label = `${m.name || catalog[id] || id} (${t("tab.agencies")})`;
    add(m.cv_file_id, label, "cv");
    for (const h of m.history || []) add(h.cv_file_id, label, "cv");
  }
  return owners;
}
function filesCard() {
  const status = el("p", { class: "muted", text: t("f.note") });
  const input = el("input", { type: "file", accept: ".pdf,.docx,.txt", class: "hidden", onchange: async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try { await uploadFile(file); await loadFiles(); renderAccount(); }
    catch (err) { status.textContent = errText(err.code); status.className = "error"; }
  } });
  // the files are grouped by what they were made for, so a CV and letter of one company stay together
  // (fetched once per visit to the Account tab: the applications list may not have been opened yet)
  if (state.filesLinkedAt !== state.accountVisit) {
    state.filesLinkedAt = state.accountVisit;
    Promise.all([api("GET", "/api/applications"), api("GET", "/api/agencies")]).then(([apps, agencies]) => {
      state.apps = apps.applications;
      state.agencies = agencies;
      if (state.tab === "account") renderAccount();
    }).catch(() => {});
  }
  const owners = fileOwners();
  const groups = new Map();
  for (const f of state.files || []) {
    const o = owners[f.id];
    const key = o ? o.label : f.made_by === "tailored" ? t("f.other") : t("f.own");
    if (!groups.has(key)) groups.set(key, { files: [], own: !o && f.made_by !== "tailored", newest: "" });
    const g = groups.get(key);
    g.files.push({ ...f, role: o?.role || (f.kind === "letter" ? "letter" : "cv") });
    if (f.created_at > g.newest) g.newest = f.created_at;
  }
  const ordered = [...groups.entries()].sort(([, a], [, b]) => (b.own - a.own) || b.newest.localeCompare(a.newest));
  const row = (f, label) => el("div", { class: "item" }, [
    el("span", { class: `badge ${f.role}`, text: t(f.role === "letter" ? "f.letter" : "f.cv") }),
    el("span", { class: "grow" }, [el("span", { text: f.name.replace(/^.+? – /, "") }), " ",
      el("span", { class: "muted", text: `${Math.ceil(f.size / 1024)} KB · ${f.created_at.slice(0, 10)}` })]),
    f.name.toLowerCase().endsWith(".pdf") && el("button", { class: "ghost small", text: t("f.view_any"), onclick: () => previewFile(f.id, f.name).catch(() => {}) }),
    el("button", { class: "ghost small", text: t("f.download"), onclick: () => downloadFile(f.id).catch(() => {}) }),
    el("button", { class: "danger small", text: t("s.remove"), onclick: async () => {
      if (!confirm(label ? t("f.confirm_delete_linked", { what: label }) : t("f.confirm_delete"))) return;
      await api("DELETE", `/api/files/${encodeURIComponent(f.id)}`); await loadFiles(); renderAccount();
    } }),
  ].filter(Boolean));
  return el("div", { class: "card" }, [
    el("div", { class: "row" }, [el("h2", { text: t("f.title") }), el("span", {}, [input,
      el("button", { class: "ghost small", text: t("f.add"), onclick: () => input.click() })])]),
    status,
    ordered.length ? el("div", { class: "file-groups" }, ordered.map(([label, g]) => el("div", { class: "file-group" }, [
      el("h3", { text: label }),
      el("div", { class: "list" }, g.files.sort((a, b) => (a.role === "cv" ? 0 : 1) - (b.role === "cv" ? 0 : 1)).map((f) => row(f, g.own ? "" : label))),
    ]))) : el("p", { class: "muted", text: t("f.none") }),
  ]);
}

// ---------- agencies (headhunters) ----------
// a shared catalog of researched agencies, plus each user's own dealings with them and agencies they add
const AG_SECTIONS = [
  ["suggested", ["suggested"]], ["new", ["new"]], ["prep", ["waiting", "ready"]], ["sent", ["sent", "replied", "interview"]],
  ["done", ["no_reply", "rejected", "dismissed"]],
];
const AG_STATUSES = ["suggested", "new", "waiting", "ready", "sent", "replied", "interview", "no_reply", "rejected", "dismissed"];
const FOLLOWUP_DAYS = 10;
const agSection = (status) => (AG_SECTIONS.find(([, list]) => list.includes(status)) || AG_SECTIONS[0])[0];
const daysAgo = (iso) => Math.floor((Date.now() - new Date(iso)) / 86400000);
const MAIL_APPS = [
  ["Gmail", (to, su, b) => `https://mail.google.com/mail/?view=cm&fs=1&to=${to}&su=${su}&body=${b}`],
  ["Outlook (outlook.com)", (to, su, b) => `https://outlook.live.com/mail/0/deeplink/compose?to=${to}&subject=${su}&body=${b}`],
  ["Outlook (Microsoft 365)", (to, su, b) => `https://outlook.office.com/mail/deeplink/compose?to=${to}&subject=${su}&body=${b}`],
  ["Yahoo Mail", (to, su, b) => `https://compose.mail.yahoo.com/?to=${to}&subject=${su}&body=${b}`],
];

async function renderAgencies() {
  const root = $("#tab-agencies");
  if (!state.agencies) root.replaceChildren(el("div", { class: "card muted", text: t("loading") }));
  try {
    const [ag] = await Promise.all([api("GET", "/api/agencies"), loadFiles()]);
    state.agencies = ag;
  } catch (e) {
    if (e.status === 401) return showLogin("start");
    root.replaceChildren(el("div", { class: "card error", text: errText(e.code) }));
    return;
  }
  drawAgencies();
}
function agencyList() {
  const { catalog, mine } = state.agencies;
  const list = catalog.map((a) => ({ ...a, ...(mine[a.id] || {}), id: a.id, status: mine[a.id]?.status || "suggested" }));
  for (const [id, a] of Object.entries(mine)) if (id.startsWith("own:")) list.push({ ...a, id, own: true, status: a.status || "new" });
  const rank = { da: 0, mozda: 1, ne: 2 };
  return list.sort((x, y) => (rank[x.preporuka] ?? 1) - (rank[y.preporuka] ?? 1) || String(x.name).localeCompare(String(y.name)));
}
// "I don't like something": the CV and email are made again with this in mind; the current version stays until then
async function askChange(a, text) {
  try {
    await api("POST", "/api/requests", { kind: "agency_mail", target: a.id, change: text, file_id: a.file_id || "" });
    state.agChanging = null;
    agencyNote(t("ag.change_sent"));
  } catch (e) { agencyNote(errText(e.code), "error"); }
  await renderAgencies();
}
function changeBox(a) {
  const box = el("div", { class: "change" });
  const text = el("textarea", { rows: 3, placeholder: t("ag.change_ph"), maxlength: 2000 });
  const count = el("span", { class: "muted counter" });
  countChars(text, count);
  box.append(el("label", {}, [t("ag.change_label"), text]), el("div", { class: "row" }, [
    el("button", { class: "small", text: t("ag.send_change"), onclick: () => { if (text.value.trim()) askChange(a, text.value.trim()); } }), count]));
  return box;
}
async function saveAgency(id, change) {
  try {
    const r = await api("PUT", `/api/agencies/${encodeURIComponent(id)}`, change);
    state.agencies.mine[id] = r.agency;
  } catch (e) { agencyNote(errText(e.code), "error"); }
  drawAgencies();
}
function agencyNote(text, cls = "ok") {
  state.agencyNote = { text, cls };
}
function drawAgencies() {
  state.agTab ||= "suggested";
  const all = agencyList();
  const groups = Object.fromEntries(AG_SECTIONS.map(([k]) => [k, all.filter((a) => agSection(a.status) === k)]));
  const due = (a) => a.status === "sent" && a.sent_on && daysAgo(a.sent_on) >= FOLLOWUP_DAYS;
  const tabs = el("div", { class: "subtabs" }, AG_SECTIONS.map(([k]) => el("button", {
    class: `subtab ${k === state.agTab ? "active" : ""}`,
    text: `${t(`ag.sec.${k}`)} (${groups[k].length})${k === "sent" && groups[k].some(due) ? " ⏰" : ""}`,
    onclick: () => { state.agTab = k; drawAgencies(); } })));
  const note = state.agencyNote;
  state.agencyNote = null;
  const items = groups[state.agTab];
  // something is being prepared: look again every 20 seconds while the tab is open, so it shows up by itself
  clearTimeout(state.agTimer);
  if (all.some((a) => a.status === "waiting" || a.followup_state === "waiting")) {
    state.agTimer = setTimeout(() => {
      if (state.tab === "agencies" && document.visibilityState === "visible" && !document.activeElement?.closest?.("#tab-agencies")) renderAgencies();
    }, 20000);
  }
  $("#tab-agencies").replaceChildren(
    el("div", { class: "card" }, [el("h2", { text: t("tab.agencies") }), el("p", { class: "muted", text: t("ag.intro") }), tabs,
      note && el("p", { class: note.cls, text: note.text }),
      state.agTab === "new" && (state.agAdding ? ownAgencyForm() : el("div", { class: "actions" }, [
        el("button", { class: "ghost", text: t("ag.add_own"), onclick: () => { state.agAdding = true; drawAgencies(); } })])),
      ...(items.length ? items.map(agencyCard) : [el("p", { class: "muted", text: t(`ag.empty.${state.agTab}`) })])].filter(Boolean)),
  );
}
// "site.com" for each source; the same site twice gets its page too ("site.com/contact"), so links stay distinct
function sourceLinks(urls) {
  const parsed = urls.map((u) => { try { return new URL(u); } catch { return null; } });
  const hosts = parsed.map((x) => x?.hostname.replace(/^www\./, "") || "");
  return urls.flatMap((u, i) => {
    const seg = parsed[i]?.pathname.split("/").filter(Boolean)[0];
    const label = hosts.filter((h) => h === hosts[i]).length > 1 && seg ? `${hosts[i]}/${seg}` : hosts[i] || u;
    return [i ? " · " : "", el("a", { href: u, target: "_blank", rel: "noopener noreferrer", text: label })];
  });
}
function summaryOf(a) {
  const line = (label, text) => text && el("p", {}, [el("strong", { text: `${label}: ` }), text]);
  return el("div", { class: "ag-summary" }, [
    el("div", { class: "chips" }, [a.tip && el("span", { class: "chip", text: t(`ag.type.${a.tip}`) }),
      a.preporuka && el("span", { class: `chip advice-${a.preporuka}`, text: t(`ag.advice.${a.preporuka}`) })].filter(Boolean)),
    line(t("ag.what"), a.sta_rade), line(t("ag.fit"), a.odgovara), line(t("ag.trust"), a.pouzdanost), line(t("ag.why"), a.zasto),
    line(t("ag.whom"), a.email ? `${a.email}${a.email_opis ? ` – ${a.email_opis}` : ""}` : a.email_opis),
    (a.koraci || []).length && el("div", {}, [el("strong", { text: `${t("ag.steps")}:` }), el("ol", {}, a.koraci.map((k) => el("li", { text: k })))]),
    a.prijava_napomena && el("p", { class: "muted", text: a.prijava_napomena }),
    (a.izvori || []).length && el("p", { class: "muted" }, [`${t("ag.sources")}: `, ...sourceLinks(a.izvori), a.provereno ? ` · ${t("ag.checked")} ${a.provereno}` : ""]),
  ].filter(Boolean));
}
function copyRow(label, text) {
  const btn = el("button", { class: "ghost small", text: t("copy"), onclick: async () => {
    try { await navigator.clipboard.writeText(text); btn.textContent = "✅"; setTimeout(() => { btn.textContent = t("copy"); }, 1500); }
    catch { prompt("", text); }
  } });
  return el("div", { class: "copyrow" }, [el("span", { class: "muted", text: label }), el("span", { class: "copytext", text }), btn]);
}
function mailBlock(a) {
  const m = a.mail;
  const menu = mailMenu(m, () => a.cv_file_id && downloadFile(a.cv_file_id).catch(() => {}));
  menu.querySelector(".menu-list").append(el("p", { class: "muted", text: t("ag.attach_note") }));
  return el("div", { class: "mail" }, [copyRow(t("ag.to"), m.to), copyRow(t("ag.subject"), m.subject),
    el("div", { class: "copyrow multi" }, [el("span", { class: "muted", text: t("ag.body") }), el("pre", { class: "copytext", text: m.body }),
      el("button", { class: "ghost small", text: t("copy"), onclick: (e) => navigator.clipboard.writeText(m.body).then(() => { e.target.textContent = "✅"; }) })]),
    el("div", { class: "row", style: "justify-content:flex-start" }, [menu,
      a.cv_file_id && el("button", { class: "ghost small", text: t("f.view"), onclick: () => previewFile(a.cv_file_id, "", a.status === "ready" ? (txt) => askChange(a, txt) : null).catch(() => {}) }),
      a.cv_file_id && el("button", { class: "ghost small", text: t("ag.cv"), onclick: () => downloadFile(a.cv_file_id).catch(() => {}) }),
      el("button", { class: "ghost small", text: t("ag.edit"), onclick: () => { state.agEditing = a.id; drawAgencies(); } }),
      a.status === "ready" && el("button", { class: "ghost small", text: t("ag.ask_change"), onclick: () => {
        state.agChanging = state.agChanging === a.id ? null : a.id; drawAgencies(); } })].filter(Boolean)),
    a.status === "ready" && state.agChanging === a.id && changeBox(a)].filter(Boolean));
}
// ---- follow-up email (agencies and job applications share it) ----
// x: the agency or application; ask(body) sends the request; markSent() records that it went out
function followupBlock(x, sentOn, { ask, markSent }) {
  if (x.followup_sent_on) return el("p", { class: "muted", text: t("fu.sent_on", { d: x.followup_sent_on }) });
  if (x.followup_state === "waiting") {
    return el("p", { class: "warn" }, [el("span", { class: "hourglass", text: "⏳" }), " ", t("fu.waiting")]);
  }
  const days = sentOn ? daysAgo(sentOn) : 0;
  if (x.followup_state === "ready" && x.followup_mail) {
    const m = x.followup_mail;
    const change = el("textarea", { rows: 2, maxlength: 2000, placeholder: t("ag.change_ph") });
    const count = el("span", { class: "muted counter" });
    countChars(change, count);
    return el("div", { class: "followup" }, [el("h4", { text: t("fu.ready") }),
      el("div", { class: "mail" }, [copyRow(t("ag.to"), m.to), copyRow(t("ag.subject"), m.subject),
        el("div", { class: "copyrow multi" }, [el("span", { class: "muted", text: t("ag.body") }), el("pre", { class: "copytext", text: m.body }),
          el("button", { class: "ghost small", text: t("copy"), onclick: (e) => navigator.clipboard.writeText(m.body).then(() => { e.target.textContent = "✅"; }) })]),
        el("div", { class: "actions" }, [mailMenu(m)])]),
      el("details", {}, [el("summary", { class: "muted", text: t("ag.ask_change") }),
        el("label", {}, [t("ag.change_label"), change]),
        el("div", { class: "row", style: "justify-content:flex-start" }, [
          el("button", { class: "small", text: t("ag.send_change"), onclick: () => { if (change.value.trim()) ask({ change: change.value.trim() }); } }), count])]),
      el("div", { class: "final" }, [el("button", { text: t("fu.i_sent"), onclick: markSent })])]);
  }
  const note = el("textarea", { rows: 2, maxlength: 2000, placeholder: t("fu.note_ph") });
  return el("div", { class: "followup" }, [
    days >= FOLLOWUP_DAYS ? el("p", { class: "warn", text: t("ag.followup_due", { n: days }) })
      : sentOn && el("p", { class: "muted", text: t("fu.early", { n: days, d: FOLLOWUP_DAYS }) }),
    el("label", {}, [t("fu.note"), note]),
    el("div", { class: "actions" }, [el("button", { class: days >= FOLLOWUP_DAYS ? "" : "ghost", text: t("fu.ask"),
      onclick: () => ask({ note: note.value }) })])].filter(Boolean));
}
function mailMenu(m, onOpen = () => {}) {
  const enc = encodeURIComponent;
  return el("details", { class: "menu" }, [el("summary", { class: "button ghost small", text: t("ag.open_mail") }),
    el("div", { class: "menu-list" }, [
      ...MAIL_APPS.map(([name, url]) => el("a", { href: url(enc(m.to), enc(m.subject), enc(m.body)), target: "_blank", rel: "noopener noreferrer", text: name, onclick: onOpen })),
      el("a", { href: `mailto:${enc(m.to)}?subject=${enc(m.subject)}&body=${enc(m.body)}`, text: t("ag.mail_app"), onclick: onOpen })])]);
}
function agencyFollowup(a) {
  return followupBlock(a, a.sent_on, {
    ask: async (body) => {
      try {
        await api("POST", "/api/requests", { kind: "agency_followup", target: a.id, ...body });
        state.agencies.mine[a.id] = { ...state.agencies.mine[a.id], followup_state: "waiting" };
        agencyNote(t("fu.requested"));
      } catch (e) { agencyNote(errText(e.code), "error"); }
      drawAgencies();
    },
    markSent: () => saveAgency(a.id, { followup_sent_on: new Date().toISOString().slice(0, 10) }),
  });
}
function appFollowup(a) {
  return followupBlock(a, a.applied_on, {
    ask: async (body) => {
      try {
        await api("POST", "/api/requests", { kind: "job_followup", target: a.id, ...body });
        a.followup_state = "waiting";
        drawApplications();
      } catch (e) { alertRow(e); }
    },
    markSent: async () => {
      try { Object.assign(a, (await api("PATCH", `/api/applications/${encodeURIComponent(a.id)}`, { followup_sent: true })).application); drawApplications(); }
      catch (e) { alertRow(e); }
    },
  });
}
function mailEditor(a) {
  const to = el("input", { type: "text", value: a.mail.to });
  const subject = el("input", { type: "text", value: a.mail.subject });
  const body = el("textarea", { rows: 14 });
  body.value = a.mail.body;
  return el("div", { class: "mail" }, [el("label", {}, [t("ag.to"), to]), el("label", {}, [t("ag.subject"), subject]), el("label", {}, [t("ag.body"), body]),
    el("div", { class: "row", style: "justify-content:flex-start" }, [
      el("button", { class: "small", text: t("save"), onclick: () => { state.agEditing = null;
        saveAgency(a.id, { mail: { to: to.value.trim(), subject: subject.value.trim(), body: body.value } }); } }),
      el("button", { class: "ghost small", text: t("cancel"), onclick: () => { state.agEditing = null; drawAgencies(); } })])]);
}
function prepBlock(a) {
  const viaSite = ["platforma", "forma", "baza_kandidata", "samo_oglasi"].includes(a.nacin_prijave) && !a.email;
  const note = el("textarea", { rows: 3, placeholder: t("ag.note_ph") });
  note.value = a.note || "";
  const files = state.files || [];
  const pick = selectEl([["", t("ag.cv_general")], ...files.map((f) => [f.id, f.name])], a.file_id || "", () => {});
  const upload = el("input", { type: "file", accept: ".pdf,.docx,.txt", class: "hidden", onchange: async (e) => {
    try { const f = await uploadFile(e.target.files[0]); await loadFiles(); a.file_id = f.id; await saveAgency(a.id, { file_id: f.id, note: note.value }); }
    catch (err) { agencyNote(errText(err.code), "error"); drawAgencies(); }
  } });
  return el("div", { class: "prep" }, [
    el("label", {}, [t("ag.note"), note]),
    el("label", {}, [t("ag.cv_from"), el("div", { class: "row", style: "justify-content:flex-start" }, [pick, upload,
      el("button", { class: "ghost small", type: "button", text: t("f.add"), onclick: () => upload.click() })])]),
    el("div", { class: "actions" }, [
      el("button", { text: viaSite ? t("ag.make_cv") : (a.mail ? t("ag.remake") : t("ag.make_mail")), onclick: async () => {
        try {
          await api("POST", "/api/requests", { kind: "agency_mail", target: a.id, note: note.value, file_id: pick.value });
          agencyNote(t("ag.requested"));
          state.agTab = "prep";
          await renderAgencies();
        } catch (e) { agencyNote(errText(e.code), "error"); drawAgencies(); }
      } }),
      a.prijava_link && el("a", { class: "button ghost", href: a.prijava_link, target: "_blank", rel: "noopener noreferrer", text: t("ag.apply_site") }),
      a.own && el("button", { class: "danger push-right", text: t("s.remove"), onclick: () => removeOwn(a) }),
    ].filter(Boolean)),
  ]);
}
async function removeOwn(a) {
  if (!confirm(t("ag.confirm_remove"))) return;
  await api("DELETE", `/api/agencies/${encodeURIComponent(a.id)}`);
  delete state.agencies.mine[a.id];
  drawAgencies();
}
function agencyCard(a) {
  const status = selectEl(AG_STATUSES.map((x) => [x, t(`ag.st.${x}`)]), a.status, (v) => saveAgency(a.id, { status: v }), { class: "status" });
  const parts = [el("div", { class: "row" }, [el("h3", { text: a.name }), status])];
  if (a.own) {
    parts.push(el("div", { class: "ag-summary" }, [
      a.email && el("p", {}, [el("strong", { text: `${t("ag.email")}: ` }), a.email]),
      a.contact && el("p", {}, [el("strong", { text: `${t("ag.contact")}: ` }), a.contact]),
      a.site && el("p", {}, [el("strong", { text: `${t("ag.site")}: ` }), el("a", { href: a.site, target: "_blank", rel: "noopener noreferrer", text: a.site })]),
    ].filter(Boolean)));
  }
  if (a.sent_on) parts.push(el("p", { class: "muted", text: `📨 ${t("ag.sent_on")} ${a.sent_on} (${t("ag.days_ago", { n: daysAgo(a.sent_on) })})` }));
  const info = !a.own && summaryOf(a);
  if (info) parts.push(a.status === "suggested" ? info : el("details", {}, [el("summary", { class: "muted", text: t("ag.about") }), info]));
  if (a.status === "suggested") {
    parts.push(el("div", { class: "row", style: "justify-content:flex-start" }, [
      el("button", { text: t("ag.want"), onclick: () => { agencyNote(t("ag.moved")); state.agTab = "new"; saveAgency(a.id, { status: "new" }); } }),
      el("button", { class: "ghost", text: t("ag.not_interested"), onclick: () => { agencyNote(t("ag.dismissed_note", { name: a.name })); saveAgency(a.id, { status: "dismissed" }); } }),
      a.sajt && el("a", { class: "button ghost", href: a.sajt, target: "_blank", rel: "noopener noreferrer", text: t("ag.site") })].filter(Boolean)));
  } else if (a.status === "dismissed" && !a.own) {
    parts.push(el("button", { class: "ghost", text: t("ag.restore"), onclick: () => {
      agencyNote(t("ag.restored", { name: a.name })); state.agTab = "suggested"; saveAgency(a.id, { status: "suggested" }); } }));
  } else if (a.status === "new") {
    parts.push(prepBlock(a));
  } else if (a.status === "waiting") {
    parts.push(el("p", { class: "warn" }, [el("span", { class: "hourglass", text: "⏳" }), " ", a.change ? t("ag.waiting_change", { text: a.change }) : t("ag.waiting")]));
    if (a.mail) parts.push(el("details", {}, [el("summary", { class: "muted", text: t("ag.previous") }), mailBlock(a)]));
  }
  if (a.mail && a.status !== "waiting") {
    const block = state.agEditing === a.id ? mailEditor(a) : mailBlock(a);
    parts.push(agSection(a.status) === "prep" ? block : el("details", {}, [el("summary", { class: "muted", text: t("ag.sent_mail") }), block]));
    if (a.status === "ready") {
      parts.push(el("div", { class: "final" }, [
        el("button", { text: t("ag.i_sent"), onclick: () => { state.agTab = "sent"; saveAgency(a.id, { status: "sent" }); } })]));
    }
  }
  if (a.status === "ready" && !a.mail && a.cv_file_id) {
    parts.push(el("div", { class: "row", style: "justify-content:flex-start" }, [
      el("button", { class: "ghost small", text: t("f.view"), onclick: () => previewFile(a.cv_file_id).catch(() => {}) }),
      el("button", { class: "ghost small", text: t("ag.cv"), onclick: () => downloadFile(a.cv_file_id).catch(() => {}) }),
      a.prijava_link && el("a", { class: "button ghost small", href: a.prijava_link, target: "_blank", rel: "noopener noreferrer", text: t("ag.apply_site") })].filter(Boolean)));
  }
  if (a.status === "sent") parts.push(agencyFollowup(a));
  if (a.own && a.status !== "new") parts.push(el("div", { class: "actions" }, [
    el("button", { class: "danger small push-right", text: t("s.remove"), onclick: () => removeOwn(a) })]));
  if ((a.history || []).length) parts.push(historyBlock(a));
  const due = a.status === "sent" && a.sent_on && daysAgo(a.sent_on) >= FOLLOWUP_DAYS && !a.followup_sent_on;
  return el("div", { class: `search ag-card ${due ? "changed" : ""}` }, parts);
}
function historyBlock(a) {
  return el("details", { class: "history" }, [el("summary", { class: "muted", text: t("ag.history", { n: a.history.length }) }),
    ...[...a.history].reverse().map((h) => el("div", { class: "search" }, [
      el("p", { class: "muted", text: [h.at.slice(0, 10), h.sent_on ? `${t("ag.sent_on")} ${h.sent_on}` : t("ag.not_sent")].join(" · ") }),
      h.mail && el("p", {}, [el("strong", { text: `${t("ag.subject")}: ` }), h.mail.subject]),
      h.mail && el("pre", { class: "copytext", text: h.mail.body }),
      h.cv_file_id && el("button", { class: "ghost small", text: t("f.view"), onclick: () => previewFile(h.cv_file_id).catch(() => {}) }),
    ].filter(Boolean)))]);
}
function ownAgencyForm() {
  const f = { name: el("input", { type: "text" }), email: el("input", { type: "email" }), site: el("input", { type: "url", placeholder: "https://" }),
    contact: el("input", { type: "text" }), note: el("textarea", { rows: 2 }) };
  return el("div", { class: "search add-own" }, [el("h3", { text: t("ag.add_own") }), el("div", { class: "grid two" }, [
    el("label", {}, [t("ag.name"), f.name]), el("label", {}, [t("ag.email"), f.email]),
    el("label", {}, [t("ag.site"), f.site]), el("label", {}, [t("ag.contact"), f.contact])]),
    el("label", {}, [t("ag.note"), f.note]),
    el("div", { class: "actions" }, [
      el("button", { text: t("ag.add"), onclick: async () => {
        if (!f.name.value.trim()) { f.name.focus(); return; }
        const r = await api("POST", "/api/agencies", { name: f.name.value, email: f.email.value, site: f.site.value, contact: f.contact.value, note: f.note.value });
        state.agencies.mine[r.id] = r.agency;
        state.agAdding = false;
        drawAgencies();
      } }),
      el("button", { class: "ghost", text: t("cancel"), onclick: () => { state.agAdding = false; drawAgencies(); } })])]);
}

// ---------- account ----------
function renderAccount() {
  const me = state.me;
  if (!state.files) loadFiles().then(renderAccount).catch(() => {});
  // a username changed in Telegram shows here as soon as the page is opened
  if (Date.now() - (state.idsAt || 0) > 10000) {
    state.idsAt = Date.now();
    api("POST", "/api/me/identities/refresh").then(({ identities }) => {
      if (JSON.stringify(identities) === JSON.stringify(me.identities)) return;
      me.identities = identities;
      if (state.tab === "account") renderAccount();
    }).catch(() => {});
  }
  $("#tab-account").replaceChildren(el("div", { class: "card" }, [
    el("div", { class: "grid" }, [
      track(el("label", {}, [t("acc.name"), el("input", { type: "text", maxlength: 80, value: state.settings.name || "", oninput: (e) => {
        state.settings.name = e.target.value; markDirty();
      } })]), (src) => src.name || ""),
      track(el("label", {}, [t("country"), selectEl(opt().countries.map((c) => [c.code, c.name]), state.settings.country || "RS", (v) => {
        state.settings.country = v;
        const cities = new Set(country().cities.map((c) => c.id));
        (state.settings.searches || []).forEach((s) => { s.locations = s.locations.filter((l) => l === "remote" || l.startsWith("place:") || cities.has(l)); });
        markDirty();
      })]), (src) => src.country || "RS"),
    ]),
    el("p", { class: "muted", text: `${t("acc.member_since")}: ${(me.created_at || "").slice(0, 10)}` }),
    el("h2", { text: t("acc.signins") }),
    el("div", { class: "list" }, me.identities.map((i) => el("div", { class: "item" }, [
      el("strong", { text: i.provider === "telegram" ? "Telegram" : i.provider }), el("span", { class: "grow", text: i.label }),
      el("span", { class: "muted", text: (i.created_at || "").slice(0, 10) })]))),
    el("p", { class: "muted", text: t("acc.more_soon") }),
  ]), notifyCard(), filesCard(), privacyCard());
}
function notifyCard() {
  const tg = state.settings.channels?.telegram?.chat_id;
  return el("div", { class: "card" }, [el("h2", { text: t("n.title") }),
    el("p", {}, [el("strong", { text: `${t("n.telegram")}: ` }), tg ? t("n.telegram_on") : t("n.telegram_off")]),
    el("p", { class: "muted" }, [el("strong", { text: `${t("n.email")}: ` }), t("n.email_soon")])]);
}

// ---- the person's own data: the notice, a copy of everything, deleting the account ----
function privacyCard() {
  const word = t("acc.delete_word");
  const typed = el("input", { type: "text", placeholder: word, autocomplete: "off" });
  const status = el("p", { role: "status" });
  const del = el("button", { class: "danger", text: t("acc.delete_go"), disabled: true, onclick: async () => {
    del.disabled = true;
    try {
      await api("DELETE", "/api/me", { confirm: "DELETE" });
      clearDraft();
      location.replace("/");
    } catch (e) { status.textContent = errText(e.code); status.className = "error"; del.disabled = false; }
  } });
  typed.oninput = () => { del.disabled = typed.value.trim().toUpperCase() !== word.toUpperCase(); };
  const exp = el("button", { class: "ghost", text: t("acc.export"), onclick: () => exportData(exp, status) });
  return el("div", { class: "card" }, [el("h2", { text: t("acc.privacy") }),
    el("p", {}, [el("a", { href: "/privacy.html", target: "_blank", rel: "noopener", text: t("privacy_link") }),
      el("span", { class: "muted", text: ` · ${t("acc.accepted", { d: (state.me.consent_at || "").slice(0, 10) })}` })]),
    el("p", { class: "muted", text: t("acc.export_note") }), exp, status,
    el("details", { class: "danger-zone" }, [el("summary", { class: "muted", text: t("acc.delete") }),
      el("p", { text: t("acc.delete_note") }),
      el("label", {}, [t("acc.delete_type", { word }), typed]), del])]);
}
async function exportData(btn, status) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = t("acc.exporting");
  try {
    const data = await api("GET", "/api/me/export");
    const { zip } = await import("./zip.js?v=__V__");
    const sr = lang() === "sr";
    const n = sr ? { readme: "procitaj.txt", account: "nalog.json", settings: "podesavanja.json", apps: "prijave.json", agencies: "agencije.json",
      requests: "zahtevi.json", search: "pretraga.json", files: "fajlovi" }
      : { readme: "readme.txt", account: "account.json", settings: "settings.json", apps: "applications.json", agencies: "agencies.json",
        requests: "requests.json", search: "search.json", files: "files" };
    const pretty = (x) => JSON.stringify(x, null, 2);
    const files = [
      { name: n.readme, data: t("acc.readme", { at: data.exported_at.slice(0, 16).replace("T", " "), brand: state.brand.name || "", ...n }) },
      { name: n.account, data: pretty(data.account) }, { name: n.settings, data: pretty(data.settings) },
      { name: n.apps, data: pretty(data.applications) }, { name: n.agencies, data: pretty(data.agencies) },
      { name: n.requests, data: pretty(data.requests) },
      { name: n.search, data: pretty({ search_everything: data.search_everything, ...data.search_state }) },
    ];
    const used = new Set();
    for (const f of data.files) {
      const r = await fetch(`/api/files/${encodeURIComponent(f.id)}`, { credentials: "same-origin" });
      if (!r.ok) continue;
      let name = `${n.files}/${f.created_at.slice(0, 10)} ${f.name}`.replace(/[\\:*?"<>|]/g, "_");
      while (used.has(name)) name = name.replace(/(\.\w+)?$/, "-1$1");
      used.add(name);
      files.push({ name, data: new Uint8Array(await r.arrayBuffer()) });
    }
    const a = el("a", { href: URL.createObjectURL(zip(files)), download: `${(state.brand.name || "data").toLowerCase().replace(/\W+/g, "-")}-${sr ? "podaci" : "data"}-${data.exported_at.slice(0, 10)}.zip` });
    document.body.append(a);
    a.click();
    a.remove();
    status.textContent = t("acc.exported", { n: data.files.length });
    status.className = "ok";
  } catch (e) { status.textContent = errText(e.code); status.className = "error"; }
  btn.textContent = label;
  btn.disabled = false;
}

// ---------- admin ----------
async function renderAdmin() {
  const root = $("#tab-admin");
  // redrawn after a change (new invite, delete…): keep the page where it was instead of jumping to the top
  const again = root.childElementCount > 0 && !root.querySelector(".loading-card");
  const y = scrollY;
  if (!again) root.replaceChildren(el("div", { class: "card muted loading-card", text: t("loading") }));
  let settings, users, invites;
  try {
    [settings, { users }, { invites }] = await Promise.all([api("GET", "/api/admin/settings"), api("GET", "/api/admin/users"), api("GET", "/api/admin/invites")]);
  } catch (e) {
    root.replaceChildren(el("div", { class: "card error", text: errText(e.code) }));
    return;
  }
  const status = el("p", { role: "status" });
  const saveSetting = async (body) => {
    try { await api("PUT", "/api/admin/settings", body); status.textContent = t("saved"); status.className = "ok"; }
    catch (e) { status.textContent = errText(e.code); status.className = "error"; }
  };
  const copy = async (text, btn) => {
    try { await navigator.clipboard.writeText(text); btn.textContent = t("ad.copied"); } catch { prompt("", text); }
  };
  const note = el("input", { type: "text", placeholder: t("ad.note_ph") });
  const runStatus = el("div", { role: "status", class: "run-status" });
  const start = async (full) => {
    runBtn.disabled = fullBtn.disabled = true;
    try {
      const r = await api("POST", "/api/admin/run", { full });
      if (!r.started) { runStatus.replaceChildren(t("ad.run_busy")); runStatus.className = "run-status warn"; }
    } catch (e) { runStatus.replaceChildren(errText(e.code)); runStatus.className = "run-status error"; }
    followRun(runStatus, [runBtn, fullBtn]);
  };
  // the posting archive and "search everything": limits and the safety, with what the archive takes now
  const nums = (list, cur, unit = "") => [...new Set([...list, cur])].sort((a, b) => a - b).map((n) => [String(n), `${n}${unit}`]);
  const numSetting = (key, label, list, unit = "") => el("label", {}, [t(label),
    selectEl(nums(list, settings[key], unit), String(settings[key]), (v) => saveSetting({ [key]: Number(v) }))]);
  const pool = el("div", { class: "muted", style: "margin-bottom:10px" }, [t("loading")]);
  api("GET", "/api/admin/pool").then((p) => {
    pool.replaceChildren(
      p.at ? t("ad.pool_now", { mb: p.size_mb, rows: p.rows, days: p.days, at: clock(p.at) }) : t("ad.pool_none"),
      p.level ? el("p", { class: "warn", text: t("ad.pool_shortened", { from: p.shortened_from, days: p.days }) }) : "");
  }).catch(() => pool.replaceChildren());
  const poolCard = el("div", { class: "card" }, [el("h2", { text: t("ad.pool") }), pool,
    el("div", { class: "grid two" }, [
      numSetting("search_all_per_day", "ad.sa_per_day", [1, 2, 3, 5, 10, 20]),
      numSetting("search_all_cooldown_min", "ad.sa_cooldown", [0, 5, 10, 15, 30, 60, 120], " min"),
      numSetting("search_all_send", "ad.sa_send", [5, 10, 15, 20, 30]),
      numSetting("pool_days", "ad.pool_days", [14, 21, 30, 45, 60, 90]),
      numSetting("pool_alert_mb", "ad.pool_alert", [200, 250, 300, 350, 400, 450], " MB"),
      numSetting("pool_step_mb", "ad.pool_step", [25, 50, 75, 100], " MB"),
    ]),
    el("p", { class: "muted", text: t("ad.pool_note") })]);
  const runBtn = el("button", { text: t("ad.run_now"), onclick: () => start(false) });
  const fullBtn = el("button", { class: "ghost", text: t("ad.run_full"), onclick: () => start(true) });
  const demoBtn = el("button", { class: "ghost small", text: t("ad.demo_onboarding"), onclick: () => openOnboarding(true) });
  followRun(runStatus, [runBtn, fullBtn]);
  root.replaceChildren(
    el("div", { class: "card" }, [el("div", { class: "row" }, [el("h2", { text: t("ad.search") }), el("div", { class: "row" }, [fullBtn, runBtn])]),
      el("p", { class: "muted", text: t("ad.run_note") }), el("p", { class: "muted", text: t("ad.full_note") }), runStatus,
      el("div", { class: "actions" }, [demoBtn, el("span", { class: "muted small", text: t("ad.demo_note") })])]),
    el("div", { class: "card" }, [
      el("div", { class: "grid two" }, [
        el("label", {}, [t("ad.registration"), selectEl([["invite_only", t("ad.invite_only")], ["open", t("ad.open")]], settings.registration,
          (v) => saveSetting({ registration: v }))]),
        el("label", {}, [t("ad.cv"), selectEl([["manual", t("ad.cv.manual")], ["claude_api", t("ad.cv.claude_api")]], settings.cv_generator,
          (v) => saveSetting({ cv_generator: v }))]),
        el("label", {}, [t("ad.cap"), selectEl(dollars([0, 1, 2, 5, 10, 20, 50, 100], settings.api_monthly_cap_usd),
          String(settings.api_monthly_cap_usd), (v) => saveSetting({ api_monthly_cap_usd: Number(v) }))]),
        el("label", {}, [t("ad.user_cap"), selectEl(dollars([0, 0.5, 1, 2, 5, 10], settings.api_user_monthly_cap_usd),
          String(settings.api_user_monthly_cap_usd), (v) => saveSetting({ api_user_monthly_cap_usd: Number(v) }))]),
      ]),
      status,
    ]),
    poolCard,
    el("div", { class: "card" }, [
      el("h2", { text: t("ad.invites") }),
      el("p", { class: "muted", text: t("ad.invite_how") }),
      el("div", { class: "invite-form" }, [el("label", { class: "grow" }, [t("ad.note"), note]),
        el("button", { text: t("ad.new_invite"), onclick: async () => {
          await api("POST", "/api/admin/invites", { note: note.value }); renderAdmin();
        } })]),
      el("div", { class: "list" }, invites.map((i) => {
        const link = `${location.origin}/?invite=${i.code}`;
        return el("div", { class: "item" }, [
          el("span", { class: "grow" }, [el("strong", { text: i.note || "—" }), " ",
            el("span", { class: "muted", text: [i.used_by ? t("ad.used") : t("ad.unused"), (i.created_at || "").slice(0, 10)].filter(Boolean).join(" · ") })]),
          !i.used_by && el("button", { class: "ghost small", text: t("ad.copy"), onclick: (e) => copy(link, e.target) }),
          !i.used_by && el("button", { class: "danger small", text: t("ad.delete"), onclick: async () => {
            await api("DELETE", `/api/admin/invites/${encodeURIComponent(i.code)}`); renderAdmin();
          } }),
        ]);
      })),
    ]),
    el("div", { class: "card" }, [el("h2", { text: t("ad.users") }),
      el("div", { class: "list" }, users.map((u) => {
        const self = u.id === state.me.id;
        return el("div", { class: "item" }, [
          el("span", { class: "grow" }, [el("strong", { text: u.name || (u.identities || "").replace(/^telegram:/, "") || u.id.slice(0, 8) }), " ",
            el("span", { class: "muted", text: [u.name ? u.identities : "", u.role === "admin" ? "admin" : "", self ? t("ad.you") : "",
              u.active ? "" : t("ad.disabled")].filter(Boolean).join(" · ") })]),
          !self && el("button", { class: "ghost small", text: u.role === "admin" ? t("ad.make_user") : t("ad.make_admin"), onclick: async () => {
            await api("PATCH", `/api/admin/users/${u.id}`, { role: u.role === "admin" ? "user" : "admin" }); renderAdmin();
          } }),
          !self && el("button", { class: u.active ? "danger small" : "ghost small", text: u.active ? t("ad.disable") : t("ad.enable"), onclick: async () => {
            await api("PATCH", `/api/admin/users/${u.id}`, { active: !u.active }); renderAdmin();
          } }),
        ]);
      }))]),
  );  if (again) scrollTo(0, y);
}

// dollar amounts for a dropdown, keeping a saved amount that isn't in the list
const dollars = (list, current) => [...new Set([...list, Number(current)])].sort((a, b) => a - b).map((n) => [String(n), `$${n}`]);

// ---------- the latest search ----------
// queued → running → done, shown with a turning hourglass while it lasts; checked every 5 seconds until it ends
const STALE_MIN = 40;
let runTimer = 0;
const minutesSince = (iso) => Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
const clock = (iso) => new Date(iso).toLocaleTimeString(lang() === "sr" ? "sr-Latn-RS" : "en-GB", { hour: "2-digit", minute: "2-digit" });
// "AI summaries: Gemini 12, Groq 3, without AI 1 · Gemini paused: 429 RESOURCE_EXHAUSTED"
function aiLine(sum) {
  if (!sum || !Object.keys(sum.by || {}).length) return null;
  const name = (k) => ({ gemini: "Gemini", groq: "Groq", none: t("ad.ai_none") })[k] || k;
  const paused = Object.entries(sum.paused || {});
  const text = t("ad.ai") + ": " + Object.entries(sum.by).map(([k, v]) => `${name(k)} ${v}`).join(", ") +
    paused.map(([k, why]) => ` · ${t("ad.ai_paused", { name: name(k), why })}`).join("");
  return { text, warn: paused.length > 0 || Boolean(sum.by.none) };
}

// "Not working: Hacker News – HTTPError 502, 3× in a row since 22.12. 19:00" – sites whose last visits failed
function failingLine(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const when = (iso) => new Date(iso).toLocaleString(lang() === "sr" ? "sr-Latn-RS" : "en-GB",
    { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `${t("ad.failing")}: ` + list.map((f) => t("ad.failing_item",
    { name: f.name, error: f.error, count: f.count, since: when(f.since) })).join(" · ");
}

async function followRun(box, buttons) {
  clearTimeout(runTimer);
  let run;
  try { run = await api("GET", "/api/admin/run"); } catch { return; }
  if (!box.isConnected) return; // the admin tab was left
  const since = run.started_at || run.requested_at;
  const busy = ["queued", "running"].includes(run.state) && since && minutesSince(since) < STALE_MIN;
  buttons.forEach((b) => { b.disabled = busy; });
  if (busy) {
    const text = (run.full ? `${t("ad.full")} – ` : "") + (run.state === "queued" ? t("ad.run_queued") : t("ad.run_running", { n: minutesSince(since) }));
    box.replaceChildren(el("span", { class: "hourglass", "aria-hidden": "true", text: "⏳" }), " ", text);
    box.className = "run-status";
    runTimer = setTimeout(() => followRun(box, buttons), 5000);
  } else if (run.state === "done") {
    const took = Math.max(1, Math.round((new Date(run.finished_at) - new Date(run.started_at)) / 60000));
    const ai = aiLine(run.summaries);
    const failing = failingLine(run.failing);
    box.replaceChildren((run.full ? `${t("ad.full")} – ` : "") +
      t("ad.run_done", { at: clock(run.finished_at), min: took, new: run.new ?? 0, sent: run.sent ?? 0, users: run.users ?? 0 }),
      ...(ai ? [el("br"), el("span", { class: ai.warn ? "warn" : "muted", text: ai.text })] : []),
      ...(failing ? [el("br"), el("span", { class: "warn", text: failing })] : []));
    box.className = "run-status ok";
  } else if (run.state) {
    box.replaceChildren(t("ad.run_stale"));
    box.className = "run-status warn";
  }
}

// ---------- version ----------
// "202611060230" → "v 06.11.2026 02:30" in the corner; a newer version.json reloads the page on the same tab and
// scroll position (unsaved edits survive as a draft, see markDirty)
const VERSION = "__V__";
function showVersion() {
  const m = VERSION.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})\d*$/);
  $("#version").textContent = m ? `v ${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}` : `v ${VERSION}`;
}
async function checkVersion() {
  if (document.visibilityState !== "visible" || !/^\d+$/.test(VERSION)) return;
  try {
    const { version } = await (await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" })).json();
    if (!version || version === VERSION) return;
    saveView();
    location.replace(`${location.pathname}?v=${version}${invite ? `&invite=${invite}` : ""}`);
  } catch { /* offline: try again later */ }
}
// the tab and scroll position survive any reload (a refresh, or a new version loading itself)
function saveView() {
  try { sessionStorage.setItem("view", JSON.stringify({ tab: state.tab, scroll: scrollY })); } catch { /* no memory: first tab */ }
}
window.addEventListener("pagehide", saveView);
function restoreView() {
  try {
    const view = JSON.parse(sessionStorage.getItem("view") || "null");
    if (view?.tab) state.tab = view.tab;
    return view?.scroll || 0;
  } catch { return 0; }
}

// ---------- start ----------
(async () => {
  setLang(store.get("lang") || ((navigator.language || "en").startsWith("sr") ? "sr" : "en"));
  const [brand, options] = await Promise.all([fetch("brand.json").then((r) => r.json()).catch(() => ({})),
    fetch("options.json").then((r) => r.json())]);
  Object.assign(state, { brand, options });
  showVersion();
  const scroll = restoreView();
  paintStatic();
  await boot();
  requestAnimationFrame(() => scrollTo(0, scroll));
  setInterval(checkVersion, 30000);
  document.addEventListener("visibilitychange", checkVersion);
})();
