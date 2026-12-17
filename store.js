/*
 * Customer storefront (store.html).
 *
 * Nothing here is product-specific. Every page is built from what the Product Studio saved:
 *   #/                     home: every active product, grouped by category
 *   #/p/<productId>        choose a journey when the product has several modules (Buy, Claim…)
 *   #/p/<productId>/<mod>  run the module's screens: fields, validation, screen APIs, rules, routing
 * At the end of a quote module the customer compares the product's plans, switches add-ons on and off,
 * compares up to 3 plans, then checks out. The server re-runs rules and re-prices before saving.
 */
const E = window.PolicyEngine;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sameText = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const TEXT_TYPES = ["Text", "Email", "Text area"];
const LOCALES = { USD: "en-US", INR: "en-IN", AUD: "en-AU", GBP: "en-GB", EUR: "en-IE", AED: "en-AE", MYR: "en-MY" };
/* Line icons and colours per category (shown on cards, the hero picker and the journey). */
const ICON_PATHS = {
  Motor: '<path d="M5 13l1.6-4.3A2 2 0 0 1 8.5 7.4h7a2 2 0 0 1 1.9 1.3L19 13"/><path d="M3.5 13h17a1 1 0 0 1 1 1v3.5a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1V14a1 1 0 0 1 1-1z"/><circle cx="7" cy="18.5" r="1.6"/><circle cx="17" cy="18.5" r="1.6"/>',
  Health: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/><path d="M7.5 12.5h2.8l1.3-2.3 2 4 1.2-1.7h1.7"/>',
  Life: '<path d="M3 12a9 9 0 0 1 18 0z"/><path d="M12 12v6.2a1.8 1.8 0 0 0 3.6 0"/><path d="M12 3v1"/>',
  Travel: '<path d="M21 4L3 11l6.5 2.5L12 20l3-6.5"/><path d="M21 4L9.5 13.5"/>',
  Home: '<path d="M3.5 11L12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5.5h4V20"/>',
  "Two wheeler": '<circle cx="5.5" cy="16.5" r="3"/><circle cx="18.5" cy="16.5" r="3"/><path d="M5.5 16.5L9 10h5.5l4 6.5"/><path d="M12.5 10l-1-3H9"/>',
  Insurance: '<path d="M12 3l8 3v6c0 5-3.4 8.5-8 9.6C7.4 20.5 4 17 4 12V6z"/><path d="M8.8 12.2l2.2 2.2 4.3-4.4"/>',
};
/* One pine-green family (the brand), with a few shades so categories still look a little different. */
const THEMES = { Motor: ["#00543E", "#D7F8E8"], Health: ["#0F6E53", "#D7F8E8"], Life: ["#476558", "#DCEDE4"], Travel: ["#0F6E53", "#D7F8E8"], Home: ["#476558", "#DCEDE4"], "Two wheeler": ["#00543E", "#D7F8E8"], Insurance: ["#00543E", "#D7F8E8"] };
const theme = (category) => THEMES[category] || THEMES.Insurance;
const icon = (category, size = 24) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[category] || ICON_PATHS.Insurance}</svg>`;
const themeStyle = (category) => `--c:${theme(category)[0]};--cs:${theme(category)[1]}`;
const MAX_COMPARE = 3;

let catalogue = [];          // storefront cards from /api/storefront/products
let filter = "All";          // home page category filter
let product = null;          // the configuration of the product being bought
let productId = null;
let journey = null;          // { moduleId, screenId, history, values, errors, formError, busy, stage }
let quote = null;
let prefill = null;          // answers typed in the home page quote card, carried into the journey            // { addons: Set, sort, compare: Set, result, planId, consent, error }

const money = (value, decimals = 2) => {
  const code = LOCALES[product?.rating?.currency] ? product.rating.currency : "USD";
  return new Intl.NumberFormat(LOCALES[code], { style: "currency", currency: code, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value || 0);
};
const displayValue = (value) => (Array.isArray(value) ? value.join(", ") : value === true ? "Yes" : value === false ? "No" : String(value ?? ""));
/** An answer as the customer reads it: the sum insured shows as money. */
const answerText = (field, value) => (field.id === product?.rating?.valueField && Number.isFinite(Number(value)) && value !== "" ? money(Number(value), 0) : displayValue(value));
const prettyStatus = (value) => { const text = String(value ?? "").replaceAll("_", " ").trim(); return text ? text[0].toUpperCase() + text.slice(1) : ""; };
const initials = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
const hue = (text) => [...String(text)].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 17);

function toast(message) {
  const element = $("#toast");
  element.textContent = message; element.classList.add("show");
  clearTimeout(toast.timer); toast.timer = setTimeout(() => element.classList.remove("show"), 3200);
}

async function getJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(body.error || `Request failed (${response.status})`); error.status = response.status; error.body = body; throw error; }
  return body;
}
const postJson = (url, payload) => getJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

/* ---------------- Product helpers (same behaviour as the studio's Customer preview) ---------------- */

const allFields = () => product.screens.flatMap((screen) => screen.fields || []);
const fieldById = (id) => allFields().find((field) => field.id === id);
const screenById = (id) => product.screens.find((screen) => screen.id === id);
const moduleById = (id) => (product.modules || []).find((module) => module.id === id);
/** A journey's screens in flow order: module.flow (Screen ID mapping), or, for older products, its screens in list order. */
const flowOf = (cfg, moduleId) => {
  const module = (cfg.modules || []).find((entry) => entry.id === moduleId);
  if (Array.isArray(module?.flow)) return module.flow.map((id) => cfg.screens.find((screen) => screen.id === id)).filter(Boolean);
  return cfg.screens.filter((screen) => (screen.moduleId || cfg.modules?.[0]?.id) === moduleId);
};
const moduleScreens = (moduleId) => flowOf(product, moduleId);
const listById = (id) => (product.references || []).find((list) => list.id === id);
const fieldOptions = (field) => (field.referenceId ? listById(field.referenceId)?.values : field.options) || [];
const isVisible = (item) => E.matchGroup(item.visibleWhen, journey.values);

function parentFieldOf(field) {
  const list = listById(field.referenceId);
  if (!list?.parentListId) return null;
  const moduleOf = (entry) => product.screens.find((screen) => (screen.fields || []).includes(entry))?.moduleId;
  const candidates = allFields().filter((entry) => entry !== field && entry.referenceId === list.parentListId);
  return candidates.find((entry) => moduleOf(entry) === moduleOf(field)) || candidates[0] || null;
}

function optionsFor(field) {
  const all = fieldOptions(field);
  const parent = parentFieldOf(field);
  if (!parent) return all;
  const answer = journey.values[parent.id];
  if (E.isEmpty(answer)) return [];
  const list = listById(field.referenceId);
  return all.filter((value) => { const under = list?.parentMap?.[value] || ""; return !under || sameText(under, answer); });
}

/** Required, number range, length, pattern and email checks for the visible fields of a screen. */
function validateScreen(screen) {
  const errors = {};
  for (const field of (screen.fields || []).filter(isVisible)) {
    const error = fieldError(field, journey.values[field.id]);
    if (error) errors[field.id] = error;
  }
  return errors;
}

const hasLimit = (value) => value !== null && value !== undefined && value !== "";

/** The checks set on one field in the Screen Wizard: required, number range, length, pattern, email. "" when the answer is fine. */
function fieldError(field, value) {
  if (field.required && (E.isEmpty(value) || (field.type === "Checkbox" && value !== true && value !== "true"))) return field.readOnly ? `${field.label} could not be filled automatically.` : `${field.label} is required.`;
  if (E.isEmpty(value)) return "";
  const text = String(value).trim();
  const split = E.segmentError(field, value);
  if (split) return split;
  if (field.type === "Number") {
    const number = Number(value);
    if (text === "" || !Number.isFinite(number)) return "Enter a valid number.";
    if (hasLimit(field.min) && number < Number(field.min)) return `Enter a value of at least ${field.min}.`;
    if (hasLimit(field.max) && number > Number(field.max)) return `Enter a value no greater than ${field.max}.`;
  }
  if (TEXT_TYPES.includes(field.type)) {
    if (field.minLength && text.length < field.minLength) return `Enter at least ${field.minLength} characters.`;
    if (field.maxLength && text.length > field.maxLength) return `Enter no more than ${field.maxLength} characters.`;
    if (field.pattern) { try { if (!new RegExp(field.pattern).test(text)) return field.patternMessage || "This value is not in the expected format."; } catch { /* invalid pattern ignored */ } }
  }
  if (field.type === "Email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return "Enter a valid email address.";
  if (field.type === "Date" && Number.isNaN(new Date(text).getTime())) return "Enter a valid date.";
  return "";
}

/** The screen's own API on Next (e.g. vehicle or pincode lookup); maps response keys into answers. */
async function callScreenApi(screen) {
  const config = screen.api || {};
  const method = config.method || "GET";
  const url = E.fillTemplate(config.url, journey.values, true);
  const body = method === "GET" ? undefined : config.body ? E.fillTemplate(config.body, journey.values, false) : JSON.stringify(journey.values);
  try {
    const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body });
    const text = await response.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = {}; }
    return { ok: response.ok, status: response.status, body: parsed };
  } catch (error) { return { ok: false, status: 0, body: { error: error.message } }; }
}

/* ---------------- Routing ---------------- */

async function route() {
  const [, page, id, moduleId] = location.hash.replace(/^#/, "").split("/");
  window.scrollTo(0, 0);
  try {
    if (page === "claims") { await renderClaims(); return; }
    if (page === "account") { await renderAccount(); return; }
    if (page === "resume" && id) { await resumeQuote(id); return; }
    if (page !== "p" || !id) { await renderHome(); if (page === "products") $("#products")?.scrollIntoView({ behavior: "smooth" }); return; }
    if (productId !== id || !product) {
      renderLoading("Loading product…");
      if (!catalogue.length) catalogue = await getJson("/api/storefront/products").catch(() => []);
      product = await getJson(`/api/storefront/products/${encodeURIComponent(id)}`);
      productId = id; journey = null; quote = null;
    }
    const modules = product.modules?.length ? product.modules : [{ id: undefined, name: "Get a quote", outcome: "quote" }];
    if (!moduleId) {
      if (modules.length === 1) { location.replace(`#/p/${id}/${modules[0].id}`); return; }
      renderJourneyChoice(); return;
    }
    if (!moduleById(moduleId)) { location.replace(`#/p/${id}`); return; }
    if (prefill?.productId === id && prefill.moduleId === moduleId) { startJourney(moduleId); Object.assign(journey.values, prefill.values); prefill = null; }
    else if (!journey || journey.moduleId !== moduleId) startJourney(moduleId);
    renderJourney();
  } catch (error) {
    renderProblem(error.status === 404 ? "This product is not available right now." : `We could not load this page: ${error.message}`);
  }
}

function renderLoading(text) { $("#app").innerHTML = `<div class="st-wrap st-loading"><span class="st-spinner"></span>${esc(text)}</div>`; }
function renderProblem(text) {
  $("#app").innerHTML = `<div class="st-wrap st-empty"><h1>Sorry</h1><p>${esc(text)}</p><a class="st-button" href="#/">See all products</a></div>`;
}

/* ---------------- Home ---------------- */

async function loadCatalogue() {
  if (catalogue.length) return true;
  renderLoading("Loading products…");
  try { catalogue = await getJson("/api/storefront/products"); return true; }
  catch { renderProblem("The product server is not running. Start python3 server.py and refresh."); return false; }
}

/** Journeys set up as "Claim" in the Screen Wizard, with the product (and so the category) they belong to. */
const claimJourneys = () => catalogue.flatMap((card) => card.journeys.filter((journey) => journey.kind === "claim").map((journey) => ({ card, journey })));

async function renderHome() {
  if (!(await loadCatalogue())) return;
  const categories = [...new Set(catalogue.map((card) => card.category))];
  renderNav(categories);
  const shown = catalogue.filter((card) => filter === "All" || card.category === filter);
  const insurers = [...new Set(catalogue.flatMap((card) => card.insurers))];
  const totalPlans = catalogue.reduce((sum, card) => sum + card.plans, 0);
  const tabs = quoteTabs();
  if (!tabs.some((tab) => tab.category === home.tab)) home.tab = (tabs.find((tab) => tab.category === "Motor") || tabs[0])?.category || "";
  const claims = claimJourneys();
  $("#app").innerHTML = `
    <section class="h3-hero" id="h3Hero">
      <div class="h3-scene" id="h3Scene" aria-hidden="true"></div>
      <div class="st-wrap h3-grid">
        <div class="h3-copy">
          <span class="h3-pill"><i></i>${catalogue.length} product${catalogue.length === 1 ? "" : "s"} live${insurers.length ? ` · ${totalPlans} plans from ${insurers.length} insurer${insurers.length === 1 ? "" : "s"}` : ""}</span>
          <h1>The smarter way<br />to insure your <span id="h3Noun">${esc(NOUNS[home.tab] || "future")}</span></h1>
          <p class="h3-lead">Compare, buy, renew and manage your insurance in one simple, secure place. Answer once and see every plan priced for you.</p>
          <ul class="h3-trust">
            <li>${trustIcon("scale")}<span><strong>Compare</strong>${insurers.length ? `${insurers.length} insurers` : "Side by side"}</span></li>
            <li>${trustIcon("bolt")}<span><strong>Instant</strong>Decision online</span></li>
            <li>${trustIcon("tag")}<span><strong>Fair prices</strong>Same answers</span></li>
            <li>${trustIcon("lock")}<span><strong>Secure</strong>Your data is safe</span></li>
          </ul>
        </div>
        <div class="h3-float" aria-label="Shortcuts">
          <a href="#/products">${trustIcon("doc")}<span><strong>Policy compare</strong>Find the best plan</span></a>
          <a href="#/account">${trustIcon("user")}<span><strong>My policies</strong>Quotes, policies, claims</span></a>
          ${claims.length ? `<a href="#/claims">${trustIcon("life")}<span><strong>Claims support</strong>We're here for you</span></a>` : ""}
        </div>
        <aside class="h3-quote" id="h3Quote" aria-label="Get an instant quote"></aside>
      </div>
    </section>

    ${insurers.length ? `<section class="h3-partners"><div class="st-wrap h3-partners-row">
      <div class="h3-partners-title"><strong>Compare plans from</strong><span>${insurers.length} trusted insurer${insurers.length === 1 ? "" : "s"}</span></div>
      <div class="h3-logos">${insurers.map((name) => `<span class="h3-logo" style="--h:${hue(name)}"><i>${esc(initials(name))}</i><span>${esc(name.split(" ")[0])}<small>${esc(name.split(" ").slice(1).join(" ") || "Insurance")}</small></span></span>`).join("")}</div>
    </div></section>` : ""}

    <section class="st-wrap st-section" id="products">
      <div class="h3-section-head"><div><span class="h3-eyebrow">OUR PRODUCTS</span><h2>Protection for every mile &amp; moment</h2><p>${catalogue.length} product${catalogue.length === 1 ? "" : "s"} available online today.</p></div>
        <div class="st-filter" role="tablist" aria-label="Filter by category">${["All", ...categories].map((category) => `<button role="tab" aria-selected="${category === filter}" class="${category === filter ? "active" : ""}" data-filter="${esc(category)}">${category === "All" ? "All" : esc(category)}</button>`).join("")}</div></div>
      ${shown.length ? `<div class="h3-slider">
        <button type="button" class="h3-arrow prev" data-slide="-1" aria-label="Previous products"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>
        <div class="st-products h3-track" id="h3Track">${shown.map(productCard).join("")}</div>
        <button type="button" class="h3-arrow next" data-slide="1" aria-label="More products"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg></button>
      </div><div class="h3-dots" id="h3Dots" aria-hidden="true"></div>` : `<div class="st-empty"><h3>No products yet</h3><p>Products appear here when they are switched on in the Product Studio.</p></div>`}
    </section>

    <section class="st-how"><div class="st-wrap">
      <div class="h3-section-head center"><div><span class="h3-eyebrow">HOW IT WORKS</span><h2>Covered in three simple steps</h2></div></div>
      <ol class="st-steps">
        <li><span>1</span><strong>Tell us about you</strong><p>A few quick questions. We check your answers as you go, so there are no surprises later.</p></li>
        <li><span>2</span><strong>Compare and personalise</strong><p>See every plan priced for you, side by side. Switch add-ons on and off and watch prices update.</p></li>
        <li><span>3</span><strong>Buy and relax</strong><p>Confirm online and get your policy number straight away. Claims are just as simple.</p></li>
      </ol>
    </div></section>

    <section class="st-wrap st-benefits">
      <div><span class="st-benefit-icon">${trustIcon("scale")}</span><strong>Compare in one go</strong><span>Every plan is priced from the same answers, so the comparison is fair.</span></div>
      <div><span class="st-benefit-icon">${trustIcon("bolt")}</span><strong>Instant decision</strong><span>Eligibility and price are checked as you go. No surprises at checkout.</span></div>
      <div><span class="st-benefit-icon">${trustIcon("tag")}</span><strong>Add only what you need</strong><span>Switch extras on and off and see every price change instantly.</span></div>
    </section>

    <section class="st-wrap"><div class="st-cta"><div><h2>Ready when you are</h2><p>Get a personalised price in about two minutes.</p></div><div class="st-cta-actions"><a class="st-button" href="#/products">Get a quote →</a>${claims.length ? '<a class="st-button light" href="#/claims">Make a claim</a>' : ""}</div></div></section>
    ${footerHtml(categories)}`;
  $$("[data-filter]").forEach((button) => button.addEventListener("click", () => { filter = button.dataset.filter; renderHome(); $("#products").scrollIntoView({ behavior: "smooth" }); }));
  drawQuoteCard();
  bindSlider();
}

/** Product cards in one row: arrows and dots move one card at a time; swipe and trackpad scroll work too. */
function bindSlider() {
  const track = $("#h3Track"); if (!track) return;
  const cards = () => $$(".st-pcard", track);
  const step = () => { const [first, second] = cards(); return second ? second.offsetLeft - first.offsetLeft : track.clientWidth; };
  const update = () => {
    const max = track.scrollWidth - track.clientWidth - 8;
    $(".h3-arrow.prev")?.toggleAttribute("disabled", track.scrollLeft <= 8);
    $(".h3-arrow.next")?.toggleAttribute("disabled", track.scrollLeft >= max);
    $(".h3-slider")?.classList.toggle("static", max <= 0);
    const perView = Math.max(1, Math.round(track.clientWidth / step()));
    const pages = Math.max(1, cards().length - perView + 1);
    const active = Math.min(pages - 1, Math.round(track.scrollLeft / step()));
    const dots = $("#h3Dots");
    if (dots) dots.innerHTML = pages > 1 ? Array.from({ length: pages }, (_, index) => `<i class="${index === active ? "on" : ""}"></i>`).join("") : "";
  };
  $$("[data-slide]").forEach((button) => button.addEventListener("click", () => track.scrollBy({ left: Number(button.dataset.slide) * step(), behavior: "smooth" })));
  track.addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
  window.addEventListener("resize", update);
  update();
}

/* ---------- Home: instant quote card ---------- */

const home = { tab: "", productByTab: {}, configs: {}, values: {}, errors: {} };
const NOUNS = { Motor: "car", Health: "health", Life: "family", Travel: "trip", Home: "home", "Two wheeler": "bike" };
const QUICK_TYPES = ["Dropdown", "Radio button", "Text", "Number", "Date", "Email", "Checkbox"];

/** One tab per category that has at least one product with a quote journey. */
function quoteTabs() {
  const tabs = [];
  catalogue.forEach((card) => {
    const journeyEntry = card.journeys.find((entry) => entry.outcome === "quote");
    if (!journeyEntry) return;
    let tab = tabs.find((entry) => entry.category === card.category);
    if (!tab) tabs.push(tab = { category: card.category, products: [] });
    tab.products.push({ card, moduleId: journeyEntry.id });
  });
  return tabs;
}

function trustIcon(name) {
  const paths = {
    scale: '<path d="M12 4v16M7 20h10M5 8h14M5 8l-2.5 6a3 3 0 0 0 5 0zM19 8l-2.5 6a3 3 0 0 0 5 0z"/>',
    bolt: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>',
    tag: '<path d="M3.5 12.5V4.5h8l9 9-8 8z"/><circle cx="8" cy="9" r="1.4"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    doc: '<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5z"/><path d="M13.5 3.5V8h4.5M9.5 12.5h5M9.5 16h5"/>',
    user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20.5c1.4-3.8 4.3-5.6 7.5-5.6s6.1 1.8 7.5 5.6"/>',
    life: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M6 6l3.5 3.5M18 6l-3.5 3.5M6 18l3.5-3.5M18 18l-3.5-3.5"/>',
    spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  };
  return `<svg class="h3-ic" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}

/** Up to four simple questions from the first screen of the product's quote journey. */
function quickFields(cfg, moduleId) {
  const screens = flowOf(cfg, moduleId).filter((screen) => screen.kind !== "summary");
  const first = screens.find((screen) => E.matchGroup(screen.visibleWhen, {}) && (screen.fields || []).length);
  if (!first) return [];
  const lists = cfg.references || [];
  const childList = (field) => Boolean(lists.find((list) => list.id === field.referenceId)?.parentListId);
  const fields = first.fields.filter((field) => QUICK_TYPES.includes(field.type) && !field.readOnly && !childList(field) && E.matchGroup(field.visibleWhen, {}));
  const inputs = fields.filter((field) => field.type !== "Checkbox").slice(0, 4);
  const check = fields.find((field) => field.type === "Checkbox");
  const chosenFields = check ? [...inputs, check] : inputs;
  chosenFields.screenId = first.id;
  return chosenFields;
}

const quickOptions = (cfg, field) => (field.referenceId ? (cfg.references || []).find((list) => list.id === field.referenceId)?.values : field.options) || [];

function quickFieldHtml(cfg, field) {
  const key = esc(field.id); const value = home.values[field.id] ?? field.defaultValue ?? ""; const error = home.errors[field.id];
  if (field.type === "Checkbox") return `<label class="h3-check"><input type="checkbox" data-quick="${key}" ${value === true || value === "true" ? "checked" : ""} /><span>${esc(quickOptions(cfg, field)[0] || field.label)}</span></label>`;
  let control;
  if (field.type === "Dropdown" || field.type === "Radio button") control = `<div class="h3-select"><select id="q-${key}" data-quick="${key}"><option value="">${esc(field.placeholder || "Select")}</option>${quickOptions(cfg, field).map((option) => `<option ${String(value) === option ? "selected" : ""}>${esc(option)}</option>`).join("")}</select></div>`;
  else {
    const type = field.type === "Number" ? "number" : field.type === "Date" ? "date" : field.type === "Email" ? "email" : "text";
    const limits = field.type === "Number" ? `inputmode="numeric" ${hasLimit(field.min) ? `min="${esc(field.min)}"` : ""} ${hasLimit(field.max) ? `max="${esc(field.max)}"` : ""}` : field.maxLength ? `maxlength="${esc(field.maxLength)}"` : "";
    control = `<input id="q-${key}" type="${type}" data-quick="${key}" value="${esc(value)}" placeholder="${esc(field.placeholder || "")}" ${limits} ${error ? `aria-invalid="true" aria-describedby="qerr-${key}"` : ""} />`;
  }
  return `<div class="h3-field ${error ? "invalid" : ""}"><label for="q-${key}">${esc(field.label)}${field.required ? ' <em aria-hidden="true">*</em>' : ""}</label>${control}${error ? `<span class="h3-err" id="qerr-${key}">${esc(error)}</span>` : field.helpText ? `<small class="h3-help">${esc(field.helpText)}</small>` : ""}</div>`;
}

async function drawQuoteCard() {
  const box = $("#h3Quote"); if (!box) return;
  const tabs = quoteTabs();
  const tab = tabs.find((entry) => entry.category === home.tab);
  $("#h3Scene").innerHTML = sceneSvg(home.tab);
  $("#h3Hero").setAttribute("style", themeStyle(home.tab || "Insurance"));
  setNoun(NOUNS[home.tab] || "future");
  if (!tab) { box.innerHTML = `<div class="h3-quote-inner"><h2>Get an instant <span>quote</span></h2><p class="h3-quote-sub">Quotes appear here when a product with a quote journey is switched on in the Product Studio.</p></div>`; return; }
  const chosen = tab.products.find((entry) => entry.card.id === home.productByTab[tab.category]) || tab.products[0];
  home.productByTab[tab.category] = chosen.card.id;
  const head = `<h2>Get an instant <span>quote</span></h2>
    <p class="h3-quote-sub">${chosen.card.plans > 1 ? `Compare ${chosen.card.plans} plans in under 2 minutes.` : "Your price in about 2 minutes."} No paperwork.</p>
    <div class="h3-tabs" role="tablist">${tabs.map((entry) => `<button type="button" role="tab" aria-selected="${entry === tab}" class="${entry === tab ? "active" : ""}" data-qtab="${esc(entry.category)}" style="${themeStyle(entry.category)}"><span>${icon(entry.category, 18)}</span>${esc(entry.category)}</button>`).join("")}</div>
    ${tab.products.length > 1 ? `<div class="h3-products">${tab.products.map((entry) => `<button type="button" class="${entry === chosen ? "active" : ""}" data-qproduct="${esc(entry.card.id)}">${esc(entry.card.name)}</button>`).join("")}</div>` : ""}`;
  let cfg = home.configs[chosen.card.id];
  if (!cfg) {
    box.innerHTML = `<div class="h3-quote-inner">${head}<div class="h3-skeleton"><i></i><i></i><i></i><i></i></div></div>`;
    bindQuoteCard();
    try { cfg = home.configs[chosen.card.id] = await getJson(`/api/storefront/products/${encodeURIComponent(chosen.card.id)}`); }
    catch { cfg = home.configs[chosen.card.id] = { screens: [], modules: [] }; }
    if (home.productByTab[home.tab] !== chosen.card.id) return; // the visitor moved on meanwhile
  }
  const fields = quickFields(cfg, chosen.moduleId);
  const count = chosen.card.insurers.length;
  box.innerHTML = `<div class="h3-quote-inner">${head}
    <form id="h3Form" novalidate>
      <div class="h3-fields">${fields.map((field) => quickFieldHtml(cfg, field)).join("")}</div>
      ${fields.length ? "" : `<p class="h3-quote-sub">Start the quote and we'll ask a few short questions.</p>`}
      <button type="submit" class="h3-btn primary block">Get quote now <span aria-hidden="true">→</span></button>
    </form>
    <div class="h3-match">${trustIcon("spark")}<span>${count > 1 ? `We match you with <strong>${count} insurers</strong> for ${esc(chosen.card.name)}, side by side.` : `<strong>${esc(chosen.card.name)}</strong>: instant decision, buy online.`}</span></div>
  </div>`;
  bindQuoteCard(cfg, fields, chosen);
}

function setNoun(word) {
  const node = $("#h3Noun"); if (!node || node.textContent === word) return;
  node.classList.remove("swap"); void node.offsetWidth; node.textContent = word; node.classList.add("swap");
}

function bindQuoteCard(cfg, fields = [], chosen) {
  $$("[data-qtab]").forEach((button) => button.addEventListener("click", () => { if (home.tab === button.dataset.qtab) return; home.tab = button.dataset.qtab; home.values = {}; home.errors = {}; drawQuoteCard(); }));
  $$("[data-qproduct]").forEach((button) => button.addEventListener("click", () => { home.productByTab[home.tab] = button.dataset.qproduct; home.values = {}; home.errors = {}; drawQuoteCard(); }));
  const form = $("#h3Form"); if (!form || !chosen) return;
  const fieldOf = (key) => fields.find((field) => field.id === key);
  const answers = () => {
    const values = {};
    fields.forEach((field) => { const value = home.values[field.id] ?? field.defaultValue; if (!E.isEmpty(value)) values[field.id] = field.type === "Number" && String(value).trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : typeof value === "string" ? value.trim() : value; });
    return values;
  };
  /** Field checks first, then the product's own "validate" rules for these questions (e.g. year in the future). */
  const check = (only) => {
    const errors = {};
    fields.forEach((field) => { const error = fieldError(field, home.values[field.id] ?? field.defaultValue); if (error) errors[field.id] = error; });
    const values = answers();
    const evaluation = E.evaluateRules(cfg.rules || [], values, { screenId: fields.screenId });
    Object.entries(evaluation.errors || {}).forEach(([key, message]) => { if (fieldOf(key) && !errors[key] && !E.isEmpty(values[key])) errors[key] = message; });
    return only ? (errors[only] ? { [only]: errors[only] } : {}) : errors;
  };
  const showError = (key, message) => {
    const input = form.querySelector(`[data-quick="${CSS.escape(key)}"]`); const wrap = input?.closest(".h3-field"); if (!wrap) return;
    wrap.classList.toggle("invalid", Boolean(message));
    wrap.querySelector(".h3-err")?.remove();
    if (message) { input.setAttribute("aria-invalid", "true"); wrap.insertAdjacentHTML("beforeend", `<span class="h3-err" id="qerr-${esc(key)}">${esc(message)}</span>`); }
    else input.removeAttribute("aria-invalid");
  };
  form.addEventListener("input", (event) => { const key = event.target.dataset.quick; if (!key) return; home.values[key] = event.target.type === "checkbox" ? event.target.checked : event.target.value; if (home.errors[key]) { const left = check(key)[key]; if (!left) { delete home.errors[key]; showError(key, ""); } } });
  form.addEventListener("focusout", (event) => {
    const key = event.target.dataset.quick; if (!key || event.target.type === "checkbox") return;
    if (E.isEmpty(home.values[key]) && !home.errors[key]) return; // don't nag about a field the visitor has only passed through
    const message = check(key)[key] || "";
    if (message) home.errors[key] = message; else delete home.errors[key];
    showError(key, message);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    home.errors = check();
    if (Object.keys(home.errors).length) {
      Object.keys(home.values).concat(fields.map((field) => field.id)).forEach((key) => showError(key, home.errors[key] || ""));
      form.querySelector(".h3-field.invalid input, .h3-field.invalid select")?.focus();
      return;
    }
    const values = answers();
    prefill = { productId: chosen.card.id, moduleId: chosen.moduleId, values };
    location.hash = `#/p/${chosen.card.id}/${chosen.moduleId}`;
  });
}

/** Background illustration for the hero: a city skyline with a scene for the chosen category. */
function sceneSvg(category) {
  const towers = [[40, 210, 60], [110, 150, 48], [168, 250, 70], [248, 120, 44], [300, 190, 58], [368, 280, 64], [442, 170, 46], [498, 230, 60], [568, 140, 50], [628, 300, 72], [710, 180, 52], [772, 240, 58], [840, 160, 50], [900, 270, 66], [976, 200, 54], [1040, 140, 48], [1098, 230, 62]];
  const skyline = towers.map(([x, h, w], index) => {
    const y = 420 - h; let windows = "";
    for (let row = y + 18; row < 404; row += 22) for (let col = x + 10; col < x + w - 10; col += 14) if ((row + col + index) % 3) windows += `<rect x="${col}" y="${row}" width="6" height="9" rx="1"/>`;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" class="b${index % 3}"/>${index % 4 === 1 ? `<rect x="${x + w / 2 - 2}" y="${y - 28}" width="4" height="28" class="b0"/>` : ""}<g class="win">${windows}</g>`;
  }).join("");
  const trees = [60, 150, 980, 1060, 1130].map((x, index) => `<g class="tree"><rect x="${x - 3}" y="${400 - (index % 2) * 10}" width="6" height="${24 + (index % 2) * 10}" rx="2"/><circle cx="${x}" cy="${392 - (index % 2) * 10}" r="${26 - (index % 3) * 4}"/><circle cx="${x - 16}" cy="${404 - (index % 2) * 10}" r="16"/><circle cx="${x + 16}" cy="${402 - (index % 2) * 10}" r="18"/></g>`).join("");
  const heroes = {
    Motor: `<g transform="translate(430 322) scale(.66)" class="hero-obj"><ellipse cx="200" cy="148" rx="230" ry="16" class="shadow"/><path d="M20 110 C22 84 40 74 78 68 L150 30 C170 20 196 16 230 16 L300 18 C330 20 350 30 372 52 L398 76 C420 80 436 92 438 112 L440 128 C440 136 434 140 426 140 L32 140 C24 140 18 134 18 126 Z" class="body"/><path d="M160 38 C176 30 196 27 226 27 L232 27 L236 70 L118 72 Z" class="glass"/><path d="M248 27 L298 29 C322 31 338 40 356 58 L368 70 L252 70 Z" class="glass"/><path d="M30 104 L80 102" class="line"/><path d="M400 98 L432 100" class="lamp"/><circle cx="104" cy="138" r="34" class="tyre"/><circle cx="104" cy="138" r="16" class="rim"/><circle cx="344" cy="138" r="34" class="tyre"/><circle cx="344" cy="138" r="16" class="rim"/></g>`,
    Health: `<g transform="translate(470 200) scale(.75)" class="hero-obj"><path d="M140 250 C40 190 0 140 0 90 C0 40 40 10 82 10 C108 10 128 24 140 46 C152 24 172 10 198 10 C240 10 280 40 280 90 C280 140 240 190 140 250 Z" class="body"/><path d="M40 120 H100 L118 84 L146 150 L166 104 L178 120 H240" class="pulse"/><g transform="translate(220 170)"><circle r="42" class="badge"/><path d="M-8 -22 H8 V-8 H22 V8 H8 V22 H-8 V8 H-22 V-8 H-8 Z" class="cross"/></g></g>`,
    Life: `<g transform="translate(450 200) scale(.72)" class="hero-obj"><path d="M10 120 C30 40 110 0 170 0 C230 0 310 40 330 120 Z" class="body"/><path d="M10 120 Q52 100 94 120 Q132 100 170 120 Q208 100 246 120 Q288 100 330 120" class="rib"/><path d="M170 120 V270 Q170 292 150 292" class="handle"/><g class="people"><circle cx="110" cy="190" r="18"/><path d="M84 292 V240 Q84 216 110 216 Q136 216 136 240 V292 Z"/><circle cx="226" cy="190" r="18"/><path d="M200 292 V240 Q200 216 226 216 Q252 216 252 240 V292 Z"/><circle cx="168" cy="226" r="13"/><path d="M150 292 V258 Q150 242 168 242 Q186 242 186 258 V292 Z"/></g></g>`,
    Travel: `<g transform="translate(420 200) scale(.7)" class="hero-obj"><path d="M0 230 Q180 80 380 120" class="trail"/><g transform="translate(300 40) rotate(-14)"><path d="M0 40 L150 30 C170 28 180 36 180 44 C180 52 170 58 150 56 L0 48 Z" class="body"/><path d="M70 36 L40 -20 L62 -20 L110 34 Z" class="glass"/><path d="M70 52 L40 108 L62 108 L110 54 Z" class="glass"/><path d="M8 40 L-10 14 L4 14 L26 38 Z" class="glass"/></g><circle cx="80" cy="250" r="60" class="badge"/><path d="M20 250 H140 M80 190 C50 220 50 280 80 310 M80 190 C110 220 110 280 80 310" class="rib"/></g>`,
    Home: `<g transform="translate(470 210) scale(.75)" class="hero-obj"><path d="M0 130 L150 20 L300 130" class="roof"/><rect x="30" y="120" width="240" height="160" rx="6" class="body"/><rect x="120" y="190" width="60" height="90" rx="4" class="glass"/><rect x="56" y="150" width="46" height="40" rx="4" class="glass"/><rect x="198" y="150" width="46" height="40" rx="4" class="glass"/></g>`,
  };
  const fallback = `<g transform="translate(500 190) scale(.8)" class="hero-obj"><path d="M120 0 L240 46 V140 C240 220 186 274 120 296 C54 274 0 220 0 140 V46 Z" class="body"/><path d="M70 150 L108 188 L178 112" class="pulse"/></g>`;
  return `<svg viewBox="0 0 1200 470" preserveAspectRatio="xMidYMax slice" role="presentation">
    <defs><linearGradient id="h3sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--cs)" stop-opacity=".0"/><stop offset="1" stop-color="var(--cs)" stop-opacity=".9"/></linearGradient></defs>
    <rect width="1200" height="470" fill="url(#h3sky)"/>
    <circle cx="880" cy="120" r="90" class="sun"/>
    <g class="sky">${skyline}</g>${trees}
    <rect y="436" width="1200" height="34" class="ground"/>
    ${heroes[category] || heroes[category === "Two wheeler" ? "Motor" : ""] || fallback}
  </svg>`;
}

function productCard(card) {
  const quoteJourney = card.journeys.find((entry) => entry.outcome === "quote");
  const others = card.journeys.filter((entry) => entry !== quoteJourney);
  return `<article class="st-pcard" style="${themeStyle(card.category)}">
    <div class="st-pcard-top"><span class="st-pcard-icon">${icon(card.category, 28)}</span>${card.plans > 1 ? `<span class="st-pcard-badge">Compare ${card.plans} plans</span>` : `<span class="st-pcard-badge soft">Instant quote</span>`}</div>
    <span class="st-pcard-cat">${esc(card.category)}</span>
    <h3>${esc(card.name)}</h3>
    <p>${esc(card.tagline)}</p>
    ${card.highlights.length ? `<ul class="st-checks">${card.highlights.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : `<ul class="st-checks"><li>Quote in ${card.steps || 2} short steps</li><li>Instant decision online</li></ul>`}
    <div class="st-pcard-foot">
      ${card.insurers.length ? `<div class="st-avatars">${card.insurers.slice(0, 4).map((name) => `<i style="--h:${hue(name)}" title="${esc(name)}">${esc(initials(name))}</i>`).join("")}<span>${card.insurers.length} insurer${card.insurers.length === 1 ? "" : "s"}</span></div>` : `<div class="st-avatars"><span>⏱ About 2 minutes</span></div>`}
      <div class="st-pcard-actions">${quoteJourney ? `<a class="st-button" href="#/p/${esc(card.id)}/${esc(quoteJourney.id)}">Get quote →</a>` : ""}${others.map((entry) => `<a class="st-text-link" href="#/p/${esc(card.id)}/${esc(entry.id)}">${esc(entry.name)} →</a>`).join("")}</div>
    </div>
  </article>`;
}

function footerHtml(categories) {
  return `<footer class="st-footer"><div class="st-wrap st-footer-grid">
    <div><a class="st-brand light" href="#/"><span class="st-logo"><svg viewBox="0 0 32 32" width="30" height="30"><rect width="32" height="32" rx="8" fill="#D7F8E8"/><path d="M16 6.5l7.5 3.2v5.6c0 4.7-3.2 8.2-7.5 9.6-4.3-1.4-7.5-4.9-7.5-9.6V9.7z" fill="none" stroke="#003828" stroke-width="2" stroke-linejoin="round"/><path d="M12.6 16l2.4 2.4 4.4-4.6" fill="none" stroke="#003828" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span><strong>Northstar <em>Insure</em></strong></span></a><p>Compare, choose and buy insurance online. Every product, question, rule and price on this site comes from the Product Studio.</p></div>
    <div><strong>Products</strong>${catalogue.map((card) => `<a href="#/p/${esc(card.id)}">${esc(card.name)}</a>`).join("")}</div>
    <div><strong>Help</strong><a href="#/products">Get a quote</a>${claimJourneys().length ? '<a href="#/claims">Make a claim</a>' : ""}<span>Demo storefront · not a real insurer</span></div>
  </div></footer>`;
}

async function renderClaims() {
  if (!(await loadCatalogue())) return;
  renderNav([...new Set(catalogue.map((card) => card.category))]);
  const claims = claimJourneys();
  $("#app").innerHTML = `<div class="st-wrap st-choice"><a class="st-back" href="#/" aria-label="Back to home">←</a>
    <span class="st-eyebrow">CLAIMS</span><h1>Make a claim</h1><p class="st-lead">Choose your product. It takes a few minutes and you get a reference straight away.</p>
    <div class="st-choice-grid">${claims.map(({ card, journey }) => `<a class="st-choice-card" style="${themeStyle(card.category)}" href="#/p/${esc(card.id)}/${esc(journey.id)}"><span class="st-choice-icon">${icon(card.category, 22)}</span><span class="st-choice-cat">${esc(card.category)}</span><strong>${esc(journey.name)}</strong><span>${esc(card.name)}</span><em>→</em></a>`).join("") || `<p class="st-muted">No products take claims online yet.</p>`}</div></div>`;
}

function renderNav(categories) {
  $("#storeNav").innerHTML = categories.map((category) => `<button type="button" data-nav="${esc(category)}" class="${filter === category ? "active" : ""}">${esc(category)}</button>`).join("") + (claimJourneys().length ? `<a href="#/claims" class="st-nav-link">Claims</a>` : "") + `<a href="#/account" class="st-nav-link st-nav-account ${location.hash.startsWith("#/account") ? "active" : ""}"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>My policies</a>`;
  $$("[data-nav]").forEach((button) => button.addEventListener("click", () => { filter = button.dataset.nav; if (location.hash !== "#/products") location.hash = "#/products"; else { renderHome(); $("#products")?.scrollIntoView({ behavior: "smooth" }); } }));
}

function renderJourneyChoice() {
  $("#app").innerHTML = `<div class="st-wrap st-choice"><a class="st-back" href="#/">← All products</a>
    <span class="st-eyebrow">${esc(productCategory().toUpperCase())}</span><h1>${esc(product.productName)}</h1><p class="st-lead">What would you like to do?</p>
    <div class="st-choice-grid">${product.modules.map((module) => `<a class="st-choice-card" style="${themeStyle(productCategory())}" href="#/p/${esc(productId)}/${esc(module.id)}"><span class="st-choice-icon">${module.outcome === "quote" ? icon(productCategory(), 22) : "✓"}</span><strong>${esc(module.name)}</strong><span>${esc(module.description || (module.outcome === "quote" ? "Get a price and buy online" : "Get a reference straight away"))}</span><em>→</em></a>`).join("")}</div></div>`;
}

/* ---------------- Journey ---------------- */

/** Category of the open product: its storefront setting, or what the home page card says. */
const productCategory = () => { const set = product?.storefront?.category; return set && set !== "Other" ? set : catalogue.find((card) => card.id === productId)?.category || "Insurance"; };

function startJourney(moduleId) {
  journey = { moduleId, screenId: null, history: [], values: {}, errors: {}, formError: "", busy: false, stage: "form" };
  quote = null;
  const screens = moduleScreens(moduleId);
  journey.screenId = screens.find((screen) => E.matchGroup(screen.visibleWhen, {}))?.id || screens[0]?.id;
}

const currentModule = () => moduleById(journey.moduleId) || { outcome: "quote", name: "" };
const formScreens = () => moduleScreens(journey.moduleId).filter((screen) => screen.kind !== "summary" && (screen.fields || []).length && isVisible(screen));

/** Stepper: the module's visible form screens, then Quotes + Checkout (quote modules) or Done. */
/** Every step of the journey: the visible form screens, then Compare plans + Checkout (or Done). */
function journeySteps() {
  const steps = formScreens().map((screen) => ({ key: screen.id, label: screen.name }));
  if (currentModule().outcome === "quote") steps.push({ key: "quotes", label: "Compare plans" }, { key: "checkout", label: "Checkout" });
  else steps.push({ key: "done", label: "Done" });
  const activeKey = journey.stage === "form" ? journey.screenId : journey.stage === "bought" ? "checkout" : journey.stage;
  const activeIndex = Math.max(0, steps.findIndex((step) => step.key === activeKey));
  return { steps, activeIndex };
}

function stepper() {
  const { steps, activeIndex } = journeySteps();
  return `<ol class="st-stepper">${steps.map((step, index) => `<li class="${index < activeIndex ? "done" : index === activeIndex ? "active" : ""}"><span>${index < activeIndex ? "✓" : index + 1}</span>${esc(step.label)}</li>`).join("")}</ol>`;
}

/** Left column: the product and the answers so far, each with a link back to its screen. */
function summaryCard() {
  const answered = formScreens().flatMap((screen) => (screen.fields || []).filter((field) => isVisible(field) && !E.isEmpty(journey.values[field.id])).map((field) => ({ field, screen })));
  const done = new Set(journey.history);
  return `<aside class="st-summary">
    <div class="st-summary-head"><span class="st-product-icon small" style="${themeStyle(productCategory())}">${icon(productCategory(), 22)}</span><div><strong>${esc(product.productName)}</strong><small>${esc(currentModule().name)}</small></div></div>
    ${routeHtml()}
    ${answered.length ? `<div class="st-answers"><span class="st-route-title">Your answers</span><dl>${answered.slice(0, 8).map(({ field, screen }) => `<div><dt>${esc(field.label)}</dt><dd>${esc(answerText(field, journey.values[field.id]))}${done.has(screen.id) && !journey.busy ? ` <button type="button" class="st-link" data-edit-screen="${esc(screen.id)}">Edit</button>` : ""}</dd></div>`).join("")}</dl>${answered.length > 8 ? `<small class="st-muted">+ ${answered.length - 8} more answers</small>` : ""}</div>` : ""}
  </aside>${journey.stage === "form" ? helpCard() : ""}`;
}

/** The steps of the journey (always shown), so the customer knows where they are. */
function routeHtml() {
  const { steps, activeIndex } = journeySteps();
  return `<div class="st-route"><span class="st-route-title">Your journey · ${steps.length} steps</span><ol>${steps.map((step, index) => `<li class="${index < activeIndex ? "done" : index === activeIndex ? "active" : ""}"><i>${index < activeIndex ? "✓" : index + 1}</i>${esc(step.label)}</li>`).join("")}</ol></div>`;
}

function helpCard() {
  return `<aside class="st-help-card"><strong>Good to know</strong><ul class="st-checks"><li>Answers are checked as you type, so there are no surprises later</li><li>You can go back and change any answer before you buy</li>${currentModule().outcome === "quote" ? "<li>Every plan is priced from the same answers</li>" : "<li>You get a reference number straight away</li>"}</ul></aside>`;
}

function goToScreen(screenId) {
  const index = journey.history.indexOf(screenId);
  if (index < 0) return;
  journey.history = journey.history.slice(0, index);
  journey.screenId = screenId; journey.stage = "form"; journey.errors = {}; journey.formError = "";
  renderJourney();
}

function renderJourney() {
  const screen = screenById(journey.screenId);
  if (journey.stage === "form" && (!screen || screen.kind === "summary" || !(screen.fields || []).length)) { finishForms(); return; }
  let main = "";
  let aside = summaryCard();
  if (journey.stage === "form") main = formHtml(screen);
  else if (journey.stage === "quotes") { main = quotesHtml(); aside = summaryCard() + addonsPanel(); }
  else if (journey.stage === "checkout") main = checkoutHtml();
  else if (journey.stage === "bought") main = boughtHtml();
  else if (journey.stage === "done") main = doneHtml();
  else if (journey.stage === "blocked") main = blockedHtml();
  else if (journey.stage === "sending") main = `<div class="st-loading"><span class="st-spinner"></span>Sending your request…</div>`;
  const { steps, activeIndex } = journeySteps();
  const finished = ["bought", "done"].includes(journey.stage);
  const percent = finished ? 100 : Math.round((activeIndex / steps.length) * 100);
  $("#app").innerHTML = `<div class="st-jhead" style="${themeStyle(productCategory())}"><div class="st-wrap">
      <div class="st-jhead-row"><a class="st-back" href="#/" aria-label="Back to all products">←</a><span class="st-jhead-icon">${icon(productCategory(), 26)}</span>
        <div class="st-jhead-copy"><small>${esc(productCategory())} · ${esc(currentModule().name)}</small><h2>${esc(product.productName)}</h2></div>
        <div class="st-jprogress" aria-label="Progress"><span>${finished ? "Completed" : journey.stage === "blocked" ? "Needs review" : `Step ${activeIndex + 1} of ${steps.length}`}</span><div><i style="width:${percent}%"></i></div></div></div>
      ${["bought", "blocked"].includes(journey.stage) ? "" : stepper()}
    </div></div>
    <div class="st-wrap st-journey">
      <div class="st-journey-body ${journey.stage === "quotes" ? "wide" : ""}"><div class="st-side">${aside}</div><section class="st-panel">${main}</section></div>
    </div>${journey.stage === "quotes" ? compareTray() : ""}`;
  bindJourney(screen);
  packGrid();
  const place = `${journey.stage}|${journey.screenId}`;
  if (place !== journey.lastPlace) { if (journey.lastPlace) window.scrollTo({ top: 0, behavior: "smooth" }); journey.lastPlace = place; }
}

function fieldHtml(field, columns) {
  const parent = parentFieldOf(field);
  const waiting = Boolean(parent) && E.isEmpty(journey.values[parent.id]);
  const options = optionsFor(field);
  if (parent && !E.isEmpty(journey.values[field.id]) && ![].concat(journey.values[field.id]).every((answer) => options.some((option) => sameText(option, answer)))) delete journey.values[field.id];
  const value = journey.values[field.id] ?? "";
  const error = journey.errors[field.id];
  const key = esc(field.id);
  const lock = field.readOnly || waiting ? "disabled" : "";
  const describedBy = error ? `aria-describedby="err-${key}" aria-invalid="true"` : "";
  let control;
  if (field.type === "Dropdown") control = `<select id="f-${key}" data-field="${key}" ${lock} ${describedBy}><option value="">${esc(waiting ? `Choose “${parent.label}” first` : field.placeholder || "Select an option")}</option>${options.map((option) => `<option value="${esc(option)}" ${String(value) === option ? "selected" : ""}>${esc(option)}</option>`).join("")}</select>`;
  else if (field.type === "Checkbox") control = `<label class="st-check"><input type="checkbox" id="f-${key}" data-field="${key}" ${value === true || value === "true" ? "checked" : ""} ${lock} />${esc(options[0] || field.label)}</label>`;
  else if (field.type === "Radio button") control = `<div class="st-pills" role="radiogroup">${options.map((option) => `<label class="st-pill"><input type="radio" name="${key}" data-field="${key}" value="${esc(option)}" ${String(value) === option ? "checked" : ""} ${lock} /><span>${esc(option)}</span></label>`).join("")}</div>`;
  else if (field.type === "Pick list") { const chosen = Array.isArray(value) ? value : []; control = `<div class="st-pills">${options.map((option) => `<label class="st-pill"><input type="checkbox" data-field="${key}" value="${esc(option)}" ${chosen.includes(option) ? "checked" : ""} ${lock} /><span>${esc(option)}</span></label>`).join("")}</div>`; }
  else if (E.segmentSpec(field)) control = E.segmentsHtml(field, value, { dataAttr: "data-field", idPrefix: "f-", disabled: Boolean(lock) || field.readOnly });
  else if (field.type === "Text area") control = `<textarea id="f-${key}" data-field="${key}" rows="4" placeholder="${esc(field.placeholder || "")}" ${field.readOnly ? "readonly" : ""} ${field.maxLength ? `maxlength="${field.maxLength}"` : ""} ${describedBy}>${esc(value)}</textarea>`;
  else {
    const type = field.type === "Number" ? "number" : field.type === "Date" ? "date" : field.type === "Email" ? "email" : "text";
    const limits = field.type === "Number" ? `${field.min !== undefined && field.min !== "" && field.min !== null ? `min="${esc(field.min)}"` : ""} ${field.max !== undefined && field.max !== "" && field.max !== null ? `max="${esc(field.max)}"` : ""}` : field.maxLength ? `maxlength="${field.maxLength}"` : "";
    control = `<input id="f-${key}" type="${type}" data-field="${key}" value="${esc(value)}" placeholder="${esc(field.readOnly ? "Filled automatically" : field.placeholder || "")}" ${limits} ${field.readOnly ? "readonly" : ""} ${describedBy} />`;
  }
  return `<div class="st-field ${error ? "invalid" : ""} ${isVisible(field) ? "" : "hidden"} ${field.readOnly ? "readonly" : ""}" data-wrap="${key}" data-span="${Number(field.width) || 1}" style="grid-column: span ${Math.min(field.width || 1, columns)}">
    <label for="f-${key}">${esc(field.label)}${field.required ? ' <em aria-hidden="true">*</em>' : ""}</label>${control}
    ${field.helpText ? `<small class="st-help">${esc(field.helpText)}</small>` : ""}${error ? `<span class="st-error" id="err-${key}">${esc(error)}</span>` : ""}</div>`;
}

/** Loose fields sit in the screen grid; a field group is a titled card with its own fields per row. */
function blocksHtml(screen, columns) {
  const groups = screen.groups || [];
  const done = new Set();
  return screen.fields.map((field) => {
    const group = field.groupId && groups.find((entry) => entry.id === field.groupId);
    if (!group) return fieldHtml(field, columns);
    if (done.has(group.id)) return "";
    done.add(group.id);
    const members = screen.fields.filter((entry) => entry.groupId === group.id);
    const cols = Math.min(12, Math.max(1, Number(group.columns) || 2));
    return `<fieldset class="st-group ${members.some(isVisible) ? "" : "hidden"}" data-group="${esc(group.id)}"><legend>${esc(group.title)}</legend><div class="st-grid" data-cols="${cols}" style="--cols:${cols}">${members.map((field) => fieldHtml(field, cols)).join("")}</div></fieldset>`;
  }).join("");
}

function formHtml(screen) {
  for (const field of screen.fields) if (journey.values[field.id] === undefined && field.defaultValue !== undefined && field.defaultValue !== "") journey.values[field.id] = field.defaultValue;
  const columns = screen.columns || 2;
  const errorCount = Object.keys(journey.errors).length;
  const { steps, activeIndex } = journeySteps();
  return `<span class="st-step-badge">Step ${activeIndex + 1} of ${steps.length}</span><h1>${esc(screen.name)}</h1>${screen.description ? `<p class="st-lead">${esc(screen.description)}</p>` : ""}
    ${journey.formError ? `<div class="st-alert" role="alert">${esc(journey.formError)}</div>` : errorCount ? `<div class="st-alert" role="alert">Please check ${errorCount === 1 ? "the highlighted answer" : `the ${errorCount} highlighted answers`}.</div>` : ""}
    <form id="stepForm" novalidate><div class="st-grid" data-cols="${columns}" style="--cols:${columns}">${blocksHtml(screen, columns)}</div>
    <div class="st-actions">${journey.history.length ? `<button type="button" class="st-button ghost" id="backButton">← ${esc(screen.backLabel || "Back")}</button>` : '<span class="st-reassure">✓ Takes about 2 minutes</span>'}<button type="submit" class="st-button" id="nextButton" ${journey.busy ? "disabled" : ""}>${journey.busy ? '<span class="st-spinner light"></span> Checking…' : `${esc(screen.nextLabel || "Continue")} →`}</button></div></form>`;
}

/**
 * Lays the visible fields out row by row and stretches the last field of a row
 * when the next one does not fit (or a hidden field left a hole), so no row ends
 * with empty space. Uses the column count the screen really shows, so it also
 * works when the grid drops to 2 or 1 columns on smaller screens.
 */
function packGrid() {
  $$(".st-grid").forEach((grid) => {
    // Reset first: a span wider than the grid makes the browser add extra columns, which would be counted.
    const own = [...grid.children];
    own.filter((el) => el.classList.contains("st-field")).forEach((el) => { el.style.gridColumn = ""; });
    const cols = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length);
    let row = [], used = 0;
    const close = () => { if (row.length && used < cols) { const last = row[row.length - 1]; last.span += cols - used; } row.forEach(({ el, span }) => { el.style.gridColumn = `span ${span}`; }); row = []; used = 0; };
    own.filter((el) => !el.classList.contains("hidden")).forEach((el) => {
      if (el.classList.contains("st-group")) { close(); return; } // a group takes a whole row
      const span = Math.min(Number(el.dataset.span) || 1, cols);
      if (used + span > cols) close();
      row.push({ el, span }); used += span;
    });
    close();
  });
}
let packTimer;
window.addEventListener("resize", () => { clearTimeout(packTimer); packTimer = setTimeout(packGrid, 80); });

function bindJourney(screen) {
  $$("[data-edit-screen]").forEach((button) => button.addEventListener("click", () => goToScreen(button.dataset.editScreen)));
  if (journey.stage === "form") bindForm(screen);
  if (journey.stage === "quotes") bindQuotes();
  if (journey.stage === "checkout") bindCheckout();
  $("#restart")?.addEventListener("click", () => { startJourney(journey.moduleId); renderJourney(); });
  $("#blockedBack")?.addEventListener("click", () => { journey.stage = "form"; renderJourney(); });
  $$("[data-fix-screen]").forEach((button) => button.addEventListener("click", () => {
    const target = button.dataset.fixScreen;
    journey.stage = "form";
    if (target && journey.history.includes(target)) goToScreen(target); else renderJourney();
    const reason = (journey.blockReasons || []).find((entry) => entry.screenId === target);
    if (reason) $(`[data-field="${CSS.escape(reason.field.id)}"]`)?.focus();
  }));
}

function bindForm(screen) {
  $("#stepForm").addEventListener("submit", submitStep);
  E.bindSegments($("#stepForm"));
  $("#backButton")?.addEventListener("click", () => { journey.screenId = journey.history.pop(); journey.errors = {}; journey.formError = ""; renderJourney(); });
  $$("[data-field]").forEach((input) => input.addEventListener(["checkbox", "radio"].includes(input.type) || input.tagName === "SELECT" ? "change" : "input", () => {
    const field = fieldById(input.dataset.field);
    if (field.type === "Pick list") journey.values[field.id] = $$(`[data-field="${CSS.escape(field.id)}"]:checked`).map((box) => box.value);
    else if (field.type === "Checkbox") journey.values[field.id] = input.checked;
    else journey.values[field.id] = input.value;
    delete journey.errors[field.id];
    const wrap = input.closest(".st-field");
    wrap?.classList.remove("invalid"); wrap?.querySelector(".st-error")?.remove();
    if (screen.fields.some((entry) => parentFieldOf(entry)?.id === field.id)) { renderJourney(); $(`[data-field="${CSS.escape(field.id)}"]`)?.focus(); return; }
    for (const entry of screen.fields) $(`[data-wrap="${CSS.escape(entry.id)}"]`)?.classList.toggle("hidden", !isVisible(entry));
    for (const group of screen.groups || []) $(`[data-group="${CSS.escape(group.id)}"]`)?.classList.toggle("hidden", !screen.fields.some((entry) => entry.groupId === group.id && isVisible(entry)));
    packGrid();
  }));
}

/** Continue: field checks → the screen's API → the flow API (rules decide errors, blocks and the next screen). */
async function submitStep(event) {
  event.preventDefault();
  if (journey.busy) return;
  const screen = screenById(journey.screenId);
  for (const field of screen.fields) if (!isVisible(field)) delete journey.values[field.id];
  journey.formError = "";
  journey.errors = validateScreen(screen);
  if (Object.keys(journey.errors).length) { renderJourney(); $(".st-field.invalid input, .st-field.invalid select, .st-field.invalid textarea")?.focus(); return; }
  journey.busy = true; renderJourney();
  try {
    let apiNextScreenId = null;
    if (screen.api?.enabled && screen.api.url) {
      const response = await callScreenApi(screen);
      if (!response.ok) { journey.formError = `We could not check your details (${response.body?.error || `error ${response.status}`}). Please correct them and try again.`; return; }
      for (const { from, to } of screen.api.mapping || []) { const value = E.readPath(response.body, from); if (to && value !== undefined) journey.values[to] = value; }
      apiNextScreenId = response.body?.nextScreenId || null;
    }
    const payload = { screenId: screen.id, values: journey.values, rules: product.rules, screens: moduleScreens(journey.moduleId).map((entry) => ({ id: entry.id, visibleWhen: entry.visibleWhen })), apiNextScreenId, configuredNextScreenId: screen.nextScreenId || null };
    let result;
    try { result = await postJson("/api/flow/next", payload); } catch { result = E.flowNext(payload); }
    const evaluation = result.evaluation;
    Object.assign(journey.values, evaluation.setValues);
    // Answer errors come first: the customer fixes them before we decide we can't offer cover.
    const ruleErrors = Object.entries(evaluation.errors || {});
    if (ruleErrors.length) {
      const onScreen = new Set(screen.fields.filter(isVisible).map((field) => field.id));
      journey.errors = Object.fromEntries(ruleErrors.filter(([key]) => onScreen.has(key)));
      journey.formError = ruleErrors.filter(([key]) => !onScreen.has(key)).map(([, message]) => message).join(" ");
      return;
    }
    if (evaluation.blocked) {
      journey.stage = "blocked"; journey.blockMessage = evaluation.blockMessage; journey.blockedOn = screen.id;
      // The answers that caused it, from the matched "stop" rules.
      const stops = (evaluation.matched || []).map((match) => product.rules.find((rule) => rule.id === match.id)).filter((rule) => rule?.action === "block");
      const seen = new Set();
      journey.blockReasons = stops.flatMap((rule) => rule.conditions || []).map((condition) => condition.field).filter((id) => !seen.has(id) && seen.add(id))
        .map((id) => ({ field: allFields().find((field) => field.id === id), screenId: moduleScreens(journey.moduleId).find((entry) => (entry.fields || []).some((field) => field.id === id))?.id }))
        .filter((reason) => reason.field && !E.isEmpty(journey.values[reason.field.id]));
      return;
    }
    journey.history.push(screen.id);
    journey.errors = {};
    journey.screenId = result.nextScreenId;
  } finally {
    journey.busy = false;
    renderJourney();
  }
}

function finishForms() {
  if (currentModule().outcome === "quote") { journey.stage = "quotes"; if (!quote) quote = { addons: new Set(), sort: "best", compare: new Set(), result: null, planId: null, consent: false, error: "", detail: null }; loadQuotes(); }
  else submitRequest();
}

/** Claims and service requests: the server checks them, saves them and gives the reference. */
async function submitRequest() {
  journey.stage = "sending"; renderJourney();
  try {
    const result = await postJson("/api/requests", { productId, moduleId: journey.moduleId, values: journey.values });
    journey.stage = "done"; journey.reference = result.reference; journey.final = { riskStatus: result.riskStatus }; journey.requestKind = result.kind;
    rememberContact(journey.values);
  } catch (error) {
    if (error.status === 422 && journey.history.length) {
      journey.stage = "form"; journey.screenId = journey.history.pop();
      journey.errors = error.body?.errors || {}; journey.formError = Object.keys(journey.errors).length ? "" : error.message;
    } else {
      journey.stage = "done"; journey.reference = `${journey.moduleId}-${String(Date.now()).slice(-6)}`; journey.final = E.evaluateRules(product.rules, journey.values, { final: true });
    }
  }
  renderJourney();
}

/* ---------------- Quotes: compare plans ---------------- */

async function loadQuotes() {
  quote.loading = true; renderJourney();
  const payload = { productId, moduleId: journey.moduleId, quoteId: journey.quoteId, values: journey.values, addons: [...quote.addons] };
  try { quote.result = await postJson("/api/storefront/quote", payload); if (quote.result.quoteId) journey.quoteId = quote.result.quoteId; }
  catch { quote.result = E.quotePlans({ rules: product.rules, rating: product.rating, plans: product.plans, values: journey.values, addons: [...quote.addons], productName: product.productName }); }
  quote.loading = false;
  for (const id of [...quote.compare]) if (!quote.result.plans.some((plan) => plan.id === id && plan.eligible)) quote.compare.delete(id);
  renderJourney();
}

const offeredPlans = () => (quote.result?.plans || []).filter((plan) => plan.eligible);
function sortedPlans() {
  const plans = offeredPlans();
  if (quote.sort === "price") return [...plans].sort((a, b) => a.premium - b.premium);
  if (quote.sort === "rating") return [...plans].sort((a, b) => b.stars - a.stars || a.premium - b.premium);
  return [...plans].sort((a, b) => (a.id === quote.result.bestMatchId ? -1 : b.id === quote.result.bestMatchId ? 1 : b.covered - a.covered || a.premium - b.premium));
}

function stars(value) {
  if (!value) return "";
  return `<span class="st-stars" aria-label="Rated ${value} out of 5">★ ${Number(value).toFixed(1)}</span>`;
}

function insurerLogo(plan) { return `<span class="st-insurer-logo" style="--h:${hue(plan.insurer)}" aria-hidden="true">${esc(initials(plan.insurer))}</span>`; }

function quotesHtml() {
  if (quote.loading || !quote.result) return `<div class="st-loading"><span class="st-spinner"></span>Comparing plans…</div>`;
  const plans = sortedPlans();
  const declined = quote.result.plans.filter((plan) => !plan.eligible);
  const best = quote.result.plans.find((plan) => plan.id === quote.result.bestMatchId);
  const several = quote.result.plans.length > 1;
  if (!plans.length) return `<h1>No plans available</h1><p class="st-lead">Based on your answers, none of the plans can be offered.</p>${declinedHtml(declined)}<div class="st-actions"><button class="st-button ghost" data-edit-screen="${esc(journey.history[0] || "")}">← Change my answers</button><span></span></div>`;
  const risk = quote.result.evaluation?.riskStatus;
  return `<div class="st-quotes-head"><div><span class="st-chip-live"><span></span>${plans.length} plan${plans.length === 1 ? "" : "s"} matched</span><h1>Your quotes, <span>tailored.</span></h1>
      <p class="st-lead">${several ? `We priced ${quote.result.plans.length} plans against your answers. Pick a plan, adjust add-ons, and check out in minutes.` : "Your price, based on your answers. Adjust add-ons, then check out."}</p></div>
      ${plans.length > 1 ? `<div class="st-sort" role="tablist" aria-label="Sort plans">${[["best", "Best match"], ["price", "Lowest price"], ["rating", "Top rated"]].map(([key, label]) => `<button role="tab" aria-selected="${quote.sort === key}" class="${quote.sort === key ? "active" : ""}" data-sort="${key}">${label}</button>`).join("")}</div>` : ""}</div>
    ${risk && risk !== "standard" ? `<div class="st-note">Your application will be checked by our team after purchase (${esc(prettyStatus(risk))}). You can still buy now.</div>` : ""}
    ${best && plans.length > 1 ? `<div class="st-best"><span class="st-best-icon">✦</span><div><small>BEST MATCH FOR YOU</small><strong>${esc(best.insurer)} · <em>${esc(best.name)}</em></strong><span>${best.covered ? `Includes ${best.covered} of the add-ons you chose` : "Best price for the cover you chose"}${best.id === quote.result.lowestId ? " · Lowest premium" : ""}</span></div><button class="st-best-price" data-select-plan="${esc(best.id)}"><small>FROM</small>${money(best.premium, 0)} →</button></div>` : ""}
    <div class="st-plan-list">${plans.map(planCard).join("")}</div>
    ${declinedHtml(declined)}`;
}

function planCard(plan) {
  const addons = product.rating?.addons || [];
  const isBest = plan.id === quote.result.bestMatchId && offeredPlans().length > 1;
  const isLowest = plan.id === quote.result.lowestId && offeredPlans().length > 1;
  const comparing = quote.compare.has(plan.id);
  const open = quote.detail === plan.id;
  const breakdown = plan.quote;
  return `<article class="st-plan ${isBest ? "best" : ""}" data-plan="${esc(plan.id)}">
    <div class="st-plan-main">
      <div class="st-plan-title">${insurerLogo(plan)}<div><h2>${esc(plan.insurer)} ${isBest ? '<span class="st-badge best">✦ BEST MATCH</span>' : ""}${isLowest && !isBest ? '<span class="st-badge value">LOWEST PRICE</span>' : ""}${plan.badge ? `<span class="st-badge">${esc(plan.badge.toUpperCase())}</span>` : ""}</h2><span class="st-plan-name">${esc(plan.name)}</span> ${stars(plan.stars)}</div></div>
      ${plan.highlights.length || plan.included.length ? `<span class="st-label">COVERAGE HIGHLIGHTS</span><div class="st-tags">${plan.included.map((id) => addons.find((addon) => addon.id === id)).filter(Boolean).map((addon) => `<span class="st-tag included">${esc(addon.label)} <em>Included</em></span>`).join("")}${plan.highlights.map((text) => `<span class="st-tag">${esc(text)}</span>`).join("")}</div>` : ""}
      <button type="button" class="st-link" data-detail="${esc(plan.id)}" aria-expanded="${open}">${open ? "Hide" : "View"} price details ${open ? "▴" : "▾"}</button>
      ${open ? `<dl class="st-breakdown">
        <div><dt>${esc(fieldLabel(product.rating?.valueField) || "Sum insured")}</dt><dd>${money(breakdown.insured)}</dd></div>
        <div><dt>Rate${breakdown.rateOverridden ? " (set by your answers)" : ""}</dt><dd>${breakdown.ratePercent}%</dd></div>
        <div><dt>Base premium</dt><dd>${money(breakdown.base)}</dd></div>
        <div><dt>Adjustments from your answers</dt><dd>${(breakdown.factors / plan.planFactor).toFixed(2)}×</dd></div>
        ${plan.planFactor !== 1 ? `<div><dt>${esc(plan.insurer)} pricing</dt><dd>${plan.planFactor.toFixed(2)}×</dd></div>` : ""}
        ${breakdown.fees.map((fee) => `<div><dt>${esc(fee.label)}</dt><dd>${money(fee.amount)}</dd></div>`).join("")}
        ${breakdown.premium > breakdown.base * breakdown.factors + breakdown.feeTotal + 0.001 ? `<div><dt>Minimum premium applies</dt><dd>${money(breakdown.premium)}</dd></div>` : ""}
        ${plan.addons.map((addon) => `<div><dt>${esc(addon.label)}</dt><dd>${addon.included ? "Included" : money(addon.amount)}</dd></div>`).join("")}
        <div class="total"><dt>Total per year</dt><dd>${money(plan.premium)}</dd></div></dl>` : ""}
    </div>
    <div class="st-plan-price">
      <div><small>${esc(product.rating?.currency || "")}</small><strong>${money(plan.premium, 0)}</strong><span>or ${money(plan.monthly, 0)}/mo${plan.addons.length ? " · incl. add-ons" : ""}</span></div>
      ${offeredPlans().length > 1 ? `<label class="st-compare-check"><input type="checkbox" data-compare="${esc(plan.id)}" ${comparing ? "checked" : ""} ${!comparing && quote.compare.size >= MAX_COMPARE ? "disabled" : ""} /> Add to compare</label>` : ""}
      <button type="button" class="st-button outline" data-select-plan="${esc(plan.id)}">Select plan →</button>
    </div>
  </article>`;
}

const fieldLabel = (id) => (id ? fieldById(id)?.label : "") || "";

function declinedHtml(declined) {
  if (!declined.length) return "";
  return `<details class="st-declined"><summary>${declined.length} plan${declined.length === 1 ? " isn't" : "s aren't"} available for your answers</summary>${declined.map((plan) => `<div class="st-declined-row">${insurerLogo(plan)}<div><strong>${esc(plan.insurer)} · ${esc(plan.name)}</strong><span>${esc(plan.reason)}</span></div></div>`).join("")}</details>`;
}

function addonsPanel() {
  const addons = product.rating?.addons || [];
  if (!addons.length || journey.stage !== "quotes") return "";
  const plans = quote.result?.plans?.filter((plan) => plan.eligible) || [];
  return `<aside class="st-addons"><div class="st-addons-head"><span>+</span><div><strong>Add-ons</strong><small>${quote.addons.size} selected · prices update instantly</small></div></div>
    ${addons.map((addon) => { const inPlans = plans.filter((plan) => plan.included.includes(addon.id)).length; return `<label class="st-addon ${quote.addons.has(addon.id) ? "on" : ""}">
      <span class="st-addon-copy"><strong>${esc(addon.label)}</strong>${addon.description ? `<small>${esc(addon.description)}</small>` : ""}<b>+${money(addon.amount, 0)} /yr</b>${inPlans ? `<em>Included free in ${inPlans} plan${inPlans === 1 ? "" : "s"}</em>` : ""}</span>
      <span class="st-switch"><input type="checkbox" role="switch" data-addon="${esc(addon.id)}" ${quote.addons.has(addon.id) ? "checked" : ""} aria-label="${esc(addon.label)}" /><span></span></span></label>`; }).join("")}</aside>`;
}

function compareTray() {
  if (!quote?.result || offeredPlans().length < 2) return "";
  const chosen = [...quote.compare].map((id) => quote.result.plans.find((plan) => plan.id === id)).filter(Boolean);
  return `<div class="st-tray ${chosen.length ? "show" : ""}" role="region" aria-label="Compare plans"><div class="st-tray-inner">
      <span class="st-tray-icon">✦</span><div class="st-tray-copy"><strong>Compare plans</strong><small>Pick up to ${MAX_COMPARE} · ${chosen.length}/${MAX_COMPARE} selected</small></div>
      <div class="st-tray-slots">${chosen.map((plan) => `<span class="st-tray-slot">${esc(plan.insurer)}<button type="button" data-uncompare="${esc(plan.id)}" aria-label="Remove ${esc(plan.insurer)}">×</button></span>`).join("")}${Array.from({ length: MAX_COMPARE - chosen.length }, () => `<span class="st-tray-slot empty">+ Add plan</span>`).join("")}</div>
      <button type="button" class="st-link" id="clearCompare">Clear</button><button type="button" class="st-button navy" id="compareNow" ${chosen.length < 2 ? "disabled" : ""}>Compare now →</button>
    </div></div>`;
}

function openCompare() {
  const plans = [...quote.compare].map((id) => quote.result.plans.find((plan) => plan.id === id)).filter(Boolean);
  const addons = product.rating?.addons || [];
  const lowest = Math.min(...plans.map((plan) => plan.premium));
  const overlay = document.createElement("div");
  overlay.className = "st-modal"; overlay.setAttribute("role", "dialog"); overlay.setAttribute("aria-modal", "true"); overlay.setAttribute("aria-label", "Compare plans");
  const row = (label, cell) => `<tr><th scope="row">${label}</th>${plans.map((plan) => `<td>${cell(plan)}</td>`).join("")}</tr>`;
  overlay.innerHTML = `<div class="st-modal-box"><div class="st-modal-head"><h2>Compare plans</h2><button type="button" class="st-modal-close" aria-label="Close">×</button></div>
    <div class="st-table-wrap"><table class="st-compare"><thead><tr><th></th>${plans.map((plan) => `<th>${insurerLogo(plan)}<strong>${esc(plan.insurer)}</strong><small>${esc(plan.name)}</small></th>`).join("")}</tr></thead><tbody>
      ${row("Price per year", (plan) => `<strong class="${plan.premium === lowest ? "st-good" : ""}">${money(plan.premium)}</strong>${plan.premium === lowest ? "<small>Lowest</small>" : `<small>+${money(plan.premium - lowest)}</small>`}`)}
      ${row("Per month", (plan) => money(plan.monthly))}
      ${row("Customer rating", (plan) => (plan.stars ? stars(plan.stars) : "—"))}
      ${addons.map((addon) => row(esc(addon.label), (plan) => plan.included.includes(addon.id) ? '<span class="st-good">✓ Included</span>' : quote.addons.has(addon.id) ? `+${money(addon.amount, 0)} (added)` : `<span class="st-muted">+${money(addon.amount, 0)} optional</span>`)).join("")}
      ${row("Highlights", (plan) => plan.highlights.map((text) => `<div>• ${esc(text)}</div>`).join("") || "—")}
      ${row("", (plan) => `<button type="button" class="st-button small" data-modal-select="${esc(plan.id)}">Select</button>`)}
    </tbody></table></div></div>`;
  document.body.append(overlay);
  const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (event) => { if (event.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  overlay.addEventListener("click", (event) => { if (event.target === overlay) close(); });
  $(".st-modal-close", overlay).addEventListener("click", close);
  $(".st-modal-close", overlay).focus();
  $$("[data-modal-select]", overlay).forEach((button) => button.addEventListener("click", () => { close(); selectPlan(button.dataset.modalSelect); }));
}

function selectPlan(planId) { quote.planId = planId; quote.error = ""; quote.errors = {}; journey.stage = "checkout"; renderJourney(); }

function bindQuotes() {
  $$("[data-sort]").forEach((button) => button.addEventListener("click", () => { quote.sort = button.dataset.sort; renderJourney(); }));
  $$("[data-addon]").forEach((box) => box.addEventListener("change", () => { if (box.checked) quote.addons.add(box.dataset.addon); else quote.addons.delete(box.dataset.addon); loadQuotes(); }));
  $$("[data-detail]").forEach((button) => button.addEventListener("click", () => { quote.detail = quote.detail === button.dataset.detail ? null : button.dataset.detail; renderJourney(); }));
  $$("[data-compare]").forEach((box) => box.addEventListener("change", () => {
    if (box.checked && quote.compare.size >= MAX_COMPARE) { box.checked = false; toast(`You can compare up to ${MAX_COMPARE} plans.`); return; }
    if (box.checked) quote.compare.add(box.dataset.compare); else quote.compare.delete(box.dataset.compare);
    renderJourney();
  }));
  $$("[data-uncompare]").forEach((button) => button.addEventListener("click", () => { quote.compare.delete(button.dataset.uncompare); renderJourney(); }));
  $("#clearCompare")?.addEventListener("click", () => { quote.compare.clear(); renderJourney(); });
  $("#compareNow")?.addEventListener("click", openCompare);
  $$("[data-select-plan]").forEach((button) => button.addEventListener("click", () => selectPlan(button.dataset.selectPlan)));
}

/* ---------------- Checkout ---------------- */

function checkoutHtml() {
  const plan = quote.result.plans.find((entry) => entry.id === quote.planId);
  if (!plan) { journey.stage = "quotes"; return quotesHtml(); }
  const answered = formScreens().flatMap((screen) => screen.fields.filter((field) => isVisible(field) && !E.isEmpty(journey.values[field.id])));
  return `<h1>Checkout</h1><p class="st-lead">Check your plan and details, then confirm.</p>
    ${quote.error ? `<div class="st-alert" role="alert">${esc(quote.error)}${Object.keys(quote.errors || {}).length ? `<ul>${Object.entries(quote.errors).map(([key, message]) => `<li>${esc(message)}${formScreens().some((screen) => screen.fields.some((field) => field.id === key)) ? ` <button type="button" class="st-link" data-edit-screen="${esc(formScreens().find((screen) => screen.fields.some((field) => field.id === key)).id)}">Fix</button>` : ""}</li>`).join("")}</ul>` : ""}</div>` : ""}
    <div class="st-checkout">
      <section class="st-checkout-plan">${insurerLogo(plan)}<div><strong>${esc(plan.insurer)}</strong><span>${esc(plan.name)}</span></div><button type="button" class="st-link" id="changePlan">Change plan</button></section>
      <dl class="st-breakdown open">
        <div><dt>Plan premium</dt><dd>${money(plan.quote.premium)}</dd></div>
        ${plan.addons.map((addon) => `<div><dt>${esc(addon.label)}</dt><dd>${addon.included ? "Included" : money(addon.amount)}</dd></div>`).join("")}
        <div class="total"><dt>Total per year</dt><dd>${money(plan.premium)}</dd></div>
        <div><dt>Or monthly</dt><dd>${money(plan.monthly)}</dd></div>
      </dl>
      <details class="st-answers"><summary>Your answers (${answered.length})</summary><dl>${answered.map((field) => `<div><dt>${esc(field.label)}</dt><dd>${esc(answerText(field, journey.values[field.id]))}</dd></div>`).join("")}</dl></details>
      <label class="st-consent ${quote.consentError ? "invalid" : ""}"><input type="checkbox" id="consent" ${quote.consent ? "checked" : ""} /> <span>I confirm my answers are true and complete, and I accept the policy terms.</span></label>
      ${quote.consentError ? `<span class="st-error">Please confirm to continue.</span>` : ""}
    </div>
    <div class="st-actions"><button type="button" class="st-button ghost" id="backToQuotes">← Back to plans</button><button type="button" class="st-button" id="buyButton" ${quote.buying ? "disabled" : ""}>${quote.buying ? '<span class="st-spinner light"></span> Confirming…' : `Confirm and pay ${money(plan.premium)} →`}</button></div>`;
}

function bindCheckout() {
  $("#changePlan")?.addEventListener("click", () => { journey.stage = "quotes"; renderJourney(); });
  $("#backToQuotes")?.addEventListener("click", () => { journey.stage = "quotes"; renderJourney(); });
  $("#consent")?.addEventListener("change", (event) => { quote.consent = event.target.checked; if (quote.consent && quote.consentError) { quote.consentError = false; renderJourney(); } });
  $("#buyButton")?.addEventListener("click", buy);
}

async function buy() {
  if (!quote.consent) { quote.consentError = true; renderJourney(); $("#consent")?.focus(); return; }
  quote.buying = true; quote.error = ""; quote.errors = {}; renderJourney();
  try {
    journey.purchase = await postJson("/api/applications", { productId, planId: quote.planId, quoteId: journey.quoteId, values: journey.values, addons: [...quote.addons] });
    journey.stage = "bought"; rememberContact(journey.values);
  } catch (error) {
    quote.error = error.status === 422 ? error.message : `We could not complete your purchase: ${error.message}`;
    quote.errors = error.body?.errors || {};
  } finally { quote.buying = false; renderJourney(); }
}

function boughtHtml() {
  const result = journey.purchase;
  return `<div class="st-success"><span class="st-success-icon">✓</span><h1>You're covered</h1><p class="st-lead">Your ${esc(result.plan.insurer)} · ${esc(result.plan.name)} policy is confirmed.</p>
    <dl class="st-breakdown open"><div><dt>Policy reference</dt><dd><strong>${esc(result.reference)}</strong></dd></div><div><dt>Premium per year</dt><dd>${money(result.premium)}</dd></div>
    ${result.riskStatus && result.riskStatus !== "standard" ? `<div><dt>Next step</dt><dd>${esc(prettyStatus(result.riskStatus))}: our team will contact you</dd></div>` : ""}</dl>
    <div class="st-actions center"><button type="button" class="st-button ghost" id="restart">Get another quote</button><a class="st-button" href="#/account">View in My policies →</a></div>
    <p class="st-muted st-small">Your policy, quote and any claims are saved under your mobile number or email.</p></div>`;
}

function doneHtml() {
  const summary = moduleScreens(journey.moduleId).find((screen) => screen.kind === "summary");
  const status = journey.final?.riskStatus;
  return `<div class="st-success"><span class="st-success-icon">✓</span><h1>${esc(summary?.name || "Thank you")}</h1><p class="st-lead">${esc(summary?.description || "We have your details.")}</p>
    <dl class="st-breakdown open"><div><dt>Your reference</dt><dd><strong>${esc(journey.reference)}</strong></dd></div>
    <div><dt>What happens next</dt><dd>${esc(status && status !== "standard" ? prettyStatus(status) : "Standard handling")}</dd></div></dl>
    <div class="st-actions center"><a class="st-button ghost" href="#/">Back to all products</a><a class="st-button" href="#/account">Track it in My policies →</a></div></div>`;
}

function blockedHtml() {
  const reasons = journey.blockReasons || [];
  return `<div class="st-blocked">
    <div class="st-blocked-top"><span class="st-blocked-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="30" height="30"><path d="M12 3l9 16H3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 10v4M12 17h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></span>
      <div><span class="st-eyebrow warn">NEEDS A PERSONAL REVIEW</span><h1>We can't complete this one online</h1><p class="st-lead">${esc(journey.blockMessage)}</p></div></div>
    ${reasons.length ? `<div class="st-blocked-why"><strong>Based on your answer${reasons.length === 1 ? "" : "s"}</strong>${reasons.map(({ field, screenId }) => `<div class="st-blocked-row"><span>${esc(field.label)}</span><b>${esc(answerText(field, journey.values[field.id]))}</b><button type="button" class="st-link" data-fix-screen="${esc(screenId || "")}">Change</button></div>`).join("")}</div>` : ""}
    <div class="st-blocked-options">
      <div><span class="st-opt-icon">✎</span><strong>Made a mistake?</strong><p>Correct the answer and we'll check again straight away.</p><button type="button" class="st-button ghost small" id="blockedBack">← Change my answers</button></div>
      <div><span class="st-opt-icon">☎</span><strong>Talk to an expert</strong><p>Our team can arrange an inspection or a quote by phone. Mon–Sat, 9 am – 7 pm.</p></div>
      <div><span class="st-opt-icon">⌂</span><strong>Explore other cover</strong><p>See the other insurance you can buy online today.</p><a class="st-button small" href="#/">See other products</a></div>
    </div></div>`;
}


/* ---------------- My policies (customer dashboard) ---------------- */

let account = { step: "enter", contact: "", code: "", demoCode: "", data: null, error: "", busy: false, tab: "policies" };
const ACCOUNT_KEY = "northstar-account";
const CONTACT_KEY = "northstar-contact";
const moneyIn = (value, currency, decimals = 0) => { const code = LOCALES[currency] ? currency : "USD"; return new Intl.NumberFormat(LOCALES[code], { style: "currency", currency: code, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value || 0); };
const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const cardFor = (id) => catalogue.find((card) => card.id === id);
const prettyContact = (text) => (/^\d{10}$/.test(text) ? `${text.slice(0, 5)} ${text.slice(5)}` : text);

/** Remember who the customer is after they buy or submit a request, so My policies can fill it in. */
function rememberContact(values) {
  const entries = Object.entries(values || {}).sort(([a], [b]) => (/mobile|phone/i.test(b) ? 1 : 0) - (/mobile|phone/i.test(a) ? 1 : 0));
  for (const [, value] of entries) {
    const text = String(value ?? "").trim(); const digits = text.replace(/[\s+()-]/g, "");
    if (/^(?:0|91)?[6-9]\d{9}$/.test(digits)) { localStorage.setItem(CONTACT_KEY, digits.slice(-10)); return; }
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) { localStorage.setItem(CONTACT_KEY, text.toLowerCase()); return; }
  }
}

async function renderAccount() {
  await loadCatalogue();
  renderNav([...new Set(catalogue.map((card) => card.category))]);
  if (account.step !== "view") {
    const saved = JSON.parse(localStorage.getItem(ACCOUNT_KEY) || "null");
    if (saved && saved.until > Date.now()) { account.contact = saved.contact; account.code = saved.code; await fetchAccount(true); return; }
    if (!account.contact) account.contact = localStorage.getItem(CONTACT_KEY) || "";
  }
  drawAccount();
}

async function fetchAccount(silent) {
  account.busy = true; account.error = ""; if (!silent) drawAccount();
  try {
    account.data = await getJson(`/api/account?contact=${encodeURIComponent(account.contact)}&code=${encodeURIComponent(account.code)}`);
    account.step = "view";
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ contact: account.contact, code: account.code, until: Date.now() + 25 * 60 * 1000 }));
  } catch (error) {
    localStorage.removeItem(ACCOUNT_KEY);
    account.step = silent ? "enter" : "code"; account.error = silent ? "" : error.message;
  } finally { account.busy = false; drawAccount(); }
}

function drawAccount() {
  const body = account.step === "view" ? accountViewHtml() : accountSignInHtml();
  $("#app").innerHTML = `<section class="st-acct-hero"><div class="st-wrap"><span class="st-eyebrow">MY POLICIES</span><h1>${account.step === "view" ? "Your insurance, in one place" : "See your policies, quotes and claims"}</h1>
    <p class="st-lead">${account.step === "view" ? `Signed in with <strong>${esc(prettyContact(account.data.contact))}</strong>` : "Sign in with the mobile number or email you used when you bought or asked for a quote."}</p></div></section>
    <div class="st-wrap st-acct">${body}</div>${footerHtml()}`;
  bindAccount();
}

function accountSignInHtml() {
  const codeStep = account.step === "code";
  return `<div class="st-acct-signin">
    <form id="acctForm" class="st-panel" novalidate>
      <div class="st-acct-steps"><span class="${codeStep ? "done" : "on"}">1 · Your number or email</span><span class="${codeStep ? "on" : ""}">2 · One-time code</span></div>
      ${codeStep ? `<h2>Enter your code</h2><p class="st-muted">We sent a 6-digit code to <strong>${esc(prettyContact(account.sentTo || account.contact))}</strong>.</p>
        ${account.demoCode ? `<div class="st-demo-code"><span>Demo only: no SMS is sent. Your code is</span><b>${esc(account.demoCode)}</b></div>` : ""}
        <div class="st-field ${account.error ? "invalid" : ""}"><label for="acctCode">6-digit code</label><input id="acctCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" value="${esc(account.code)}" placeholder="••••••" />${account.error ? `<span class="st-error">${esc(account.error)}</span>` : ""}</div>
        <div class="st-actions"><button type="button" class="st-button ghost" id="acctBack">← Use a different number</button><button type="submit" class="st-button" ${account.busy ? "disabled" : ""}>${account.busy ? '<span class="st-spinner light"></span> Checking…' : "Show my policies →"}</button></div>`
      : `<h2>Find your policies</h2><p class="st-muted">No password needed. We send you a one-time code.</p>
        <div class="st-field ${account.error ? "invalid" : ""}"><label for="acctContact">Mobile number or email</label><input id="acctContact" value="${esc(account.contact)}" placeholder="e.g. 98765 43210 or name@example.com" autocomplete="tel" />${account.error ? `<span class="st-error">${esc(account.error)}</span>` : ""}</div>
        <div class="st-actions"><span class="st-reassure">🔒 We only show what's linked to you</span><button type="submit" class="st-button" ${account.busy ? "disabled" : ""}>${account.busy ? '<span class="st-spinner light"></span> Sending…' : "Send code →"}</button></div>`}
    </form>
    <aside class="st-acct-perks"><strong>In My policies you can</strong><ul class="st-checks"><li>See every policy you bought, with the plan and premium</li><li>Pick up a saved quote where you left off</li><li>Follow your claims from received to settled</li><li>Start a claim on a policy in one click</li></ul></aside>
  </div>`;
}

function accountViewHtml() {
  const { policies, quotes, requests } = account.data;
  const open = quotes.filter((entry) => !entry.bought);
  const openRequests = requests.filter((entry) => ["Received", "In review"].includes(entry.status));
  const premiums = Object.entries(policies.reduce((sum, entry) => ({ ...sum, [entry.currency]: (sum[entry.currency] || 0) + entry.premium }), {}));
  const tabs = [["policies", "Policies", policies.length], ["quotes", "Saved quotes", open.length], ["requests", "Claims & requests", requests.length]];
  const list = account.tab === "quotes" ? (open.map(quoteCardHtml).join("") || emptyHtml("No saved quotes", "Quotes you haven't bought yet show here, so you can pick up where you left off.", "#/products", "Get a quote"))
    : account.tab === "requests" ? (requests.map(requestCardHtml).join("") || emptyHtml("No claims yet", "When you make a claim or a request, you can follow it here.", "#/claims", "Make a claim"))
    : (policies.map(policyCardHtml).join("") || emptyHtml("No policies yet", "Policies you buy online show here straight away.", "#/products", "Get a quote"));
  return `<div class="st-acct-stats">
      <div><small>Active policies</small><strong>${policies.length}</strong></div>
      <div><small>Premium per year</small><strong>${premiums.length ? premiums.map(([currency, amount]) => moneyIn(amount, currency)).join(" + ") : "—"}</strong></div>
      <div><small>Saved quotes</small><strong>${open.length}</strong></div>
      <div><small>Open claims & requests</small><strong>${openRequests.length}</strong></div>
    </div>
    <div class="st-acct-bar"><div class="st-tabs" role="tablist">${tabs.map(([key, label, count]) => `<button type="button" role="tab" data-acct-tab="${key}" class="${account.tab === key ? "active" : ""}" aria-selected="${account.tab === key}">${label}<span>${count}</span></button>`).join("")}</div>
      <button type="button" class="st-link" id="acctSignOut">Sign out</button></div>
    <div class="st-acct-list">${list}</div>`;
}

const emptyHtml = (title, text, href, label) => `<div class="st-acct-empty"><strong>${title}</strong><p>${text}</p><a class="st-button small" href="${href}">${label}</a></div>`;

function policyCardHtml(entry) {
  const card = cardFor(entry.product_id); const category = card?.category || "Insurance";
  const claim = card?.journeys.find((journey) => journey.outcome !== "quote" && /claim/i.test(journey.name));
  const addons = Array.isArray(entry.addons) ? entry.addons : [];
  return `<article class="st-acct-card" style="${themeStyle(category)}">
    <span class="st-acct-icon">${icon(category, 22)}</span>
    <div class="st-acct-main"><div class="st-acct-title"><strong>${esc(entry.product_name)}</strong><em class="st-pill-status active">Active</em></div>
      <span>${esc(entry.insurer || "")} · ${esc(entry.plan_name)}</span>
      <div class="st-acct-meta"><span>Policy <b>${esc(entry.id)}</b></span><span>Bought ${esc(shortDate(entry.created_at))}</span>${entry.risk_status && entry.risk_status !== "standard" ? `<span class="warn">${esc(prettyStatus(entry.risk_status))}</span>` : ""}</div>
      ${addons.length ? `<div class="st-acct-chips">${addons.map((addon) => `<i>${esc(addon.label || addon)}</i>`).join("")}</div>` : ""}</div>
    <div class="st-acct-side"><small>Premium / year</small><strong>${moneyIn(entry.premium, entry.currency)}</strong>${claim ? `<a class="st-button ghost small" href="#/p/${esc(entry.product_id)}/${esc(claim.id)}">Make a claim</a>` : ""}</div>
  </article>`;
}

function quoteCardHtml(entry) {
  const category = cardFor(entry.product_id)?.category || "Insurance";
  return `<article class="st-acct-card" style="${themeStyle(category)}">
    <span class="st-acct-icon">${icon(category, 22)}</span>
    <div class="st-acct-main"><div class="st-acct-title"><strong>${esc(entry.product_name)}</strong><em class="st-pill-status open">Not bought yet</em></div>
      <span>${entry.plans_offered ? `${entry.plans_offered} plan${entry.plans_offered === 1 ? "" : "s"} offered` : "No plan offered for these answers"}</span>
      <div class="st-acct-meta"><span>Quote <b>${esc(entry.id)}</b></span><span>Last updated ${esc(shortDate(entry.updated_at))}</span></div></div>
    <div class="st-acct-side"><small>From</small><strong>${entry.lowest_premium !== null ? moneyIn(entry.lowest_premium, entry.currency) : "—"}</strong><a class="st-button small" href="#/resume/${esc(entry.id)}">Continue →</a></div>
  </article>`;
}

const REQUEST_STEPS = ["Received", "In review", "Decision", "Closed"];
function requestCardHtml(entry) {
  const category = cardFor(entry.product_id)?.category || "Insurance";
  const index = { Received: 0, "In review": 1, Approved: 2, Rejected: 2, Closed: 3 }[entry.status] ?? 0;
  const answers = (entry.summary || []).map(([label, value]) => [label, Array.isArray(value) ? value.join(", ") : value]);
  return `<article class="st-acct-card request" style="${themeStyle(category)}">
    <span class="st-acct-icon">${entry.kind === "claim" ? "⚑" : "✉"}</span>
    <div class="st-acct-main"><div class="st-acct-title"><strong>${esc(entry.module_name)}</strong><em class="st-pill-status ${entry.status === "Rejected" ? "bad" : entry.status === "Approved" || entry.status === "Closed" ? "active" : "open"}">${esc(entry.status)}</em></div>
      <span>${esc(entry.product_name)} · reference <b>${esc(entry.id)}</b> · ${esc(shortDate(entry.created_at))}</span>
      <ol class="st-track">${REQUEST_STEPS.map((step, position) => `<li class="${position < index ? "done" : position === index ? "on" : ""}"><i>${position < index ? "✓" : position + 1}</i>${esc(position === 2 && index >= 2 && entry.status !== "Closed" ? entry.status : step)}</li>`).join("")}</ol>
      ${entry.risk_status && entry.risk_status !== "standard" ? `<div class="st-acct-note">Handled by: <b>${esc(prettyStatus(entry.risk_status))}</b></div>` : ""}
      ${answers.length ? `<div class="st-acct-meta">${answers.map(([label, value]) => `<span>${esc(label)}: <b>${esc(String(value))}</b></span>`).join("")}</div>` : ""}</div>
  </article>`;
}

function bindAccount() {
  $("#acctForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (account.step === "enter") {
      account.contact = $("#acctContact").value.trim(); account.busy = true; account.error = ""; drawAccount();
      try { const sent = await postJson("/api/account/code", { contact: account.contact }); account.sentTo = sent.sentTo; account.contact = sent.sentTo; account.demoCode = sent.demoCode; account.code = ""; account.step = "code"; }
      catch (error) { account.error = error.message; }
      finally { account.busy = false; drawAccount(); $("#acctCode")?.focus(); }
    } else {
      account.code = $("#acctCode").value.trim();
      if (!/^\d{6}$/.test(account.code)) { account.error = "Enter the 6-digit code."; drawAccount(); return; }
      await fetchAccount(false);
    }
  });
  $("#acctBack")?.addEventListener("click", () => { account.step = "enter"; account.error = ""; drawAccount(); });
  $("#acctSignOut")?.addEventListener("click", () => { localStorage.removeItem(ACCOUNT_KEY); account = { step: "enter", contact: account.contact, code: "", demoCode: "", data: null, error: "", busy: false, tab: "policies" }; drawAccount(); });
  $$("[data-acct-tab]").forEach((button) => button.addEventListener("click", () => { account.tab = button.dataset.acctTab; drawAccount(); }));
}

/** Open a saved quote again: same answers and add-ons, straight to the plan comparison. */
async function resumeQuote(quoteId) {
  renderLoading("Opening your quote…");
  try {
    const saved = await getJson(`/api/quotes/${encodeURIComponent(quoteId)}`);
    if (!catalogue.length) catalogue = await getJson("/api/storefront/products").catch(() => []);
    product = await getJson(`/api/storefront/products/${encodeURIComponent(saved.productId)}`); productId = saved.productId;
    const moduleId = saved.moduleId || product.modules?.[0]?.id;
    startJourney(moduleId);
    journey.values = { ...saved.values }; journey.quoteId = saved.id;
    journey.history = formScreens().map((screen) => screen.id);
    journey.stage = "quotes";
    quote = { addons: new Set(saved.addons || []), sort: "best", compare: new Set(), result: null, planId: null, consent: false, error: "", detail: null };
    location.replace(`#/p/${saved.productId}/${moduleId}`);
    loadQuotes();
  } catch (error) { renderProblem(error.status === 404 ? "We couldn't find that quote." : `We could not open your quote: ${error.message}`); }
}

window.addEventListener("hashchange", route);
route();
