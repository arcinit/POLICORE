/*
 * Product Studio – browser application (no framework, no build step).
 *
 * How the pieces fit together
 * ---------------------------
 *   index.html     Page layout: sidebar, one <section> per view, the customer-preview modal.
 *   app.js         This file. Renders every view from the `product` object and handles user input.
 *   engine.js      Pure rule / flow / rating logic (window.PolicyEngine). No DOM.
 *   server.py      Stores products in PostgreSQL and serves the same engine as HTTP APIs
 *                  (Python port in rule_engine.py).
 *
 * Data model (one product = one JSON document, stored in products.configuration):
 *   modules[]        { id: "MOD-01", name, kind: "quote"|"claim"|"request", outcome: "quote"|"confirmation" } – e.g. Policy, Claims.
 *                    kind is chosen in the Screen Wizard (Journey type); outcome follows it (quote → quote, else confirmation).
 *                    Each module is its own customer journey made of screens.
 *   screens[]        { id: "SCR-01", moduleId, name, kind: "form"|"summary", columns: 1-4,
 *                      visibleWhen, api: { enabled, method, url, body, mapping[] }, fields[] }
 *   fields[]         { id (data key), label, type, required, width, options | referenceId,
 *                      min, max, minLength, maxLength, pattern, defaultValue, readOnly, visibleWhen }
 *   rules[]          { id, name, scope, logic, conditions[], action, actionValue, target, dependency, enabled }
 *   rating           { valueField, baseRate, minimumPremium, fees[] }
 *   references[]     Auxiliary masters: { id, name, values[] }
 *   screenMappings[] Which Screen IDs each channel uses, in order.
 *   access           Which modules an invited client editor may change.
 *
 * Rendering pattern: change `product`, call persist() (debounced save), then call the
 * matching render*() function. Every render function rebuilds its section from scratch.
 */
const LOCAL_STORAGE_KEY = "fieldwork-product-poc-offline";
const E = window.PolicyEngine;
const FIELD_TYPES = ["Text", "Number", "Dropdown", "Pick list", "Radio button", "Checkbox", "Date", "Email", "Text area"];
const CHOICE_TYPES = ["Dropdown", "Pick list", "Radio button", "Checkbox"];
const TEXT_TYPES = ["Text", "Email", "Text area"];
const VIEWS = ["dashboard", "overview", "products", "client", "mapping", "documents", "screens", "rules", "rating", "plans", "access", "data"];
const emptyGroup = () => ({ logic: "all", conditions: [] });
const emptyApi = () => ({ enabled: false, method: "GET", url: "", body: "", mapping: [] });

/** Most fields a row can hold (screens and groups). Any count from 1 up to this can be chosen. */
const MAX_COLUMNS = 12;
const clampColumns = (value, fallback = 2) => Math.min(MAX_COLUMNS, Math.max(1, Math.round(Number(value)) || fallback));
/** − n + control for "fields per row"; the icon shows the row. */
const columnStepper = (value, attr, label) => `<button type="button" ${attr}="-1" title="One less per row" aria-label="One less ${label}" ${value <= 1 ? "disabled" : ""}>−</button><b class="sw-step-value" title="${value} ${label}"><i class="sw-cols">${"<b></b>".repeat(Math.min(value, 6))}</i>${value}</b><button type="button" ${attr}="1" title="One more per row" aria-label="One more ${label}" ${value >= MAX_COLUMNS ? "disabled" : ""}>+</button>`;
const JOURNEY_TYPES = { quote: ["Quote & buy", "Ends with a quote and plans to buy"], claim: ["Claim", "Ends with a claim reference (CLM-)"], request: ["Service request", "Ends with a request reference (REQ-)"] };
/** A journey's type is set explicitly; the ending follows it. Older saves without a type: a quote ending is "quote", anything else a service request. */
function normaliseModule(module) {
  const kind = JOURNEY_TYPES[module.kind] ? module.kind : (module.outcome || "quote") === "quote" ? "quote" : "request";
  const moduleCode = module.moduleCode || (kind === "quote" ? "UW" : kind === "claim" ? "CLM" : "SRV");
  return { description: "", processCode: "", ...module, moduleCode, kind, outcome: kind === "quote" ? "quote" : "confirmation" };
}

const DEFAULT_PRODUCT = {
  productName: "Core Motor Protection",
  status: "active", // "active" or "inactive"; every product starts active
  activeRole: "admin",
  access: { screens: true, rules: true, rating: false },
  members: [{ name: "Alex Rivera", email: "alex@northstar.example", role: "Product admin", initials: "AR", kind: "admin" }],
  modules: [
    { id: "MOD-01", name: "Policy · New business", description: "Quote and buy a new motor policy.", outcome: "quote", kind: "quote" },
    { id: "MOD-02", name: "Claims · First notice of loss", description: "Report an accident, theft or damage.", outcome: "confirmation", kind: "claim" },
  ],
  references: [
    { id: "claim-type", name: "Claim type", values: ["Accident", "Theft", "Fire", "Glass damage"] },
    { id: "location", name: "Registration location", values: ["Metro", "Urban", "Rural"] },
    { id: "vehicle-use", name: "Vehicle use", values: ["Personal", "Commercial", "Rideshare"] },
    { id: "cover-options", name: "Cover options", values: ["Comprehensive", "Third party", "Fire & theft"] },
  ],
  screens: [
    {
      id: "SCR-01", moduleId: "MOD-01", name: "Vehicle details", description: "Tell us about the vehicle you want to cover.", kind: "form", columns: 2,
      visibleWhen: emptyGroup(),
      api: { enabled: true, method: "GET", url: "/api/mock/vehicle?registration={{registration}}", body: "", mapping: [{ from: "make", to: "vehicleMake" }, { from: "model", to: "vehicleModel" }] },
      fields: [
        { id: "registration", label: "Registration number", type: "Text", required: true, placeholder: "e.g. ABC123", pattern: "^[A-Za-z0-9]{2,8}$", patternMessage: "Use 2–8 letters or numbers.", width: 1, options: [], helpText: "Used to look up the vehicle when you press Next." },
        { id: "vehicleAge", label: "Vehicle age (years)", type: "Number", required: true, placeholder: "e.g. 4", min: 0, max: 35, width: 1, options: [] },
        { id: "postcode", label: "Postcode", type: "Text", required: true, placeholder: "e.g. 2148", pattern: "^\\d{4}$", patternMessage: "Enter a 4-digit postcode.", width: 1, options: [] },
        { id: "location", label: "Registration location", type: "Dropdown", required: true, placeholder: "Select a location", referenceId: "location", width: 1, options: [] },
        { id: "insuredValue", label: "Insured value", type: "Number", required: true, placeholder: "e.g. 18000", min: 1000, max: 200000, width: 2, options: [] },
      ],
    },
    {
      id: "SCR-02", moduleId: "MOD-01", name: "Vehicle & cover", description: "We found your vehicle. Choose the cover that fits.", kind: "form", columns: 2,
      visibleWhen: emptyGroup(), api: emptyApi(),
      fields: [
        { id: "vehicleMake", label: "Vehicle make", type: "Text", required: false, readOnly: true, width: 1, options: [], helpText: "Filled by the vehicle lookup API." },
        { id: "vehicleModel", label: "Vehicle model", type: "Text", required: false, readOnly: true, width: 1, options: [] },
        { id: "coverType", label: "Cover type", type: "Radio button", required: true, width: 2, options: ["Comprehensive", "Third party"] },
        { id: "vehicleUse", label: "Vehicle use", type: "Dropdown", required: true, placeholder: "Choose vehicle use", referenceId: "vehicle-use", width: 1, options: [] },
        { id: "isRenewal", label: "Is this a renewal?", type: "Radio button", required: true, width: 1, options: ["Yes", "No"], defaultValue: "No" },
        { id: "previousPolicy", label: "Previous policy number", type: "Text", required: true, placeholder: "e.g. POL-104233", minLength: 6, width: 2, options: [], visibleWhen: { logic: "all", conditions: [{ field: "isRenewal", operator: "equals", value: "Yes" }] } },
        { id: "roadside", label: "Add roadside assistance", type: "Checkbox", required: false, width: 2, options: ["Include roadside assistance"] },
      ],
    },
    { id: "SCR-03", moduleId: "MOD-01", name: "Your quote", description: "Review your personalised motor cover estimate.", kind: "summary", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [] },
    {
      id: "SCR-04", moduleId: "MOD-02", name: "Claim details", description: "Tell us what happened.", kind: "form", columns: 2,
      visibleWhen: emptyGroup(), api: emptyApi(),
      fields: [
        { id: "claimPolicyNumber", label: "Policy number", type: "Text", required: true, placeholder: "e.g. POL-104233", minLength: 6, width: 1, options: [] },
        { id: "lossDate", label: "Date of loss", type: "Date", required: true, width: 1, options: [] },
        { id: "claimType", label: "Claim type", type: "Dropdown", required: true, placeholder: "Select a claim type", referenceId: "claim-type", width: 1, options: [] },
        { id: "estimatedLoss", label: "Estimated loss amount", type: "Number", required: true, placeholder: "e.g. 2500", min: 0, max: 500000, width: 1, options: [] },
        { id: "policeReport", label: "Police report number", type: "Text", required: true, placeholder: "e.g. PR-55821", width: 2, options: [], helpText: "Needed for theft claims.", visibleWhen: { logic: "all", conditions: [{ field: "claimType", operator: "equals", value: "Theft" }] } },
        { id: "lossDescription", label: "What happened?", type: "Text area", required: true, placeholder: "Describe the incident in a few lines", minLength: 10, width: 2, options: [] },
      ],
    },
    { id: "SCR-05", moduleId: "MOD-02", name: "Claim submitted", description: "Thank you. Your claim has been registered.", kind: "summary", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [] },
  ],
  screenMappings: [
    { product: "Core Motor Protection", productId: "", journey: "Retail motor quote", channel: "Web quote", screenIds: ["SCR-01", "SCR-02", "SCR-03"] },
    { product: "Core Motor Protection", productId: "", journey: "Assisted sales", channel: "WhatsApp", screenIds: ["SCR-01", "SCR-02"] },
    { product: "Core Motor Protection", productId: "", journey: "Claim lodgement", channel: "Web quote", screenIds: ["SCR-04", "SCR-05"] },
  ],
  documentTemplates: [
    { id: "DOC-01", name: "Quote summary", type: "Customer quote", status: "Active", fields: ["Customer details", "Selected cover", "Premium"] },
    { id: "DOC-02", name: "Policy schedule", type: "Policy document", status: "Not configured", fields: ["Policyholder", "Risk details", "Cover schedule"] },
  ],
  rating: {
    valueField: "insuredValue", baseRate: 1.8, minimumPremium: 150,
    fees: [
      { label: "Comprehensive cover", field: "coverType", operator: "equals", value: "Comprehensive", amount: 110 },
      { label: "Third party cover", field: "coverType", operator: "equals", value: "Third party", amount: 65 },
      { label: "Roadside assistance", field: "roadside", operator: "isNotEmpty", value: "", amount: 18 },
    ],
    // Extras the customer can switch on at the quote step (priced per year, on top of the plan premium).
    addons: [
      { id: "windscreen", label: "Windscreen cover", description: "Repair or replace windscreen, sunroof and windows.", amount: 65 },
      { id: "flood", label: "Flood & natural disasters", description: "Damage from flood, storm, landslide and hail.", amount: 110 },
      { id: "drivers", label: "Unlimited drivers", description: "Anyone with a valid licence can drive your car.", amount: 45 },
      { id: "assist", label: "24/7 roadside assist", description: "Towing, jump-start and on-the-spot help anywhere.", amount: 38 },
    ],
  },
  // How the product appears on the customer storefront (store.html).
  storefront: { category: "Motor", tagline: "Compare car cover from several insurers in one go." },
  // Plans compared side by side on the quote page. Each plan is priced from the same answers and rules.
  plans: [
    { id: "PLN-01", insurer: "Kestrel General", name: "Motor Comprehensive Plus", badge: "Popular", stars: 4.8, factor: 1, baseRate: "", minimumPremium: "", highlights: ["Digital claims in 24h", "Agreed vehicle value", "19 partner garages"], included: ["assist"], eligibleWhen: { logic: "all", conditions: [] }, declineMessage: "" },
    { id: "PLN-02", insurer: "Bluepeak Assurance", name: "Smart Drive", badge: "Best value", stars: 4.6, factor: 0.92, baseRate: "", minimumPremium: "", highlights: ["320 panel workshops", "Free towing up to 50 km"], included: ["windscreen", "assist"], eligibleWhen: { logic: "all", conditions: [{ field: "vehicleAge", operator: "less", value: "15" }] }, declineMessage: "Bluepeak only covers vehicles under 15 years old." },
    { id: "PLN-03", insurer: "Harborline Insurance", name: "Essential Motor", badge: "", stars: 4.3, factor: 0.85, baseRate: "", minimumPremium: 120, highlights: ["Low excess option", "Courtesy car for 3 days"], included: [], eligibleWhen: { logic: "all", conditions: [{ field: "vehicleUse", operator: "notEquals", value: "Rideshare" }] }, declineMessage: "Harborline does not cover rideshare vehicles." },
  ],
  rules: [
    { id: "R-01", name: "Very old vehicle declined", scope: "SCR-01", logic: "all", conditions: [{ field: "vehicleAge", operator: "greater", value: 30 }], action: "block", actionValue: "Vehicles older than 30 years need a specialist underwriter.", target: "", dependency: "", enabled: true },
    { id: "R-02", name: "Metro location factor", scope: "any", logic: "all", conditions: [{ field: "location", operator: "equals", value: "Metro" }], action: "multiply", actionValue: 1.12, target: "", dependency: "", enabled: true },
    { id: "R-03", name: "Older vehicle adjustment", scope: "any", logic: "all", conditions: [{ field: "vehicleAge", operator: "greater", value: 10 }], action: "multiply", actionValue: 1.25, target: "", dependency: "", enabled: true },
    { id: "R-04", name: "Enhanced value review", scope: "any", logic: "all", conditions: [{ field: "insuredValue", operator: "greaterEqual", value: 50000 }], action: "set", actionValue: "manual_review", target: "", dependency: "R-03", enabled: true },
    { id: "R-05", name: "Old vehicle in postcode 2148", scope: "any", logic: "all", conditions: [{ field: "vehicleAge", operator: "greaterEqual", value: 20 }, { field: "postcode", operator: "equals", value: "2148" }], action: "setRate", actionValue: 0.2, target: "", dependency: "", enabled: true },
    { id: "R-06", name: "Commercial use needs comprehensive", scope: "SCR-02", logic: "all", conditions: [{ field: "vehicleUse", operator: "equals", value: "Commercial" }, { field: "coverType", operator: "equals", value: "Third party" }], action: "validate", actionValue: "Commercial vehicles need Comprehensive cover.", target: "coverType", dependency: "", enabled: true },
    { id: "R-07", name: "Large claim goes to an assessor", scope: "SCR-04", logic: "all", conditions: [{ field: "estimatedLoss", operator: "greaterEqual", value: 10000 }], action: "set", actionValue: "assessor_review", target: "", dependency: "", enabled: true },
  ],
};

/** Starting point for "New product → Blank": one empty form screen and a summary screen. */
function blankProduct(name, category = "") {
  return {
    ...structuredClone(DEFAULT_PRODUCT), productName: name, references: [], rules: [], documentTemplates: [],
    modules: [{ id: "MOD-01", name: "New business", description: "Quote and buy a new policy.", outcome: "quote", kind: "quote" }],
    screenMappings: [{ product: name, productId: "", journey: "Web quote", channel: "Web quote", screenIds: ["SCR-01", "SCR-02"] }],
    rating: { valueField: "", baseRate: 1, minimumPremium: 0, fees: [], addons: [] },
    storefront: { category, tagline: "" }, plans: [],
    screens: [
      { id: "SCR-01", moduleId: "MOD-01", name: "First screen", description: "Tell the customer what this screen is for.", kind: "form", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [] },
      { id: "SCR-02", moduleId: "MOD-01", name: "Summary", description: "Review your answers.", kind: "summary", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [] },
    ],
  };
}

/** Bring any saved configuration (including older rule formats) up to the current shape. */
function normalizeProduct(input) {
  const base = structuredClone(DEFAULT_PRODUCT);
  const result = { ...base, ...input };
  result.rating = { ...base.rating, ...(input.rating || {}) };
  // Plans, add-ons and the storefront card belong to each product: never inherit the sample's.
  result.rating.addons = Array.isArray(input.rating?.addons) ? input.rating.addons : [];
  result.plans = (Array.isArray(input.plans) ? input.plans : []).map((plan) => ({ badge: "", stars: 0, factor: 1, baseRate: "", minimumPremium: "", highlights: [], included: [], declineMessage: "", ...plan, eligibleWhen: { ...emptyGroup(), ...(plan.eligibleWhen || {}) } }));
  result.storefront = { category: "Other", tagline: "", ...(input.storefront || {}) };
  result.access = { ...base.access, ...(input.access || {}) };
  for (const key of ["references", "screenMappings", "documentTemplates", "members"]) result[key] = Array.isArray(input[key]) ? input[key] : base[key];
  if (result.activeRole === "approver") result.activeRole = "admin";
  result.status = input.status === "inactive" ? "inactive" : "active";
  delete result.published;
  // Templates are active by default (older saves said "Draft").
  result.documentTemplates = result.documentTemplates.map((template) => ({ ...template, status: !template.status || template.status === "Draft" ? "Active" : template.status }));
  // Older products had one flat list of screens: put them in a single module.
  result.modules = (Array.isArray(input.modules) && input.modules.length ? input.modules : [{ id: "MOD-01", name: "Main journey", description: "", outcome: "quote", kind: "quote" }]).map(normaliseModule);
  result.screens = (result.screens || []).map((screen) => ({
    columns: 2, kind: screen.fields?.length ? "form" : "summary", ...screen, columns: clampColumns(screen.columns),
    moduleId: result.modules.some((module) => module.id === screen.moduleId) ? screen.moduleId : result.modules[0].id,
    visibleWhen: screen.visibleWhen || emptyGroup(),
    api: { ...emptyApi(), ...(screen.api || {}) },
    fields: (screen.fields || []).map((field) => ({ width: 1, options: [], ...field, visibleWhen: field.visibleWhen || emptyGroup() })),
    groups: (Array.isArray(screen.groups) ? screen.groups : []).filter((group) => group && group.id).map((group) => ({ title: "Group", ...group, columns: clampColumns(group.columns) })),
  }));
  result.screens.forEach(tidyGroups);
  // Each journey's flow = ordered Screen IDs (Screen ID mapping). Older saves: the module's screens in list order.
  const knownIds = new Set(result.screens.map((screen) => screen.id));
  for (const module of result.modules) {
    const flow = Array.isArray(module.flow) ? module.flow : result.screens.filter((screen) => screen.moduleId === module.id).map((screen) => screen.id);
    module.flow = [...new Set(flow.filter((id) => knownIds.has(id)))];
  }
  for (const screen of result.screens) {  // a screen's home journey must be one whose flow uses it, when there is one
    const home = result.modules.find((module) => module.id === screen.moduleId);
    if (!home?.flow.includes(screen.id)) screen.moduleId = (result.modules.find((module) => module.flow.includes(screen.id)) || home || result.modules[0]).id;
  }
  result.fieldGroups = Array.isArray(input.fieldGroups) ? input.fieldGroups : [];
  result.rules = (result.rules || []).map((rule) => {
    const migrated = { logic: "all", scope: "any", target: "", dependency: "", ...rule };
    if (!Array.isArray(migrated.conditions)) migrated.conditions = rule.field ? [{ field: rule.field, operator: rule.operator || "equals", value: rule.value ?? "" }] : [];
    delete migrated.field; delete migrated.operator; delete migrated.value;
    return migrated;
  });
  return result;
}

/* ---------------- Application state ---------------- */

let product = normalizeProduct(structuredClone(DEFAULT_PRODUCT));
let currentProductId = null;
let productRecords = [];
let storageMode = "database"; // "database" (PostgreSQL via server.py) or "browser" (offline fallback)
let apiMode = "local"; // where the flow / rule / rating APIs run
let selectedModuleId = product.modules[0]?.id;
let selectedScreenId = product.screens[0]?.id;
let selectedFieldId = product.screens[0]?.fields[0]?.id || null;
let currentView = "products"; // the studio opens on All products
let inspectorTab = "basic";
let previewDevice = "desktop"; // Screen Wizard preview: desktop, tablet or mobile
let toastTimeout;
let saveTimeout;
let initializing = true;
let runtime = freshRuntime();
let lastQuote = null;
let swStarted = false;     // Screen Wizard: false = show the starter (Module → Product → Process → Screen)
let swVisited = false;     // a screen was opened in the designer at least once (offers "Back to designer")
let swDraft = { moduleCode: "", processKey: "", screenKey: "", screenId: "", screenName: "", processName: "", kind: "" };
let inspectorOpen = false; // field / screen settings popup
const pickedFieldIds = new Set(); // fields ticked on the canvas, to group

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const setText = (selector, text) => { const element = $(selector); if (element) element.textContent = text; };
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const slugify = (value) => value.trim().replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "field";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* Currency for every price on screen; chosen in the Rating Engine (default US dollars). */
const CURRENCIES = { USD: ["en-US", "US dollar ($)"], INR: ["en-IN", "Indian rupee (₹)"], AUD: ["en-AU", "Australian dollar (A$)"], GBP: ["en-GB", "British pound (£)"], EUR: ["en-IE", "Euro (€)"], AED: ["en-AE", "UAE dirham (AED)"], MYR: ["en-MY", "Malaysian ringgit (RM)"] };
const money = (value) => { const code = CURRENCIES[product?.rating?.currency] ? product.rating.currency : "USD"; return new Intl.NumberFormat(CURRENCIES[code][0], { style: "currency", currency: code }).format(value || 0); };
const pad = (value) => String(value).padStart(2, "0");
const selectedScreen = () => product.screens.find((screen) => screen.id === selectedScreenId) || product.screens.find((screen) => screen.moduleId === selectedModuleId) || product.screens[0];
const selectedField = () => selectedScreen()?.fields.find((field) => field.id === selectedFieldId) || null;
const allFields = () => product.screens.flatMap((screen) => screen.fields);
const currentModule = () => product.modules.find((module) => module.id === selectedModuleId) || product.modules[0];
/** The screens of a journey in flow order (module.flow, set in Screen ID mapping). A screen can be in several flows. */
const moduleScreens = (moduleId = currentModule()?.id) => (moduleById(moduleId)?.flow || []).map((id) => screenById(id)).filter(Boolean);
const moduleById = (id) => product.modules.find((module) => module.id === id);
const flowsUsing = (screenId) => product.modules.filter((module) => module.flow.includes(screenId));
/** Put a screen in a journey's flow after another screen (or before the end screen, or last). */
function addToFlow(module, screenId, afterId) {
  module.flow = module.flow.filter((id) => id !== screenId);
  let at = afterId ? module.flow.indexOf(afterId) + 1 : 0;
  if (!afterId || at === 0) { const end = module.flow.findIndex((id) => screenById(id)?.kind === "summary"); at = end >= 0 ? end : module.flow.length; }
  module.flow.splice(at, 0, screenId);
}
const moduleOf = (screen) => product.modules.find((module) => module.id === screen?.moduleId) || product.modules[0];
const fieldById = (id) => allFields().find((field) => field.id === id);
const screenById = (id) => product.screens.find((screen) => screen.id === id);
const fieldLabel = (id) => fieldById(id)?.label || id || "?";
const typeMark = (type) => ({ Text: "T", Number: "#", Dropdown: "⌄", "Pick list": "☷", "Radio button": "◉", Checkbox: "✓", Date: "▦", Email: "@", "Text area": "¶" })[type] || "T";
const fieldOptions = (field) => (field.referenceId ? product.references.find((list) => list.id === field.referenceId)?.values : field.options) || [];
const operatorSymbol = (operator) => E.OPERATORS.find((entry) => entry.value === operator)?.symbol || "=";
const needsNoValue = (operator) => ["isEmpty", "isNotEmpty"].includes(operator);

/** State of one customer-preview run (answers, history for Back, API calls made). */
function freshRuntime() {
  return { moduleId: null, screenId: null, history: [], values: {}, errors: {}, formError: "", evaluation: null, apiLog: [], complete: false, busy: false };
}

/** Small message bottom-right. Pass { label, run } to add a button such as "Undo". */
function notify(message, action) {
  const toast = $("#toast");
  toast.replaceChildren(document.createTextNode(message));
  if (action) {
    const button = document.createElement("button");
    button.type = "button"; button.className = "toast-action"; button.textContent = action.label;
    button.addEventListener("click", () => { toast.classList.remove("show"); action.run(); });
    toast.append(button);
  }
  toast.classList.toggle("has-action", Boolean(action));
  toast.classList.add("show");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("show"), action ? 8000 : 2800);
}

/**
 * In-app dialogs that replace the browser's prompt()/confirm().
 * askText() resolves with the trimmed text, or null when cancelled.
 * askConfirm() resolves with true/false.
 * validate(text) may return an error message to keep the dialog open.
 */
function openAppDialog({ title, message = "", label = "", placeholder = "", value = "", confirmLabel = "OK", danger = false, input = false, validate }) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const overlay = document.createElement("section");
    overlay.className = "product-dialog-overlay app-dialog-overlay";
    overlay.setAttribute("role", input ? "dialog" : "alertdialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.innerHTML = `<form class="product-dialog app-dialog ${danger ? "is-danger" : ""}" novalidate>
      <h2 id="appDialogTitle">${escapeHtml(title)}</h2>
      ${message ? `<p class="app-dialog-message">${escapeHtml(message)}</p>` : ""}
      ${input ? `<label for="appDialogInput">${escapeHtml(label)}</label>
        <input id="appDialogInput" autocomplete="off" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}">
        <p class="app-dialog-error hidden" role="alert"></p>` : ""}
      <div class="product-dialog-actions">
        <button type="button" class="button button-outline" data-dialog-cancel>Cancel</button>
        <button type="submit" class="button ${danger ? "button-danger" : "button-primary"}" data-dialog-ok>${escapeHtml(confirmLabel)}</button>
      </div>
    </form>`;
    overlay.setAttribute("aria-labelledby", "appDialogTitle");
    document.body.append(overlay);
    const form = overlay.querySelector("form");
    const field = overlay.querySelector("#appDialogInput");
    const error = overlay.querySelector(".app-dialog-error");
    const showError = (text) => {
      error.textContent = text; error.classList.toggle("hidden", !text);
      field.classList.toggle("invalid", Boolean(text));
    };
    const close = (result) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove(); previousFocus?.focus?.(); resolve(result);
    };
    const onKey = (event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(input ? null : false); }
    };
    document.addEventListener("keydown", onKey, true);
    overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) close(input ? null : false); });
    overlay.querySelector("[data-dialog-cancel]").addEventListener("click", () => close(input ? null : false));
    field?.addEventListener("input", () => showError(""));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!input) { close(true); return; }
      const text = field.value.trim();
      const problem = !text ? `Enter ${label ? label.toLowerCase() : "a name"}.` : validate?.(text);
      if (problem) { showError(problem); field.focus(); return; }
      close(text);
    });
    (field || overlay.querySelector("[data-dialog-ok]")).focus();
    field?.select();
  });
}
const askText = (options) => openAppDialog({ ...options, input: true });
const askConfirm = (options) => openAppDialog({ ...options, input: false });

/* Every delete in the studio can be undone (toast button or Cmd/Ctrl+Z), so no confirm popups are needed. */
let lastUndo = null;
function withUndo(message, change) {
  const snapshot = { product: structuredClone(product), moduleId: selectedModuleId, screenId: selectedScreenId, fieldId: selectedFieldId, tab: inspectorTab };
  if (change() === false) return;
  lastUndo = () => {
    lastUndo = null;
    product = snapshot.product; selectedModuleId = snapshot.moduleId; selectedScreenId = snapshot.screenId; selectedFieldId = snapshot.fieldId; inspectorTab = snapshot.tab;
    persist(); renderAll(); notify("Restored.");
  };
  notify(message, { label: "Undo", run: () => lastUndo?.() });
}

const ICON_TRASH = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 10.5V4a1 1 0 0 1 1-1H10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

/* ---------------- Persistence: PostgreSQL through server.py, browser storage when offline ---------------- */

function setSaveState(label, detail) {
  $(".draft-pill").innerHTML = `<span></span>${escapeHtml(label)}`;
  if (detail) setText("#savedAt", detail);
}

/** Call after every change. Saves to PostgreSQL 450 ms after the last edit (or to localStorage when offline). */
function persist() {
  if (initializing) return;
  clearTimeout(saveTimeout);
  if (storageMode === "browser") {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(product));
    setSaveState("Saved in browser", new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    return;
  }
  if (!currentProductId) return;
  setSaveState("Unsaved", "Unsaved changes");
  saveTimeout = setTimeout(() => saveCurrentProduct().catch(showApiError), 450);
}

async function apiRequest(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...options.headers } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function showApiError(error) {
  setSaveState("Not saved", "Save failed");
  notify(error.message || "Could not reach the product API.");
}

const recordSummary = (record) => ({ id: record.id, name: record.name, status: record.status || record.configuration?.status || "active", category: record.category ?? record.configuration?.storefront?.category, lob: record.lob ?? record.configuration?.storefront?.lob, created_at: record.created_at, updated_at: record.updated_at });

async function saveCurrentProduct() {
  clearTimeout(saveTimeout);
  if (storageMode === "browser") { persist(); return; }
  if (!currentProductId) return;
  product.productId = currentProductId;
  const record = await apiRequest(`/api/products/${encodeURIComponent(currentProductId)}`, { method: "PUT", body: JSON.stringify({ name: product.productName, configuration: { ...product, references: undefined } }) }); // lists live in the shared masters
  const index = productRecords.findIndex((entry) => entry.id === record.id);
  if (index >= 0) productRecords[index] = recordSummary(record); else productRecords.unshift(recordSummary(record));
  setSaveState("Saved", new Date(record.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  renderProductHeader();
  renderPortfolio();
}

async function loadProductRecord(productId) {
  const record = await apiRequest(`/api/products/${encodeURIComponent(productId)}`);
  currentProductId = record.id;
  product = normalizeProduct({ ...record.configuration, productName: record.name, productId: record.id });
  selectedModuleId = product.modules[0]?.id;
  selectedScreenId = moduleScreens()[0]?.id || null;
  selectedFieldId = moduleScreens()[0]?.fields[0]?.id || null;
  currentView = product.activeRole === "client" ? "client" : currentView;
  lastQuote = null;
  swStarted = false; swVisited = false; inspectorOpen = false; pickedFieldIds.clear(); starterDefaults();
  renderAll();
  setSaveState("Saved", new Date(record.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
}

async function refreshProducts() {
  productRecords = await apiRequest("/api/products");
  renderPortfolio();
}

async function createProduct(name, configuration) {
  const record = await apiRequest("/api/products", { method: "POST", body: JSON.stringify({ name, configuration }) });
  productRecords.unshift(recordSummary(record));
  return record;
}

async function selectProduct(productId) {
  if (storageMode === "browser" || productId === currentProductId) return;
  try {
    if ($(".draft-pill").textContent.includes("Unsaved")) await saveCurrentProduct();
    await loadProductRecord(productId);
    notify(`Opened ${product.productName}.`);
  } catch (error) { showApiError(error); }
}

async function deleteProduct(productId) {
  const record = productRecords.find((entry) => entry.id === productId);
  if (!record) return;
  const sure = await askConfirm({ title: `Delete ${record.name}?`, message: `${record.id} and all its screens, rules, pricing and lists will be removed from PostgreSQL. This cannot be undone.`, confirmLabel: "Delete product", danger: true });
  if (!sure) return;
  try {
    await apiRequest(`/api/products/${encodeURIComponent(productId)}`, { method: "DELETE" });
    productRecords = productRecords.filter((entry) => entry.id !== productId);
    if (productId === currentProductId) await loadProductRecord(productRecords[0].id);
    renderPortfolio(); notify(`${record.name} deleted.`);
  } catch (error) { showApiError(error); }
}

/** Startup: find the API, load (or seed) products, fall back to browser storage if the server is not running. */
async function initializeApp() {
  await detectServer();
  try {
    productRecords = await apiRequest("/api/products");
    storageMode = "database";
    if (!productRecords.length) await createProduct(DEFAULT_PRODUCT.productName, structuredClone(DEFAULT_PRODUCT));
    const requested = new URLSearchParams(location.search).get("product");
    const first = productRecords.find((record) => record.id === requested) || productRecords[0];
    initializing = false;
    await loadProductRecord(first.id);
    await loadMasters();
    renderAll();
  } catch (error) {
    // No database server: keep working with browser storage so the builder is still usable.
    storageMode = "browser";
    try { const saved = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY)); if (saved?.screens) product = normalizeProduct(saved); } catch { /* use the sample */ }
    selectedScreenId = product.screens[0]?.id; selectedFieldId = product.screens[0]?.fields[0]?.id || null;
    if (currentView === "products") currentView = "overview"; // no product list without the server
    initializing = false;
    renderAll();
    setSaveState("Browser only", "Not in database");
    notify("Product API not reachable: changes are kept in this browser. Run python3 server.py for PostgreSQL.");
  }
  if (new URLSearchParams(location.search).get("mode") === "run") openJourney();
}

function renderPortfolio() {
  const selectedId = currentProductId || "";
  const records = storageMode === "browser" ? [{ id: "local", name: product.productName, updated_at: new Date().toISOString() }] : productRecords;
  $("#productSelect").innerHTML = records.map((record) => `<option value="${escapeHtml(record.id)}" ${record.id === selectedId ? "selected" : ""}>${escapeHtml(record.name)}</option>`).join("");
  $("#productSelect").disabled = storageMode === "browser";
  setText("#productLibraryCount", `${records.length} saved ${records.length === 1 ? "product" : "products"}`);
  setText("#productLibraryHeading", storageMode === "browser" ? "Offline: PostgreSQL API not running" : `${records.length} product${records.length === 1 ? "" : "s"} saved in PostgreSQL`);
  if (storageMode === "browser") $("#productCards").innerHTML = `<div class="empty-fields">Start <code>python3 server.py</code> to create and switch between products stored in PostgreSQL.</div>`;
  else {
    // A table, not cards: stays readable with many products. Filter by name, ID or line of business.
    const query = ($("#productSearch")?.value || "").trim().toLowerCase();
    const lobFilter = $("#productLobFilter")?.value || "";
    const lobs = [...new Set(records.map((record) => record.lob).filter(Boolean))];
    if ($("#productLobFilter")) $("#productLobFilter").innerHTML = `<option value="">All lines of business</option>${lobs.map((code) => `<option value="${escapeHtml(code)}" ${code === lobFilter ? "selected" : ""}>${escapeHtml(lobOf(code)?.description || code)} · ${escapeHtml(code)}</option>`).join("")}`;
    const shown = records.filter((record) => (!lobFilter || record.lob === lobFilter) && (!query || `${record.name} ${record.id} ${record.category || ""} ${record.lob || ""}`.toLowerCase().includes(query)));
    const row = (record) => {
      const lob = lobOf(record.lob);
      const hue = [...record.id].reduce((sum, character) => (sum * 31 + character.charCodeAt(0)) % 360, 17);
      return `<tr class="${record.id === selectedId ? "current" : ""}"><td><span class="pr-name"><span class="ref-avatar" style="--h:${hue}">${escapeHtml(record.name.slice(0, 2).toUpperCase())}</span><span><strong>${escapeHtml(record.name)}</strong>${record.id === selectedId ? `<small class="pr-open">Open now</small>` : ""}</span></span></td>
        <td><code class="mx-code light">${escapeHtml(record.id)}</code></td>
        <td>${lob ? `${escapeHtml(lob.description)} <code class="mx-code">${escapeHtml(lob.code)}</code>` : `<span class="pr-missing">Not set</span>`}</td>
        <td><label class="product-active-toggle ${record.status === "inactive" ? "off" : ""}" title="Switch this product on or off"><span class="switch"><input type="checkbox" data-product-active="${escapeHtml(record.id)}" ${record.status === "inactive" ? "" : "checked"} /><span></span></span><em>${record.status === "inactive" ? "Inactive" : "Active"}</em></label></td>
        <td class="mx-date">${escapeHtml(new Date(record.updated_at).toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }))}</td>
        <td class="mx-actions"><button class="button button-outline button-small" data-open-product="${escapeHtml(record.id)}">Open</button><button class="mx-icon" data-edit-product="${escapeHtml(record.id)}" title="Edit ${escapeHtml(record.name)}" aria-label="Edit ${escapeHtml(record.name)}">${ICON_EDIT}</button><button class="mx-icon danger" data-delete-product="${escapeHtml(record.id)}" title="Delete product" aria-label="Delete ${escapeHtml(record.name)}">${ICON_TRASH}</button></td></tr>`;
    };
    $("#productCards").innerHTML = `<div class="mx-table-wrap"><table class="mx-grid-table pr-table"><thead><tr><th>Product</th><th>Product ID</th><th>Line of business</th><th>Status</th><th>Last updated</th><th class="mx-actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${shown.map(row).join("") || `<tr><td colspan="6" class="mx-empty">${records.length ? "No product matches." : "No saved products yet."}</td></tr>`}</tbody></table></div>
      <div class="mx-pager"><span>Showing ${shown.length} of ${records.length} product${records.length === 1 ? "" : "s"}</span></div>`;
  }
  $$("[data-open-product]").forEach((button) => button.addEventListener("click", async () => { await selectProduct(button.dataset.openProduct); navigate("overview"); }));
  $$("[data-delete-product]").forEach((button) => button.addEventListener("click", () => deleteProduct(button.dataset.deleteProduct)));
  $$("[data-edit-product]").forEach((button) => button.addEventListener("click", () => openProductEdit(button.dataset.editProduct)));
  $$("[data-product-active]").forEach((input) => input.addEventListener("change", () => setProductActive(input.dataset.productActive, input.checked, input)));
}

/** Products are active by default. The switch on each product card turns one off (its setup is kept) or back on. */
async function setProductActive(productId, active, input) {
  const status = active ? "active" : "inactive";
  try {
    if (productId === currentProductId) {
      product.status = status;
      await saveCurrentProduct();
    } else {
      const record = await apiRequest(`/api/products/${encodeURIComponent(productId)}`);
      const configuration = { ...record.configuration, status };
      await apiRequest(`/api/products/${encodeURIComponent(productId)}`, { method: "PUT", body: JSON.stringify({ name: record.name, configuration }) });
    }
    const entry = productRecords.find((record) => record.id === productId);
    if (entry) entry.status = status;
    renderPortfolio();
    notify(active ? "Product is active again." : "Product switched off. Its setup is kept, switch it on any time.");
  } catch (error) {
    input.checked = !active;
    showApiError(error);
  }
}

function renderProductHeader() {
  const name = product.productName || "Untitled product";
  const productId = storageMode === "browser" ? "OFFLINE" : currentProductId || "Not saved";
  setText("#productNameHeader", name);
  setText("#productNameOverview", name);
  setText("#productIdOverview", productId);
  setText("#productIdHeading", productId);
  setText("#clientProductName", name);
  setText("#clientProductId", productId);
  setText("#rulesProductLabel", `RULE SET · ${name.toUpperCase()}`);
  setText(".journey-brand small", name.toUpperCase());
  if (currentProductId) $("#productSelect").value = currentProductId;
}

/* ---------------- Flow / rule / rating APIs (server.py when running, local engine otherwise) ---------------- */

async function detectServer() {
  if (location.protocol !== "file:") {
    try { apiMode = (await fetch("/api/health", { cache: "no-store" })).ok ? "server" : "local"; }
    catch { apiMode = "local"; }
  }
  $$(".api-mode-label").forEach((element) => { element.textContent = apiMode === "server" ? "Python server · /api" : "Local simulator"; });
}

/** POST to the Python API when it is running; otherwise run the same logic locally via engine.js. */
async function callService(path, payload, localHandler) {
  if (apiMode === "server") {
    try {
      const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (response.ok) return await response.json();
    } catch (error) { console.warn(`${path} failed, using the local engine`, error); }
  }
  await delay(200);
  return localHandler(payload);
}

/**
 * The per-screen "API on Next" call. {{fieldKey}} tokens in the URL/body are replaced with answers.
 * /api/mock/* URLs are answered locally when the server is offline so demos still work.
 */
async function callScreenApi(screen, values) {
  const config = screen.api || {};
  const method = config.method || "GET";
  const url = E.fillTemplate(config.url, values, true);
  const body = method === "GET" ? undefined : config.body ? E.fillTemplate(config.body, values, false) : JSON.stringify(values);
  const parsedUrl = new URL(url, location.protocol === "file:" ? "http://local/" : location.href);
  if (/\/api\/mock\//.test(parsedUrl.pathname) && apiMode !== "server") {
    let params = Object.fromEntries(parsedUrl.searchParams);
    if (body) { try { params = { ...params, ...JSON.parse(body) }; } catch { /* keep query params */ } }
    await delay(300);
    const result = E.mockApi(parsedUrl.pathname, params);
    return { ok: result.status < 400, status: result.status, body: result.body, url, method, source: "local mock" };
  }
  try {
    const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body });
    const text = await response.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text.slice(0, 400) }; }
    return { ok: response.ok, status: response.status, body: parsed, url, method, source: "network" };
  } catch (error) {
    return { ok: false, status: 0, body: { error: error.message }, url, method, source: "network" };
  }
}

/** Copy values out of an API response into answers, using the screen's "responseKey = fieldKey" mapping. */
function applyApiMapping(screen, response) {
  const mapped = {};
  for (const { from, to } of screen.api?.mapping || []) {
    const value = E.readPath(response.body, from);
    if (to && value !== undefined) mapped[to] = value;
  }
  return mapped;
}

const mappingToText = (mapping) => (mapping || []).map(({ from, to }) => `${from} = ${to}`).join("\n");
const textToMapping = (text) => text.split("\n").map((line) => line.split(/=|->/).map((part) => part.trim())).filter(([from, to]) => from && to).map(([from, to]) => ({ from, to }));

/* ---------------- Rendering: shell ---------------- */

/** Re-render every view. Use after loading a product or any change that affects several views. */
function renderAll() {
  renderProductHeader();
  renderPortfolio();
  renderOverview();
  renderClientWorkspace();
  renderScreenMappings();
  renderDocuments();
  renderModuleBar();
  renderScreenList();
  renderScreenEditor();
  renderRules();
  renderRating();
  renderPlans();
  renderAccess();
  renderReferenceLists();
  updateCounts();
  renderView();
}

function updateCounts() {
  setText("#rulesSummaryTitle", `${product.rules.filter((rule) => rule.enabled).length} active rules`);
  setText("#ratingRuleFactors", `${product.rules.filter((rule) => rule.enabled && ["multiply", "setRate"].includes(rule.action)).length} rating rules`);
}

/**
 * Page titles. The kicker tells the user where they are in the build order
 * (matches the numbered sidebar).
 */
const PAGE_COPY = {
  dashboard: ["DASHBOARD", "Sales & claims dashboard", "What happens on the storefront: quotes, policies sold, premium, conversion and the claims queue. Updates live."],
  products: ["ALL PRODUCTS", "Products", "Every product is stored separately in PostgreSQL. Open one to configure it, or create a new one."],
  overview: ["OVERVIEW", "Product overview", "Set up the seven steps in order, test with Customer preview, then open the Storefront."],
  data: ["STEP 1 OF 7 · SET UP", "Auxiliary masters", "Code & description lists (Line of Business, City, Claim type…) shared by every product. Tag a master to products to keep it for them; no tag = all products."],
  screens: ["STEP 2 OF 7 · SET UP", "Screen Wizard", "Add screens and fields, choose fields per row, set validation, show/hide conditions and the API called on Next."],
  mapping: ["STEP 3 OF 7 · SET UP", "Screen ID mapping", "Map Screen IDs, in order, to a Module + Process + Qualifier. Screens are built once and reused across flows."],
  rules: ["STEP 4 OF 7 · SET UP", "Rule & Rating Engine", "Rule and rating sets with versions and effective dates, decision tables and formulas, shared by every product. Screen rules hold this product's IF-THEN checks."],
  rating: ["STEP 5 OF 7 · SET UP", "Product rating", "How this product's premium is calculated: a rating set from the Rule & Rating Engine, or sum insured × base rate × rule factors, plus fees."],
  plans: ["STEP 6 OF 7 · SET UP", "Plans & add-ons", "What customers compare on the storefront: insurer plans priced from the same answers and rules, plus optional add-ons."],
  documents: ["STEP 7 OF 7 · SET UP", "Document Creator", "Quote and policy templates filled from journey data (wireframe in this POC)."],
  access: ["SHARE", "Client access", "Choose which modules an invited client editor can change."],
  client: ["SHARE", "Client view", "The landing page an invited client editor sees."],
};

/** Modules a client editor may open, based on the Client access switches. */
function clientCanOpen(view) {
  if (["products", "access"].includes(view)) return false;
  if (view === "screens") return product.access.screens;
  if (view === "rules") return product.access.rules;
  if (view === "rating" || view === "plans") return product.access.rating;
  return true;
}

/** Show the current page and keep the sidebar, mode banner and user chip in step with the mode. */
function renderView() {
  const [kicker, title, subtitle] = PAGE_COPY[currentView];
  setText("#pageKicker", kicker);
  setText("#pageTitle", title);
  setText("#pageSubtitle", subtitle);
  for (const view of VIEWS) $(`#${view}View`)?.classList.toggle("hidden", currentView !== view);
  const isClient = product.activeRole === "client";
  $$(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.view === currentView);
    item.classList.toggle("role-hidden", isClient && !clientCanOpen(item.dataset.view));
  });
  $("#modeBanner").classList.toggle("hidden", !isClient);
  setText("#userRole", isClient ? "Viewing as client editor" : "Admin view");
  $$("[data-menu=admin], [data-menu=client]").forEach((item) => item.classList.toggle("checked", item.dataset.menu === (isClient ? "client" : "admin")));
}

/** Overview page: product summary and a live count on each module tile. */
function renderOverview() {
  setText("#overviewStatus", storageMode === "browser" ? "Offline" : "Saved");
  setText("#overviewStatusDetail", storageMode === "browser" ? "Changes kept in this browser" : "Stored in PostgreSQL");
  setText("#footData", `${product.references.length} masters usable`);
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  setText("#footScreens", `${plural(product.modules.length, "module")} · ${plural(product.screens.length, "screen")} · ${plural(allFields().length, "field")}`);
  setText("#footMapping", `${product.modules.length} mapped flow${product.modules.length === 1 ? "" : "s"}`);
  const off = product.rules.filter((rule) => !rule.enabled).length;
  setText("#footRules", `${product.rules.length - off} rules active${off ? ` · ${off} switched off` : ""}`);
  setText("#footRating", `${product.rating.baseRate}% base · ${product.rating.fees.length} fees`);
  setText("#footPlans", `${product.plans.length || 1} plan${product.plans.length === 1 ? "" : "s"} · ${product.rating.addons.length} add-ons`);
  setText("#footDocuments", `${product.documentTemplates.length} templates · active`);
}

function renderClientWorkspace() {
  const permissions = [["screens", "Screen Wizard"], ["rules", "Rule Engine"], ["rating", "Rating Engine"]].filter(([key]) => product.access[key]).map(([, label]) => `<span>${escapeHtml(label)}</span>`);
  $("#clientPermissionsList").innerHTML = permissions.length ? permissions.join("") : "<span>No builder modules shared</span>";
  setText("#clientProductStatus", storageMode === "browser" ? "Offline draft" : "Saved configuration");
}

/* ---------------- Screen ID mapping: Module + Process + Qualifier → ordered Screen IDs ---------------- */
const CHANNELS = ["All channels", "Web", "Mobile app", "Agent portal", "WhatsApp"];
let smapFilter = { module: "", process: "", search: "" };
let smapDraft = null;

function processText(moduleCode, code) { const item = processItems(moduleCode).find((entry) => entry.code === code); return item ? `${item.code} · ${item.description}` : code || "—"; }
function screenKindText(screen) { return screen.kind === "summary" ? "End screen" : "Form"; }
/** Give every screen a home journey whose flow uses it (or keep it, when no flow does). */
function rehomeScreens() {
  for (const screen of product.screens) {
    const home = moduleById(screen.moduleId);
    if (!home?.flow.includes(screen.id)) screen.moduleId = (flowsUsing(screen.id)[0] || home || product.modules[0]).id;
  }
}

function renderScreenMappings() {
  const modules = product.modules;
  const moduleSelect = $("#smapModule"), processSelect = $("#smapProcess"), productSelect = $("#smapProduct");
  moduleSelect.innerHTML = `<option value="">All modules</option>${moduleItems().map((item) => `<option value="${escapeHtml(item.code)}">${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}`;
  moduleSelect.value = smapFilter.module;
  const processes = smapFilter.module ? processItems(smapFilter.module) : moduleItems().flatMap((item) => processItems(item.code));
  processSelect.innerHTML = `<option value="">All processes</option>${[...new Map(processes.map((item) => [item.code, item])).values()].map((item) => `<option value="${escapeHtml(item.code)}">${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}`;
  processSelect.value = processes.some((item) => item.code === smapFilter.process) ? smapFilter.process : (smapFilter.process = "");
  const records = productRecords.length ? productRecords : [{ id: currentProductId || "", name: product.productName }];
  productSelect.innerHTML = records.map((record) => `<option value="${escapeHtml(record.id)}" ${record.id === currentProductId ? "selected" : ""}>${escapeHtml(record.id ? `${record.id} · ${record.name}` : record.name)}</option>`).join("");
  $("#smapSearch").value = smapFilter.search;

  const term = smapFilter.search.trim().toLowerCase();
  const rows = modules.filter((module) => (!smapFilter.module || module.moduleCode === smapFilter.module) && (!smapFilter.process || module.processCode === smapFilter.process)
    && (!term || module.name.toLowerCase().includes(term) || moduleScreens(module.id).some((screen) => screen.id.toLowerCase().includes(term) || (screen.name || "").toLowerCase().includes(term))));
  setText("#mappingCount", `${rows.length} of ${modules.length} ${modules.length === 1 ? "flow" : "flows"}`);
  const qualifier = `<strong>${escapeHtml(currentProductId || "Draft")}</strong><small>${escapeHtml(product.productName)}</small>`;
  $("#mappingRows").innerHTML = rows.map((module) => {
    const screens = moduleScreens(module.id);
    const chips = screens.map((screen, order) => `<span class="mapped-screen ${screen.kind === "summary" ? "end" : ""}"><code>${escapeHtml(screen.id)}</code><small>${escapeHtml(screen.name || "Untitled")}</small>${order < screens.length - 1 ? "<b>→</b>" : ""}</span>`).join("") || '<span class="smap-empty">No screens mapped</span>';
    return `<tr data-flow-row="${escapeHtml(module.id)}"><td><strong>${escapeHtml(module.moduleCode)}</strong><small>${escapeHtml(moduleText(module.moduleCode).split(" · ")[1] || "")}</small></td><td><strong>${escapeHtml(module.processCode || "—")}</strong><small>${escapeHtml(module.name)} · ${escapeHtml(module.id)}</small></td><td>${qualifier}</td><td>${escapeHtml(module.channel || "All channels")}</td><td><span class="smap-type ${module.kind}">${escapeHtml(JOURNEY_TYPES[module.kind][0])}</span></td><td><div class="mapping-screen-chips">${chips}</div></td><td class="smap-act"><button class="table-icon-button" data-flow-edit="${escapeHtml(module.id)}" title="Edit mapping" aria-label="Edit ${escapeHtml(module.name)} mapping">${ICON_EDIT}</button></td><td class="smap-act"><button class="table-icon-button" data-flow-delete="${escapeHtml(module.id)}" title="Delete mapping" aria-label="Delete ${escapeHtml(module.name)} mapping" ${modules.length <= 1 ? "disabled" : ""}>${ICON_TRASH}</button></td></tr>`;
  }).join("") || `<tr><td colspan="8" class="smap-none">No mapping matches these filters.</td></tr>`;
  $$("[data-flow-edit]").forEach((button) => button.addEventListener("click", () => openFlowEditor(button.dataset.flowEdit)));
  $$("[data-flow-delete]").forEach((button) => button.addEventListener("click", () => deleteFlow(button.dataset.flowDelete)));

  setText("#smapLibraryCount", `${product.screens.length} screens`);
  $("#smapLibraryRows").innerHTML = product.screens.map((screen) => {
    const used = flowsUsing(screen.id);
    return `<tr><td><code>${escapeHtml(screen.id)}</code></td><td>${escapeHtml(screen.name || "Untitled")}</td><td>${screenKindText(screen)}</td><td>${screen.fields.length}</td><td>${used.length ? used.map((module) => `<span class="smap-used">${escapeHtml(module.moduleCode)} / ${escapeHtml(module.processCode || module.name)}</span>`).join("") : '<span class="smap-unused">Not mapped</span>'}</td><td class="smap-act"><button class="table-icon-button" data-open-screen="${escapeHtml(screen.id)}" title="Open in Screen Wizard" aria-label="Open ${escapeHtml(screen.id)}">↗</button></td></tr>`;
  }).join("");
  $$("[data-open-screen]").forEach((button) => button.addEventListener("click", () => { openScreen(button.dataset.openScreen); navigate("screens"); }));

  const legacy = product.screenMappings || [];
  $("#smapLegacy").innerHTML = legacy.length ? `<details class="smap-legacy"><summary>Older channel lists (${legacy.length}) · kept for reference, not used by the storefront</summary><ul>${legacy.map((mapping) => `<li><strong>${escapeHtml(mapping.journey)}</strong> · ${escapeHtml(mapping.channel)}: ${mapping.screenIds.map(escapeHtml).join(" → ")}</li>`).join("")}</ul></details>` : "";
}

function openFlowEditor(moduleId) {
  const module = moduleId ? moduleById(moduleId) : null;
  const moduleCode = module?.moduleCode || smapFilter.module || moduleItems()[0]?.code || "UW";
  smapDraft = { id: module?.id || "", moduleCode, processCode: module ? module.processCode : (smapFilter.process || ""), name: module?.name || "", kind: module?.kind || "", channel: module?.channel || "All channels", flow: [...(module?.flow || [])], search: "", errors: [] };
  renderFlowEditor();
  $("#smapModal").classList.remove("hidden");
  $("#smapProcessSel")?.focus();
}

function closeFlowEditor() { $("#smapModal").classList.add("hidden"); smapDraft = null; }

function flowErrors(draft) {
  const errors = [];
  if (!draft.moduleCode) errors.push("Choose a module.");
  if (!draft.name.trim()) errors.push("Give the flow a name.");
  if (!draft.flow.length) errors.push("Add at least one screen.");
  const ends = draft.flow.filter((id) => screenById(id)?.kind === "summary");
  if (ends.length > 1) errors.push("A flow can have only one end screen.");
  if (ends.length === 1 && draft.flow.at(-1) !== ends[0]) errors.push(`The end screen ${ends[0]} must be last.`);
  const clash = product.modules.find((module) => module.id !== draft.id && module.moduleCode === draft.moduleCode && draft.processCode && module.processCode === draft.processCode && (module.channel || "All channels") === draft.channel);
  if (clash) errors.push(`${draft.moduleCode} / ${draft.processCode} / ${draft.channel} is already mapped (${clash.name}). Edit that row or pick another channel.`);
  return errors;
}

function renderFlowEditor() {
  const draft = smapDraft;
  const term = draft.search.trim().toLowerCase();
  const library = product.screens.filter((screen) => !draft.flow.includes(screen.id) && (!term || screen.id.toLowerCase().includes(term) || (screen.name || "").toLowerCase().includes(term)));
  const kind = draft.kind || kindForProcess(draft.moduleCode, draft.processCode);
  const processOptions = processItems(draft.moduleCode);
  const errors = draft.errors;
  $("#smapModalBody").innerHTML = `<div class="smap-head"><div class="panel-kicker">SCREEN ID MAPPING${draft.id ? ` · ${escapeHtml(draft.id)}` : " · NEW"}</div><h2>${draft.id ? "Edit mapping" : "Map screens to a flow"}</h2><p class="muted-copy">Pick the Module, Process and Qualifier, then the Screen IDs in the order customers see them.</p><button type="button" class="mx-close" data-smap-close aria-label="Close">×</button></div>
    ${errors.length ? `<div class="smap-errors" role="alert"><strong>Please correct the error(s)</strong><ul>${errors.map((error) => `<li>${escapeHtml(error)}</li>`).join("")}</ul></div>` : ""}
    <div class="smap-form">
      <label><span>Module <b class="required-mark">*</b></span><select id="smapModuleSel">${moduleItems().map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === draft.moduleCode ? "selected" : ""}>${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}</select></label>
      <label>Process<select id="smapProcessSel"><option value="">Not linked</option>${processOptions.map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === draft.processCode ? "selected" : ""}>${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}</select></label>
      <label>Qualifier (product)<input value="${escapeHtml(`${currentProductId || "Draft"} · ${product.productName}`)}" disabled /></label>
      <label>Channel<select id="smapChannelSel">${CHANNELS.map((channel) => `<option ${channel === draft.channel ? "selected" : ""}>${channel}</option>`).join("")}</select></label>
      <label><span>Flow name <b class="required-mark">*</b></span><input id="smapNameInput" value="${escapeHtml(draft.name)}" placeholder="e.g. Buy a policy" maxlength="80" /></label>
      <label>Flow type<select id="smapKindSel">${Object.entries(JOURNEY_TYPES).map(([key, [label]]) => `<option value="${key}" ${key === kind ? "selected" : ""}>${label}</option>`).join("")}</select></label>
    </div>
    <div class="smap-builder">
      <section><div class="smap-col-head"><strong>Screen library</strong><small>${library.length} available</small></div><input id="smapLibSearch" type="search" placeholder="Search Screen ID or name" value="${escapeHtml(draft.search)}" /><div class="smap-list">${library.map((screen) => `<div class="smap-item"><code>${escapeHtml(screen.id)}</code><span>${escapeHtml(screen.name || "Untitled")}<small>${screenKindText(screen)} · ${screen.fields.length} fields · in ${flowsUsing(screen.id).length} flow${flowsUsing(screen.id).length === 1 ? "" : "s"}</small></span><button type="button" class="button button-outline button-small" data-smap-add="${escapeHtml(screen.id)}">Add →</button></div>`).join("") || '<p class="smap-none">Every screen is already in this flow.</p>'}</div><button type="button" class="text-action" id="smapNewScreen">+ Create a blank screen and add it</button></section>
      <section><div class="smap-col-head"><strong>Flow order</strong><small>${draft.flow.length} screen${draft.flow.length === 1 ? "" : "s"} · drag or use ↑ ↓</small></div><ol class="smap-list smap-flow">${draft.flow.map((id, index) => { const screen = screenById(id); return `<li class="smap-item" draggable="true" data-smap-index="${index}"><span class="smap-step">${screen?.kind === "summary" ? "⚑" : index + 1}</span><code>${escapeHtml(id)}</code><span>${escapeHtml(screen?.name || "Missing screen")}<small>${screen ? screenKindText(screen) : ""}</small></span><span class="smap-moves"><button type="button" data-smap-move="-1" aria-label="Move ${escapeHtml(id)} up" ${index === 0 ? "disabled" : ""}>↑</button><button type="button" data-smap-move="1" aria-label="Move ${escapeHtml(id)} down" ${index === draft.flow.length - 1 ? "disabled" : ""}>↓</button><button type="button" data-smap-remove aria-label="Remove ${escapeHtml(id)} from flow">×</button></span></li>`; }).join("") || '<li class="smap-none">Add screens from the library.</li>'}</ol></section>
    </div>
    <div class="mx-modal-actions"><button type="button" class="button button-outline" data-smap-close>Cancel</button><button type="button" class="button button-primary" id="smapSave">${draft.id ? "Save mapping" : "Create mapping"}</button></div>`;
  const body = $("#smapModalBody");
  const rerender = () => { draft.errors = draft.errors.length ? flowErrors(draft) : []; renderFlowEditor(); };
  $$("[data-smap-close]", body).forEach((button) => button.addEventListener("click", closeFlowEditor));
  $("#smapModuleSel").addEventListener("change", (event) => { draft.moduleCode = event.target.value; draft.processCode = ""; draft.kind = ""; rerender(); });
  $("#smapProcessSel").addEventListener("change", (event) => { draft.processCode = event.target.value; draft.kind = ""; if (!draft.name.trim()) draft.name = processItems(draft.moduleCode).find((item) => item.code === draft.processCode)?.description || ""; rerender(); });
  $("#smapChannelSel").addEventListener("change", (event) => { draft.channel = event.target.value; rerender(); });
  $("#smapKindSel").addEventListener("change", (event) => { draft.kind = event.target.value; });
  $("#smapNameInput").addEventListener("input", (event) => { draft.name = event.target.value; });
  const search = $("#smapLibSearch");
  search.addEventListener("input", () => { draft.search = search.value; const at = search.selectionStart; renderFlowEditor(); const again = $("#smapLibSearch"); again.focus(); again.setSelectionRange(at, at); });
  $$("[data-smap-add]", body).forEach((button) => button.addEventListener("click", () => {
    const id = button.dataset.smapAdd; const end = draft.flow.findIndex((entry) => screenById(entry)?.kind === "summary");
    if (screenById(id)?.kind !== "summary" && end >= 0) draft.flow.splice(end, 0, id); else draft.flow.push(id);
    rerender();
  }));
  $$("[data-smap-index]", body).forEach((item) => {
    const index = Number(item.dataset.smapIndex);
    item.querySelector("[data-smap-remove]").addEventListener("click", () => { draft.flow.splice(index, 1); rerender(); });
    $$("[data-smap-move]", item).forEach((button) => button.addEventListener("click", () => { const to = index + Number(button.dataset.smapMove); [draft.flow[index], draft.flow[to]] = [draft.flow[to], draft.flow[index]]; rerender(); }));
    item.addEventListener("dragstart", (event) => { event.dataTransfer.setData("text/plain", String(index)); item.classList.add("dragging"); });
    item.addEventListener("dragend", () => item.classList.remove("dragging"));
    item.addEventListener("dragover", (event) => event.preventDefault());
    item.addEventListener("drop", (event) => { event.preventDefault(); const from = Number(event.dataTransfer.getData("text/plain")); if (Number.isNaN(from) || from === index) return; const [moved] = draft.flow.splice(from, 1); draft.flow.splice(index, 0, moved); rerender(); });
  });
  $("#smapNewScreen").addEventListener("click", async () => {
    const name = await askText({ title: "New screen", label: "Screen name", placeholder: "e.g. Driver details", confirmLabel: "Create screen" });
    if (!name?.trim()) return;
    const id = nextScreenId();
    product.screens.push({ id, moduleId: draft.id || product.modules[0].id, name: name.trim(), description: "", kind: "form", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [], groups: [] });
    persist();
    const end = draft.flow.findIndex((entry) => screenById(entry)?.kind === "summary");
    if (end >= 0) draft.flow.splice(end, 0, id); else draft.flow.push(id);
    rerender(); renderScreenMappings();
    notify(`${id} created. Add fields to it in the Screen Wizard.`);
  });
  $("#smapSave").addEventListener("click", saveFlow);
}

function saveFlow() {
  const draft = smapDraft;
  draft.errors = flowErrors(draft);
  if (draft.errors.length) { renderFlowEditor(); return; }
  const kind = draft.kind || kindForProcess(draft.moduleCode, draft.processCode);
  let module = draft.id ? moduleById(draft.id) : null;
  if (!module) {
    const number = Math.max(0, ...product.modules.map((entry) => Number(String(entry.id).replace(/\D/g, "")) || 0)) + 1;
    module = normaliseModule({ id: `MOD-${pad(number)}`, description: "", flow: [] });
    product.modules.push(module);
  }
  Object.assign(module, { moduleCode: draft.moduleCode, processCode: draft.processCode, name: draft.name.trim(), kind, outcome: kind === "quote" ? "quote" : "confirmation", channel: draft.channel, flow: [...draft.flow] });
  rehomeScreens();
  persist(); closeFlowEditor(); renderAll();
  notify(`${module.moduleCode}${module.processCode ? ` / ${module.processCode}` : ""} now uses ${module.flow.join(" → ")}.`);
}

async function deleteFlow(moduleId) {
  const module = moduleById(moduleId);
  if (!module || product.modules.length <= 1) return;
  const sure = await askConfirm({ title: `Delete the ${module.name} mapping?`, message: `${module.moduleCode}${module.processCode ? ` / ${module.processCode}` : ""} will no longer be offered. Its ${module.flow.length} screens stay in the screen library, so you can map them again.`, confirmLabel: "Delete mapping", danger: true });
  if (!sure) return;
  withUndo("Mapping deleted.", () => {
    product.modules = product.modules.filter((entry) => entry !== module);
    if (selectedModuleId === module.id) selectedModuleId = product.modules[0].id;
    rehomeScreens();
    if (!currentModule().flow.includes(selectedScreenId)) selectedScreenId = moduleScreens()[0]?.id || product.screens[0]?.id;
    persist(); renderAll();
  });
}

function renderDocuments() {
  $("#documentTemplateList").innerHTML = product.documentTemplates.map((template) => `<article class="document-template"><div class="document-preview"><span class="doc-preview-brand">NORTHSTAR</span><span class="doc-preview-rule"></span><span class="doc-preview-title">${escapeHtml(template.name)}</span><span class="doc-preview-line"></span><span class="doc-preview-line short"></span><span class="doc-preview-stamp">${template.status === "Draft" ? "DRAFT" : "ACTIVE"}</span></div><div class="document-template-info"><div class="document-type">${escapeHtml(template.type)}</div><h3>${escapeHtml(template.name)}</h3><p>${template.fields.map(escapeHtml).join(" · ")}</p><span class="document-status">${escapeHtml(template.status)}</span></div><button class="text-action" data-document-edit="${escapeHtml(template.id)}">Configure template <span>↗</span></button></article>`).join("") || `<div class="empty-fields">No templates yet.</div>`;
  $$("[data-document-edit]").forEach((button) => button.addEventListener("click", () => notify("Template editor is a POC wireframe; connect a document renderer to generate files.")));
}

/* ---------------- Screen Wizard: builder ---------------- */

/* ---------------- Screen Wizard: starter (Module → Product → Process → Screen) ----------------
 * Module and Process are system masters (Auxiliary masters): Module = Underwriting, Claims…,
 * Process = New business, Renewal… linked under a module. A product's journeys are its processes.
 */
const MODULE_FALLBACK = [{ code: "UW", description: "Underwriting" }, { code: "CLM", description: "Claims" }, { code: "SRV", description: "Policy servicing" }];
function moduleMaster() { return masters.find((master) => master.system === "module"); }
function processMaster() { return masters.find((master) => master.system === "process"); }
function moduleItems() { return moduleMaster()?.items?.length ? moduleMaster().items : MODULE_FALLBACK; }
function processItems(moduleCode) { return (processMaster()?.items || []).filter((item) => item.parent === moduleCode); }
function moduleText(code) { const item = moduleItems().find((entry) => entry.code === code); return item ? `${item.code} · ${item.description}` : code || "No module"; }
function processText(code) { return processMaster()?.items.find((item) => item.code === code)?.description || ""; }
const kindForProcess = (moduleCode, processCode) => moduleCode === "CLM" ? "claim" : ["NB", "REN"].includes(processCode) ? "quote" : "request";
const journeyLabel = (journey) => `${journey.name}${journey.processCode ? ` (${journey.processCode})` : ""}`;

function starterDefaults() {
  const journey = currentModule();
  const screen = selectedScreen();
  swDraft = { moduleCode: journey?.moduleCode || moduleItems()[0]?.code || "UW", processKey: journey ? `j:${journey.id}` : "", screenKey: screen && journey?.flow.includes(screen.id) ? screen.id : "", screenId: "", screenName: "", processName: "", kind: "" };
}

function renderModuleBar() {
  $("#screensView")?.classList.toggle("sw-starting", !swStarted);
  if (swStarted) renderContextBar(); else renderStarter();
}

/** Compact breadcrumb above the designer: where the open screen belongs. */
function renderContextBar() {
  const host = $("#swContext");
  if (!host) return;
  const journey = currentModule(), screen = selectedScreen();
  const lob = lobOf(product.storefront.lob);
  const crumb = (label, value, extra = "") => `<span class="swc-crumb"><small>${label}</small><b>${value}</b>${extra}</span>`;
  host.innerHTML = `<nav class="swc-crumbs" aria-label="Where this screen belongs">${crumb("MODULE", escapeHtml(moduleText(journey.moduleCode)))}<i aria-hidden="true">›</i>${crumb("PRODUCT", escapeHtml(product.productName), lob ? `<em>${escapeHtml(lob.description)}</em>` : "")}<i aria-hidden="true">›</i>${crumb("PROCESS", escapeHtml(journeyLabel(journey)), `<em class="${journey.kind === "quote" ? "quote" : ""}">${JOURNEY_TYPES[journey.kind][0]}</em>`)}<i aria-hidden="true">›</i>${crumb("SCREEN", `${escapeHtml(screen?.id || "")} · ${escapeHtml(screen?.name || "")}`)}</nav><button type="button" class="button button-outline button-small" id="swChange">⌕ Find another screen</button>`;
  $("#swChange").addEventListener("click", () => { swStarted = false; inspectorOpen = false; swSearch.creating = false; starterDefaults(); renderModuleBar(); renderInspector(); window.scrollTo?.({ top: 0 }); });
}

function renderStarterCreate() {
  const host = $("#swStarter");
  if (!host) return;
  if (!swDraft.moduleCode) starterDefaults();
  const journeys = product.modules.filter((journey) => journey.moduleCode === swDraft.moduleCode);
  const used = new Set(journeys.map((journey) => journey.processCode).filter(Boolean));
  const fresh = processItems(swDraft.moduleCode).filter((item) => !used.has(item.code));
  const keys = [...journeys.map((journey) => `j:${journey.id}`), ...fresh.map((item) => `p:${item.code}`), "c:new"];
  if (!keys.includes(swDraft.processKey)) { swDraft.processKey = keys[0]; swDraft.kind = ""; }
  const journey = swDraft.processKey.startsWith("j:") ? product.modules.find((entry) => `j:${entry.id}` === swDraft.processKey) : null;
  const screens = journey ? moduleScreens(journey.id) : [];
  if (!journey) swDraft.screenKey = "new";
  else if (swDraft.screenKey !== "new" && !screens.some((screen) => screen.id === swDraft.screenKey)) swDraft.screenKey = screens[0]?.id || "new";
  const creating = swDraft.screenKey === "new";
  const freshCode = swDraft.processKey.startsWith("p:") ? swDraft.processKey.slice(2) : "";
  const kind = swDraft.kind || kindForProcess(swDraft.moduleCode, freshCode);
  const lob = lobOf(product.storefront.lob);
  const records = productRecords.length ? productRecords : [{ id: currentProductId || "", name: product.productName }];
  const step = (number, title, body, note = "", done = true) => `<div class="sws-step ${done ? "done" : ""}"><span class="sws-num">${number}</span><div class="sws-step-body"><span class="sws-label">${title}</span>${body}${note ? `<small class="sws-note">${note}</small>` : ""}</div></div>`;
  const kindSelect = (id, value) => `<select id="${id}">${Object.entries(JOURNEY_TYPES).map(([key, [label]]) => `<option value="${key}" ${key === value ? "selected" : ""}>${label}</option>`).join("")}</select>`;
  const processBody = `<select id="swsProcess" aria-label="Process">${journeys.length ? `<optgroup label="Processes in ${escapeHtml(product.productName)}">${journeys.map((entry) => `<option value="j:${escapeHtml(entry.id)}" ${swDraft.processKey === `j:${entry.id}` ? "selected" : ""}>${escapeHtml(journeyLabel(entry))} · ${moduleScreens(entry.id).length} screens</option>`).join("")}</optgroup>` : ""}<optgroup label="Start a new process">${fresh.map((item) => `<option value="p:${escapeHtml(item.code)}" ${swDraft.processKey === `p:${item.code}` ? "selected" : ""}>+ ${escapeHtml(item.description)} (${escapeHtml(item.code)})</option>`).join("")}<option value="c:new" ${swDraft.processKey === "c:new" ? "selected" : ""}>+ Another process (name it)</option></optgroup></select>`;
  const screenBody = journey
    ? `<select id="swsScreen" aria-label="Screen">${screens.map((screen) => `<option value="${escapeHtml(screen.id)}" ${swDraft.screenKey === screen.id ? "selected" : ""}>${escapeHtml(screen.id)} · ${escapeHtml(screen.name)}${screen.kind === "summary" ? " (end)" : ` · ${screen.fields.length} fields`}</option>`).join("")}<option value="new" ${creating ? "selected" : ""}>+ Create a new screen</option></select>`
    : `<span class="sws-fixed">A new process starts with a new screen</span>`;
  const newScreen = creating ? `<div class="sws-new"><label>Screen ID<input id="swsScreenId" value="${escapeHtml(swDraft.screenId || nextScreenId())}" maxlength="20" /></label><label>Screen description<input id="swsScreenName" value="${escapeHtml(swDraft.screenName)}" placeholder="e.g. Vehicle details" maxlength="60" /></label></div>` : "";
  const settings = journey
    ? `<div class="sws-settings"><div class="sws-settings-head"><span class="field-caption">PROCESS SETTINGS · ${escapeHtml(journey.id)}</span><button type="button" class="button button-outline button-small" id="deleteModuleButton">Delete process</button></div><div class="sws-settings-row"><label>Process name<input id="moduleName" value="${escapeHtml(journey.name)}" /></label><label>Process (master)<select id="moduleProcess"><option value="">Not linked</option>${processItems(journey.moduleCode).map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === journey.processCode ? "selected" : ""}>${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}</select></label><label>Journey type${kindSelect("moduleOutcome", journey.kind)}<small class="sw-outcome-hint" id="moduleOutcomeHint">${JOURNEY_TYPES[journey.kind][1]}</small></label></div></div>`
    : `<div class="sws-settings"><div class="sws-settings-head"><span class="field-caption">NEW PROCESS</span></div><div class="sws-settings-row">${freshCode ? `<label>Process<span class="sws-fixed">${escapeHtml(freshCode)} · ${escapeHtml(processText(freshCode))}</span></label>` : `<label>Process name<input id="swsProcessName" value="${escapeHtml(swDraft.processName)}" placeholder="e.g. Broker renewal" maxlength="60" /></label>`}<label>Journey type${kindSelect("swsKind", kind)}<small class="sw-outcome-hint">${JOURNEY_TYPES[kind][1]}</small></label></div><small class="sws-note">Creates the process in ${escapeHtml(product.productName)} with your screen and an end screen.</small></div>`;
  host.innerHTML = `<div class="sws-head"><div><span class="sw-section-title">New screen or process</span><h2>Where does the new screen belong?</h2><p>Pick the module, product and process, then create the screen (or open one of this process). Module and Process lists come from Auxiliary masters.</p></div><div class="sws-head-actions"><button type="button" class="button button-outline button-small" id="swsToSearch">← Back to search</button>${swVisited ? '<button type="button" class="button button-outline button-small" id="swsBack">Back to designer</button>' : ""}</div></div>
    <div class="sws-steps">
      ${step(1, "Module", `<select id="swsModule" aria-label="Module">${moduleItems().map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === swDraft.moduleCode ? "selected" : ""}>${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}</select>`, `Master ${escapeHtml(moduleMaster()?.code || "MODULE")}`)}
      ${step(2, "Product", `<select id="swsProduct" aria-label="Product" ${storageMode === "browser" ? "disabled" : ""}>${records.map((record) => `<option value="${escapeHtml(record.id)}" ${record.id === currentProductId ? "selected" : ""}>${escapeHtml(record.name)}</option>`).join("")}</select>`, lob ? `LOB ${escapeHtml(lob.code)} · ${escapeHtml(lob.description)}` : "No line of business yet")}
      ${step(3, "Process", processBody, journey ? `${escapeHtml(JOURNEY_TYPES[journey.kind][0])} · ${screens.length} screens` : "New")}
      ${step(4, "Screen", screenBody, creating ? "New screen" : "", !creating)}
    </div>
    ${newScreen}${settings}
    <p class="sws-error hidden" id="swsError" role="alert"></p>
    <div class="sws-actions"><button type="button" class="button button-primary" id="swsOpen">${creating ? "Create screen &amp; open designer" : "Open in designer"} <span class="button-arrow">→</span></button></div>`;

  const rerender = () => { $("#swsError").classList.add("hidden"); renderStarter(); };
  $("#swsModule").addEventListener("change", (event) => { swDraft.moduleCode = event.target.value; swDraft.processKey = ""; swDraft.screenKey = ""; swDraft.kind = ""; rerender(); });
  $("#swsProduct").addEventListener("change", async (event) => { const keep = swDraft.moduleCode; await selectProduct(event.target.value); swDraft.moduleCode = keep; swDraft.processKey = ""; swDraft.screenKey = ""; swSearch.creating = true; renderStarter(); });
  $("#swsProcess").addEventListener("change", (event) => { swDraft.processKey = event.target.value; swDraft.screenKey = ""; swDraft.kind = ""; rerender(); });
  $("#swsScreen")?.addEventListener("change", (event) => { swDraft.screenKey = event.target.value; rerender(); });
  $("#swsScreenId")?.addEventListener("input", (event) => { swDraft.screenId = event.target.value.toUpperCase(); });
  $("#swsScreenName")?.addEventListener("input", (event) => { swDraft.screenName = event.target.value; });
  $("#swsProcessName")?.addEventListener("input", (event) => { swDraft.processName = event.target.value; });
  $("#swsKind")?.addEventListener("change", (event) => { swDraft.kind = event.target.value; rerender(); });
  $("#swsBack")?.addEventListener("click", () => { swStarted = true; renderModuleBar(); });
  $("#swsOpen").addEventListener("click", openFromStarter);
  $("#swsToSearch").addEventListener("click", () => { swSearch.creating = false; renderStarter(); });
  if (journey) {
    $("#moduleName").addEventListener("change", (event) => { const name = event.target.value.trim(); if (!name) { event.target.value = journey.name; return; } journey.name = name; persist(); renderStarter(); });
    $("#moduleProcess").addEventListener("change", (event) => {
      const code = event.target.value;
      if (code && product.modules.some((entry) => entry !== journey && entry.processCode === code)) { notify(`Another process of this product is already ${code}.`); event.target.value = journey.processCode; return; }
      if (!journey.processCode || journey.name === processText(journey.processCode)) journey.name = processText(code) || journey.name;
      journey.processCode = code; persist(); renderStarter();
    });
    $("#moduleOutcome").addEventListener("change", (event) => { Object.assign(journey, normaliseModule({ ...journey, kind: event.target.value })); persist(); renderStarter(); renderScreenList(); renderScreenEditor(); });
    $("#deleteModuleButton").addEventListener("click", () => { selectedModuleId = journey.id; deleteModule(); });
  }
}

/* ---------------- Screen Wizard: search first (nothing is listed until the user searches) ---------------- */
const SCREEN_PAGE = 20;
let swSearch = { filter: { module: "", product: "", process: "", q: "", kind: "" }, result: null, offset: 0, loading: false, creating: false, error: "" };

function renderStarter() {
  if (swSearch.creating) { renderStarterCreate(); return; }
  const host = $("#swStarter");
  if (!host) return;
  const f = swSearch.filter;
  const processes = f.module ? processItems(f.module) : [...new Map(moduleItems().flatMap((item) => processItems(item.code)).map((item) => [item.code, item])).values()];
  if (f.process && !processes.some((item) => item.code === f.process)) f.process = "";
  const unsaved = $(".draft-pill")?.textContent.includes("Unsaved");
  const result = swSearch.result;
  let body;
  if (swSearch.loading) body = `<div class="sws-results-empty"><span class="sws-spinner" aria-hidden="true"></span>Searching…</div>`;
  else if (swSearch.error) body = `<div class="sws-results-empty error">${escapeHtml(swSearch.error)}</div>`;
  else if (!result) body = `<div class="sws-results-empty"><strong>Search to see screens</strong>Choose a module, product, process or Screen ID and press Search. Leave every filter empty to list all screens, ${SCREEN_PAGE} at a time.</div>`;
  else if (!result.rows.length) body = `<div class="sws-results-empty"><strong>No screens match</strong>Change the filters, or create a new screen.</div>`;
  else {
    const from = result.offset + 1, to = result.offset + result.rows.length;
    body = `<div class="sws-results-head"><strong>${result.total.toLocaleString()} screen${result.total === 1 ? "" : "s"}</strong><span>Showing ${from}–${to}</span><span class="sws-pager"><button type="button" class="button button-outline button-small" data-sws-page="-1" ${result.offset ? "" : "disabled"}>‹ Previous</button><button type="button" class="button button-outline button-small" data-sws-page="1" ${to < result.total ? "" : "disabled"}>Next ›</button></span></div>
      <div class="sws-table-scroll"><table class="mx-grid-table sws-table"><thead><tr><th>Product</th><th>Module</th><th>Process</th><th>Screen ID</th><th>Screen</th><th>Type</th><th>Fields</th><th>Step</th><th></th></tr></thead><tbody>
      ${result.rows.map((row, index) => `<tr data-sws-row="${index}" tabindex="0" class="${row.product_id === currentProductId && row.screen_id === selectedScreenId && swVisited ? "current" : ""}"><td><strong>${escapeHtml(row.product_name)}</strong><small>${escapeHtml(row.product_id)}</small></td><td>${escapeHtml(row.module_code)}</td><td>${escapeHtml(row.journey_name || "")}<small>${escapeHtml(row.process_code || "Not linked")}</small></td><td><code class="mx-code">${escapeHtml(row.screen_id)}</code></td><td><strong>${escapeHtml(row.screen_name || "Untitled")}</strong></td><td>${row.screen_kind === "summary" ? '<span class="ref-badge">End</span>' : '<span class="ref-badge shared">Form</span>'}</td><td>${row.fields}</td><td>${row.position} of ${row.flow_length}</td><td class="mx-actions"><button type="button" class="button button-outline button-small" data-sws-open-row="${index}">Open</button></td></tr>`).join("")}
      </tbody></table></div>`;
  }
  host.innerHTML = `<div class="sws-head"><div><span class="sw-section-title">Screen Wizard</span><h2>Find a screen</h2><p>Search by module, product, process or Screen ID, then open the screen in the designer. Results load page by page, so large catalogues stay fast.</p></div><div class="sws-head-actions">${swVisited ? '<button type="button" class="button button-outline button-small" id="swsBack">← Back to designer</button>' : ""}<button type="button" class="button button-primary button-small" id="swsNew"><span class="plus-small">+</span> New screen or process</button></div></div>
    <form class="sws-search" id="swsSearchForm" role="search">
      <label>Module<select data-sf="module"><option value="">All modules</option>${moduleItems().map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === f.module ? "selected" : ""}>${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}</select></label>
      <label>Product<input data-sf="product" list="swsProductList" value="${escapeHtml(f.product)}" placeholder="All products · type a name or PRD-…" autocomplete="off" /></label>
      <label>Process<select data-sf="process"><option value="">All processes</option>${processes.map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === f.process ? "selected" : ""}>${escapeHtml(item.code)} · ${escapeHtml(item.description)}</option>`).join("")}</select></label>
      <label>Screen ID or name<input data-sf="q" value="${escapeHtml(f.q)}" placeholder="e.g. SCR-02 or Vehicle" /></label>
      <label>Type<select data-sf="kind"><option value="">All types</option><option value="form" ${f.kind === "form" ? "selected" : ""}>Form</option><option value="summary" ${f.kind === "summary" ? "selected" : ""}>End screen</option></select></label>
      <div class="sws-search-actions"><button type="submit" class="button button-primary">⌕ Search</button><button type="button" class="text-action" id="swsClear">Clear</button></div>
      <datalist id="swsProductList">${productRecords.slice(0, 500).map((record) => `<option value="${escapeHtml(record.name)}">${escapeHtml(record.id)}</option>`).join("")}</datalist>
    </form>
    ${unsaved && result ? `<p class="sws-unsaved">You have unsaved changes in ${escapeHtml(product.productName)}. Results show the last saved version; press <strong>Save product</strong> to include them.</p>` : ""}
    <section class="sws-results" aria-live="polite">${body}</section>`;

  const form = $("#swsSearchForm");
  form.addEventListener("submit", (event) => { event.preventDefault(); runScreenSearch(0); });
  $$("[data-sf]", form).forEach((input) => input.addEventListener(input.tagName === "SELECT" ? "change" : "input", () => {
    swSearch.filter[input.dataset.sf] = input.value;
    if (input.tagName === "SELECT") { if (input.dataset.sf === "module") swSearch.filter.process = ""; if (swSearch.result) runScreenSearch(0); else renderStarter(); }
  }));
  $("#swsClear").addEventListener("click", () => { swSearch.filter = { module: "", product: "", process: "", q: "", kind: "" }; swSearch.result = null; swSearch.error = ""; renderStarter(); });
  $("#swsNew").addEventListener("click", () => { swSearch.creating = true; starterDefaults(); if (swSearch.filter.module) swDraft.moduleCode = swSearch.filter.module; swDraft.screenKey = "new"; renderStarter(); });
  $("#swsBack")?.addEventListener("click", () => { swStarted = true; renderModuleBar(); });
  $$("[data-sws-page]", host).forEach((button) => button.addEventListener("click", () => runScreenSearch(Math.max(0, swSearch.offset + Number(button.dataset.swsPage) * SCREEN_PAGE))));
  $$("[data-sws-row]", host).forEach((row) => {
    const open = () => openSearchResult(swSearch.result.rows[Number(row.dataset.swsRow)]);
    row.addEventListener("click", open);
    row.addEventListener("keydown", (event) => { if (event.key === "Enter") open(); });
  });
}

async function runScreenSearch(offset) {
  swSearch.offset = offset; swSearch.loading = true; swSearch.error = ""; renderStarter();
  const f = swSearch.filter;
  try {
    if (storageMode === "browser") swSearch.result = localScreenSearch(f, offset);
    else {
      const params = new URLSearchParams({ ...f, offset: String(offset), limit: String(SCREEN_PAGE) });
      swSearch.result = await apiRequest(`/api/screens/search?${params}`);
    }
  } catch (error) {
    swSearch.result = null;
    swSearch.error = /404|not found/i.test(error.message) ? "Search needs the latest server: restart python3 server.py." : `Search failed: ${error.message}`;
  }
  swSearch.loading = false; renderStarter();
}

/** Offline (browser storage) fallback: the open product only, same row shape as the server. */
function localScreenSearch(f, offset) {
  const term = f.q.trim().toLowerCase();
  const productTerm = f.product.trim().toLowerCase();
  const matchesProduct = !productTerm || product.productName.toLowerCase().includes(productTerm) || (currentProductId || "").toLowerCase() === productTerm;
  const rows = matchesProduct ? product.modules.filter((journey) => (!f.module || journey.moduleCode === f.module) && (!f.process || journey.processCode === f.process))
    .flatMap((journey) => moduleScreens(journey.id).map((screen, index, all) => ({ product_id: currentProductId || "", product_name: product.productName, journey_id: journey.id, journey_name: journey.name, module_code: journey.moduleCode, process_code: journey.processCode, kind: journey.kind, position: index + 1, flow_length: all.length, screen_id: screen.id, screen_name: screen.name, screen_kind: screen.kind, fields: screen.fields.length, groups: (screen.groups || []).length })))
    .filter((row) => (!f.kind || (f.kind === "summary") === (row.screen_kind === "summary")) && (!term || `${row.screen_id} ${row.screen_name} ${row.journey_name}`.toLowerCase().includes(term))) : [];
  return { total: rows.length, offset, limit: SCREEN_PAGE, rows: rows.slice(offset, offset + SCREEN_PAGE) };
}

async function openSearchResult(row) {
  if (!row) return;
  if (row.product_id && row.product_id !== currentProductId) {
    await selectProduct(row.product_id);
    if (currentProductId !== row.product_id) return; // could not open (error already shown)
  }
  if (!screenById(row.screen_id)) { notify(`${row.screen_id} is no longer in ${row.product_name}. Search again.`); return; }
  if (moduleById(row.journey_id)) selectedModuleId = row.journey_id;
  openScreen(row.screen_id);
}

function openScreen(screenId) {
  const screen = screenById(screenId);
  if (!screen) return;
  if (!currentModule()?.flow.includes(screen.id)) selectedModuleId = (flowsUsing(screen.id)[0] || moduleById(screen.moduleId) || product.modules[0]).id;
  selectedScreenId = screen.id; selectedFieldId = null; inspectorTab = "screen"; inspectorOpen = false; pickedFieldIds.clear();
  swStarted = true; swVisited = true;
  renderModuleBar(); renderScreenList(); renderScreenEditor();
  window.scrollTo?.({ top: 0 });
}

function openFromStarter() {
  const fail = (message) => { const box = $("#swsError"); box.textContent = message; box.classList.remove("hidden"); };
  let journey = swDraft.processKey.startsWith("j:") ? product.modules.find((entry) => `j:${entry.id}` === swDraft.processKey) : null;
  const creating = !journey || swDraft.screenKey === "new";
  if (!creating) { openScreen(swDraft.screenKey); return; }
  const screenId = (swDraft.screenId || $("#swsScreenId")?.value || nextScreenId()).trim().toUpperCase();
  const screenName = (swDraft.screenName || "").trim();
  if (!/^[A-Z][A-Z0-9-]{2,19}$/.test(screenId)) return fail("Screen ID: 3–20 capital letters, numbers or -, starting with a letter, e.g. SCR-12.");
  if (product.screens.some((screen) => screen.id === screenId)) return fail(`${screenId} is already used in this product. Choose another Screen ID.`);
  if (!screenName) return fail("Give the screen a description, e.g. Vehicle details.");
  let newJourney = false;
  if (!journey) {
    const code = swDraft.processKey.startsWith("p:") ? swDraft.processKey.slice(2) : "";
    const name = code ? processText(code) : (swDraft.processName || "").trim();
    if (!name) return fail("Name the new process, e.g. Broker renewal.");
    if (product.modules.some((entry) => sameText(entry.name, name))) return fail(`This product already has a process called “${name}”.`);
    const number = product.modules.reduce((max, entry) => Math.max(max, Number(entry.id.match(/\d+/)?.[0] || 0)), 0) + 1;
    journey = normaliseModule({ id: `MOD-${pad(number)}`, name, description: "", moduleCode: swDraft.moduleCode, processCode: code, kind: swDraft.kind || kindForProcess(swDraft.moduleCode, code), flow: [] });
    product.modules.push(journey);
    newJourney = true;
  }
  const screen = { id: screenId, moduleId: journey.id, name: screenName, description: "", kind: "form", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [], groups: [] };
  const journeyScreens = moduleScreens(journey.id);
  const end = journeyScreens.find((entry) => entry.kind === "summary");
  const at = end ? product.screens.indexOf(end) : journeyScreens.length ? product.screens.indexOf(journeyScreens.at(-1)) + 1 : product.screens.length;
  product.screens.splice(at, 0, screen);
  addToFlow(journey, screen.id, journeyScreens.filter((entry) => entry.kind !== "summary").at(-1)?.id);
  if (newJourney) {
    const quote = journey.kind === "quote";
    const endScreen = { id: nextScreenId(), moduleId: journey.id, name: quote ? "Your quote" : "Done", description: quote ? "Your price and the plans you can buy." : "Thank you. We have your details.", kind: "summary", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [], groups: [] };
    product.screens.splice(at + 1, 0, endScreen);
    journey.flow.push(endScreen.id);
  }
  persist(); renderAll();
  openScreen(screen.id);
  notify(`${screen.id} · ${screen.name} created in ${journey.name}${newJourney ? " (new process, with an end screen)" : ""}. Add fields from the palette.`);
}

function selectModule(moduleId) {
  selectedModuleId = moduleId;
  selectedScreenId = moduleScreens()[0]?.id || null;
  selectedFieldId = null; inspectorOpen = false; pickedFieldIds.clear();
  inspectorTab = "screen";
  renderModuleBar(); renderScreenList(); renderScreenEditor();
}

async function addModule() {
  const name = await askText({ title: "New module", message: "A module is one journey of this product, with its own screens.", label: "Module name", placeholder: "e.g. Claims, Renewal, Endorsement", confirmLabel: "Create module",
    validate: (text) => product.modules.some((module) => sameText(module.name, text)) ? "A module with this name already exists." : "" });
  if (!name) return;
  const number = product.modules.reduce((max, module) => Math.max(max, Number(module.id.match(/\d+/)?.[0] || 0)), 0) + 1;
  const module = normaliseModule({ id: `MOD-${pad(number)}`, name: name.trim(), description: "", outcome: "confirmation", kind: "request", flow: [] });
  product.modules.push(module);
  const firstId = nextScreenId();
  product.screens.push({ id: firstId, moduleId: module.id, name: "First screen", description: "Tell the customer what this screen is for.", kind: "form", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [] });
  const doneId = nextScreenId();
  product.screens.push({ id: doneId, moduleId: module.id, name: "Done", description: "Thank you. We have your details.", kind: "summary", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [] });
  module.flow = [firstId, doneId];
  persist(); renderAll(); selectModule(module.id); notify(`${module.name} created with a first screen and a confirmation screen.`);
}

async function deleteModule() {
  const module = currentModule();
  if (product.modules.length <= 1) { notify("A product needs at least one module."); return; }
  const screens = moduleScreens(module.id).filter((screen) => flowsUsing(screen.id).length === 1);
  const shared = moduleScreens(module.id).length - screens.length;
  const sure = await askConfirm({ title: `Delete "${module.name}"?`, message: `This removes the process and its ${screens.length} screen${screens.length === 1 ? "" : "s"}${shared ? ` (${shared} screen${shared === 1 ? "" : "s"} also used in other flows stay)` : ""}. Rules that use removed screens are switched off. You can undo this straight after.`, confirmLabel: "Delete process", danger: true });
  if (!sure) return;
  withUndo(`${module.name} deleted.`, () => {
  for (const screen of screens) for (const field of screen.fields) forgetFieldKey(field.id);
  const removedIds = new Set(screens.map((screen) => screen.id));
  product.screens = product.screens.filter((screen) => !removedIds.has(screen.id));
  for (const rule of product.rules) if (removedIds.has(rule.scope) || (rule.action === "route" && removedIds.has(rule.actionValue))) rule.enabled = false;
  for (const mapping of product.screenMappings) mapping.screenIds = mapping.screenIds.filter((id) => !removedIds.has(id));
  product.modules = product.modules.filter((entry) => entry !== module);
  for (const entry of product.modules) entry.flow = entry.flow.filter((id) => !removedIds.has(id));
  for (const screen of product.screens) if (screen.moduleId === module.id) screen.moduleId = (flowsUsing(screen.id)[0] || product.modules[0]).id;
  persist(); selectModule(product.modules[0].id); renderAll();
  });
}

function renderScreenList() {
  const screens = moduleScreens();
  const flow = currentModule();
  const others = product.screens.filter((screen) => !flow.flow.includes(screen.id));
  const outside = selectedScreenId && !flow.flow.includes(selectedScreenId) ? selectedScreen() : null;
  setText("#flowSubtitle", `${flow.moduleCode}${flow.processCode ? ` / ${flow.processCode}` : ""} · ${screens.length} screen${screens.length === 1 ? "" : "s"}, in order`);
  $("#screenList").innerHTML = screens.map((screen, index) => {
    const conditional = screen.visibleWhen?.conditions?.length;
    const end = screen.kind === "summary";
    const fieldCount = screen.fields.length;
    const shared = flowsUsing(screen.id).length;
    const detail = (end ? (flow.outcome === "quote" ? "End · quote" : "End · confirmation") : `${fieldCount} field${fieldCount === 1 ? "" : "s"}`) + (shared > 1 ? ` · in ${shared} flows` : "");
    const tags = [screen.api?.enabled ? '<em class="api">API on Continue</em>' : "", conditional ? '<em class="cond">Shown only sometimes</em>' : "", screen.nextScreenId ? `<em>Then ${escapeHtml(screen.nextScreenId)}</em>` : ""].join("");
    return `<button class="screen-list-item ${screen.id === selectedScreenId ? "selected" : ""} ${end ? "is-end" : ""}" data-screen-id="${escapeHtml(screen.id)}">
      <span class="screen-step">${end ? "⚑" : index + 1}</span>
      <span class="screen-list-copy"><strong>${escapeHtml(screen.name || "Untitled screen")}</strong><small>${escapeHtml(screen.id)} · ${detail}</small>${tags ? `<span class="sw-mini-tags">${tags}</span>` : ""}</span><span class="screen-move"><span role="button" tabindex="0" data-screen-move="-1" title="Move screen up" aria-label="Move screen up">↑</span><span role="button" tabindex="0" data-screen-move="1" title="Move screen down" aria-label="Move screen down">↓</span></span>
    </button>`;
  }).join("") + `<button type="button" class="sw-add-screen" id="addScreenInline"><span aria-hidden="true">+</span> Add a screen</button>`
    + (others.length ? `<label class="sw-reuse"><span>Reuse a screen from the library</span><select id="reuseScreen"><option value="">Choose a Screen ID…</option>${others.map((screen) => `<option value="${escapeHtml(screen.id)}">${escapeHtml(screen.id)} · ${escapeHtml(screen.name || "Untitled")}</option>`).join("")}</select></label>` : "")
    + (outside ? `<p class="sw-outside">You are editing <code>${escapeHtml(outside.id)}</code>, which is not in this flow. <button type="button" class="text-action" id="addOutsideScreen">Add it to this flow</button></p>` : "")
    + `<button type="button" class="text-action sw-map-link" data-goto-mapping>Screen ID mapping ↗</button>`;
  $("#addScreenInline").addEventListener("click", addScreen);
  $("#reuseScreen")?.addEventListener("change", (event) => { const id = event.target.value; if (!id) return; addToFlow(currentModule(), id, currentModule().flow.includes(selectedScreenId) && selectedScreen()?.kind !== "summary" ? selectedScreenId : null); rehomeScreens(); selectedScreenId = id; selectedFieldId = null; persist(); renderScreenList(); renderScreenEditor(); notify(`${id} added to ${currentModule().name}. Changes to it show in every flow that uses it.`); });
  $("#addOutsideScreen")?.addEventListener("click", () => { addToFlow(currentModule(), outside.id, null); rehomeScreens(); persist(); renderScreenList(); renderScreenEditor(); });
  $("[data-goto-mapping]").addEventListener("click", () => navigate("mapping"));
  $$(".screen-list-item").forEach((item) => item.addEventListener("click", (event) => {
    const move = event.target.closest("[data-screen-move]");
    if (move) { moveScreen(item.dataset.screenId, Number(move.dataset.screenMove)); return; }
    selectedScreenId = item.dataset.screenId;
    selectedFieldId = null; inspectorTab = "screen"; inspectorOpen = false; pickedFieldIds.clear();
    renderScreenList(); renderScreenEditor();
  }));
}

/** Swap a screen with its neighbour inside the same module (changes the flow order). */
function moveScreen(screenId, direction) {
  const screens = moduleScreens();
  const index = screens.findIndex((screen) => screen.id === screenId);
  const neighbour = screens[index + direction];
  if (!neighbour) return;
  const flow = currentModule().flow;
  const a = flow.indexOf(screenId), b = flow.indexOf(neighbour.id);
  [flow[a], flow[b]] = [flow[b], flow[a]];
  persist(); renderScreenList(); renderScreenEditor(); renderScreenMappings();
}

function renderPalette() {
  const hints = { Text: "Name, number plate", Number: "Age, amount", Dropdown: "Pick one from a list", "Pick list": "Pick several", "Radio button": "Few choices, one answer", Checkbox: "Yes / no tick", Date: "Calendar date", Email: "Checked email", "Text area": "Longer answer" };
  const library = product.fieldGroups || [];
  const libraryHtml = `<div class="sw-lib"><span class="sw-section-title">Reusable groups <small>saved field groups of this product: add one to any screen, fields, validation and show/hide conditions included</small></span>${library.length ? `<div class="sw-lib-list">${library.map((template) => `<span class="sw-lib-chip"><button type="button" data-insert-group="${escapeHtml(template.id)}" title="Add the ${escapeHtml(template.name)} group to this screen"><span class="sw-lib-plus">+</span><b>${escapeHtml(template.name)}</b><small>${escapeHtml(template.code)} · ${template.fields.length} field${template.fields.length === 1 ? "" : "s"} · ${template.columns} per row</small></button><button type="button" class="sw-lib-x" data-remove-template="${escapeHtml(template.id)}" title="Remove from the library" aria-label="Remove ${escapeHtml(template.name)} from the library">×</button></span>`).join("")}</div>` : `<p class="sw-lib-empty">None yet. Tick fields on the canvas, group them, then press “Save for reuse”.</p>`}</div>`;
  $("#fieldPalette").innerHTML = `<span class="sw-section-title">Add a field</span><div class="sw-palette-grid">${FIELD_TYPES.map((type) => `<button type="button" class="sw-palette-chip" data-add-type="${type}" title="Add a ${type} field: ${hints[type] || ""}"><span>${typeMark(type)}</span><b>${type}</b><small>${hints[type] || ""}</small></button>`).join("")}</div>${libraryHtml}`;
  $$("[data-add-type]").forEach((button) => button.addEventListener("click", () => addField(button.dataset.addType)));
  $$("[data-insert-group]").forEach((button) => button.addEventListener("click", () => insertGroupFromLibrary(button.dataset.insertGroup)));
  $$("[data-remove-template]").forEach((button) => button.addEventListener("click", () => removeTemplate(button.dataset.removeTemplate)));
}

function renderScreenEditor() {
  const screen = selectedScreen();
  if (!screen) return;
  setText("#screenIdDisplay", screen.id);
  $("#screenName").value = screen.name;
  $("#columnsStepper").innerHTML = `<span>Fields per row</span>${columnStepper(screen.columns, "data-columns-step", "fields per row")}`;
  if (screen.kind === "summary") $$("#columnsStepper button").forEach((button) => { button.disabled = true; });
  $$("[data-kind]").forEach((button) => button.classList.toggle("active", button.dataset.kind === screen.kind));
  const screens = moduleScreens();
  const position = screens.indexOf(screen) + 1;
  setText("#screenHint", `Screen ${position} of ${screens.length} in “${currentModule().name}”. ${screen.kind === "summary" ? "End screen: the journey stops here." : "Customers fill this in, then press Continue."}`);
  $("#fieldPalette").classList.toggle("hidden", screen.kind === "summary");
  renderPalette();
  if (swStarted) renderContextBar();
  renderCanvas();
  renderInspector();
}

function previewControl(field) {
  const options = fieldOptions(field);
  const split = E.segmentSpec(field);
  if (split) return `<span class="sw-fake-seg">${split.sizes.map((size) => `<i style="--seg:${size}">${(split.chars === "digits" ? "0" : "A").repeat(size)}</i>`).join(split.join === "-" ? "<b>–</b>" : "")}</span>`;
  if (field.type === "Dropdown") return `<span class="sw-fake-input">${escapeHtml(field.placeholder || "Select…")}<b>⌄</b></span>`;
  if (field.type === "Radio button" || field.type === "Pick list") return `<span class="sw-fake-choices">${options.slice(0, 5).map((option) => `<i class="${field.type === "Radio button" ? "radio" : "box"} ${String(field.defaultValue ?? "") === option ? "on" : ""}">${escapeHtml(option)}</i>`).join("")}${options.length > 5 ? `<i class="more">+${options.length - 5} more</i>` : ""}${options.length ? "" : `<i class="more">No options yet</i>`}</span>`;
  if (field.type === "Checkbox") return `<span class="sw-fake-choices"><i class="box">${escapeHtml(options[0] || field.label)}</i></span>`;
  if (field.type === "Text area") return `<span class="sw-fake-input tall">${escapeHtml(field.placeholder || "")}</span>`;
  if (field.type === "Date") return `<span class="sw-fake-input">dd / mm / yyyy<b>▦</b></span>`;
  return `<span class="sw-fake-input ${field.readOnly ? "readonly" : ""}">${escapeHtml(field.readOnly ? "Filled automatically" : field.placeholder || "")}</span>`;
}

/** The form canvas: field cards laid out in the screen's column grid, with drag-to-reorder. */
function renderCanvas() {
  const screen = selectedScreen();
  const designColumns = screen.columns || 2;
  // Same column rules as the storefront: tablets show at most 2 columns, phones 1.
  const columns = previewDevice === "mobile" ? 1 : previewDevice === "tablet" ? Math.min(designColumns, 2) : designColumns;
  $("#fieldCanvas").className = `field-canvas device-${previewDevice}`;
  $$("[data-device]").forEach((button) => button.classList.toggle("active", button.dataset.device === previewDevice));
  const apiTargets = new Set(product.screens.filter((entry) => entry.api?.enabled).flatMap((entry) => (entry.api.mapping || []).map((map) => map.to)));
  const heading = `<div class="sw-canvas-heading"><h3>${escapeHtml(screen.name || "Untitled screen")}</h3>${screen.description ? `<p>${escapeHtml(screen.description)}</p>` : `<p class="sw-ghost-text">No description yet. Add one in Screen settings.</p>`}</div>`;
  if (screen.kind === "summary") {
    const quote = moduleOf(screen).outcome === "quote";
    $("#fieldCanvas").innerHTML = `${heading}<div class="sw-end-card"><span class="sw-end-icon">${quote ? "◎" : "✓"}</span><strong>${quote ? "The customer sees their quote here" : "The customer sees a confirmation here"}</strong><span>${quote ? "Premium from the Rating Engine, the price breakdown and the rules that applied. On the storefront: the plans to compare." : "A reference number and where the request is routed (from the Rule Engine)."}</span></div>`;
    $("#fieldCanvas").onclick = null;
    return;
  }
  let dragId = null;
  const listName = (id) => product.references.find((list) => list.id === id)?.name || id;
  const deviceColumns = (count) => previewDevice === "mobile" ? 1 : previewDevice === "tablet" ? Math.min(count, 2) : count;
  const gapTile = (field, size) => `<div class="sw-gap" data-gap-after="${escapeHtml(field.id)}" data-gap-size="${size}" style="grid-column: span ${size}"><strong>Empty space</strong><span>Drag a field here, or</span><button type="button" data-fill-gap="${escapeHtml(field.id)}">Widen “${escapeHtml(field.label)}” to fill it</button><small>On the storefront the row fills up automatically.</small></div>`;
  const card = (field, span, max) => {
    const chips = [
      field.referenceId ? `<em class="list" title="Options come from Auxiliary masters">List · ${escapeHtml(listName(field.referenceId))}</em>` : "",
      field.visibleWhen?.conditions?.length ? `<em class="cond" title="Only shown when its conditions match">Shown when ${escapeHtml(fieldLabel(field.visibleWhen.conditions[0].field))}${field.visibleWhen.conditions.length > 1 ? " …" : ""}</em>` : "",
      apiTargets.has(field.id) ? '<em class="api" title="Filled by a screen API">Filled by API</em>' : "",
      field.readOnly ? "<em>Read only</em>" : "",
      field.pattern || field.min !== undefined && field.min !== null && field.min !== "" || field.minLength ? '<em class="check" title="Has validation rules (pattern, range or length)">Validated</em>' : "",
      E.segmentSpec(field) ? `<em class="check" title="Split into boxes">Boxes ${E.segmentSpec(field).sizes.join("-")}</em>` : "",
    ].join("");
    const width = Math.min(Number(field.width) || 1, max);
    return `<div class="sw-field-card ${field.id === selectedFieldId ? "selected" : ""} ${pickedFieldIds.has(field.id) ? "picked" : ""} ${field.visibleWhen?.conditions?.length ? "is-conditional" : ""}" draggable="true" data-field-id="${escapeHtml(field.id)}" style="grid-column: span ${span}" tabindex="0" aria-label="${escapeHtml(field.label)}, ${escapeHtml(field.type)}">
      <span class="sw-card-tools"><span class="sw-width-tools" title="Width: ${width} of ${max} columns"><button type="button" data-card-action="narrow" title="Make narrower" aria-label="Make narrower" ${width <= 1 ? "disabled" : ""}>−</button><b>${width}/${max}</b><button type="button" data-card-action="wide" title="Make wider" aria-label="Make wider" ${width >= max ? "disabled" : ""}>+</button></span><button type="button" data-card-action="up" title="Move earlier" aria-label="Move earlier">←</button><button type="button" data-card-action="down" title="Move later" aria-label="Move later">→</button><button type="button" data-card-action="copy" title="Duplicate field" aria-label="Duplicate field">${ICON_COPY}</button><button type="button" class="danger" data-card-action="remove" title="Remove field" aria-label="Remove field">${ICON_TRASH}</button></span>
      <div class="sw-card-top"><label class="sw-pick" title="Tick to group this field with others"><input type="checkbox" data-pick aria-label="Select ${escapeHtml(field.label)} for a group" ${pickedFieldIds.has(field.id) ? "checked" : ""} /></label><span class="field-type-mark" title="${escapeHtml(field.type)}">${typeMark(field.type)}</span><strong>${escapeHtml(field.label)}${field.required ? ' <span class="required-mark">*</span>' : ""}</strong></div>
      ${previewControl(field)}
      ${field.helpText ? `<small class="sw-card-help">${escapeHtml(field.helpText)}</small>` : ""}
      <div class="sw-card-meta"><code title="Data key">${escapeHtml(field.id)}</code>${chips}</div>
    </div>`;
  };
  let gapRows = 0;
  const run = (fields, cols, max) => { const { spans, gaps } = packRows(fields, cols); gapRows += gaps.size; return fields.map((field) => card(field, spans.get(field.id), max) + (gaps.has(field.id) ? gapTile(field, gaps.get(field.id)) : "")).join(""); };
  let cards = "", loose = [];
  const flush = () => { if (loose.length) cards += run(loose, columns, designColumns); loose = []; };
  for (const block of screenBlocks(screen)) {
    if (block.field) { loose.push(block.field); continue; }
    flush();
    const { group, fields } = block;
    const saved = group.libraryId && (product.fieldGroups || []).find((entry) => entry.id === group.libraryId);
    cards += `<section class="sw-group" data-group-id="${escapeHtml(group.id)}" style="grid-column: 1 / -1">
      <header class="sw-group-head"><span class="sw-group-badge">Group</span><strong>${escapeHtml(group.title)}</strong><small>${fields.length} field${fields.length === 1 ? "" : "s"}${saved ? ` · <em class="saved" title="Saved in Reusable groups">Reusable · ${escapeHtml(saved.code)}</em>` : ""}</small>
        <span class="sw-group-tools"><span class="sw-group-cols" role="group" aria-label="Fields per row in this group"><i>Per row</i>${columnStepper(group.columns, "data-group-step", "per row in this group")}</span><button type="button" data-group-action="rename">Rename</button><button type="button" data-group-action="save" class="${saved ? "" : "accent"}" title="${saved ? "Update the saved copy with these fields" : "Save to reuse on other screens"}">${saved ? "Update saved copy" : "☆ Save for reuse"}</button><button type="button" data-group-action="ungroup">Ungroup</button></span></header>
      <div class="sw-canvas-grid sw-group-grid" style="--cols:${deviceColumns(group.columns)}">${run(fields, deviceColumns(group.columns), group.columns)}</div></section>`;
  }
  flush();
  const picked = screen.fields.filter((field) => pickedFieldIds.has(field.id)).length;
  const pickBar = picked
    ? `<div class="sw-pick-bar" style="grid-column: 1 / -1"><b>${picked} field${picked === 1 ? "" : "s"} selected</b><span>Group them into one titled card with its own fields per row. Save the group to reuse it on other screens.</span><button type="button" class="button button-primary button-small" id="swMakeGroup">Group ${picked} field${picked === 1 ? "" : "s"}</button><button type="button" class="button button-outline button-small" id="swClearPick">Clear</button></div>`
    : screen.fields.length > 1 && !(screen.groups || []).length ? `<div class="sw-pick-tip" style="grid-column: 1 / -1">Tip: tick the box on two or more fields to group them into a card you can reuse.</div>` : "";
  const addTile = `<button type="button" class="sw-add-field-tile" id="addFieldTile" style="grid-column: 1 / -1"><span aria-hidden="true">+</span> Add a field <small>or pick a type above</small></button>`;
  const footer = `<div class="sw-canvas-footer"><span class="sw-mock-back">${moduleScreens().indexOf(screen) > 0 ? `← ${escapeHtml(screen.backLabel || "Back")}` : ""}</span>${screen.api?.enabled ? `<span class="sw-api-note" title="${escapeHtml(screen.api.url)}">Calls ${escapeHtml(screen.api.method)} API on Continue</span>` : "<span></span>"}<button type="button" class="sw-mock-next" id="editNextLabel" title="Change the button text">${escapeHtml(screen.nextLabel || "Continue")} → <small>✎</small></button></div>`;
  $("#fieldCanvas").innerHTML = `${heading}<div class="sw-canvas-grid" style="--cols:${columns}">${pickBar}${gapRows ? `<div class="sw-gap-note" style="grid-column: 1 / -1"><span>⚠</span>${gapRows === 1 ? "1 row has" : `${gapRows} rows have`} empty space. Drag a field into it, widen a field, or leave it: the storefront stretches the row to fit.</div>` : ""}${cards || `<div class="sw-canvas-empty"><strong>This screen has no fields yet</strong><span>Pick a field type above, such as Text or Dropdown, to add your first question.</span></div>`}${addTile}</div>${footer}`;
  $("#swMakeGroup")?.addEventListener("click", (event) => { event.stopPropagation(); makeGroup(); });
  $("#editNextLabel")?.addEventListener("click", (event) => { event.stopPropagation(); selectedFieldId = null; inspectorTab = "screen"; inspectorOpen = true; renderCanvas(); renderInspector(); $("#screenNextLabel")?.focus(); $("#screenNextLabel")?.select(); });
  $("#swClearPick")?.addEventListener("click", (event) => { event.stopPropagation(); pickedFieldIds.clear(); renderCanvas(); });
  $$(".sw-group").forEach((box) => {
    const group = (screen.groups || []).find((entry) => entry.id === box.dataset.groupId);
    $$("[data-group-step]", box).forEach((button) => button.addEventListener("click", (event) => { event.stopPropagation(); group.columns = clampColumns(group.columns + Number(button.dataset.groupStep)); persist(); renderCanvas(); }));
    $$("[data-group-action]", box).forEach((button) => button.addEventListener("click", (event) => { event.stopPropagation(); groupAction(screen, group, button.dataset.groupAction); }));
    const head = $(".sw-group-head", box);
    head.addEventListener("dragover", (event) => { event.preventDefault(); head.classList.add("drop-target"); });
    head.addEventListener("dragleave", () => head.classList.remove("drop-target"));
    head.addEventListener("drop", (event) => {
      event.preventDefault(); head.classList.remove("drop-target");
      const moved = screen.fields.find((field) => field.id === dragId);
      if (!moved) return;
      screen.fields.splice(screen.fields.indexOf(moved), 1);
      const members = screen.fields.filter((field) => field.groupId === group.id);
      screen.fields.splice(members.length ? screen.fields.indexOf(members.at(-1)) + 1 : screen.fields.length, 0, moved);
      moved.groupId = group.id; tidyGroups(screen); persist(); renderCanvas();
    });
  });
  $("#addFieldTile").addEventListener("click", (event) => { event.stopPropagation(); const palette = $("#fieldPalette"); palette.classList.remove("flash"); void palette.offsetWidth; palette.classList.add("flash"); palette.scrollIntoView({ block: "nearest", behavior: "smooth" }); palette.querySelector("button")?.focus(); });
  $("#fieldCanvas").onclick = (event) => {
    if (event.target.closest(".sw-field-card, .sw-group-head") || !selectedFieldId) return;
    selectedFieldId = null; inspectorOpen = false; renderCanvas(); renderInspector();
  };
  $$(".sw-field-card").forEach((card) => {
    card.addEventListener("click", (event) => {
      if (event.target.closest(".sw-pick")) {
        event.stopPropagation();
        if (event.target.matches("[data-pick]")) { if (event.target.checked) pickedFieldIds.add(card.dataset.fieldId); else pickedFieldIds.delete(card.dataset.fieldId); renderCanvas(); }
        return;
      }
      const tool = event.target.closest("[data-card-action]");
      if (tool) {
        event.stopPropagation();
        const id = card.dataset.fieldId, action = tool.dataset.cardAction;
        if (action === "up" || action === "down") moveField(id, action === "up" ? -1 : 1);
        else if (action === "narrow" || action === "wide") { const target = selectedScreen().fields.find((field) => field.id === id); const max = groupOf(selectedScreen(), target)?.columns || selectedScreen().columns || 2; target.width = Math.max(1, Math.min(max, Math.min(max, Number(target.width) || 1) + (action === "wide" ? 1 : -1))); persist(); renderCanvas(); if (selectedFieldId === id) renderInspector(); }
        else if (action === "copy") duplicateField(id);
        else deleteField(id);
        return;
      }
      selectedFieldId = card.dataset.fieldId; inspectorOpen = true;
      if (!["basic", "validation", "visibility"].includes(inspectorTab)) inspectorTab = "basic";
      renderCanvas(); renderInspector();
    });
    card.addEventListener("keydown", (event) => { if ((event.key === "Enter" || event.key === " ") && event.target === card) { event.preventDefault(); card.click(); } });
    card.addEventListener("dragstart", () => { dragId = card.dataset.fieldId; card.classList.add("dragging"); });
    card.addEventListener("dragend", () => card.classList.remove("dragging"));
    card.addEventListener("dragover", (event) => { event.preventDefault(); card.classList.add("drop-target"); });
    card.addEventListener("dragleave", () => card.classList.remove("drop-target"));
    card.addEventListener("drop", (event) => {
      event.preventDefault();
      card.classList.remove("drop-target");
      if (!dragId || dragId === card.dataset.fieldId) return;
      const fields = selectedScreen().fields;
      const [moved] = fields.splice(fields.findIndex((field) => field.id === dragId), 1);
      const target = fields.find((field) => field.id === card.dataset.fieldId);
      fields.splice(fields.indexOf(target), 0, moved);
      if (target.groupId) moved.groupId = target.groupId; else delete moved.groupId;
      tidyGroups(selectedScreen()); persist(); renderCanvas();
    });
  });
  $$("[data-fill-gap]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const gap = button.closest(".sw-gap"); const field = selectedScreen().fields.find((entry) => entry.id === button.dataset.fillGap);
    const max = groupOf(selectedScreen(), field)?.columns || selectedScreen().columns || 2;
    field.width = Math.min(max, Math.min(max, Number(field.width) || 1) + Number(gap.dataset.gapSize));
    persist(); renderCanvas(); if (selectedFieldId === field.id) renderInspector();
    notify(`“${field.label}” now fills the row.`);
  }));
  $$(".sw-gap").forEach((gap) => {
    gap.addEventListener("dragover", (event) => { event.preventDefault(); gap.classList.add("drop-target"); });
    gap.addEventListener("dragleave", () => gap.classList.remove("drop-target"));
    gap.addEventListener("drop", (event) => {
      event.preventDefault(); gap.classList.remove("drop-target");
      const fields = selectedScreen().fields;
      if (!dragId || dragId === gap.dataset.gapAfter) return;
      const [moved] = fields.splice(fields.findIndex((field) => field.id === dragId), 1);
      const target = fields.find((field) => field.id === gap.dataset.gapAfter);
      fields.splice(fields.indexOf(target) + 1, 0, moved);
      if (target.groupId) moved.groupId = target.groupId; else delete moved.groupId;
      tidyGroups(selectedScreen()); persist(); renderCanvas();
    });
  });
}

/** ← / →: swap with the neighbour. At the edge of a group the field leaves it; next to a group it joins it. */
function moveField(fieldId, direction) {
  const screen = selectedScreen();
  const fields = screen.fields;
  const index = fields.findIndex((field) => field.id === fieldId);
  if (index < 0) return;
  const field = fields[index], neighbour = fields[index + direction];
  if ((neighbour?.groupId || "") !== (field.groupId || "")) {
    if (field.groupId) delete field.groupId; else field.groupId = neighbour.groupId;
  } else if (neighbour) {
    [fields[index], fields[index + direction]] = [neighbour, field];
  } else return;
  tidyGroups(screen); persist(); renderCanvas();
}

/* ---------------- Field groups ----------------
 * screen.groups = [{ id, title, columns, libraryId }] and field.groupId. A group's fields stay
 * together and are shown as one titled card with its own fields per row (canvas, preview, storefront).
 * product.fieldGroups is the library: a saved copy of a group's fields (validation and show/hide
 * conditions included) that can be added to any screen without writing rules again.
 */
function groupOf(screen, field) { return field?.groupId ? (screen.groups || []).find((group) => group.id === field.groupId) || null : null; }

/** Drop groups with no fields, unknown group ids, and keep each group's fields next to each other. */
function tidyGroups(screen) {
  screen.groups = (screen.groups || []).filter((group) => screen.fields.some((field) => field.groupId === group.id));
  for (const field of screen.fields) if (field.groupId && !screen.groups.some((group) => group.id === field.groupId)) delete field.groupId;
  const ordered = [], placed = new Set();
  for (const field of screen.fields) {
    if (placed.has(field)) continue;
    const members = field.groupId ? screen.fields.filter((entry) => entry.groupId === field.groupId) : [field];
    for (const member of members) { ordered.push(member); placed.add(member); }
  }
  screen.fields.splice(0, screen.fields.length, ...ordered);
}

/** The screen as blocks in order: a loose field, or a group with its fields. */
function screenBlocks(screen) {
  const blocks = [], seen = new Map();
  for (const field of screen.fields) {
    const group = groupOf(screen, field);
    if (!group) { blocks.push({ field }); continue; }
    if (seen.has(group.id)) seen.get(group.id).fields.push(field);
    else { const block = { group, fields: [field] }; seen.set(group.id, block); blocks.push(block); }
  }
  return blocks;
}

/** Row layout of some fields in a grid: each field's span, and on desktop the empty space after a row. */
function packRows(fields, columns) {
  const spans = new Map(), gaps = new Map();
  let row = [], used = 0;
  const close = () => { if (row.length && used < columns) { const last = row[row.length - 1]; if (previewDevice === "desktop") gaps.set(last.id, columns - used); else spans.set(last.id, spans.get(last.id) + columns - used); } row = []; used = 0; };
  fields.forEach((field) => { const span = Math.min(Number(field.width) || 1, columns); if (used + span > columns) close(); row.push(field); used += span; spans.set(field.id, span); });
  close();
  return { spans, gaps };
}

function nextGroupId(screen) {
  let number = (screen.groups || []).length + 1;
  while ((screen.groups || []).some((group) => group.id === `G${number}`)) number += 1;
  return `G${number}`;
}

async function makeGroup() {
  const screen = selectedScreen();
  const picked = screen.fields.filter((field) => pickedFieldIds.has(field.id));
  if (!picked.length) return;
  const title = await askText({ title: "Group these fields", message: `${picked.length} field${picked.length === 1 ? "" : "s"} become one titled card on this screen, ${clampColumns(Math.min(picked.length, selectedScreen().columns))} per row (change it on the group). Save the group afterwards to reuse it on other screens.`, label: "Group title", placeholder: "e.g. Vehicle identity", confirmLabel: "Create group",
    validate: (text) => (screen.groups || []).some((group) => sameText(group.title, text)) ? "This screen already has a group with that title." : "" });
  if (!title) return;
  const group = { id: nextGroupId(screen), title: title.trim(), columns: clampColumns(Math.min(picked.length, screen.columns)) };
  const first = screen.fields.indexOf(picked[0]);
  const before = screen.fields.slice(0, first).filter((field) => !picked.includes(field)).length;
  const rest = screen.fields.filter((field) => !picked.includes(field));
  rest.splice(before, 0, ...picked);
  for (const field of picked) { field.groupId = group.id; field.width = 1; }
  screen.fields.splice(0, screen.fields.length, ...rest);
  (screen.groups ||= []).push(group);
  tidyGroups(screen); pickedFieldIds.clear();
  persist(); renderCanvas(); renderScreenList();
  notify(`“${group.title}” created with ${picked.length} field${picked.length === 1 ? "" : "s"}. Press “Save for reuse” to use it on other screens.`);
}

async function groupAction(screen, group, action) {
  if (action === "rename") {
    const title = await askText({ title: "Rename group", label: "Group title", value: group.title, confirmLabel: "Rename",
      validate: (text) => (screen.groups || []).some((entry) => entry !== group && sameText(entry.title, text)) ? "This screen already has a group with that title." : "" });
    if (!title) return;
    group.title = title.trim();
  } else if (action === "ungroup") {
    for (const field of screen.fields) if (field.groupId === group.id) delete field.groupId;
    tidyGroups(screen);
    notify(`“${group.title}” ungrouped. Its fields stay on the screen.`);
  } else if (action === "save") saveGroupToLibrary(screen, group);
  persist(); renderCanvas(); renderPalette(); renderScreenList();
}

function saveGroupToLibrary(screen, group) {
  product.fieldGroups ||= [];
  const snapshot = screen.fields.filter((field) => field.groupId === group.id).map((field) => { const copy = structuredClone(field); delete copy.groupId; return copy; });
  const existing = product.fieldGroups.find((entry) => entry.id === group.libraryId);
  if (existing) {
    Object.assign(existing, { name: group.title, columns: group.columns, fields: snapshot, updatedAt: new Date().toISOString() });
    notify(`Saved copy of “${group.title}” updated. Screens that already use it keep their own fields.`);
    return;
  }
  let number = product.fieldGroups.length + 1;
  while (product.fieldGroups.some((entry) => entry.id === `FG-${pad(number)}`)) number += 1;
  const base = group.title.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 18) || "GROUP";
  let code = /^[A-Z]/.test(base) ? base : `G_${base}`.slice(0, 18), suffix = 2;
  while (product.fieldGroups.some((entry) => entry.code === code)) code = `${base.slice(0, 16)}_${suffix++}`;
  product.fieldGroups.push({ id: `FG-${pad(number)}`, code, name: group.title, columns: group.columns, fields: snapshot, updatedAt: new Date().toISOString() });
  group.libraryId = `FG-${pad(number)}`;
  notify(`“${group.title}” saved as ${code}. Add it to any screen from “Reusable groups” above the canvas.`);
}

function insertGroupFromLibrary(templateId) {
  const screen = selectedScreen();
  const template = (product.fieldGroups || []).find((entry) => entry.id === templateId);
  if (!template || !screen) return;
  const taken = new Set(allFields().map((field) => field.id));
  const idMap = {}, renamed = [];
  const group = { id: nextGroupId(screen), title: template.name, columns: template.columns, libraryId: template.id };
  const fields = template.fields.map((original) => {
    let id = original.id, number = 2;
    while (taken.has(id)) id = `${original.id}_${number++}`;
    taken.add(id); idMap[original.id] = id;
    if (id !== original.id) renamed.push(`${original.id} → ${id}`);
    return { ...structuredClone(original), id, groupId: group.id };
  });
  for (const field of fields) for (const condition of field.visibleWhen?.conditions || []) if (idMap[condition.field]) condition.field = idMap[condition.field];
  if (screen.kind === "summary") screen.kind = "form";
  (screen.groups ||= []).push(group);
  screen.fields.push(...fields);
  persist(); renderScreenList(); renderScreenEditor(); updateCounts();
  notify(`“${template.name}” added with ${fields.length} field${fields.length === 1 ? "" : "s"}${renamed.length ? `. Data keys already used in this product got a number: ${renamed.slice(0, 3).join(", ")}${renamed.length > 3 ? " …" : ""}` : ""}.`);
}

async function removeTemplate(templateId) {
  const template = (product.fieldGroups || []).find((entry) => entry.id === templateId);
  if (!template) return;
  const sure = await askConfirm({ title: `Remove “${template.name}” from Reusable groups?`, message: "Screens that already use it keep their fields and the group. Only the saved copy is removed.", confirmLabel: "Remove", danger: true });
  if (!sure) return;
  product.fieldGroups = product.fieldGroups.filter((entry) => entry !== template);
  for (const screen of product.screens) for (const group of screen.groups || []) if (group.libraryId === templateId) delete group.libraryId;
  persist(); renderPalette(); renderCanvas();
}

function tabsHtml(tabs) {
  return `<div class="sw-tabs" role="tablist">${tabs.map(([key, label]) => `<button type="button" role="tab" aria-selected="${inspectorTab === key}" class="${inspectorTab === key ? "active" : ""}" data-inspector-tab="${key}">${label}</button>`).join("")}</div>`;
}

function bindTabs() {
  $$("[data-inspector-tab]").forEach((button) => button.addEventListener("click", () => { inspectorTab = button.dataset.inspectorTab; renderInspector(); }));
}

/* Reusable condition editor: field visibility, screen visibility and rule conditions. */
function conditionEditorHtml(group, fields, prefix) {
  const fieldChoices = (selected) => fields.map((field) => `<option value="${escapeHtml(field.id)}" ${field.id === selected ? "selected" : ""}>${escapeHtml(field.label)} (${escapeHtml(field.id)})</option>`).join("");
  const rows = group.conditions.map((condition, index) => {
    const source = fieldById(condition.field);
    const listId = `${prefix}-list-${index}`;
    const suggestions = source ? fieldOptions(source) : [];
    return `<div class="sw-cond-row" data-cond-index="${index}">
      <select data-cond-field aria-label="Field">${fieldChoices(condition.field)}</select>
      <select data-cond-op aria-label="Operator">${E.OPERATORS.map((operator) => `<option value="${operator.value}" ${operator.value === condition.operator ? "selected" : ""}>${operator.label}</option>`).join("")}</select>
      <input data-cond-value aria-label="Value" value="${escapeHtml(condition.value ?? "")}" ${needsNoValue(condition.operator) ? "disabled placeholder=\"—\"" : "placeholder=\"value\""} list="${listId}" />
      <datalist id="${listId}">${suggestions.map((option) => `<option value="${escapeHtml(option)}"></option>`).join("")}</datalist>
      <button type="button" data-cond-remove title="Remove condition" aria-label="Remove condition">×</button>
    </div>`;
  }).join("");
  return `<div class="sw-cond" data-cond-editor="${prefix}">
    <div class="sw-cond-logic">Match <select data-cond-logic aria-label="Match logic"><option value="all" ${group.logic !== "any" ? "selected" : ""}>ALL (AND)</option><option value="any" ${group.logic === "any" ? "selected" : ""}>ANY (OR)</option></select> of these conditions</div>
    ${rows || `<div class="sw-cond-empty">No conditions: always applies.</div>`}
    <button type="button" class="add-option" data-cond-add>+ Add condition</button>
  </div>`;
}

function bindConditionEditor(prefix, group, fields, onChange, rerender) {
  const root = $(`[data-cond-editor="${prefix}"]`);
  if (!root) return;
  $("[data-cond-logic]", root).addEventListener("change", (event) => { group.logic = event.target.value; onChange(); });
  $$("[data-cond-index]", root).forEach((row) => {
    const condition = group.conditions[Number(row.dataset.condIndex)];
    $("[data-cond-field]", row).addEventListener("change", (event) => { condition.field = event.target.value; onChange(); rerender(); });
    $("[data-cond-op]", row).addEventListener("change", (event) => { condition.operator = event.target.value; if (needsNoValue(condition.operator)) condition.value = ""; onChange(); rerender(); });
    $("[data-cond-value]", row).addEventListener("input", (event) => { condition.value = event.target.value; onChange(); });
    $("[data-cond-remove]", row).addEventListener("click", () => { group.conditions.splice(Number(row.dataset.condIndex), 1); onChange(); rerender(); });
  });
  $("[data-cond-add]", root).addEventListener("click", () => {
    if (!fields.length) { notify("Add another field first: conditions compare against other fields."); return; }
    group.conditions.push({ field: fields[0].id, operator: "equals", value: "" }); onChange(); rerender();
  });
}

/** Inspector note for a field whose list is linked to a parent list. */
function dependentNote(field) {
  const list = listById(field.referenceId);
  if (!list?.parentListId) return "";
  const parentList = listById(list.parentListId);
  const parentField = parentFieldOf(field);
  return parentField
    ? `<div class="screen-config-note"><strong>Dependent dropdown</strong>Shows only the values under the customer's answer to “${escapeHtml(parentField.label)}”.</div>`
    : `<div class="sw-ref-alert warn"><strong>Needs a ${escapeHtml(parentList?.name || "parent")} field</strong>This list is linked to “${escapeHtml(parentList?.name || "")}”. Add a field that uses that list before this one, so the customer can choose it first.</div>`;
}

/** Width choices for a field: 1 up to the screen's fields per row (or the group's), so nothing is fixed. */
function fieldWidthOptions(field, screen) {
  const group = (screen.groups || []).find((entry) => entry.id === field.groupId);
  const columns = group ? group.columns : screen.columns;
  const current = Number(field.width) || 1;
  const widths = Array.from({ length: Math.max(columns, current) }, (_, index) => index + 1);
  return widths.map((width) => `<option value="${width}" ${current === width ? "selected" : ""}>${width >= columns ? (columns === 1 ? "Full row" : `Full row (${columns} of ${columns})`) : `${width} of ${columns} columns`}${width > columns ? " · wider than the row" : ""}</option>`).join("");
}

/** Split-box presets from the "Split box formats" system master (code = sizes, description = name). */
function splitPresets() {
  const master = masters.find((entry) => entry.system === "split");
  return (master?.items || []).filter((item) => /^\d+(-\d+)*$/.test(item.code) && item.active !== false).map((item) => ({
    sizes: item.code, name: item.description.replace(/\s*\(.*\)\s*$/, "") || item.code,
    chars: /letters? only/i.test(item.description) ? "letters" : /letter/i.test(item.description) ? "any" : "digits",
  }));
}

/** Right-hand panel for the selected field (Basic / Validation / Visibility tabs). */
function renderInspector() {
  const modal = $("#swInspectorModal");
  modal?.classList.toggle("hidden", !inspectorOpen);
  if (!inspectorOpen) return;
  const field = selectedField();
  modal?.setAttribute("aria-label", field ? "Field settings" : "Screen settings");
  if (!field) { renderScreenInspector(); return; }
  if (!["basic", "validation", "visibility"].includes(inspectorTab)) inspectorTab = "basic";
  const screen = selectedScreen();
  const isChoice = CHOICE_TYPES.includes(field.type);
  const usedBy = product.rules.filter((rule) => rule.target === field.id || rule.conditions.some((condition) => condition.field === field.id));
  let body = "";
  if (inspectorTab === "basic") {
    body = `<div class="insp-grid">
      <div class="control-group"><label for="fieldLabel">Field label</label><input id="fieldLabel" value="${escapeHtml(field.label)}" placeholder="e.g. Vehicle registration" /></div>
      <div class="control-group"><label for="fieldId">Data key</label><input id="fieldId" value="${escapeHtml(field.id)}" /><small class="control-help">Sent to rules, APIs and documents. Renaming updates every rule and mapping.</small></div>
      <div class="control-group"><label for="fieldType">Field type</label><select id="fieldType">${FIELD_TYPES.map((type) => `<option ${type === field.type ? "selected" : ""}>${type}</option>`).join("")}</select></div>
      <div class="control-group"><label for="fieldWidth">Width</label><select id="fieldWidth">${fieldWidthOptions(field, screen)}</select></div>
      ${field.type === "Text" ? `<div class="sw-split-box full"><div class="control-group"><label for="fieldSegments">Split into boxes <small class="control-help">optional</small></label><input id="fieldSegments" value="${escapeHtml(Array.isArray(field.segments) ? field.segments.join("-") : field.segments || "")}" placeholder="e.g. 4-4-4 for Aadhaar" /><small class="control-help">One number per box: how many characters it takes. The customer types into each box; the answer is saved as one value.</small></div>
        <div class="sw-api-presets"><span>Presets:</span>${splitPresets().map(({ name, sizes, chars }) => `<button type="button" data-seg-preset="${escapeHtml(sizes)}" data-seg-chars="${chars}" title="From Auxiliary masters · Split box formats">${escapeHtml(name)} ${escapeHtml(sizes)}</button>`).join("") || '<em class="control-help">No presets. Add them in Auxiliary masters → Split box formats.</em>'}${field.segments ? '<button type="button" data-seg-preset="" data-seg-chars="">No boxes</button>' : ""}</div>
        ${E.segmentSpec(field) ? `<div class="two-column"><div class="control-group"><label for="fieldSegmentChars">Allowed characters</label><select id="fieldSegmentChars">${[["digits", "Numbers only"], ["letters", "Letters only"], ["any", "Letters and numbers"]].map(([value, label]) => `<option value="${value}" ${E.segmentSpec(field).chars === value ? "selected" : ""}>${label}</option>`).join("")}</select></div><div class="control-group"><label for="fieldSegmentJoin">Saved as</label><select id="fieldSegmentJoin">${[["", "One value: 123412341234"], [" ", "With spaces: 1234 1234 1234"], ["-", "With dashes: 1234-1234-1234"]].map(([value, label]) => `<option value="${value}" ${(field.segmentJoin || "") === value ? "selected" : ""}>${label}</option>`).join("")}</select></div></div>` : ""}</div>` : ""}
      ${!["Radio button", "Checkbox", "Pick list"].includes(field.type) && !E.segmentSpec(field) ? `<div class="control-group"><label for="fieldPlaceholder">Placeholder</label><input id="fieldPlaceholder" value="${escapeHtml(field.placeholder || "")}" placeholder="Shown before entry" /></div>` : ""}
      <div class="control-group"><label for="fieldDefault">Default value</label><input id="fieldDefault" value="${escapeHtml(field.defaultValue ?? "")}" placeholder="Optional" /></div>
      ${isChoice ? `<div class="control-group full"><label for="fieldSource">Options source</label><select id="fieldSource"><option value="">Options typed here</option>${product.references.map((list) => `<option value="${escapeHtml(list.id)}" ${field.referenceId === list.id ? "selected" : ""}>Aux master · ${escapeHtml(list.name)}${list.code ? ` (${escapeHtml(list.code)})` : ""}${list.status === "inactive" ? " · inactive" : ""}</option>`).join("")}</select></div>
        ${field.referenceId ? `<div class="sw-ref-values full">${fieldOptions(field).map((value) => `<span>${escapeHtml(value)}</span>`).join("")}<button class="text-action" data-view-jump="data">Edit in Auxiliary masters ↗</button></div>${dependentNote(field)}`
        : `<div class="control-group full"><span class="control-heading">Options</span><div class="option-editor">${(field.options || []).map((option, index) => `<div class="option-line"><input data-option-index="${index}" value="${escapeHtml(option)}" aria-label="Option ${index + 1}" /><button data-remove-option="${index}" title="Remove option" aria-label="Remove option">×</button></div>`).join("")}</div><button class="add-option" id="addOptionButton">+ Add option</button></div>`}` : ""}
      <div class="control-group full"><label for="fieldHelp">Help text</label><input id="fieldHelp" value="${escapeHtml(field.helpText || "")}" placeholder="Shown under the field" /></div>
      <div class="control-group"><label for="fieldScreen">Screen</label><select id="fieldScreen">${moduleScreens().map((entry) => `<option value="${escapeHtml(entry.id)}" ${entry.id === screen.id ? "selected" : ""}>${escapeHtml(entry.id)} · ${escapeHtml(entry.name)}</option>`).join("")}</select></div>
      <div class="control-group"><label for="fieldGroup">Group</label><select id="fieldGroup"><option value="">Not in a group</option>${(screen.groups || []).map((group) => `<option value="${escapeHtml(group.id)}" ${field.groupId === group.id ? "selected" : ""}>${escapeHtml(group.title)}</option>`).join("")}</select><small class="control-help">To make a new group, tick fields on the canvas and press “Group fields”.</small></div>
      <label class="sw-check-line full"><input id="fieldReadOnly" type="checkbox" ${field.readOnly ? "checked" : ""} /> Read only <small>(value filled by an API or rule)</small></label></div>`;
  } else if (inspectorTab === "validation") {
    body = `
      <div class="toggle-row"><span>Required field</span><label class="check-control"><input id="fieldRequired" type="checkbox" ${field.required ? "checked" : ""} /> Required</label></div>
      ${field.type === "Number" ? `<div class="two-column"><div class="control-group"><label for="fieldMin">Minimum</label><input id="fieldMin" type="number" value="${field.min ?? ""}" /></div><div class="control-group"><label for="fieldMax">Maximum</label><input id="fieldMax" type="number" value="${field.max ?? ""}" /></div></div>` : ""}
      ${TEXT_TYPES.includes(field.type) ? `<div class="two-column"><div class="control-group"><label for="fieldMinLength">Min length</label><input id="fieldMinLength" type="number" min="0" value="${field.minLength ?? ""}" /></div><div class="control-group"><label for="fieldMaxLength">Max length</label><input id="fieldMaxLength" type="number" min="0" value="${field.maxLength ?? ""}" /></div></div>
        <div class="control-group"><label for="fieldPattern">Pattern (regular expression)</label><input id="fieldPattern" value="${escapeHtml(field.pattern || "")}" placeholder="e.g. ^\\d{4}$" /></div>
        <div class="control-group"><label for="fieldPatternMessage">Pattern error message</label><input id="fieldPatternMessage" value="${escapeHtml(field.patternMessage || "")}" placeholder="e.g. Enter a 4-digit postcode." /></div>` : ""}
      <hr class="inspector-divider">
      <div class="screen-config-note"><strong>Rules using this field</strong>${usedBy.length ? usedBy.map((rule) => `<span class="sw-rule-ref">${escapeHtml(rule.id)} · ${escapeHtml(rule.name)}</span>`).join("") : "None yet. Cross-field checks (A and B) live in the Rule Engine as “Show validation error” rules."}</div>
      <button class="button button-outline button-small" data-view-jump="rules">Open Rule Engine</button>`;
  } else {
    body = `<div class="screen-config-note"><strong>Show this field only when…</strong>Hidden fields are skipped by validation and are not sent to the flow API. Example: show “Previous policy number” when “Is this a renewal?” equals Yes.</div>${conditionEditorHtml(field.visibleWhen, allFields().filter((entry) => entry.id !== field.id), "fieldVis")}`;
  }
  $("#inspectorPanel").innerHTML = `
    <div class="inspector-heading"><div><div class="panel-kicker">FIELD SETTINGS</div><h2>${escapeHtml(field.label || "New field")}</h2><p class="inspector-subtitle">${escapeHtml(field.id)} · ${escapeHtml(field.type)}</p></div><button type="button" class="button button-outline button-small" id="closeFieldButton" title="Back to the screen settings">Done</button></div>
    ${tabsHtml([["basic", "Basic"], ["validation", "Validation"], ["visibility", "Visibility"]])}
    <div class="inspector-form">${body}</div>
    <div class="sw-inspector-actions"><button type="button" class="button button-outline button-small" id="duplicateFieldButton">${ICON_COPY} Duplicate field</button><button type="button" class="button button-danger button-small" id="deleteFieldButton">${ICON_TRASH} Remove field</button></div>`;
  bindTabs();
  $("#deleteFieldButton").addEventListener("click", () => deleteField(field.id));
  $("#duplicateFieldButton").addEventListener("click", () => duplicateField(field.id));
  $("#closeFieldButton").addEventListener("click", closeInspector);
  $$("[data-view-jump]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.viewJump)));
  const save = () => { persist(); renderCanvas(); renderScreenList(); };
  if (inspectorTab === "basic") {
    $("#fieldLabel").addEventListener("input", (event) => { field.label = event.target.value; $(".inspector-heading h2", $("#inspectorPanel")).textContent = field.label || "New field"; save(); });
    $("#fieldId").addEventListener("change", (event) => {
      const newId = slugify(event.target.value);
      if (allFields().some((entry) => entry.id === newId && entry !== field)) { notify("That data key is already in use."); event.target.value = field.id; return; }
      renameFieldKey(field.id, newId); selectedFieldId = newId;
      persist(); renderScreenList(); renderScreenEditor(); renderRules(); renderRating();
    });
    $("#fieldType").addEventListener("change", (event) => { field.type = event.target.value; if (CHOICE_TYPES.includes(field.type) && !field.referenceId && !field.options?.length) field.options = ["Option 1", "Option 2"]; save(); renderInspector(); });
    $("#fieldWidth").addEventListener("change", (event) => { field.width = Number(event.target.value); save(); });
    $("#fieldPlaceholder")?.addEventListener("input", (event) => { field.placeholder = event.target.value; save(); });
    const setSegments = (text, chars) => {
      const sizes = String(text || "").split(/[^0-9]+/).map(Number).filter((size) => size > 0 && size <= 20).slice(0, 8);
      if (text && sizes.length < 2) { notify("Give at least two boxes, e.g. 4-4-4."); return; }
      if (sizes.length) { field.segments = sizes; field.segmentChars = chars || field.segmentChars || "digits"; field.maxLength = null; field.minLength = null; }
      else { delete field.segments; delete field.segmentChars; delete field.segmentJoin; }
      save(); renderInspector();
    };
    $("#fieldSegments")?.addEventListener("change", (event) => setSegments(event.target.value));
    $$("[data-seg-preset]").forEach((button) => button.addEventListener("click", () => setSegments(button.dataset.segPreset, button.dataset.segChars)));
    $("#fieldSegmentChars")?.addEventListener("change", (event) => { field.segmentChars = event.target.value; save(); });
    $("#fieldSegmentJoin")?.addEventListener("change", (event) => { field.segmentJoin = event.target.value; save(); });
    $("#fieldSource")?.addEventListener("change", (event) => { field.referenceId = event.target.value || undefined; if (!field.referenceId && !field.options?.length) field.options = ["Option 1", "Option 2"]; save(); renderInspector(); renderReferenceLists(); });
    $("#fieldDefault").addEventListener("input", (event) => { field.defaultValue = event.target.value || undefined; persist(); });
    $("#fieldHelp").addEventListener("input", (event) => { field.helpText = event.target.value; persist(); });
    $("#fieldReadOnly").addEventListener("change", (event) => { field.readOnly = event.target.checked; save(); });
    $("#fieldGroup").addEventListener("change", (event) => {
      const fields = screen.fields;
      fields.splice(fields.indexOf(field), 1);
      if (event.target.value) { const members = fields.filter((entry) => entry.groupId === event.target.value); fields.splice(fields.indexOf(members.at(-1)) + 1, 0, field); field.groupId = event.target.value; }
      else { const last = fields.filter((entry) => entry.groupId === field.groupId).at(-1); fields.splice(last ? fields.indexOf(last) + 1 : fields.length, 0, field); delete field.groupId; }
      tidyGroups(screen); save();
    });
    $("#fieldScreen").addEventListener("change", (event) => {
      const target = screenById(event.target.value);
      screen.fields = screen.fields.filter((entry) => entry !== field); delete field.groupId; tidyGroups(screen); target.fields.push(field);
      selectedScreenId = target.id; persist(); renderScreenList(); renderScreenEditor(); notify(`Moved to ${target.id}.`);
    });
    $$("[data-option-index]").forEach((input) => input.addEventListener("input", (event) => { field.options[Number(event.target.dataset.optionIndex)] = event.target.value; save(); }));
    $$("[data-remove-option]").forEach((button) => button.addEventListener("click", () => { field.options.splice(Number(button.dataset.removeOption), 1); save(); renderInspector(); }));
    $("#addOptionButton")?.addEventListener("click", () => { field.options.push(`Option ${field.options.length + 1}`); save(); renderInspector(); });
  } else if (inspectorTab === "validation") {
    const numberOrNull = (value) => (value === "" ? null : Number(value));
    $("#fieldRequired").addEventListener("change", (event) => { field.required = event.target.checked; save(); });
    $("#fieldMin")?.addEventListener("change", (event) => { field.min = numberOrNull(event.target.value); persist(); });
    $("#fieldMax")?.addEventListener("change", (event) => { field.max = numberOrNull(event.target.value); persist(); });
    $("#fieldMinLength")?.addEventListener("change", (event) => { field.minLength = numberOrNull(event.target.value); persist(); });
    $("#fieldMaxLength")?.addEventListener("change", (event) => { field.maxLength = numberOrNull(event.target.value); persist(); });
    $("#fieldPattern")?.addEventListener("change", (event) => {
      try { if (event.target.value) new RegExp(event.target.value); field.pattern = event.target.value; persist(); }
      catch { notify("That pattern is not a valid regular expression."); event.target.value = field.pattern || ""; }
    });
    $("#fieldPatternMessage")?.addEventListener("input", (event) => { field.patternMessage = event.target.value; persist(); });
  } else {
    bindConditionEditor("fieldVis", field.visibleWhen, allFields().filter((entry) => entry.id !== field.id), save, renderInspector);
  }
}

/** Right-hand panel when no field is selected: screen settings, API on Next, screen visibility. */
function closeInspector() {
  inspectorOpen = false; selectedFieldId = null; inspectorTab = "basic";
  renderCanvas(); renderInspector();
}

function renderScreenInspector() {
  const screen = selectedScreen();
  if (!["screen", "api", "screenVisibility"].includes(inspectorTab)) inspectorTab = "screen";
  const api = screen.api;
  let body = "";
  if (inspectorTab === "screen") {
    body = `<div class="screen-config-note"><strong>${escapeHtml(screen.name)}</strong>Screen ID is permanent and can be mapped to a product workflow. Add fields to collect data, or make this a summary step.</div>
      <div class="control-group"><label for="screenDescription">Screen description</label><textarea id="screenDescription">${escapeHtml(screen.description || "")}</textarea></div>
      ${screen.kind === "summary" ? "" : `<div class="two-column"><div class="control-group"><label for="screenNextLabel">Next button text</label><input id="screenNextLabel" value="${escapeHtml(screen.nextLabel || "")}" placeholder="Continue" maxlength="30" /></div><div class="control-group"><label for="screenBackLabel">Back button text</label><input id="screenBackLabel" value="${escapeHtml(screen.backLabel || "")}" placeholder="Back" maxlength="30" /></div></div>
      <div class="sw-api-presets"><span>Next button:</span>${["Continue", "Next", "Proceed", "Get quote", "Submit", "Save & continue"].map((label) => `<button type="button" data-next-label="${label}">${label}</button>`).join("")}</div>`}
      <div class="control-group"><label for="nextScreenSelect">Next step after this screen</label><select id="nextScreenSelect"><option value="">Next screen in flow order</option>${moduleScreens().filter((entry) => entry.id !== screen.id).map((entry) => `<option value="${escapeHtml(entry.id)}" ${screen.nextScreenId === entry.id ? "selected" : ""}>${escapeHtml(entry.id)} · ${escapeHtml(entry.name)}</option>`).join("")}</select><small class="control-help">Priority: rule “Route to screen” → API response <code>nextScreenId</code> → this setting → flow order.</small></div>
      <p class="control-help">Tip: click any field on the canvas to edit it. Click empty canvas space to come back here.</p>`;
  } else if (inspectorTab === "api") {
    body = `<div class="screen-config-note"><strong>Call an API when Next is pressed</strong>Runs after field validation. Use <code>{{fieldKey}}</code> to insert answers. Mapped response values fill fields on later screens.</div>
      <div class="toggle-row"><span>Call API on Next</span><label class="check-control"><input id="apiEnabled" type="checkbox" ${api.enabled ? "checked" : ""} /> Enabled</label></div>
      <div class="sw-api-row"><div class="control-group"><label for="apiMethod">Method</label><select id="apiMethod">${["GET", "POST"].map((method) => `<option ${api.method === method ? "selected" : ""}>${method}</option>`).join("")}</select></div>
      <div class="control-group"><label for="apiUrl">URL</label><input id="apiUrl" value="${escapeHtml(api.url)}" placeholder="/api/mock/vehicle?registration={{registration}}" /></div></div>
      <div class="sw-api-presets"><span>Examples:</span><button type="button" data-api-url="/api/mock/vehicle?registration={{registration}}" data-api-map="make = vehicleMake;model = vehicleModel">Vehicle lookup</button><button type="button" data-api-url="/api/mock/postcode?postcode={{postcode}}" data-api-map="suburb = suburb;riskZone = riskZone">Postcode lookup</button><button type="button" data-api-url="/api/mock/pincode?pincode={{pincode}}" data-api-map="city = city;cityTier = cityTier">India pincode lookup</button></div>
      ${api.method === "POST" ? `<div class="control-group"><label for="apiBody">Request body (JSON, blank = all answers)</label><textarea id="apiBody" placeholder='{"reg":"{{registration}}"}'>${escapeHtml(api.body || "")}</textarea></div>` : ""}
      <div class="control-group"><label for="apiMapping">Response mapping (responseKey = fieldKey)</label><textarea id="apiMapping" placeholder="make = vehicleMake">${escapeHtml(mappingToText(api.mapping))}</textarea><small class="control-help">Dotted paths work, e.g. <code>data.vehicle.make = vehicleMake</code>. A <code>nextScreenId</code> in the response changes the route.</small></div>
      <button class="button button-outline button-small" id="testApiButton">Test API with sample answers</button><pre class="sw-api-result hidden" id="apiTestResult"></pre>`;
  } else {
    body = `<div class="screen-config-note"><strong>Show this screen only when…</strong>If the conditions are not met, the journey skips this screen. Example: show “Commercial details” only when Vehicle use equals Commercial.</div>${conditionEditorHtml(screen.visibleWhen, allFields().filter((field) => !screen.fields.includes(field)), "screenVis")}`;
  }
  $("#inspectorPanel").innerHTML = `
    <div class="inspector-heading"><div><div class="panel-kicker">SCREEN SETTINGS</div><h2>${escapeHtml(screen.id)}</h2><p class="inspector-subtitle">${escapeHtml(screen.name)}</p></div><button type="button" class="button button-outline button-small" id="closeScreenSettings">Done</button></div>
    ${tabsHtml([["screen", "Screen"], ["api", "On Next · API"], ["screenVisibility", "Visibility"]])}
    <div class="inspector-form">${body}</div>
    <div class="sw-inspector-actions"><button type="button" class="button button-outline button-small" id="duplicateScreenInspector">${ICON_COPY} Duplicate screen</button><button type="button" class="button button-danger button-small" id="deleteScreenButton">${ICON_TRASH} Delete screen</button></div>`;
  bindTabs();
  $("#closeScreenSettings").addEventListener("click", closeInspector);
  $("#duplicateScreenInspector").addEventListener("click", duplicateSelectedScreen);
  $("#deleteScreenButton").addEventListener("click", deleteSelectedScreen);
  const save = () => { persist(); renderScreenList(); renderCanvas(); };
  if (inspectorTab === "screen") {
    $("#screenDescription").addEventListener("input", (event) => { screen.description = event.target.value; persist(); });
    $("#nextScreenSelect").addEventListener("change", (event) => { screen.nextScreenId = event.target.value; persist(); });
    $("#screenNextLabel")?.addEventListener("input", (event) => { screen.nextLabel = event.target.value.trim(); persist(); renderCanvas(); });
    $("#screenBackLabel")?.addEventListener("input", (event) => { screen.backLabel = event.target.value.trim(); persist(); renderCanvas(); });
    $$("[data-next-label]").forEach((button) => button.addEventListener("click", () => { screen.nextLabel = button.dataset.nextLabel === "Continue" ? "" : button.dataset.nextLabel; $("#screenNextLabel").value = screen.nextLabel; persist(); renderCanvas(); }));
  } else if (inspectorTab === "api") {
    $("#apiEnabled").addEventListener("change", (event) => { api.enabled = event.target.checked; save(); });
    $("#apiMethod").addEventListener("change", (event) => { api.method = event.target.value; persist(); renderInspector(); });
    $("#apiUrl").addEventListener("input", (event) => { api.url = event.target.value.trim(); persist(); });
    $("#apiBody")?.addEventListener("input", (event) => { api.body = event.target.value; persist(); });
    $("#apiMapping").addEventListener("change", (event) => { api.mapping = textToMapping(event.target.value); save(); });
    $$("[data-api-url]").forEach((button) => button.addEventListener("click", () => {
      Object.assign(api, { enabled: true, method: "GET", url: button.dataset.apiUrl, mapping: textToMapping(button.dataset.apiMap.replaceAll(";", "\n")) });
      save(); renderInspector(); notify("API example applied. Check that the mapped field keys exist.");
    }));
    $("#testApiButton").addEventListener("click", async () => {
      const output = $("#apiTestResult");
      output.classList.remove("hidden"); output.textContent = "Calling…";
      const response = await callScreenApi(screen, sampleValues());
      output.textContent = `${response.method} ${response.url}\n→ ${response.status} (${response.source})\n\n${JSON.stringify(response.body, null, 2)}\n\nMapped into fields:\n${JSON.stringify(applyApiMapping(screen, response), null, 2)}`;
    });
  } else {
    bindConditionEditor("screenVis", screen.visibleWhen, allFields().filter((field) => !screen.fields.includes(field)), save, renderInspector);
  }
}

/** Sample answers for testing: last preview answers, then defaults, then placeholder examples. */
function sampleValues() {
  const values = {};
  for (const field of allFields()) {
    const example = String(field.placeholder || "").replace(/^e\.g\.\s*/i, "");
    values[field.id] = field.defaultValue ?? (fieldOptions(field)[0] || example || "");
  }
  return { ...values, ...runtime.values };
}

/* Keep every reference to a data key in step when it is renamed or deleted. */
function renameFieldKey(oldId, newId) {
  const field = fieldById(oldId);
  if (field) field.id = newId;
  const groups = [...product.screens.map((screen) => screen.visibleWhen), ...allFields().map((entry) => entry.visibleWhen), ...product.rules];
  for (const group of groups) for (const condition of group?.conditions || []) if (condition.field === oldId) condition.field = newId;
  for (const rule of product.rules) if (rule.target === oldId) rule.target = newId;
  for (const screen of product.screens) {
    for (const map of screen.api?.mapping || []) if (map.to === oldId) map.to = newId;
    if (screen.api?.url) screen.api.url = screen.api.url.replaceAll(`{{${oldId}}}`, `{{${newId}}}`);
    if (screen.api?.body) screen.api.body = screen.api.body.replaceAll(`{{${oldId}}}`, `{{${newId}}}`);
  }
  if (product.rating.valueField === oldId) product.rating.valueField = newId;
  for (const fee of product.rating.fees) if (fee.field === oldId) fee.field = newId;
}

function forgetFieldKey(id) {
  const removedRules = product.rules.filter((rule) => rule.conditions.length && rule.conditions.every((condition) => condition.field === id)).map((rule) => rule.id);
  product.rules = product.rules.filter((rule) => !removedRules.includes(rule.id));
  for (const rule of product.rules) {
    rule.conditions = rule.conditions.filter((condition) => condition.field !== id);
    if (rule.target === id) rule.target = "";
    if (removedRules.includes(rule.dependency)) rule.dependency = "";
  }
  for (const group of [...product.screens.map((screen) => screen.visibleWhen), ...allFields().map((entry) => entry.visibleWhen)]) if (group) group.conditions = group.conditions.filter((condition) => condition.field !== id);
  for (const screen of product.screens) if (screen.api) screen.api.mapping = (screen.api.mapping || []).filter((map) => map.to !== id);
  product.rating.fees = product.rating.fees.filter((fee) => fee.field !== id);
  if (product.rating.valueField === id) product.rating.valueField = "";
  return removedRules;
}

function addField(type = "Text") {
  const screen = selectedScreen();
  let number = allFields().length + 1;
  while (fieldById(`field_${number}`)) number += 1;
  const field = { id: `field_${number}`, label: `New ${type.toLowerCase()} field`, type, required: false, placeholder: type === "Dropdown" ? "Select an option" : "", options: CHOICE_TYPES.includes(type) ? (type === "Checkbox" ? ["I agree"] : ["Option 1", "Option 2"]) : [], width: type === "Text area" ? screen.columns : 1, visibleWhen: emptyGroup() };
  if (screen.kind === "summary") { screen.kind = "form"; notify("Screen switched to Form so it can collect data."); }
  screen.fields.push(field); selectedFieldId = field.id; inspectorTab = "basic"; inspectorOpen = true;
  persist(); renderScreenList(); renderScreenEditor(); $("#fieldLabel")?.focus(); $("#fieldLabel")?.select();
}

function nextScreenId() {
  const maxId = product.screens.reduce((max, screen) => Math.max(max, Number(screen.id.match(/\d+/)?.[0] || 0)), 0);
  return `SCR-${pad(maxId + 1)}`;
}

function addScreen() {
  const id = nextScreenId();
  const screen = { id, moduleId: currentModule().id, name: "New screen", description: "Add a short introduction for this step.", kind: "form", columns: 2, visibleWhen: emptyGroup(), api: emptyApi(), fields: [] };
  const position = product.screens.findIndex((entry) => entry.id === selectedScreenId) + 1;
  product.screens.splice(position, 0, screen);
  addToFlow(currentModule(), id, currentModule().flow.includes(selectedScreenId) && selectedScreen()?.kind !== "summary" ? selectedScreenId : null);
  selectedScreenId = id; selectedFieldId = null; inspectorTab = "screen"; inspectorOpen = false; swStarted = true; swVisited = true;
  persist(); renderAll(); $("#screenName").focus(); $("#screenName").select();
}

function duplicateSelectedScreen() {
  const original = selectedScreen();
  const copy = structuredClone(original);
  copy.id = nextScreenId(); copy.name = `${original.name} copy`;
  const idMap = {};
  copy.fields = copy.fields.map((field, index) => { const id = `${field.id}_copy${index + 1}`; idMap[field.id] = id; return { ...field, id }; });
  for (const field of copy.fields) for (const condition of field.visibleWhen?.conditions || []) if (idMap[condition.field]) condition.field = idMap[condition.field];
  for (const map of copy.api?.mapping || []) if (idMap[map.to]) map.to = idMap[map.to];
  product.screens.splice(product.screens.indexOf(original) + 1, 0, copy);
  copy.moduleId = currentModule().id;
  if (currentModule().flow.includes(original.id)) currentModule().flow.splice(currentModule().flow.indexOf(original.id) + 1, 0, copy.id);
  selectedScreenId = copy.id; selectedFieldId = null; inspectorOpen = false;
  persist(); renderAll(); notify("Screen duplicated with a new Screen ID.");
}

function deleteSelectedScreen() {
  const screen = selectedScreen();
  const lonely = flowsUsing(screen.id).filter((module) => module.flow.length <= 1);
  if (lonely.length) { notify(`${lonely.map((module) => module.name).join(", ")} would have no screens left. Delete the process instead, or map another screen first.`); return; }
  withUndo(`${screen.id} · ${screen.name} deleted. Rules that pointed at it were switched off.`, () => {
  const index = product.screens.indexOf(screen);
  const positionInModule = moduleScreens().indexOf(screen);
  for (const field of screen.fields) forgetFieldKey(field.id);
  const [removed] = product.screens.splice(index, 1);
  for (const entry of product.screens) if (entry.nextScreenId === removed.id) delete entry.nextScreenId;
  for (const rule of product.rules) if (rule.scope === removed.id || (rule.action === "route" && rule.actionValue === removed.id)) rule.enabled = false;
  for (const mapping of product.screenMappings) mapping.screenIds = mapping.screenIds.filter((id) => id !== removed.id);
  for (const module of product.modules) module.flow = module.flow.filter((id) => id !== removed.id);
  selectedScreenId = (moduleScreens()[Math.max(0, positionInModule - 1)] || moduleScreens()[0] || product.screens[0]).id; selectedFieldId = null; inspectorTab = "screen"; inspectorOpen = false;
  persist(); renderAll();
  });
}

/** Remove a field from the selected screen. Rules, mappings and fees that used it are cleaned up; Undo restores all of it. */
function deleteField(fieldId = selectedFieldId) {
  const screen = selectedScreen();
  const field = screen.fields.find((entry) => entry.id === fieldId);
  if (!field) return;
  withUndo(`“${field.label}” removed.`, () => {
    const index = screen.fields.indexOf(field);
    screen.fields.splice(index, 1);
    tidyGroups(screen); pickedFieldIds.delete(fieldId);
    const removedRules = forgetFieldKey(fieldId);
    if (selectedFieldId === fieldId) { selectedFieldId = null; inspectorTab = "screen"; inspectorOpen = false; }
    persist(); renderAll();
    if (removedRules.length) setTimeout(() => notify(`“${field.label}” removed, with ${removedRules.join(", ")} (they only checked this field).`, { label: "Undo", run: () => lastUndo?.() }), 0);
  });
}
const deleteSelectedField = () => deleteField(selectedFieldId);

/** Copy a field (with a new data key) right after the original. */
function duplicateField(fieldId) {
  const screen = selectedScreen();
  const index = screen.fields.findIndex((entry) => entry.id === fieldId);
  if (index < 0) return;
  const copy = structuredClone(screen.fields[index]);
  let id = `${fieldId}_copy`, number = 2;
  while (fieldById(id)) id = `${fieldId}_copy${number++}`;
  copy.id = id; copy.label = `${copy.label} (copy)`; inspectorOpen = true;
  screen.fields.splice(index + 1, 0, copy);
  selectedFieldId = id; inspectorTab = "basic";
  persist(); renderScreenList(); renderScreenEditor(); updateCounts();
  notify(`Copied as ${id}. Rename it in the settings.`);
  $("#fieldLabel")?.focus(); $("#fieldLabel")?.select();
}

/* ---------------- Rule Engine ---------------- */

function ruleCondition(rule) {
  if (!rule.conditions.length) return "Always";
  return rule.conditions.map((condition) => `${fieldLabel(condition.field)} ${operatorSymbol(condition.operator)}${needsNoValue(condition.operator) ? "" : ` ${condition.value}`}`).join(rule.logic === "any" ? "  OR  " : "  AND  ");
}

function ruleAction(rule) {
  const value = rule.actionValue;
  switch (rule.action) {
    case "multiply": return `Multiply premium by ${Number(value).toFixed(2)}×`;
    case "setRate": return `Set base rate to ${value}%`;
    case "setValue": return `Set ${fieldLabel(rule.target)} = ${value}`;
    case "validate": return `Error on ${fieldLabel(rule.target)}: “${value}”`;
    case "set": return `Set risk status to ${value}`;
    case "block": return `Stop journey · ${value || "Review required"}`;
    case "route": return `Route to ${value} · ${screenById(value)?.name || "missing screen"}`;
    default: return String(value);
  }
}

const scopeLabel = (rule) => (!rule.scope || rule.scope === "any" ? "Every Next" : `On ${rule.scope}`);
const ICON_EDIT = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';

/* Plain-language pieces used on rule cards and in the editor's "Reads as" line. */
const prettyStatus = (value) => { const text = String(value ?? "").replaceAll("_", " ").trim(); return text ? text[0].toUpperCase() + text.slice(1) : ""; };
function ruleWhenHtml(rule) {
  const where = !rule.scope || rule.scope === "any" ? "on any screen" : `on <b>${escapeHtml(screenById(rule.scope)?.name || rule.scope)}</b>`;
  return `Checked when the customer presses Next ${where}`;
}
function ruleIfHtml(rule) {
  if (!rule.conditions.length) return "<i>always</i>";
  return rule.conditions.map((condition) => {
    const operator = (E.OPERATORS.find((entry) => entry.value === condition.operator)?.label || condition.operator).replace(" (a,b,c)", "");
    return `<b>${escapeHtml(fieldLabel(condition.field))}</b> ${escapeHtml(operator)}${needsNoValue(condition.operator) ? "" : ` <b>${escapeHtml(condition.value ?? "")}</b>`}`;
  }).join(`<span class="rule-join">${rule.logic === "any" ? "or" : "and"}</span>`);
}
function ruleThenHtml(rule) {
  const value = escapeHtml(rule.actionValue ?? "");
  const target = `<b>${escapeHtml(fieldLabel(rule.target) || "a field")}</b>`;
  switch (rule.action) {
    case "multiply": { const factor = Number(rule.actionValue) || 1; const change = Math.round((factor - 1) * 100); return `multiply the premium by <b>${factor.toFixed(2)}×</b> <span class="rule-muted">(${change >= 0 ? "+" : ""}${change}%)</span>`; }
    case "setRate": return `set the base rate to <b>${value}%</b>`;
    case "setValue": return `fill ${target} with <b>${value}</b>`;
    case "validate": return `show the error <b>“${value}”</b> on ${target}`;
    case "set": return `mark the case as <b>${escapeHtml(prettyStatus(rule.actionValue))}</b>`;
    case "route": return `send the customer to <b>${escapeHtml(screenById(rule.actionValue)?.name || "a missing screen")}</b>`;
    case "block": return `stop the journey and show <b>“${value || "Review required"}”</b>`;
    default: return value;
  }
}

function renderRules() {
  $("#rulesList").innerHTML = product.rules.length ? product.rules.map((rule, index) => `
    <article class="rule-card ${rule.enabled ? "" : "sw-rule-off"}" data-rule-id="${escapeHtml(rule.id)}">
      <div class="rule-card-top"><span class="rule-order">${pad(index + 1)}</span>
        <div class="rule-title-copy"><strong>${escapeHtml(rule.name || "New rule")}</strong><small>${escapeHtml(rule.id)} · ${ruleWhenHtml(rule)}</small></div>
        <label class="rule-toggle" title="Switch this rule on or off"><span class="switch"><input type="checkbox" data-rule-toggle ${rule.enabled ? "checked" : ""} /><span></span></span><em>${rule.enabled ? "On" : "Off"}</em></label>
        <div class="rule-card-actions"><button data-rule-action="up" title="Move up (runs earlier)" aria-label="Move up">↑</button><button data-rule-action="down" title="Move down (runs later)" aria-label="Move down">↓</button><button class="rule-edit-button" data-rule-action="edit" title="Edit rule">${ICON_EDIT} Edit</button><button class="danger" data-rule-action="delete" title="Delete rule" aria-label="Delete rule">${ICON_TRASH}</button></div></div>
      <div class="rule-sentence"><p><span class="rule-word">IF</span><span>${ruleIfHtml(rule)}</span></p><p><span class="rule-word then">THEN</span><span>${ruleThenHtml(rule)}</span></p></div>
      ${rule.dependency ? `<div class="rule-dependency">↳ Only after rule <strong>${escapeHtml(rule.dependency)} · ${escapeHtml(product.rules.find((entry) => entry.id === rule.dependency)?.name || "")}</strong> matched</div>` : ""}
      <div class="rule-editor-host"></div></article>`).join("") : `<div class="empty-fields">No rules yet. Click <strong>+ New rule</strong> to add one.</div>`;
  $$("[data-rule-action]").forEach((button) => button.addEventListener("click", () => handleRuleAction(button)));
  $$("[data-rule-toggle]").forEach((input) => input.addEventListener("change", () => {
    const rule = product.rules.find((entry) => entry.id === input.closest(".rule-card").dataset.ruleId);
    rule.enabled = input.checked; persist(); renderRules(); renderRating();
    notify(`${rule.id} switched ${rule.enabled ? "on: it now runs in the journey" : "off: it is skipped"}.`);
  }));
  $("#ruleTestScope").innerHTML = `<option value="">Final quote (all rules)</option>${product.screens.map((screen) => `<option value="${escapeHtml(screen.id)}">Next on ${escapeHtml(screen.id)} · ${escapeHtml(screen.name)}</option>`).join("")}`;
  fillRuleTestSample(); updateCounts();
}

function handleRuleAction(button) {
  const card = button.closest(".rule-card");
  const index = product.rules.findIndex((rule) => rule.id === card.dataset.ruleId);
  const action = button.dataset.ruleAction;
  if (action === "delete") {
    const removed = product.rules[index];
    withUndo(`${removed.id} · ${removed.name} deleted.`, () => {
      product.rules.splice(index, 1);
      for (const rule of product.rules) if (rule.dependency === removed.id) rule.dependency = "";
      persist(); renderAll();
    });
    return;
  }
  if (action === "up" || action === "down") {
    const destination = index + (action === "up" ? -1 : 1);
    if (destination < 0 || destination >= product.rules.length) return;
    [product.rules[index], product.rules[destination]] = [product.rules[destination], product.rules[index]];
    persist(); renderRules(); return;
  }
  renderRuleEditor(card, product.rules[index]);
}

/** Would making `ruleId` depend on `parentId` create a loop? */
function createsDependencyLoop(ruleId, parentId) {
  let current = parentId;
  const seen = new Set();
  while (current && !seen.has(current)) {
    if (current === ruleId) return true;
    seen.add(current);
    current = product.rules.find((rule) => rule.id === current)?.dependency;
  }
  return false;
}

/** Inline rule editor. Edits a draft copy; nothing changes until "Save rule" passes validation. */
/* What the "value" box means for each action, in plain words. */
const ACTION_HELP = {
  multiply: ["Multiply the premium by", "1.10 adds 10%. 0.90 takes 10% off.", "e.g. 1.10"],
  setRate: ["Base rate (%)", "Replaces the base rate set in the Rating Engine.", "e.g. 0.2"],
  setValue: ["Value to fill in", "The field is filled with this value automatically.", "Value"],
  validate: ["Error message", "Shown under the field. The customer cannot continue until it is fixed.", "e.g. Please check this answer."],
  set: ["Risk status", "Shown with the quote. Use it to send cases for review.", "e.g. manual_review"],
  route: ["Go to screen", "When Next is pressed, the customer jumps straight to this screen.", ""],
  block: ["Message to the customer", "The journey stops here and shows this message.", "e.g. Please call us to finish your quote."],
};

function renderRuleEditor(card, rule, isNew = false) {
  const host = $(".rule-editor-host", card);
  const draft = structuredClone(rule);
  card.classList.add("editing");
  const close = () => { host.innerHTML = ""; card.classList.remove("editing"); };
  const draw = () => {
    const actionMeta = E.ACTIONS.find((action) => action.value === draft.action) || E.ACTIONS[0];
    const [valueLabel, valueHelp, valueHint] = ACTION_HELP[draft.action] || ["Value", "", ""];
    const valueControl = draft.action === "route"
      ? `<select name="actionValue">${product.screens.map((screen) => `<option value="${escapeHtml(screen.id)}" ${screen.id === draft.actionValue ? "selected" : ""}>${escapeHtml(screen.name)} (${escapeHtml(screen.id)})</option>`).join("")}</select>`
      : `<input name="actionValue" value="${escapeHtml(draft.actionValue ?? "")}" ${["multiply", "setRate"].includes(draft.action) ? "type=\"number\" step=\"0.01\"" : ""} placeholder="${escapeHtml(valueHint)}" ${draft.action === "set" ? `list="riskStatusList-${draft.id}"` : ""} />${draft.action === "set" ? `<datalist id="riskStatusList-${draft.id}">${["standard", "manual_review", "assessor_review", "declined"].map((option) => `<option value="${option}"></option>`).join("")}</datalist>` : ""}`;
    host.innerHTML = `<div class="rule-editor">
      <section class="rule-step"><span class="rule-step-no">1</span><div class="rule-step-body"><h4>Name it and choose when it is checked</h4>
        <div class="rule-editor-row"><div class="control-group"><label>Rule name</label><input name="name" value="${escapeHtml(draft.name)}" placeholder="e.g. Young drivers pay more" /></div>
        <div class="control-group"><label>Check it when Next is pressed on</label><select name="scope"><option value="any" ${draft.scope === "any" ? "selected" : ""}>Any screen</option>${product.screens.map((screen) => `<option value="${escapeHtml(screen.id)}" ${draft.scope === screen.id ? "selected" : ""}>${escapeHtml(screen.name)} (${escapeHtml(screen.id)})</option>`).join("")}</select></div></div></div></section>
      <section class="rule-step"><span class="rule-step-no">2</span><div class="rule-step-body"><h4>IF the customer's answers match</h4>
        ${conditionEditorHtml(draft, allFields(), `rule-${draft.id}`)}</div></section>
      <section class="rule-step"><span class="rule-step-no">3</span><div class="rule-step-body"><h4>THEN do this</h4>
        <div class="rule-editor-row"><div class="control-group"><label>Action</label><select name="action">${E.ACTIONS.map((action) => `<option value="${action.value}" ${action.value === draft.action ? "selected" : ""}>${action.label}</option>`).join("")}</select></div>
        ${actionMeta.needsTarget ? `<div class="control-group"><label>${draft.action === "validate" ? "Show the error on" : "Field to fill"}</label><select name="target">${allFields().map((field) => `<option value="${escapeHtml(field.id)}" ${field.id === draft.target ? "selected" : ""}>${escapeHtml(field.label)}</option>`).join("")}</select></div>` : `<div class="control-group"><label>${escapeHtml(valueLabel)}</label>${valueControl}</div>`}</div>
        ${actionMeta.needsTarget ? `<div class="control-group"><label>${escapeHtml(valueLabel)}</label>${valueControl}</div>` : ""}
        <small class="control-help">${escapeHtml(valueHelp)}</small></div></section>
      <section class="rule-step"><span class="rule-step-no">4</span><div class="rule-step-body"><h4>Options</h4>
        <div class="rule-editor-row"><div class="control-group"><label>Only run after another rule matched</label><select name="dependency"><option value="">No, check it every time</option>${product.rules.filter((entry) => entry.id !== draft.id).map((entry) => `<option value="${escapeHtml(entry.id)}" ${entry.id === draft.dependency ? "selected" : ""}>${escapeHtml(entry.id)} · ${escapeHtml(entry.name)}</option>`).join("")}</select></div>
        <label class="rule-toggle rule-toggle-big"><span class="switch"><input name="enabled" type="checkbox" ${draft.enabled ? "checked" : ""} /><span></span></span><span>Rule is on<small>Off rules are kept but skipped.</small></span></label></div></div></section>
      <div class="rule-readback"><span>READS AS</span><p data-readback></p></div>
      <div class="rule-editor-actions"><button class="button button-outline button-small" data-editor-cancel>Cancel</button><button class="button button-primary button-small" data-editor-save>Save rule</button></div></div>`;
    const sync = () => {
      for (const input of $$("[name]", host)) {
        if (input.name === "enabled") draft.enabled = input.checked;
        else draft[input.name] = input.value;
      }
    };
    const readback = () => { $("[data-readback]", host).innerHTML = `<b class="rule-word">IF</b> ${ruleIfHtml(draft)}, <b class="rule-word then">THEN</b> ${ruleThenHtml(draft)}.${draft.enabled ? "" : ' <span class="rule-muted">(switched off)</span>'}`; };
    $(".rule-editor", host).addEventListener("input", () => { sync(); readback(); });
    $(".rule-editor", host).addEventListener("change", () => { sync(); readback(); });
    readback();
    bindConditionEditor(`rule-${draft.id}`, draft, allFields(), () => {}, () => { sync(); draw(); });
    $("[name=action]", host).addEventListener("change", () => {
      sync();
      if (draft.action === "route") draft.actionValue = product.screens[0]?.id || "";
      else if (draft.action === "multiply") draft.actionValue = 1.1;
      else if (draft.action === "setRate") draft.actionValue = product.rating.baseRate;
      else if (draft.action === "block") draft.actionValue = "Manual review required";
      else if (draft.action === "validate") draft.actionValue = "Please check this answer.";
      if (E.ACTIONS.find((action) => action.value === draft.action)?.needsTarget && !draft.target) draft.target = draft.conditions[0]?.field || allFields()[0]?.id || "";
      draw();
    });
    $("[data-editor-cancel]", host).addEventListener("click", () => {
      if (isNew) { product.rules = product.rules.filter((entry) => entry !== rule); persist(); renderRules(); return; }
      close();
    });
    $("[data-editor-save]", host).addEventListener("click", () => {
      sync();
      if (!draft.name.trim()) { notify("Give the rule a name."); return; }
      if (!draft.conditions.length) { notify("Add at least one WHEN condition."); return; }
      if (draft.conditions.some((condition) => !needsNoValue(condition.operator) && String(condition.value ?? "") === "")) { notify("Every condition needs a value."); return; }
      if (String(draft.actionValue ?? "") === "") { notify("Enter the action value."); return; }
      if (draft.dependency && createsDependencyLoop(draft.id, draft.dependency)) { notify("That dependency would create a loop."); return; }
      if (["multiply", "setRate"].includes(draft.action)) draft.actionValue = Number(draft.actionValue) || (draft.action === "multiply" ? 1 : 0);
      if (!E.ACTIONS.find((action) => action.value === draft.action)?.needsTarget) draft.target = "";
      const order = (id) => product.rules.findIndex((entry) => entry.id === id);
      Object.assign(rule, draft);
      persist(); renderAll();
      notify(draft.dependency && order(draft.dependency) > order(draft.id) ? `Saved. Move ${draft.dependency} above this rule, otherwise the dependency never matches.` : draft.enabled ? "Rule saved. It now runs in the journey." : "Rule saved (switched off).");
    });
  };
  draw();
}

function addRule() {
  const field = allFields().find((entry) => entry.type === "Number") || allFields()[0];
  if (!field) { notify("Add a screen field before creating a rule."); return; }
  const idNumber = product.rules.reduce((max, rule) => Math.max(max, Number(rule.id.match(/\d+/)?.[0] || 0)), 0) + 1;
  const rule = { id: `R-${pad(idNumber)}`, name: "", scope: "any", logic: "all", conditions: [{ field: field.id, operator: "greater", value: "" }], action: "multiply", actionValue: 1.1, target: "", dependency: "", enabled: true };
  product.rules.push(rule); renderRules();
  const card = $(`[data-rule-id="${rule.id}"]`); renderRuleEditor(card, rule, true); card.scrollIntoView({ behavior: "smooth", block: "center" });
  $("[name=name]", card).focus();
}


/** Pre-fill the "Try the rules" box with the last preview answers, or a sample. */
function fillRuleTestSample() {
  const input = $("#ruleTestInput");
  if (input && !input.value.trim()) {
    const sample = Object.keys(runtime.values).length ? runtime.values : { vehicleAge: 22, postcode: "2148", location: "Metro", insuredValue: 60000, vehicleUse: "Commercial", coverType: "Third party" };
    input.value = JSON.stringify(sample, null, 2);
  }
}

async function runRuleTest() {
  let values;
  try { values = JSON.parse($("#ruleTestInput").value || "{}"); }
  catch { notify("Test answers must be valid JSON."); return; }
  const scope = $("#ruleTestScope").value || undefined;
  const output = $("#ruleTestOutput");
  output.innerHTML = `<p class="muted-copy">Evaluating…</p>`;
  const result = await callService("/api/rules/evaluate", { rules: product.rules, values, screenId: scope, final: !scope }, (payload) => E.evaluateRules(payload.rules, payload.values, { screenId: payload.screenId, final: payload.final }));
  const quote = E.calculatePremium(product.rating, result.values, result);
  const icon = { matched: "✓", no_match: "–", waiting: "⧗", off: "○", out_of_scope: "·" };
  const words = { matched: "matched", no_match: "no match", waiting: "waiting for parent", off: "off", out_of_scope: "other screen" };
  output.innerHTML = `<div class="sw-test-trace">${result.trace.map((step) => `<div class="sw-trace-${step.status}"><span>${icon[step.status]}</span><strong>${escapeHtml(step.id)}</strong><small>${escapeHtml(step.name)} · ${words[step.status]}</small></div>`).join("")}</div>
    <div class="sw-test-out"><span>Factor <b>${Number(result.factors).toFixed(2)}×</b></span><span>Rate <b>${quote.ratePercent}%</b></span><span>Risk <b>${escapeHtml(result.riskStatus)}</b></span><span>Premium <b>${money(quote.premium)}</b></span>
    ${result.blocked ? `<span class="bad">Blocked: ${escapeHtml(result.blockMessage)}</span>` : ""}${Object.entries(result.errors).map(([key, message]) => `<span class="bad">${escapeHtml(fieldLabel(key))}: ${escapeHtml(message)}</span>`).join("")}${result.route ? `<span>Route → <b>${escapeHtml(result.route)}</b></span>` : ""}${Object.entries(result.setValues).map(([key, value]) => `<span>${escapeHtml(key)} = <b>${escapeHtml(value)}</b></span>`).join("")}</div>
    <small class="muted-copy">Evaluated by ${apiMode === "server" ? "POST /api/rules/evaluate (Python server)" : "the local engine"}.</small>`;
}

/* ---------------- Rating Engine ---------------- */

/** Rating Engine view: base rate settings, rating rules summary and the editable fee table. */
function renderRating() {
  const rating = product.rating;
  const numericFields = allFields().filter((field) => field.type === "Number");
  $("#ratingValueField").innerHTML = `<option value="">Choose a Number field</option>${numericFields.map((field) => `<option value="${escapeHtml(field.id)}" ${field.id === rating.valueField ? "selected" : ""}>${escapeHtml(field.label)}</option>`).join("")}`;
  $("#ratingBaseRate").value = rating.baseRate;
  $("#ratingCurrency").innerHTML = Object.entries(CURRENCIES).map(([code, [, label]]) => `<option value="${code}" ${code === (rating.currency || "USD") ? "selected" : ""}>${label}</option>`).join("");
  $("#ratingMinimum").value = rating.minimumPremium ?? 0;
  const rateRules = product.rules.filter((rule) => rule.enabled && ["multiply", "setRate"].includes(rule.action));
  $("#ratingRuleList").innerHTML = rateRules.map((rule) => `<span>${escapeHtml(rule.id)} · ${escapeHtml(ruleAction(rule))}</span>`).join("") || "<span>No rating rules yet</span>";
  setText("#ratingFormula", rating.ruleSetId ? `premium = max(BasePremium from rating set ${rating.ruleSetId} × rule factors × plan factor + fees, ${rating.minimumPremium || 0}) · storefront quotes only; Last preview quote below uses the base rate` : `premium = max(${rating.valueField || "value"} × ${rating.baseRate}% (or rule rate) × rule factors + fees, ${rating.minimumPremium || 0})`);
  $("#feeList").innerHTML = rating.fees.map((fee, index) => `<div class="sw-fee-row" data-fee-index="${index}">
    <input data-fee="label" value="${escapeHtml(fee.label)}" aria-label="Fee label" placeholder="Label" />
    <span>when</span><select data-fee="field" aria-label="Field">${allFields().map((field) => `<option value="${escapeHtml(field.id)}" ${field.id === fee.field ? "selected" : ""}>${escapeHtml(field.label)}</option>`).join("")}</select>
    <select data-fee="operator" aria-label="Operator">${E.OPERATORS.map((operator) => `<option value="${operator.value}" ${operator.value === fee.operator ? "selected" : ""}>${operator.label}</option>`).join("")}</select>
    <input data-fee="value" value="${escapeHtml(fee.value ?? "")}" aria-label="Value" placeholder="value" ${needsNoValue(fee.operator) ? "disabled" : ""} />
    <span>add</span><input data-fee="amount" type="number" value="${Number(fee.amount) || 0}" aria-label="Amount" />
    <button type="button" data-fee-remove title="Remove fee" aria-label="Remove fee">×</button></div>`).join("") || `<p class="muted-copy">No fees. Add one to charge for cover options.</p>`;
  $$(".sw-fee-row").forEach((row) => {
    const fee = rating.fees[Number(row.dataset.feeIndex)];
    $$("[data-fee]", row).forEach((input) => input.addEventListener("change", () => {
      fee[input.dataset.fee] = input.dataset.fee === "amount" ? Number(input.value) || 0 : input.value;
      persist();
      if (input.dataset.fee === "operator") renderRating();
    }));
    $("[data-fee-remove]", row).addEventListener("click", () => { rating.fees.splice(Number(row.dataset.feeIndex), 1); persist(); renderRating(); });
  });
  setText("#illustrativePremium", money(lastQuote?.premium || 0));
  setText("#illustrativeNote", lastQuote ? `Last preview · rate ${lastQuote.ratePercent}% · factor ${Number(lastQuote.factors).toFixed(2)}×` : "Complete the customer preview to calculate");
}

/* ---------------- Plans & add-ons (what the storefront compares) ---------------- */

/**
 * Line of Business (LOB): what a product insures (Motor, Health…). The list is the system master
 * "Line of Business" in Auxiliary masters, so new lines are added there, with a code for APIs.
 * The product keeps the code (storefront.lob) and the description (storefront.category, the storefront menu).
 */
function lobOptionsHtml(selectedCode) {
  const items = lobItems();
  const chosen = items.some((item) => item.code === selectedCode);
  return `<option value="" ${chosen ? "" : "selected"} disabled>Choose a line of business</option>${items.map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === selectedCode ? "selected" : ""}>${escapeHtml(item.description)} · ${escapeHtml(item.code)}</option>`).join("")}`;
}

/** Jump to Auxiliary masters with the Line of Business master open and a new empty row ready. */
async function openLobEditor() {
  $("#productDialogOverlay").classList.add("hidden");
  if (storageMode === "browser") { notify("Start python3 server.py to add a line of business."); return; }
  await loadMasters();
  const master = lobMaster();
  if (!master) return;
  openMasterEditor(master, true);
  navigate("data");
  const last = $$("[data-master-editor] [data-item-desc]").pop(); last?.scrollIntoView({ block: "center" }); last?.focus();
}
const PLAN_BADGES = ["", "Popular", "Best value", "Recommended", "New"];

/** Problems that stop a plan from being shown properly. Shown under the plan, and counted on the page. */
function planProblems(plan) {
  const problems = [];
  if (!String(plan.insurer || "").trim()) problems.push("Enter the insurer name.");
  if (!String(plan.name || "").trim()) problems.push("Enter the plan name.");
  if (!(Number(plan.factor) > 0)) problems.push("Price factor must be more than 0 (1 = same as the Rating Engine).");
  if (plan.baseRate !== "" && plan.baseRate !== null && plan.baseRate !== undefined && !(Number(plan.baseRate) >= 0)) problems.push("Base rate must be 0 or more, or empty.");
  if (plan.eligibleWhen?.conditions?.length && !String(plan.declineMessage || "").trim()) problems.push("Add the message customers see when this plan is not offered.");
  return problems;
}

function nextPlanId() {
  const highest = product.plans.reduce((max, plan) => Math.max(max, Number(String(plan.id).match(/\d+/)?.[0] || 0)), 0);
  return `PLN-${pad(highest + 1)}`;
}

function renderPlans() {
  if (!$("#plansView")) return;
  const store = product.storefront;
  $("#storeCategory").innerHTML = lobOptionsHtml(store.lob);
  $("#storeCategory").classList.toggle("needs-choice", !lobOf(store.lob));
  setText("#storeCategoryError", lobOf(store.lob) ? "" : "Choose the line of business. Customers browse the storefront by it.");
  $("#storeTagline").value = store.tagline || "";
  const live = product.status !== "inactive";
  $("#storeVisibility").innerHTML = live ? `<span class="sw-dot on"></span>Shown to customers` : `<span class="sw-dot"></span>Hidden: switched off on All products`;
  const link = $("#storeProductLink");
  link.href = currentProductId ? `/store#/p/${encodeURIComponent(currentProductId)}` : "/store";
  link.classList.toggle("disabled", storageMode !== "database");

  // Add-ons
  const addons = product.rating.addons;
  $("#addonList").innerHTML = addons.map((addon, index) => `<div class="sw-addon-row" data-addon-index="${index}">
      <input data-addon="label" value="${escapeHtml(addon.label)}" aria-label="Add-on name" placeholder="Name, e.g. Windscreen cover" />
      <input data-addon="description" value="${escapeHtml(addon.description || "")}" aria-label="Description" placeholder="One line for the customer" />
      <label class="sw-money-input"><span>+ per year</span><input data-addon="amount" type="number" min="0" step="1" value="${Number(addon.amount) || 0}" aria-label="Price per year" /></label>
      <code title="Add-on ID">${escapeHtml(addon.id)}</code>
      <button type="button" class="sw-icon-button" data-addon-remove title="Remove add-on" aria-label="Remove add-on">${ICON_TRASH}</button>
    </div>`).join("") || `<p class="muted-copy">No add-ons yet. Add extras such as windscreen or roadside cover; customers switch them on at the quote step.</p>`;
  $$(".sw-addon-row").forEach((row) => {
    const addon = addons[Number(row.dataset.addonIndex)];
    $$("[data-addon]", row).forEach((input) => input.addEventListener("change", () => {
      const key = input.dataset.addon;
      if (key === "label" && !input.value.trim()) { input.value = addon.label; notify("An add-on needs a name."); return; }
      addon[key] = key === "amount" ? Math.max(0, Number(input.value) || 0) : input.value.trim();
      persist(); renderPlanCards(); renderPlanPreview();
    }));
    $("[data-addon-remove]", row).addEventListener("click", () => withUndo(`Add-on “${addon.label}” removed.`, () => {
      product.rating.addons = addons.filter((entry) => entry !== addon);
      for (const plan of product.plans) plan.included = (plan.included || []).filter((id) => id !== addon.id);
      persist(); renderPlans();
    }));
  });
  renderPlanCards();
  renderPlanPreview();
}

const openPlans = new Set(); // plan ids whose details are expanded
function renderPlanCards() {
  const fields = allFields().filter((field) => field.type !== "Text area");
  const addons = product.rating.addons;
  const problems = product.plans.map(planProblems);
  const broken = problems.filter((list) => list.length).length;
  setText("#planCount", product.plans.length ? `${product.plans.length} plan${product.plans.length === 1 ? "" : "s"}${broken ? ` · ${broken} need${broken === 1 ? "s" : ""} attention` : ""}` : "No plans: customers see one standard price");
  $("#planCount").classList.toggle("warn", broken > 0);
  const describe = (condition) => `${fieldLabel(condition.field)} ${E.OPERATORS.find((entry) => entry.value === condition.operator)?.symbol || condition.operator}${["isEmpty", "isNotEmpty"].includes(condition.operator) ? "" : ` ${condition.value}`}`;
  $("#planList").innerHTML = product.plans.map((plan, index) => {
    const open = openPlans.has(plan.id) || problems[index].length > 0;
    const included = (plan.included || []).map((id) => addons.find((addon) => addon.id === id)?.label).filter(Boolean);
    const rules = plan.eligibleWhen?.conditions || [];
    const factor = Number(plan.factor ?? 1);
    const initials = (plan.insurer || "?").split(/\s+/).map((word) => word[0]).join("").slice(0, 2).toUpperCase();
    const hue = [...(plan.insurer || "x")].reduce((sum, character) => (sum * 31 + character.charCodeAt(0)) % 360, 7);
    return `<article class="sw-plan-card ${open ? "open" : "collapsed"} ${problems[index].length ? "has-problem" : ""}" data-plan-index="${index}">
      <header data-plan-toggle role="button" tabindex="0" aria-expanded="${open}" title="${open ? "Hide details" : "Show details"}">
        <span class="sw-plan-chevron" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
        <span class="sw-plan-avatar" style="--h:${hue}">${escapeHtml(initials)}</span>
        <span class="sw-plan-title"><strong>${escapeHtml(plan.insurer || "New insurer")} · ${escapeHtml(plan.name || "New plan")}</strong>
          <span class="sw-plan-summary"><code>${escapeHtml(plan.id)}</code>${plan.badge ? `<em class="badge">${escapeHtml(plan.badge)}</em>` : ""}${Number(plan.stars) ? `<em>★ ${escapeHtml(plan.stars)}</em>` : ""}<em class="${factor < 1 ? "cheaper" : factor > 1 ? "dearer" : ""}">${factor === 1 ? "Standard price" : factor < 1 ? `${Math.round((1 - factor) * 100)}% cheaper` : `${Math.round((factor - 1) * 100)}% dearer`}</em><em>${included.length ? `${included.length} add-on${included.length === 1 ? "" : "s"} free` : "No add-ons included"}</em><em class="${rules.length ? "cond" : ""}">${rules.length ? `Only when ${escapeHtml(describe(rules[0]))}${rules.length > 1 ? ` +${rules.length - 1}` : ""}` : "Always offered"}</em>${problems[index].length ? `<em class="problem">⚠ ${problems[index].length} to fix</em>` : ""}</span></span>
        <span class="sw-plan-tools"><button type="button" data-plan-move="-1" title="Move up" aria-label="Move plan up" ${index === 0 ? "disabled" : ""}>↑</button><button type="button" data-plan-move="1" title="Move down" aria-label="Move plan down" ${index === product.plans.length - 1 ? "disabled" : ""}>↓</button><button type="button" data-plan-copy title="Duplicate plan" aria-label="Duplicate plan">${ICON_COPY}</button><button type="button" data-plan-remove title="Remove plan" aria-label="Remove plan">${ICON_TRASH}</button></span></header>
      <div class="sw-plan-body">
      <div class="sw-plan-section-title">Plan details</div>
      <div class="sw-plan-grid">
        <label>Insurer<input data-plan="insurer" value="${escapeHtml(plan.insurer)}" placeholder="e.g. Kestrel General" /></label>
        <label>Plan name<input data-plan="name" value="${escapeHtml(plan.name)}" placeholder="e.g. Comprehensive Plus" /></label>
        <label>Badge<select data-plan="badge">${PLAN_BADGES.map((badge) => `<option value="${escapeHtml(badge)}" ${badge === (plan.badge || "") ? "selected" : ""}>${badge || "None"}</option>`).join("")}</select></label>
        <label>Customer rating<input data-plan="stars" type="number" min="0" max="5" step="0.1" value="${escapeHtml(plan.stars ?? "")}" placeholder="e.g. 4.6" /></label>
      </div>
      <div class="sw-plan-section-title">Price</div>
      <div class="sw-plan-grid three">
        <label>Price factor ×<input data-plan="factor" type="number" min="0.01" step="0.01" value="${escapeHtml(plan.factor ?? 1)}" /><small>1 = Rating Engine price, 0.9 = 10% cheaper</small></label>
        <label>Base rate %<input data-plan="baseRate" type="number" min="0" step="0.01" value="${escapeHtml(plan.baseRate ?? "")}" placeholder="${escapeHtml(product.rating.baseRate)} (product)" /><small>Empty = use the product's rate</small></label>
        <label>Minimum premium<input data-plan="minimumPremium" type="number" min="0" step="1" value="${escapeHtml(plan.minimumPremium ?? "")}" placeholder="${escapeHtml(product.rating.minimumPremium || 0)} (product)" /><small>Empty = use the product's minimum</small></label>
      </div>
      <div class="sw-plan-section-title">What the customer gets</div>
      <div class="sw-plan-grid two">
        <label>Highlights<small>One per line. Shown as ticks on the plan card.</small><textarea data-plan="highlights" rows="4" placeholder="Digital claims in 24h&#10;Free towing">${escapeHtml((plan.highlights || []).join("\n"))}</textarea></label>
        <div class="sw-plan-included"><span>Add-ons included free<small>Click to include. Customers don't pay extra for these.</small></span>${addons.length ? addons.map((addon) => `<label class="sw-addon-chip"><input type="checkbox" data-plan-include="${escapeHtml(addon.id)}" ${(plan.included || []).includes(addon.id) ? "checked" : ""} /><i aria-hidden="true"></i><span>${escapeHtml(addon.label)}</span></label>`).join("") : `<small class="muted-copy">Add add-ons above to include them in plans.</small>`}</div>
      </div>
      <div class="sw-plan-section-title">Who can buy it</div>
      <div class="sw-plan-eligibility"><span class="sw-plan-label">Only offer this plan when</span>${conditionEditorHtml(plan.eligibleWhen, fields, `plan-${index}`)}
        ${plan.eligibleWhen.conditions.length ? `<label>Message when not offered<input data-plan="declineMessage" value="${escapeHtml(plan.declineMessage || "")}" placeholder="e.g. Only covers vehicles under 15 years old." /></label>` : ""}</div>
      ${problems[index].length ? `<ul class="sw-plan-problems" role="alert">${problems[index].map((problem) => `<li>${escapeHtml(problem)}</li>`).join("")}</ul>` : ""}
      </div>
    </article>`; }).join("") || `<div class="sw-plan-empty"><strong>No plans yet.</strong><span>The storefront shows one standard price from the Rating Engine. Add plans to let customers compare insurers side by side.</span></div>`;

  $$(".sw-plan-card").forEach((card) => {
    const index = Number(card.dataset.planIndex);
    const plan = product.plans[index];
    const header = $("[data-plan-toggle]", card);
    const toggle = () => { if (openPlans.has(plan.id) || card.classList.contains("open")) openPlans.delete(plan.id); else openPlans.add(plan.id); if (planProblems(plan).length) openPlans.add(plan.id); renderPlanCards(); };
    header.addEventListener("click", (event) => { if (!event.target.closest(".sw-plan-tools")) toggle(); });
    header.addEventListener("keydown", (event) => { if ((event.key === "Enter" || event.key === " ") && event.target === header) { event.preventDefault(); toggle(); } });
    $$("[data-plan]", card).forEach((input) => input.addEventListener("change", () => {
      const key = input.dataset.plan;
      if (key === "highlights") plan.highlights = linesOf(input.value);
      else if (["stars", "factor"].includes(key)) plan[key] = input.value === "" ? (key === "factor" ? 1 : 0) : Number(input.value);
      else if (["baseRate", "minimumPremium"].includes(key)) plan[key] = input.value === "" ? "" : Number(input.value);
      else plan[key] = input.value.trim();
      persist(); renderPlanCards(); renderPlanPreview();
    }));
    $$("[data-plan-include]", card).forEach((box) => box.addEventListener("change", () => {
      const included = new Set(plan.included || []);
      if (box.checked) included.add(box.dataset.planInclude); else included.delete(box.dataset.planInclude);
      plan.included = [...included]; persist(); renderPlanCards(); renderPlanPreview();
    }));
    bindConditionEditor(`plan-${index}`, plan.eligibleWhen, fields, () => { persist(); renderPlanPreview(); }, renderPlanCards);
    $$("[data-plan-move]", card).forEach((button) => button.addEventListener("click", () => {
      const target = index + Number(button.dataset.planMove);
      if (target < 0 || target >= product.plans.length) return;
      [product.plans[index], product.plans[target]] = [product.plans[target], product.plans[index]];
      persist(); renderPlanCards(); renderPlanPreview();
    }));
    $("[data-plan-copy]", card).addEventListener("click", () => {
      const copy = { ...structuredClone(plan), id: nextPlanId(), name: `${plan.name || "Plan"} (copy)` }; openPlans.add(copy.id);
      product.plans.splice(index + 1, 0, copy); persist(); renderPlanCards(); renderPlanPreview(); notify(`${copy.id} added as a copy.`);
    });
    $("[data-plan-remove]", card).addEventListener("click", () => withUndo(`${plan.id} · ${plan.name || "plan"} removed.`, () => {
      product.plans.splice(index, 1); persist(); renderPlans(); renderOverview();
    }));
  });
}

/** Price check with sample answers, so the admin sees the effect of each plan without running the journey. */
function renderPlanPreview() {
  const values = sampleValues();
  const result = E.quotePlans({ rules: product.rules, rating: product.rating, plans: product.plans, values, addons: [], productName: product.productName });
  const order = [...result.plans].sort((a, b) => (b.eligible - a.eligible) || a.premium - b.premium);
  $("#planPreview").innerHTML = `<table class="sw-preview-table"><thead><tr><th>Plan</th><th>Status</th><th>Price before add-ons</th><th>Per month</th></tr></thead><tbody>${order.map((plan) => `<tr class="${plan.eligible ? "" : "muted"}">
      <td><strong>${escapeHtml(plan.insurer)}</strong><small>${escapeHtml(plan.name)}${plan.id === result.lowestId ? ' · <em class="sw-tag">Lowest price</em>' : ""}</small></td>
      <td>${plan.eligible ? "Offered" : `Not offered: ${escapeHtml(plan.reason)}`}</td>
      <td>${plan.eligible ? money(plan.premium) : "—"}</td><td>${plan.eligible ? money(plan.monthly) : "—"}</td></tr>`).join("")}</tbody></table>
    <p class="muted-copy">Sample answers: ${escapeHtml(Object.entries(values).filter(([, value]) => !E.isEmpty(value)).slice(0, 6).map(([key, value]) => `${fieldLabel(key)} = ${displayValue(value)}`).join(" · ") || "none yet")}${Object.keys(values).length > 6 ? " …" : ""}. Run Customer preview to price with your own answers.</p>`;
}

/** Latest applications bought on the storefront for this product. */
async function loadApplications() {
  const box = $("#applicationList");
  if (!box) return;
  if (storageMode !== "database" || !currentProductId) { box.innerHTML = `<p class="muted-copy">Applications are stored when the Python server is running.</p>`; return; }
  try {
    const rows = await apiRequest(`/api/applications?productId=${encodeURIComponent(currentProductId)}`);
    box.innerHTML = rows.length ? `<table class="sw-preview-table"><thead><tr><th>Reference</th><th>Plan</th><th>Premium</th><th>Bought</th></tr></thead><tbody>${rows.map((row) => `<tr><td><code>${escapeHtml(row.id)}</code></td><td><strong>${escapeHtml(row.insurer || "")}</strong><small>${escapeHtml(row.plan_name)}</small></td><td>${escapeHtml(new Intl.NumberFormat((CURRENCIES[row.currency] || CURRENCIES.USD)[0], { style: "currency", currency: CURRENCIES[row.currency] ? row.currency : "USD" }).format(row.premium))}</td><td>${escapeHtml(new Date(row.created_at).toLocaleString())}</td></tr>`).join("")}</tbody></table>`
      : `<p class="muted-copy">No applications yet. Open the storefront, get a quote and buy a plan: it shows up here.</p>`;
  } catch { box.innerHTML = `<p class="muted-copy">Could not load applications.</p>`; }
}

/* ---------------- Access & masters ---------------- */

function renderAccess() {
  for (const [id, key] of [["screenAccessToggle", "screens"], ["ruleAccessToggle", "rules"], ["ratingAccessToggle", "rating"]]) $(`#${id}`).checked = product.access[key];
  const state = $("#accessState"); if (state) { state.classList.toggle("published", storageMode === "database"); state.innerHTML = `<span></span>${storageMode === "database" ? "Saved in database" : "Browser only"}`; }
  const journeyUrl = new URL(location.href);
  journeyUrl.search = "";
  if (currentProductId) journeyUrl.searchParams.set("product", currentProductId);
  journeyUrl.searchParams.set("mode", "run");
  setText("#journeyLink", journeyUrl.href);
  if ($("#memberList")) $("#memberList").innerHTML = product.members.map((member) => `<div class="member-row"><span class="avatar ${member.kind === "client" ? "client" : ""}">${escapeHtml(member.initials)}</span><span><strong>${escapeHtml(member.name)}</strong><small>${escapeHtml(member.email)}</small></span><span class="member-role">${escapeHtml(member.role)}</span></div>`).join("");
  setText(".member-count", pad(product.members.length));
}

/* ---------------- Auxiliary masters: shared by every product (table aux_masters, see masters.py) ---------------- */

let masters = [];          // every master from GET /api/masters
let masterEdit = null;     // draft while a card is open for editing: { id ("" = new), code, name, description, productIds, parentId, items, system, error, usage, removed }
let masterNotice = null;   // { id, text } shown under a card, e.g. when a delete was refused
let masterStatus = "all"; // status dropdown: all | active | inactive | unused
let masterFilter = "all";  // "all" masters, or only those the open "product" may use

const STANDARD_LOBS = [["MOT", "Motor"], ["TWL", "Two wheeler"], ["HLT", "Health"], ["LIF", "Life"], ["TRV", "Travel"]];
const lobMaster = () => masters.find((master) => master.system === "lob");
/** Lines of business, from the LOB master (the built-in five when the server is offline). */
const lobItems = () => lobMaster()?.items || STANDARD_LOBS.map(([code, description]) => ({ code, description }));
const lobOf = (code) => lobItems().find((item) => item.code === code);
const productNameOf = (id) => productRecords.find((record) => record.id === id)?.name || id;
const masterTaggedFor = (master, productId) => !master.system && (!master.productIds.length || master.productIds.includes(productId));
/** Offered to new fields of a product: active, and untagged or tagged to it. */
const masterAppliesTo = (master, productId) => master.status !== "inactive" && masterTaggedFor(master, productId);

const listById = (id) => product.references.find((list) => list.id === id);
const sameText = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const fieldsUsingList = (listId) => product.screens.flatMap((screen) => screen.fields.filter((field) => field.referenceId === listId).map((field) => ({ field, screen })));
const childListsOf = (listId) => product.references.filter((list) => list.parentListId === listId);
/** The parent value a value of a linked list sits under ("" = not grouped: offered for every choice). */
const parentValueOf = (list, value) => list?.parentMap?.[value] || "";
const linesOf = (text) => String(text || "").split("\n").map((value) => value.trim()).filter(Boolean);

/** The masters a product may use, in the shape fields read: values are descriptions (same as masters.project on the server). */
function projectMasters(productId, configuration = product) {
  const wanted = new Set(configuration.screens.flatMap((screen) => screen.fields.map((field) => field.referenceId)).filter(Boolean));
  const byId = Object.fromEntries(masters.map((master) => [master.id, master]));
  return masters.filter((master) => !master.system && (masterAppliesTo(master, productId) || wanted.has(master.id))).map((master) => {
    const parent = byId[master.parentId];
    const parentText = Object.fromEntries((parent?.items || []).map((item) => [item.code, item.description]));
    const entry = { id: master.id, name: master.name, code: master.code, status: master.status || "active", values: master.items.map((item) => item.description), codes: Object.fromEntries(master.items.map((item) => [item.description, item.code])) };
    if (parent) { entry.parentListId = parent.id; entry.parentMap = Object.fromEntries(master.items.filter((item) => parentText[item.parent]).map((item) => [item.description, parentText[item.parent]])); }
    return entry;
  });
}

async function loadMasters() {
  if (storageMode === "browser") return;
  try {
    masters = await apiRequest("/api/masters");
    product.references = projectMasters(currentProductId);
  } catch (error) { notify(`Could not load the auxiliary masters: ${error.message}`); }
}

/** A short code for a value (same idea as the server): one word → first 4 letters, several words → initials, numbers → digits. */
function suggestItemCode(description, taken) {
  const text = String(description).toUpperCase(); const words = text.match(/[A-Z0-9]+/g) || [];
  const base = !words.length ? "V" : !/[A-Z]/.test(text) ? words.join("").slice(0, 8) : words.length === 1 ? words[0].slice(0, 4) : words.map((word) => word[0]).join("").slice(0, 5);
  let code = base; let number = 2;
  while (taken.has(code)) code = `${base}${number++}`;
  taken.add(code);
  return code;
}
const suggestMasterCode = (name) => { const code = String(name).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20); return /^[A-Z]/.test(code) ? code : `L_${code}`.slice(0, 20); };

/**
 * Dependent dropdowns. A list can be linked to a parent list (Car make → Car model).
 * The field that holds the parent answer is the first field using the parent list, same module first.
 */
function parentFieldOf(field) {
  const list = listById(field.referenceId);
  if (!list?.parentListId) return null;
  const moduleOf = (entry) => product.screens.find((screen) => screen.fields.includes(entry))?.moduleId;
  const candidates = allFields().filter((entry) => entry !== field && entry.referenceId === list.parentListId);
  return candidates.find((entry) => moduleOf(entry) === moduleOf(field)) || candidates[0] || null;
}

/** Options the customer may pick now: a linked list only offers the values under the parent answer. */
function runtimeOptions(field) {
  const all = fieldOptions(field);
  const parentField = parentFieldOf(field);
  if (!parentField) return all;
  const answer = runtime.values[parentField.id];
  if (E.isEmpty(answer)) return [];
  const list = listById(field.referenceId);
  return all.filter((value) => { const parent = parentValueOf(list, value); return !parent || sameText(parent, answer); });
}

/** Where are these values of a list still used in the open product? Rules, fees, show-when conditions, default values, linked lists. */
function listValueUsage(listId, values) {
  const keys = new Set(fieldsUsingList(listId).map(({ field }) => field.id));
  const wanted = values.map((value) => value.trim().toLowerCase());
  const hits = (condition) => keys.has(condition.field) && String(condition.value ?? "").split(condition.operator === "in" ? "," : "\u0000").some((part) => wanted.includes(part.trim().toLowerCase()));
  const usage = [];
  for (const rule of product.rules) if (rule.conditions.some(hits)) usage.push(`Rule ${rule.id} · ${rule.name}`);
  for (const fee of product.rating.fees) if (hits(fee)) usage.push(`Fee “${fee.label || fee.field}” in the Rating Engine`);
  for (const screen of product.screens) {
    if ((screen.visibleWhen?.conditions || []).some(hits)) usage.push(`Show-when condition of screen ${screen.id} · ${screen.name}`);
    for (const field of screen.fields) {
      if ((field.visibleWhen?.conditions || []).some(hits)) usage.push(`Show-when condition of “${field.label}”`);
      if (keys.has(field.id) && wanted.includes(String(field.defaultValue ?? "").trim().toLowerCase())) usage.push(`Default value of “${field.label}”`);
    }
  }
  for (const child of childListsOf(listId)) {
    const count = child.values.filter((value) => wanted.includes(parentValueOf(child, value).toLowerCase())).length;
    if (count) usage.push(`Master “${child.name}”: ${count} value${count === 1 ? "" : "s"} grouped under it (they will show for every choice)`);
  }
  return usage;
}

/** Open the Screen Wizard on one field of the open product. */
function goToField(fieldId) {
  const screen = product.screens.find((entry) => entry.fields.some((field) => field.id === fieldId));
  if (!screen) return;
  selectedModuleId = screen.moduleId; selectedScreenId = screen.id; selectedFieldId = fieldId; inspectorTab = "basic";
  inspectorOpen = true; swStarted = true; swVisited = true;
  masterNotice = null; masterSelected = "";
  renderAll(); navigate("screens");
}

/** Masters this one may be linked to: not a system master, not itself, and not one that already hangs below it (no loops). */
function possibleParents(masterId) {
  const below = (candidate) => { let current = candidate; const seen = new Set(); while (current && !seen.has(current.id)) { if (current.id === masterId) return true; seen.add(current.id); current = masters.find((entry) => entry.id === current.parentId); } return false; };
  return masters.filter((entry) => !entry.system && entry.id !== masterId && !below(entry));
}

/* Masters page layout: a sortable, paged masters grid, and below it the selected master's values table. */
let masterSelected = "";            // id of the master open in the view popup ("" = no popup)
let masterPage = 0;                  // page of the masters grid
let masterSort = { key: "name", dir: 1 };
let valueQuery = "";                 // search inside the selected master's values
const MASTERS_PER_PAGE = 12;

const shortDate = (iso) => iso ? new Date(iso).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "";
const masterById = (id) => masters.find((master) => master.id === id);
const masterUseCount = (master) => master.system ? Object.values(master.lobProducts || {}).reduce((sum, list) => sum + list.length, 0) : master.usedBy.length;

/** Open a master in edit mode in the detail panel (addRow: start with an empty row ready to type). */
function openMasterEditor(master, addRow = false, fromView = false) {
  masterEdit = { id: master.id, code: master.code, name: master.name, description: master.description, productIds: [...master.productIds], parentId: master.parentId, system: master.system, status: master.status || "active", items: [...master.items.map((item) => ({ ...item })), ...(addRow ? [{ code: "", description: "", parent: "" }] : [])] };
  masterEdit.fromView = fromView; masterSelected = fromView ? master.id : ""; masterNotice = null; masterFilter = "all";
  renderReferenceLists();
  const editor = $("[data-master-editor]");
  if (addRow) { const last = $$("[data-item-desc]", editor).pop(); last?.scrollIntoView({ block: "center" }); last?.focus(); } else $("[data-mx=name]", editor)?.focus();
}

/** Masters matching the filter and search, sorted. Each carries `hit`: the value that matched the search, if any. */
function visibleMasters() {
  const query = ($("#referenceSearch")?.value || "").trim().toLowerCase();
  const rows = [];
  for (const master of masters) {
    const productFilter = masterFilter === "product" ? `p:${currentProductId}` : masterFilter;
    if (productFilter.startsWith("p:") && !master.system && !masterTaggedFor(master, productFilter.slice(2))) continue;
    if (productFilter === "shared" && (master.system || master.productIds.length)) continue;
    if (productFilter === "tagged" && !master.productIds.length) continue;
    if (productFilter === "system" && !master.system) continue;
    if (masterStatus === "active" && master.status === "inactive") continue;
    if (masterStatus === "inactive" && master.status !== "inactive") continue;
    if (masterStatus === "unused" && (master.system || master.usedBy.length)) continue;
    let hit = "";
    if (query) {
      const own = [master.name, master.code, master.description].join(" ").toLowerCase().includes(query);
      const item = own ? null : master.items.find((entry) => `${entry.code} ${entry.description}`.toLowerCase().includes(query));
      if (!own && !item) continue;
      if (item) hit = `${item.description} · ${item.code}`;
    }
    rows.push({ master, hit });
  }
  const value = ({ master }) => ({ code: master.code, name: master.name.toLowerCase(), values: master.items.length, used: masterUseCount(master), updated: master.updatedAt })[masterSort.key];
  rows.sort((a, b) => (b.master.system ? 1 : 0) - (a.master.system ? 1 : 0) || (value(a) > value(b) ? 1 : value(a) < value(b) ? -1 : 0) * masterSort.dir);
  return rows;
}

function scopeHtml(master, limit = 2) {
  if (master.system) return `<span class="ref-badge system">System</span>`;
  if (!master.productIds.length) return `<span class="ref-badge shared">All products</span>`;
  const names = master.productIds.map(productNameOf);
  return names.slice(0, limit).map((name) => `<span class="ref-badge tag">${escapeHtml(name)}</span>`).join("") + (names.length > limit ? `<span class="ref-badge more" title="${escapeHtml(names.slice(limit).join(", "))}">+${names.length - limit}</span>` : "");
}

function masterRowHtml({ master, hit }) {
  const parent = masterById(master.parentId);
  const uses = masterUseCount(master);
  const products = master.system ? uses : new Set(master.usedBy.map((entry) => entry.productId)).size;
  const usedText = master.system ? (uses ? `${uses} product${uses === 1 ? "" : "s"}` : "No product yet") : uses ? `${uses} field${uses === 1 ? "" : "s"} · ${products} product${products === 1 ? "" : "s"}` : "Not used";
  return `<tr class="mx-row ${master.id === masterSelected ? "selected" : ""} ${master.status === "inactive" ? "is-inactive" : ""}" data-master-row="${escapeHtml(master.id)}" tabindex="0" aria-selected="${master.id === masterSelected}">
    <td><code class="mx-code">${escapeHtml(master.code)}</code></td>
    <td><strong>${escapeHtml(master.name)}</strong>${parent ? `<small class="mx-sub">↳ Linked to ${escapeHtml(parent.name)}</small>` : master.description ? `<small class="mx-sub">${escapeHtml(master.description)}</small>` : ""}${hit ? `<small class="mx-hit">Matches value: ${escapeHtml(hit)}</small>` : ""}</td>
    <td class="num">${master.items.length}</td>
    <td><span class="mx-scope-cell">${scopeHtml(master)}</span></td>
    <td><span class="mx-used ${uses ? "on" : ""}"><i></i>${escapeHtml(usedText)}</span></td>
    <td>${master.system ? '<span class="mx-status on" title="System masters are always active"><i></i>Active</span>' : `<button type="button" class="mx-status ${master.status === "inactive" ? "" : "on"}" data-master-status="${escapeHtml(master.id)}" role="switch" aria-checked="${master.status !== "inactive"}" title="${master.status === "inactive" ? "Inactive: not offered to new fields. Click to activate" : "Active. Click to make inactive"}"><i></i>${master.status === "inactive" ? "Inactive" : "Active"}</button>`}</td>
    <td class="mx-date">${escapeHtml(shortDate(master.updatedAt))}</td>
    <td class="mx-actions"><button type="button" class="mx-icon" data-edit-master="${escapeHtml(master.id)}" title="Edit ${escapeHtml(master.name)}" aria-label="Edit ${escapeHtml(master.name)}">${ICON_EDIT}</button>${master.system ? "" : `<button type="button" class="mx-icon danger" data-delete-master="${escapeHtml(master.id)}" title="Delete ${escapeHtml(master.name)}" aria-label="Delete ${escapeHtml(master.name)}">${ICON_TRASH}</button>`}</td>
  </tr>`;
}

/** Read-only view of one master: what it is, who may use it, where it is used, and all its values. */
function masterDetailHtml(master) {
  const parent = masterById(master.parentId);
  const children = masters.filter((entry) => entry.parentId === master.id);
  const parentText = Object.fromEntries((parent?.items || []).map((item) => [item.code, item.description]));
  const query = valueQuery.trim().toLowerCase();
  const items = master.items.map((item, index) => ({ ...item, index })).filter((item) => !query || `${item.code} ${item.description} ${parentText[item.parent] || ""}`.toLowerCase().includes(query));
  let used;
  if (master.system) {
    const list = Object.entries(master.lobProducts || {}).flatMap(([code, entries]) => entries.map((entry) => `<span class="ref-field-other">${escapeHtml(entry.productName)} <small>${escapeHtml(code)}</small></span>`));
    used = list.join("") || `<span class="mx-muted">No product uses it yet</span>`;
  } else used = master.usedBy.map((entry) => entry.productId === currentProductId
    ? `<button type="button" class="ref-field-link" data-goto-field="${escapeHtml(entry.fieldId)}" title="Open in the Screen Wizard">${escapeHtml(entry.label)} <small>${escapeHtml(entry.productName)}</small></button>`
    : `<span class="ref-field-other" title="${escapeHtml(entry.screenId)}">${escapeHtml(entry.label)} <small>${escapeHtml(entry.productName)}</small></span>`).join("") || `<span class="mx-muted">No field uses it yet</span>`;
  const notice = masterNotice?.id === master.id ? `<div class="sw-ref-alert error" role="alert">${escapeHtml(masterNotice.text)}<div><button type="button" class="button button-outline button-small" data-ref-dismiss>OK</button></div></div>` : "";
  return `<header class="mx-detail-head"><button type="button" class="mx-close" data-mx-close title="Close" aria-label="Close">×</button><div><span class="mx-kicker">MASTER · <code>${escapeHtml(master.code)}</code></span><h3>${escapeHtml(master.name)}</h3>${master.description ? `<p>${escapeHtml(master.description)}</p>` : ""}</div>
      <div class="mx-detail-actions"><button type="button" class="button button-primary button-small" data-edit-master="${escapeHtml(master.id)}">${ICON_EDIT} Edit master</button>${master.system ? "" : `<button type="button" class="button button-outline button-small mx-delete" data-delete-master="${escapeHtml(master.id)}">${ICON_TRASH} Delete</button>`}</div></header>
    ${notice}
    <dl class="mx-facts">
      <div><dt>Who can use it</dt><dd>${scopeHtml(master, 6)}</dd></div>
      <div><dt>Status</dt><dd>${master.status === "inactive" ? '<span class="mx-status"><i></i>Inactive</span> <span class="mx-muted">not offered to new fields</span>' : '<span class="mx-status on"><i></i>Active</span>'}</dd></div>
      <div><dt>Linked to</dt><dd>${parent ? `<button type="button" class="text-action" data-select-master="${escapeHtml(parent.id)}">${escapeHtml(parent.name)} ↗</button>` : children.length ? `Parent of ${children.map((child) => `<button type="button" class="text-action" data-select-master="${escapeHtml(child.id)}">${escapeHtml(child.name)} ↗</button>`).join(", ")}` : `<span class="mx-muted">Simple list</span>`}</dd></div>
      <div class="wide"><dt>${master.system === "lob" ? "Products on each line" : master.system ? "Products using each value" : "Used by fields"}</dt><dd class="mx-used-list">${used}</dd></div>
    </dl>
    <div class="mx-values-bar"><strong>${master.items.length} value${master.items.length === 1 ? "" : "s"}</strong><label class="ref-search small"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><input type="search" id="valueSearch" value="${escapeHtml(valueQuery)}" placeholder="Search codes and descriptions" aria-label="Search values" /></label></div>
    <div class="mx-table-wrap values"><table class="mx-grid-table"><thead><tr><th class="num">#</th><th>Code</th><th>Description</th>${parent ? `<th>Under ${escapeHtml(parent.name)}</th>` : ""}</tr></thead>
      <tbody>${items.map((item) => `<tr><td class="num">${item.index + 1}</td><td><code class="mx-code">${escapeHtml(item.code)}</code></td><td>${escapeHtml(item.description)}</td>${parent ? `<td>${item.parent ? `${escapeHtml(parentText[item.parent] || item.parent)} <code class="mx-code light">${escapeHtml(item.parent)}</code>` : `<span class="mx-muted">Every choice</span>`}</td>` : ""}</tr>`).join("") || `<tr><td colspan="4" class="mx-empty">No value matches “${escapeHtml(valueQuery)}”.</td></tr>`}</tbody></table></div>`;
}

/** Switch a master between active and inactive from the table. */
async function setMasterStatus(masterId) {
  const master = masterById(masterId);
  if (!master || master.system) return;
  const next = master.status === "inactive" ? "active" : "inactive";
  if (next === "inactive" && master.usedBy.length) {
    const sure = await askConfirm({ title: `Make ${master.name} inactive?`, message: `${master.usedBy.length} field${master.usedBy.length === 1 ? "" : "s"} use${master.usedBy.length === 1 ? "s" : ""} it and keep working. New fields can't pick it until it is active again.`, confirmLabel: "Make inactive" });
    if (!sure) return;
  }
  try {
    await apiRequest(`/api/masters/${encodeURIComponent(master.id)}`, { method: "PUT", body: JSON.stringify({ code: master.code, name: master.name, description: master.description, productIds: master.productIds, parentId: master.parentId, items: master.items, status: next }) });
    await loadMasters(); renderReferenceLists(); renderInspector();
    notify(`${master.name} is now ${next}.`);
  } catch (error) { showApiError(error); }
}

function renderReferenceLists() {
  const host = $("#referenceLists");
  if (!host) return;
  const statusSelect = $("#masterStatusFilter"), productSelect = $("#masterProductFilter");
  if (statusSelect) statusSelect.value = masterStatus;
  if (productSelect) {
    const records = productRecords.length ? productRecords : [{ id: currentProductId, name: product.productName }];
    productSelect.innerHTML = `<option value="all">All products</option><option value="shared">Shared by all products</option><option value="tagged">Tagged to a product</option><option value="system">System masters</option><optgroup label="Usable in one product">${records.map((record) => `<option value="p:${escapeHtml(record.id)}">${escapeHtml(record.name)}</option>`).join("")}</optgroup>`;
    productSelect.value = masterFilter === "product" ? `p:${currentProductId}` : masterFilter;
    if (!productSelect.value) { masterFilter = "all"; productSelect.value = "all"; }
  }
  $("#masterFilterReset")?.classList.toggle("hidden", masterStatus === "all" && masterFilter === "all");
  if (storageMode === "browser") {
    host.innerHTML = `<div class="empty-fields">Auxiliary masters are shared by every product and stored in PostgreSQL. Start <strong>python3 server.py</strong> to see and edit them.</div>`;
    $("#referenceStats").innerHTML = "";
    return;
  }
  const regular = masters.filter((master) => !master.system);
  $("#referenceStats").innerHTML = [[regular.length, "masters"], [regular.reduce((sum, master) => sum + master.items.length, 0), "values"], [regular.filter((master) => !master.productIds.length).length, "shared"], [regular.filter((master) => master.productIds.length).length, "tagged"], [regular.filter((master) => !master.usedBy.length).length, "not used yet"], [regular.filter((master) => master.status === "inactive").length, "inactive"]].map(([count, label]) => `<span><strong>${count}</strong>${label}</span>`).join("");

  const rows = visibleMasters();
  const pages = Math.max(1, Math.ceil(rows.length / MASTERS_PER_PAGE));
  masterPage = Math.min(masterPage, pages - 1);
  const pageRows = rows.slice(masterPage * MASTERS_PER_PAGE, (masterPage + 1) * MASTERS_PER_PAGE);
  const sortTh = (key, label, extra = "") => `<th class="${extra}" aria-sort="${masterSort.key === key ? (masterSort.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" data-master-sort="${key}">${label}<span class="mx-sort">${masterSort.key === key ? (masterSort.dir > 0 ? "▲" : "▼") : "↕"}</span></button></th>`;
  const selected = masterById(masterSelected);
  host.innerHTML = `<div class="mx-table-wrap"><table class="mx-grid-table mx-list">
      <thead><tr>${sortTh("code", "Code")}${sortTh("name", "Master")}${sortTh("values", "Values", "num")}<th>Who can use it</th>${sortTh("used", "Used by")}<th>Status</th>${sortTh("updated", "Updated")}<th class="mx-actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${pageRows.map(masterRowHtml).join("") || `<tr><td colspan="7" class="mx-empty">No master, code or value matches your search.</td></tr>`}</tbody></table></div>
    <div class="mx-pager"><span>${rows.length ? `Showing ${masterPage * MASTERS_PER_PAGE + 1}–${masterPage * MASTERS_PER_PAGE + pageRows.length} of ${rows.length}` : "Showing 0 of 0"}</span><span class="mx-pager-buttons"><button type="button" class="button button-outline button-small" data-master-page="-1" ${masterPage <= 0 ? "disabled" : ""}>‹ Previous</button><b>Page ${masterPage + 1} of ${pages}</b><button type="button" class="button button-outline button-small" data-master-page="1" ${masterPage >= pages - 1 ? "disabled" : ""}>Next ›</button></span></div>`;
  // Viewing and editing a master both happen in one popup over the table.
  const modal = $("#masterModal"); const body = $("#masterModalBody");
  const content = masterEdit ? masterEditorHtml(masterEdit) : selected ? `<div class="mx-view" id="masterDetail">${masterDetailHtml(selected)}</div>` : "";
  const mode = masterEdit ? "edit" : "view";
  if (content) { const fresh = modal.classList.contains("hidden") || body.dataset.mode !== mode; body.innerHTML = content; body.dataset.mode = mode; body.classList.toggle("view", !masterEdit); modal.classList.remove("hidden"); if (fresh) body.scrollTop = 0; }
  else { modal.classList.add("hidden"); body.innerHTML = ""; delete body.dataset.mode; }
  const scopes = [host, body];

  $$("[data-master-sort]", host).forEach((button) => button.addEventListener("click", () => { const key = button.dataset.masterSort; masterSort = { key, dir: masterSort.key === key ? -masterSort.dir : 1 }; renderReferenceLists(); }));
  $$("[data-master-page]", host).forEach((button) => button.addEventListener("click", () => { masterPage += Number(button.dataset.masterPage); renderReferenceLists(); }));
  const select = (id) => { if (masterEdit) { notify("Save or cancel the master you are editing first."); return; } masterSelected = id; valueQuery = ""; masterNotice = null; renderReferenceLists(); };
  $$("[data-master-row]", host).forEach((row) => {
    row.addEventListener("click", (event) => { if (!event.target.closest("button")) select(row.dataset.masterRow); });
    row.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(row.dataset.masterRow); $(`[data-master-row="${CSS.escape(row.dataset.masterRow)}"]`)?.focus(); } });
  });
  $$("[data-mx-close]", body).forEach((button) => button.addEventListener("click", () => { masterSelected = ""; masterNotice = null; renderReferenceLists(); }));
  $$("[data-select-master]", body).forEach((button) => button.addEventListener("click", () => { const id = button.dataset.selectMaster; const index = visibleMasters().findIndex((entry) => entry.master.id === id); if (index >= 0) masterPage = Math.floor(index / MASTERS_PER_PAGE); select(id); }));
  for (const scope of scopes) {
    $$("[data-edit-master]", scope).forEach((button) => button.addEventListener("click", () => openMasterEditor(masterById(button.dataset.editMaster), false, scope === body)));
    $$("[data-delete-master]", scope).forEach((button) => button.addEventListener("click", () => deleteMaster(button.dataset.deleteMaster)));
  }
  $$("[data-goto-field]", body).forEach((button) => button.addEventListener("click", () => goToField(button.dataset.gotoField)));
  $("[data-ref-dismiss]", body)?.addEventListener("click", () => { masterNotice = null; renderReferenceLists(); });
  $("#valueSearch")?.addEventListener("input", (event) => { valueQuery = event.target.value; const at = event.target.selectionStart; renderReferenceLists(); const box = $("#valueSearch"); box.focus(); box.setSelectionRange(at, at); });
  bindMasterEditor();
}

async function deleteMaster(id) {
  const master = masterById(id);
  if (!master) return;
  masterSelected = id;
  if (master.usedBy.length) { masterNotice = { id, text: `${master.name} can't be deleted: ${master.usedBy.length} field${master.usedBy.length === 1 ? " uses" : "s use"} it (${master.usedBy.map((entry) => `${entry.label} · ${entry.productName}`).join(", ")}). Change their Options source first.` }; renderReferenceLists(); return; }
  const sure = await askConfirm({ title: `Delete ${master.name}?`, message: `${master.code} and its ${master.items.length} values are removed for every product. This cannot be undone.`, confirmLabel: "Delete master", danger: true });
  if (!sure) return;
  try { await apiRequest(`/api/masters/${encodeURIComponent(id)}`, { method: "DELETE" }); masterSelected = ""; await loadMasters(); renderReferenceLists(); renderOverview(); notify(`${master.name} deleted.`); }
  catch (error) { masterNotice = { id, text: error.message }; renderReferenceLists(); }
}

/** Search box above the masters grid: names, codes and values. */
function applyReferenceSearch() { masterPage = 0; renderReferenceLists(); const box = $("#referenceSearch"); box?.focus(); }

function masterEditorHtml(edit) {
  const parent = masters.find((entry) => entry.id === edit.parentId);
  const parentOptions = (selected) => `<option value="">Not grouped</option>${(parent?.items || []).map((item) => `<option value="${escapeHtml(item.code)}" ${item.code === selected ? "selected" : ""}>${escapeHtml(item.description)} · ${escapeHtml(item.code)}</option>`).join("")}`;
  const rows = edit.items.map((item, index) => `<tr data-item-row="${index}"><td><input data-item-code value="${escapeHtml(item.code)}" maxlength="20" placeholder="Auto" aria-label="Code of row ${index + 1}" /></td><td><input data-item-desc value="${escapeHtml(item.description)}" maxlength="80" placeholder="e.g. Accident" aria-label="Description of row ${index + 1}" /></td>${parent ? `<td><select data-item-parent aria-label="Parent of row ${index + 1}">${parentOptions(item.parent)}</select></td>` : ""}<td><button type="button" class="mx-remove" data-item-remove="${index}" title="Remove row" aria-label="Remove row ${index + 1}">×</button></td></tr>`).join("");
  const tags = edit.system ? "" : `<div class="mx-block"><span class="field-caption">PRODUCT TAGS</span><small class="control-help">No tag = every product can use this master. Tick products to keep it for them only.</small><div class="mx-tags">${productRecords.map((record) => `<label class="mx-tag ${edit.productIds.includes(record.id) ? "on" : ""}"><input type="checkbox" data-mx-tag="${escapeHtml(record.id)}" ${edit.productIds.includes(record.id) ? "checked" : ""} />${escapeHtml(record.name)}</label>`).join("")}</div><small class="mx-scope">${edit.productIds.length ? `Only ${edit.productIds.map((id) => escapeHtml(productNameOf(id))).join(", ")} can use it.` : "Shared: all products can use it."}</small></div>`;
  const link = edit.system ? "" : `<label class="mx-block">Linked to <small class="control-help">for a dependent dropdown, e.g. Car model under Car make</small><select data-mx="parentId"><option value="">Not linked · a simple list</option>${possibleParents(edit.id).map((entry) => `<option value="${escapeHtml(entry.id)}" ${entry.id === edit.parentId ? "selected" : ""}>${escapeHtml(entry.name)} · ${escapeHtml(entry.code)}</option>`).join("")}</select></label>`;
  return `<div class="mx-editor master-editor" data-master-editor="${escapeHtml(edit.id || "new")}">
    <header class="mx-detail-head"><button type="button" class="mx-close" data-mx-cancel title="Close without saving" aria-label="Close without saving">×</button><div><span class="mx-kicker">${edit.id ? `EDITING · <code>${escapeHtml(edit.code)}</code>` : "NEW MASTER"}</span><h3>${edit.id ? escapeHtml(edit.name) : "Create a master"}</h3><p>${edit.system === "lob" ? "System master: products choose their line of business from it. Codes in use can't be removed." : edit.system === "module" ? "System master: the first step of the Screen Wizard (Module → Product → Process → Screen). Codes in use can't be removed." : edit.system === "process" ? "System master: processes under each module, e.g. New business under Underwriting. Set each value's module in Linked to. Codes in use can't be removed." : edit.system === "split" ? "System master: presets for text fields split into boxes. Code = characters per box, e.g. 4-4-4. Description = the name; write “letters and numbers” or “letters only” in it to allow letters." : "A code and a description for every value. The code is sent to APIs; customers see the description."}</p></div></header>
    <div class="mx-grid">
      <label>Master code<input data-mx="code" value="${escapeHtml(edit.code)}" maxlength="20" placeholder="e.g. CLAIM_TYPE" ${edit.system ? "readonly" : ""} /></label>
      <label>Name<input data-mx="name" value="${escapeHtml(edit.name)}" maxlength="60" placeholder="e.g. Claim type" /></label>
      ${edit.system ? "" : `<label>Status<select data-mx="status"><option value="active" ${edit.status !== "inactive" ? "selected" : ""}>Active</option><option value="inactive" ${edit.status === "inactive" ? "selected" : ""}>Inactive: not offered to new fields</option></select></label>`}
      <label class="mx-wide">Description <small class="control-help">optional</small><input data-mx="description" value="${escapeHtml(edit.description)}" maxlength="200" placeholder="What the list is for" /></label>
    </div>
    ${tags}${link}
    <div class="mx-block"><span class="field-caption">VALUES · CODE IS SENT TO APIS, DESCRIPTION IS SHOWN TO CUSTOMERS</span>
      <table class="mx-table"><thead><tr><th>Code</th><th>Description</th>${parent ? `<th>Under ${escapeHtml(parent.name)}</th>` : ""}<th></th></tr></thead><tbody>${rows}</tbody></table>
      <div class="mx-row-actions"><button type="button" class="button button-outline button-small" data-mx-add>+ Add value</button><button type="button" class="text-action" data-mx-paste>Paste from Excel</button></div>
      <div class="mx-paste ${edit.pasting ? "" : "hidden"}"><textarea data-mx-pastebox rows="4" placeholder="One value per line. Two columns from Excel (Code ⇥ Description) or just the description: the code is made for you."></textarea><button type="button" class="button button-outline button-small" data-mx-paste-add>Add these values</button></div>
    </div>
    ${edit.error ? `<div class="sw-ref-alert error" role="alert">${escapeHtml(edit.error)}</div>` : ""}
    ${edit.usage?.length ? `<div class="sw-ref-alert warn"><strong>${edit.removed.map((value) => `“${escapeHtml(value)}”`).join(", ")} ${edit.removed.length === 1 ? "is" : "are"} still used in ${escapeHtml(product.productName)}</strong>If you remove ${edit.removed.length === 1 ? "it" : "them"}, these are affected:<ul>${edit.usage.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>Update them afterwards, or keep the value.</div>` : ""}
    <div class="sw-ref-actions mx-modal-actions"><button type="button" class="button button-outline button-small" data-mx-cancel>Cancel</button><button type="button" class="button ${edit.usage?.length ? "button-danger" : "button-primary"} button-small" data-mx-save ${edit.saving ? "disabled" : ""}>${edit.saving ? "Saving…" : edit.usage?.length ? "Remove anyway and save" : "Save master"}</button></div>
  </div>`;
}

/** Leave the editor without saving: back to the master's view popup if it was opened from there, otherwise close. */
function closeMasterEditor() {
  if (!masterEdit?.fromView) masterSelected = "";
  masterEdit = null; renderReferenceLists();
}

/** Read the open editor back into the draft. */
function readMasterEditor(card) {
  for (const input of $$("[data-mx]", card)) masterEdit[input.dataset.mx] = input.value;
  masterEdit.productIds = $$("[data-mx-tag]:checked", card).map((box) => box.dataset.mxTag);
  masterEdit.items = $$("[data-item-row]", card).map((row) => ({ code: $("[data-item-code]", row).value.trim().toUpperCase(), description: $("[data-item-desc]", row).value.trim(), parent: $("[data-item-parent]", row)?.value || "" }));
}

function bindMasterEditor() {
  const card = $("[data-master-editor]");
  if (!card) return;
  const rerender = (focus) => { renderReferenceLists(); if (focus) $(focus)?.focus(); };
  const takenCodes = () => new Set(masterEdit.items.map((item) => item.code).filter(Boolean));
  $("[data-mx=name]", card).addEventListener("blur", (event) => { if (!masterEdit) return; const code = $("[data-mx=code]", card); if (!masterEdit.system && !code.value.trim() && event.target.value.trim()) code.value = suggestMasterCode(event.target.value); });
  $("[data-mx=code]", card).addEventListener("input", (event) => { const start = event.target.selectionStart; event.target.value = event.target.value.toUpperCase(); event.target.setSelectionRange(start, start); });
  $$("[data-item-code]", card).forEach((input) => input.addEventListener("input", () => { const start = input.selectionStart; input.value = input.value.toUpperCase(); input.setSelectionRange(start, start); }));
  // A description without a code gets one suggested when the user leaves the box.
  $$("[data-item-desc]", card).forEach((input) => input.addEventListener("blur", () => { if (!masterEdit || !input.isConnected) return; const code = $("[data-item-code]", input.closest("tr")); if (!code.value.trim() && input.value.trim()) { readMasterEditor(card); code.value = suggestItemCode(input.value, takenCodes()); } }));
  $$("[data-mx-tag]", card).forEach((box) => box.addEventListener("change", () => { readMasterEditor(card); rerender(); }));
  $("[data-mx=parentId]", card)?.addEventListener("change", () => { readMasterEditor(card); masterEdit.items.forEach((item) => { item.parent = ""; }); rerender(); });
  $$("[data-item-remove]", card).forEach((button) => button.addEventListener("click", () => { readMasterEditor(card); masterEdit.items.splice(Number(button.dataset.itemRemove), 1); masterEdit.usage = null; rerender(); }));
  $("[data-mx-add]", card).addEventListener("click", () => { readMasterEditor(card); masterEdit.items.push({ code: "", description: "", parent: "" }); rerender(`[data-item-row="${masterEdit.items.length - 1}"] [data-item-desc]`); });
  $("[data-mx-paste]", card).addEventListener("click", () => { readMasterEditor(card); masterEdit.pasting = !masterEdit.pasting; rerender("[data-mx-pastebox]"); });
  $("[data-mx-paste-add]", card).addEventListener("click", () => {
    const text = $("[data-mx-pastebox]", card).value;
    readMasterEditor(card);
    masterEdit.items = masterEdit.items.filter((item) => item.code || item.description);
    const taken = takenCodes();
    for (const line of String(text).split("\n").map((entry) => entry.trim()).filter(Boolean)) {
      const parts = line.split("\t").map((part) => part.trim());
      const [code, description] = parts.length > 1 ? [parts[0].toUpperCase(), parts.slice(1).join(" ")] : ["", parts[0]];
      masterEdit.items.push({ code: code || suggestItemCode(description, taken), description, parent: "" });
      taken.add(code);
    }
    masterEdit.pasting = false; rerender();
  });
  $$("[data-mx-cancel]", card).forEach((button) => button.addEventListener("click", closeMasterEditor));
  card.addEventListener("keydown", (event) => { if (event.key === "Enter" && event.target.matches("[data-item-desc], [data-item-code]")) { event.preventDefault(); readMasterEditor(card); const row = Number(event.target.closest("tr").dataset.itemRow); if (row === masterEdit.items.length - 1) masterEdit.items.push({ code: "", description: "", parent: "" }); renderReferenceLists(); $(`[data-item-row="${row + 1}"] [data-item-desc]`)?.focus(); } });
  $("[data-mx-save]", card).addEventListener("click", saveMasterEdit);
  $$("input, select", card).forEach((input) => input.addEventListener("input", () => { if (masterEdit.usage) { readMasterEditor(card); masterEdit.usage = null; masterEdit.removed = null; } }));
}

async function saveMasterEdit() {
  const card = $("[data-master-editor]");
  readMasterEditor(card);
  const edit = masterEdit;
  const items = edit.items.filter((item) => item.code || item.description);
  const taken = new Set(items.map((item) => item.code).filter(Boolean));
  for (const item of items) if (!item.code && item.description) item.code = suggestItemCode(item.description, taken);
  edit.items = items.length ? items : edit.items;
  // Removing values the open product still uses: show where first, then save on the second click.
  const original = masters.find((entry) => entry.id === edit.id);
  if (original && !edit.system && !edit.usage) {
    const removed = original.items.map((item) => item.description).filter((text) => !items.some((item) => sameText(item.description, text)));
    const usage = removed.length && listById(original.id) ? listValueUsage(original.id, removed) : [];
    if (usage.length) { edit.usage = usage; edit.removed = removed; edit.error = ""; renderReferenceLists(); return; }
  }
  edit.saving = true; edit.error = ""; renderReferenceLists();
  const body = JSON.stringify({ code: edit.code, name: edit.name, description: edit.description, productIds: edit.productIds, parentId: edit.parentId, status: edit.status || "active", items });
  try {
    const result = await apiRequest(edit.id ? `/api/masters/${encodeURIComponent(edit.id)}` : "/api/masters", { method: edit.id ? "PUT" : "POST", body });
    masterEdit = null; masterSelected = ""; valueQuery = "";
    await loadMasters();
    if (edit.system) { const lob = lobOf(product.storefront.lob); if (lob) product.storefront.category = lob.description; await refreshProducts(); renderPlans(); }
    renderReferenceLists(); renderCanvas(); renderInspector(); renderOverview();
    notify(`${edit.name} saved${edit.system ? "" : edit.productIds.length ? ` for ${edit.productIds.map(productNameOf).join(", ")}` : " for all products"}. Linked dropdowns update automatically.`);
    const savedRow = $(`[data-master-row="${CSS.escape(result.id)}"]`); savedRow?.scrollIntoView({ block: "nearest" }); savedRow?.classList.add("flash");
  } catch (error) {
    edit.saving = false; edit.error = error.message; edit.usage = null; renderReferenceLists();
  }
}



/* ---------------- Dashboard: quotes, policies and claims from the storefront ---------------- */

let dash = { scope: "all", data: null, table: false, loading: false, error: "" };
const SERIES = [["quotes", "Quotes", "#257de0"], ["policies", "Policies sold", "#f47230"], ["requests", "Claims & requests", "#00b894"]];
const STATUS_CLASS = { Received: "received", "In review": "review", Approved: "approved", Rejected: "rejected", Closed: "closed" };
const fmtMoney = (amount, currency) => { const code = CURRENCIES[currency] ? currency : "USD"; return new Intl.NumberFormat(CURRENCIES[code][0], { style: "currency", currency: code, maximumFractionDigits: 0 }).format(amount || 0); };
const ago = (iso) => { const minutes = Math.round((Date.now() - new Date(iso)) / 60000); return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} h ago` : new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }); };

async function loadDashboard() {
  if (storageMode === "browser") { dash.error = "Start python3 server.py to see the dashboard."; renderDashboard(); return; }
  dash.loading = true; renderDashboard();
  try {
    const query = dash.scope === "product" && currentProductId ? `?productId=${encodeURIComponent(currentProductId)}` : "";
    const response = await fetch(`/api/dashboard${query}`);
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    dash.data = await response.json(); dash.error = "";
  } catch (error) {
    dash.error = error.status === 404 ? "outdated" : error.status ? `server:${error.status}` : "offline";
  }
  dash.loading = false; renderDashboard();
}

function dashChart(daily) {
  const W = 760, H = 230, left = 34, bottom = 26, top = 10, plotH = H - top - bottom, plotW = W - left - 8;
  const max = Math.max(4, ...daily.flatMap((day) => SERIES.map(([key]) => day[key])));
  const step = Math.ceil(max / 4); const yMax = step * 4;
  const groupW = plotW / daily.length; const barW = Math.max(4, Math.min(12, (groupW - 10) / 3));
  const y = (value) => top + plotH - (value / yMax) * plotH;
  const bar = (x, value, color) => { if (!value) return ""; const yTop = y(value), h = top + plotH - yTop, r = Math.min(4, h, barW / 2); return `<path d="M${x},${top + plotH} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${top + plotH} Z" fill="${color}"/>`; };
  const grid = [0, 1, 2, 3, 4].map((index) => `<line x1="${left}" x2="${W - 8}" y1="${y(step * index)}" y2="${y(step * index)}" class="dash-grid"/><text x="${left - 8}" y="${y(step * index) + 4}" class="dash-axis" text-anchor="end">${step * index}</text>`).join("");
  const groups = daily.map((day, index) => {
    const x0 = left + index * groupW + (groupW - (barW * 3 + 4)) / 2;
    const label = new Date(`${day.day}T00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return `<g class="dash-day" data-tip="${escapeHtml(JSON.stringify({ label, ...day }))}"><rect x="${left + index * groupW}" y="${top}" width="${groupW}" height="${plotH}" class="dash-hit"/>${SERIES.map(([key, , color], position) => bar(x0 + position * (barW + 2), day[key], color)).join("")}
      ${index % 2 === daily.length % 2 || index === daily.length - 1 ? `<text x="${left + index * groupW + groupW / 2}" y="${H - 8}" class="dash-axis" text-anchor="middle">${escapeHtml(index === daily.length - 1 ? "Today" : label)}</text>` : ""}</g>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="dash-svg" role="img" aria-label="Quotes, policies sold and claims per day for the last ${daily.length} days">${grid}<line x1="${left}" x2="${W - 8}" y1="${top + plotH}" y2="${top + plotH}" class="dash-base"/>${groups}</svg><div class="dash-tip hidden" id="dashTip"></div>`;
}

function dashErrorHtml(kind) {
  const restart = `<ol class="dash-fix-steps">
      <li>Go to the terminal where the server is running and press <kbd>Ctrl</kbd> + <kbd>C</kbd>.</li>
      <li>Start it again:<code class="dash-cmd">python3 server.py</code></li>
      <li>Come back here and press <b>Try again</b>.</li>
    </ol>`;
  const copy = kind === "outdated"
    ? { icon: "↻", tone: "warn", title: "Restart the server to switch on the dashboard", text: "The server running now was started before the dashboard was added, so it doesn't know the <code>/api/dashboard</code> address yet (that's the 404). Your products and data are safe. Restarting loads the new code and creates the quotes and claims tables.", body: restart }
    : kind === "offline"
      ? { icon: "⚡", tone: "warn", title: "Can't reach the server", text: "The studio couldn't connect to the Python server. Check that it's still running.", body: restart }
      : kind.startsWith("server:")
        ? { icon: "!", tone: "bad", title: "The server ran into a problem", text: `It answered with an error (HTTP ${escapeHtml(kind.slice(7))}). Check the server terminal for details, then try again.`, body: "" }
        : { icon: "i", tone: "info", title: "Dashboard needs the server", text: escapeHtml(kind), body: restart };
  return `<div class="dash-error dash-error-${copy.tone}" role="alert">
    <div class="dash-error-icon" aria-hidden="true">${copy.icon}</div>
    <div class="dash-error-main">
      <h3>${copy.title}</h3>
      <p>${copy.text}</p>
      ${copy.body}
      <div class="dash-error-actions"><button type="button" class="button button-primary" data-dash-retry>↻ Try again</button></div>
    </div>
  </div>`;
}

const KPI_ICONS = {
  quote: '<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5A.5.5 0 0 1 6.5 20V4a.5.5 0 0 1 .5-.5z"/><path d="M13.5 3.5V8h4.5M9.5 12.5h5M9.5 16h3"/>',
  policy: '<path d="M12 3l8 3v6c0 5-3.4 8.5-8 9.6C7.4 20.5 4 17 4 12V6z"/><path d="M8.8 12.2l2.2 2.2 4.3-4.4"/>',
  rate: '<path d="M4 19L19 4"/><circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/>',
  money: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.8"/><path d="M6.5 9.5v5M17.5 9.5v5"/>',
  claim: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
};
const kpiIcon = (name) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${KPI_ICONS[name]}</svg>`;

function sparkline(values) {
  if (!values || !values.length) return "";
  const W = 120, H = 34, max = Math.max(1, ...values);
  const points = values.map((value, index) => [(index / Math.max(1, values.length - 1)) * W, H - 3 - (value / max) * (H - 8)]);
  const line = points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return `<svg class="dash-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path d="${line} L${W},${H} L0,${H} Z" class="area"/><path d="${line}" class="line"/></svg>`;
}

function kpiTile(kind, label, value, note, series, extra = "", meter) {
  return `<div class="dash-kpi k-${kind} ${extra}"><div class="dash-kpi-top"><span class="dash-kpi-icon">${kpiIcon(kind)}</span><small>${label}</small></div><strong>${value}</strong><span>${escapeHtml(note)}</span>${series ? sparkline(series) : meter === undefined ? `<i class="dash-spark-gap"></i>` : `<div class="dash-meter" title="${meter}%"><i style="width:${Math.max(0, Math.min(100, meter))}%"></i></div>`}</div>`;
}

const insurerBadge = (name) => { const text = String(name || "?"); const hueValue = [...text].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 17); return `<i class="dash-ins" style="--h:${hueValue}" title="${escapeHtml(text)}">${escapeHtml(text.split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase())}</i>`; };

function customerCell(row) {
  const contact = [row.mobile, row.email].filter(Boolean);
  if (!row.customer && !contact.length) return `<span class="dash-muted">—</span>`;
  const initialsText = String(row.customer || contact[0]).split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
  return `<div class="dash-person"><span class="dash-avatar">${escapeHtml(initialsText)}</span><div><strong>${escapeHtml(row.customer || contact[0])}</strong>${contact.length ? `<small>${escapeHtml(row.customer ? contact.join(" · ") : contact.slice(1).join(" · "))}</small>` : ""}</div></div>`;
}

function policiesCard(list) {
  const term = (dash.policySearch || "").trim().toLowerCase();
  const rows = term ? list.filter((row) => [row.id, row.customer, row.mobile, row.email, row.product_name, row.plan_name, row.insurer, row.quote_id].some((value) => String(value || "").toLowerCase().includes(term))) : list;
  return `<section class="dash-card dash-policies"><header><div><h3>Policies sold <span class="dash-count">${list.length}</span></h3><small>Every policy bought on the storefront, newest first. Click a policy number to copy it.</small></div>
      <label class="dash-search"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/></svg><input id="dashPolicySearch" type="search" placeholder="Search policy no., customer, plan…" value="${escapeHtml(dash.policySearch || "")}" aria-label="Search policies" /></label></header>
    ${list.length ? (rows.length ? `<div class="dash-table-wrap"><table class="dash-table dash-ptable"><thead><tr><th>Policy number</th><th>Customer</th><th>Insurer &amp; plan</th><th>Add-ons</th><th class="num">Premium</th><th>Bought</th><th>Risk</th></tr></thead><tbody>${rows.map((row) => `<tr>
        <td><button type="button" class="dash-ref policy" data-copy="${escapeHtml(row.id)}" title="Copy policy number">${escapeHtml(row.id)}<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg></button>${row.quote_id ? `<small>from quote ${escapeHtml(row.quote_id)}</small>` : ""}</td>
        <td>${customerCell(row)}</td>
        <td><div class="dash-person">${insurerBadge(row.insurer)}<div><strong>${escapeHtml(row.insurer || "—")}</strong><small>${escapeHtml(row.plan_name)}${dash.scope === "all" ? ` · ${escapeHtml(row.product_name)}` : ""}</small></div></div></td>
        <td>${row.addons.length ? `<div class="dash-chips">${row.addons.slice(0, 2).map((name) => `<span>${escapeHtml(prettyText(name))}</span>`).join("")}${row.addons.length > 2 ? `<span class="more" title="${escapeHtml(row.addons.slice(2).map(prettyText).join(", "))}">+${row.addons.length - 2}</span>` : ""}</div>` : `<span class="dash-muted">None</span>`}</td>
        <td class="num"><b class="dash-premium">${fmtMoney(row.premium, row.currency)}</b></td>
        <td><strong>${escapeHtml(new Date(row.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }))}</strong><small>${escapeHtml(ago(row.created_at))}</small></td>
        <td>${row.risk_status && row.risk_status !== "standard" ? `<em class="dash-flag">${escapeHtml(prettyText(row.risk_status))}</em>` : `<span class="dash-ok">Standard</span>`}</td></tr>`).join("")}</tbody></table></div>` : `<p class="dash-none">No policy matches “${escapeHtml(term)}”.</p>`) : `<p class="dash-none">No policies sold yet. Buy a plan on the <a href="/store" target="_blank" rel="noopener">Storefront ↗</a> and it appears here with its policy number.</p>`}
  </section>`;
}

function bindPoliciesCard() {
  const card = $(".dash-policies"); if (!card) return;
  const input = $("#dashPolicySearch", card);
  input?.addEventListener("input", () => {
    dash.policySearch = input.value;
    const caret = input.selectionStart;
    card.outerHTML = policiesCard(dash.data.policies || []);
    const fresh = $("#dashPolicySearch"); fresh.focus(); fresh.setSelectionRange(caret, caret);
    bindPoliciesCard();
  });
  $$("[data-copy]", card).forEach((button) => button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(button.dataset.copy); notify(`Copied ${button.dataset.copy}`); }
    catch { notify(button.dataset.copy); }
  }));
}

function renderDashboard() {
  const root = $("#dashboardContent"); if (!root) return;
  setText("#dashScopeProduct", product.productName || "This product");
  $$("[data-dash-scope]").forEach((button) => button.classList.toggle("active", button.dataset.dashScope === dash.scope));
  if (dash.error) { root.innerHTML = dashErrorHtml(dash.error); return; }
  if (!dash.data) { root.innerHTML = `<div class="dash-empty"><span class="sw-spinner"></span> Loading…</div>`; return; }
  const { totals, daily, byPlan, byProduct, recent, queue, risk, statuses } = dash.data;
  const premium = totals.premium.length ? totals.premium.map((entry) => fmtMoney(entry.amount, entry.currency)).join(" + ") : fmtMoney(0, product.rating.currency);
  const average = totals.premium.length === 1 && totals.premium[0].policies ? fmtMoney(totals.premium[0].amount / totals.premium[0].policies, totals.premium[0].currency) : "—";
  const sums = Object.fromEntries(SERIES.map(([key]) => [key, daily.reduce((sum, day) => sum + day[key], 0)]));
  const maxPlan = Math.max(1, ...byPlan.map((row) => row.policies));
  const nothing = !totals.quotes && !totals.policies && !totals.requests;
  root.innerHTML = `
    <div class="dash-kpis">
      ${kpiTile("quote", "Quotes", totals.quotes, "customers who saw prices", daily.map((day) => day.quotes))}
      ${kpiTile("policy", "Policies sold", totals.policies, `${totals.converted} from a saved quote`, daily.map((day) => day.policies))}
      ${kpiTile("rate", "Conversion", `${totals.conversion}%`, "quotes that became a policy", null, "", totals.conversion)}
      ${kpiTile("money", "Premium written", premium, `average ${average} per policy`)}
      ${kpiTile("claim", "Open claims & requests", totals.openRequests, `${totals.requests} received in total`, daily.map((day) => day.requests), totals.openRequests ? "attention" : "")}
    </div>
    ${nothing ? `<div class="dash-empty"><strong>No activity yet</strong><span>Open the <a href="/store" target="_blank" rel="noopener">Storefront ↗</a>, get a quote, buy a plan or make a claim. It shows up here straight away.</span></div>` : ""}
    ${policiesCard(dash.data.policies || [])}
    <div class="dash-grid-2">
      <section class="dash-card dash-chart-card"><header><div><h3>Activity, last ${daily.length} days</h3><small>Every quote, purchase and claim from the storefront</small></div><button type="button" class="button button-outline button-small" id="dashTableToggle">${dash.table ? "Show chart" : "Show as table"}</button></header>
        <div class="dash-legend">${SERIES.map(([key, label, color]) => `<span><i style="background:${color}"></i>${label} <b>${sums[key]}</b></span>`).join("")}</div>
        ${dash.table ? `<div class="dash-table-wrap"><table class="dash-table"><thead><tr><th>Day</th>${SERIES.map(([, label]) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${daily.slice().reverse().map((day) => `<tr><td>${escapeHtml(new Date(`${day.day}T00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }))}</td>${SERIES.map(([key]) => `<td>${day[key]}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<div class="dash-chart">${dashChart(daily)}</div>`}
      </section>
      <section class="dash-card"><header><div><h3>Sales by plan</h3><small>Policies sold per insurer and plan</small></div></header>
        ${byPlan.length ? `<ul class="dash-bars">${byPlan.map((row) => `<li title="${escapeHtml(`${row.insurer} · ${row.plan_name}: ${row.policies} policies, ${fmtMoney(row.premium, row.currency)}`)}"><div class="dash-bar-label"><strong>${escapeHtml(row.insurer || "—")} · ${escapeHtml(row.plan_name)}</strong>${dash.scope === "all" ? `<small>${escapeHtml(row.product_name)}</small>` : ""}</div><div class="dash-bar-track"><i style="width:${(row.policies / maxPlan) * 100}%"></i></div><span class="dash-bar-value"><b>${row.policies}</b> · ${fmtMoney(row.premium, row.currency)}</span></li>`).join("")}</ul>` : `<p class="dash-none">No policies sold yet.</p>`}
        ${risk.some((entry) => entry.status !== "standard") ? `<div class="dash-risk"><span>Needs attention:</span>${risk.filter((entry) => entry.status !== "standard").map((entry) => `<em>${escapeHtml(prettyText(entry.status))} <b>${entry.count}</b></em>`).join("")}</div>` : ""}
      </section>
    </div>
    <section class="dash-card"><header><div><h3>Claims & requests queue</h3><small>Change the status here: the customer sees it in My policies straight away</small></div></header>
      ${queue.length ? `<div class="dash-table-wrap"><table class="dash-table queue"><thead><tr><th>Reference</th><th>Journey</th><th>Customer</th><th>Handled by</th><th>Received</th><th>Status</th></tr></thead><tbody>${queue.map((row) => `<tr>
        <td><span class="dash-ref claim">${escapeHtml(row.id)}</span></td><td><strong>${escapeHtml(row.module_name)}</strong><small>${row.category ? `<span class="dash-cat">${escapeHtml(row.category)}</span>` : ""}${escapeHtml(row.product_name)}</small></td><td>${customerCell(row)}</td>
        <td>${row.risk_status && row.risk_status !== "standard" ? `<em class="dash-flag">${escapeHtml(prettyText(row.risk_status))}</em>` : "Standard"}</td><td>${escapeHtml(ago(row.created_at))}</td>
        <td><label class="dash-status ${STATUS_CLASS[row.status] || ""}"><select data-request-status="${escapeHtml(row.id)}" aria-label="Status of ${escapeHtml(row.id)}">${statuses.map((status) => `<option ${status === row.status ? "selected" : ""}>${status}</option>`).join("")}</select></label></td></tr>`).join("")}</tbody></table></div>` : `<p class="dash-none">No claims or requests yet.</p>`}
    </section>
    <div class="dash-grid-2">
      <section class="dash-card"><header><div><h3>Recent activity</h3><small>Latest ${recent.length} event${recent.length === 1 ? "" : "s"}, newest first</small></div></header>
        ${recent.length ? `<ul class="dash-feed">${recent.map((row) => `<li><span class="dash-type ${escapeHtml(row.type)}">${{ quote: "Quote", policy: "Policy", claim: "Claim", request: "Request" }[row.type] || row.type}</span><div><strong>${escapeHtml(row.product_name)}</strong><small>${escapeHtml(row.title || "")}${row.detail ? ` · ${escapeHtml(row.detail)}` : ""} · <code>${escapeHtml(row.id)}</code></small></div><span class="dash-feed-right">${row.amount !== null ? `<b>${row.type === "quote" ? "from " : ""}${fmtMoney(row.amount, row.currency)}</b>` : ""}<small>${escapeHtml(ago(row.at))}</small></span></li>`).join("")}</ul>` : `<p class="dash-none">Nothing yet.</p>`}
      </section>
      <section class="dash-card"><header><div><h3>Products</h3><small>Quotes, sales and conversion per product</small></div></header>
        <div class="dash-table-wrap"><table class="dash-table"><thead><tr><th>Product</th><th>Quotes</th><th>Policies</th><th>Conversion</th><th>Claims</th></tr></thead><tbody>${byProduct.map((row) => `<tr><td><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.id)}</small></td><td>${row.quotes}</td><td>${row.policies}</td><td>${row.quotes ? `${Math.round((Math.min(row.policies, row.quotes) / row.quotes) * 100)}%` : "—"}</td><td>${row.requests}</td></tr>`).join("")}</tbody></table></div>
      </section>
    </div>`;
  $("#dashTableToggle")?.addEventListener("click", () => { dash.table = !dash.table; renderDashboard(); });
  bindPoliciesCard();
  $$("[data-request-status]").forEach((select) => select.addEventListener("change", async () => {
    const response = await fetch(`/api/requests/${encodeURIComponent(select.dataset.requestStatus)}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: select.value }) });
    notify(response.ok ? `${select.dataset.requestStatus} is now “${select.value}”.` : "Could not change the status.");
    loadDashboard();
  }));
  const tip = $("#dashTip");
  $$(".dash-day").forEach((group) => {
    group.addEventListener("mousemove", (event) => {
      const data = JSON.parse(group.dataset.tip); const box = $(".dash-chart").getBoundingClientRect();
      tip.innerHTML = `<strong>${escapeHtml(data.label)}</strong>${SERIES.map(([key, label, color]) => `<span><i style="background:${color}"></i>${label}<b>${data[key]}</b></span>`).join("")}`;
      tip.classList.remove("hidden");
      const x = Math.min(event.clientX - box.left + 14, box.width - 190);
      tip.style.left = `${x}px`; tip.style.top = `${Math.max(0, event.clientY - box.top - 40)}px`;
      group.classList.add("hover");
    });
    group.addEventListener("mouseleave", () => { tip.classList.add("hidden"); group.classList.remove("hover"); });
  });
}
const prettyText = (value) => { const text = String(value ?? "").replaceAll("_", " ").trim(); return text ? text[0].toUpperCase() + text.slice(1) : ""; };

/* ---------------- Customer journey runtime ---------------- */

const visibleFields = (screen) => screen.fields.filter((field) => E.matchGroup(field.visibleWhen, runtime.values));

/**
 * Customer preview. With one module it starts straight away; with several it first
 * asks which journey (module) to run.
 */
function openJourney() {
  $("#journeyOverlay").classList.remove("hidden"); setApiState("idle");
  if (product.modules.length === 1) { startModule(product.modules[0].id); return; }
  runtime = freshRuntime();
  setText("#journeyStepText", "CHOOSE A JOURNEY"); setText("#journeyPercent", "");
  $("#journeyProgressBar").style.width = "0%";
  $(".journey-modal").classList.remove("sw-wide");
  $("#journeyBody").innerHTML = `<h2>What would you like to do?</h2><p>Each option is a module of ${escapeHtml(product.productName)} with its own screens.</p>
    <div class="sw-module-choices">${product.modules.map((module) => `<button type="button" class="sw-module-choice" data-start-module="${escapeHtml(module.id)}"><strong>${escapeHtml(module.name)}</strong><small>${escapeHtml(module.description || `${moduleScreens(module.id).length} screens`)}</small><span>→</span></button>`).join("")}</div>`;
  $$("[data-start-module]").forEach((button) => button.addEventListener("click", () => startModule(button.dataset.startModule)));
}

/** Run one module's screens from its first visible screen. */
function startModule(moduleId) {
  runtime = freshRuntime();
  runtime.moduleId = moduleId;
  const screens = moduleScreens(moduleId);
  runtime.screenId = screens.find((screen) => E.matchGroup(screen.visibleWhen, {}))?.id || screens[0]?.id;
  renderJourneyStep();
}

const runtimeModule = () => product.modules.find((module) => module.id === runtime.moduleId) || product.modules[0];

function closeJourney() { $("#journeyOverlay").classList.add("hidden"); renderRating(); }

function setApiState(state, text) {
  const element = $("#apiCallState");
  element.classList.toggle("loading", state === "loading");
  element.innerHTML = `<span class="api-dot"></span>${escapeHtml(text || (apiMode === "server" ? "PYTHON FLOW API" : "LOCAL FLOW API"))}`;
}

function setProgress(screen) {
  const screens = moduleScreens(runtime.moduleId);
  const index = Math.max(0, screens.indexOf(screen));
  const total = Math.max(screens.length, 1);
  const done = runtime.complete || screen?.kind === "summary";
  setText("#journeyStepText", done ? (runtimeModule().outcome === "quote" ? "QUOTE READY" : "COMPLETE") : `${runtimeModule().name.toUpperCase()} · STEP ${index + 1} OF ${total}`);
  setText("#journeyPercent", done ? "100%" : `${Math.round(((index + 1) / total) * 100)}%`);
  $("#journeyProgressBar").style.width = done ? "100%" : `${((index + 1) / total) * 100}%`;
}

/** Draw the current screen of the customer preview (or the quote when the journey has finished). */
function renderJourneyStep() {
  const body = $("#journeyBody");
  const screen = screenById(runtime.screenId);
  $(".journey-modal").classList.toggle("sw-wide", (screen?.columns || 2) >= 3);
  if (!screen || runtime.complete || screen.kind === "summary") { renderQuote(screen); return; }
  setProgress(screen);
  for (const field of screen.fields) if (runtime.values[field.id] === undefined && field.defaultValue !== undefined && field.defaultValue !== "") runtime.values[field.id] = field.defaultValue;
  const columns = screen.columns || 2;
  body.innerHTML = `<h2>${escapeHtml(screen.name)}</h2><p>${escapeHtml(screen.description || "")}</p>
    ${runtime.formError ? `<div class="sw-form-error" role="alert">${escapeHtml(runtime.formError)}</div>` : ""}
    <form id="runtimeForm" novalidate><div class="sw-runtime-grid" style="--cols:${columns}">${runtimeBlocksHtml(screen, columns)}</div>
    <div class="runtime-actions">${runtime.history.length ? `<button type="button" class="runtime-back" id="runtimeBack">← ${escapeHtml(screen.backLabel || "Back")}</button>` : product.modules.length > 1 ? '<button type="button" class="runtime-back" id="runtimeChooser">← All journeys</button>' : "<span></span>"}<button type="submit" class="button button-primary runtime-next" id="runtimeNext">${escapeHtml(screen.nextLabel || (screen.api?.enabled ? "Next · look up" : "Continue"))}<span class="button-arrow">→</span></button></div></form>`;
  $("#runtimeForm").addEventListener("submit", submitRuntimeStep);
  E.bindSegments($("#runtimeForm"));
  $("#runtimeChooser")?.addEventListener("click", openJourney);
  $("#runtimeBack")?.addEventListener("click", () => { runtime.screenId = runtime.history.pop(); runtime.errors = {}; runtime.formError = ""; renderJourneyStep(); });
  $$("[data-runtime-field]", body).forEach((input) => input.addEventListener(["checkbox", "radio"].includes(input.type) || input.tagName === "SELECT" ? "change" : "input", () => {
    const field = fieldById(input.dataset.runtimeField);
    if (field.type === "Pick list") runtime.values[field.id] = $$(`[data-runtime-field="${CSS.escape(field.id)}"]:checked`, body).map((box) => box.value);
    else if (field.type === "Checkbox") runtime.values[field.id] = input.checked;
    else runtime.values[field.id] = input.value;
    delete runtime.errors[field.id];
    const wrap = input.closest(".runtime-field");
    wrap?.classList.remove("invalid"); wrap?.querySelector(".validation-message")?.remove();
    // A parent answer changed: redraw so dependent dropdowns show the right values.
    if (screen.fields.some((entry) => parentFieldOf(entry)?.id === field.id)) { renderJourneyStep(); return; }
    refreshVisibility(screen);
  }));
}

function refreshVisibility(screen) {
  for (const field of screen.fields) $(`[data-field-wrap="${CSS.escape(field.id)}"]`)?.classList.toggle("hidden", !E.matchGroup(field.visibleWhen, runtime.values));
  for (const group of screen.groups || []) $(`[data-group-wrap="${CSS.escape(group.id)}"]`)?.classList.toggle("hidden", !screen.fields.some((field) => field.groupId === group.id && E.matchGroup(field.visibleWhen, runtime.values)));
}

/** Loose fields in the screen grid; a group as a titled card with its own fields per row. */
function runtimeBlocksHtml(screen, columns) {
  return screenBlocks(screen).map((block) => {
    if (block.field) return renderRuntimeField(block.field, columns);
    const visible = block.fields.some((field) => E.matchGroup(field.visibleWhen, runtime.values));
    return `<fieldset class="runtime-group ${visible ? "" : "hidden"}" data-group-wrap="${escapeHtml(block.group.id)}" style="grid-column: 1 / -1"><legend>${escapeHtml(block.group.title)}</legend><div class="sw-runtime-grid" style="--cols:${block.group.columns}">${block.fields.map((field) => renderRuntimeField(field, block.group.columns)).join("")}</div></fieldset>`;
  }).join("");
}

function renderRuntimeField(field, columns) {
  const parentField = parentFieldOf(field);
  const waiting = Boolean(parentField) && E.isEmpty(runtime.values[parentField.id]);
  const options = runtimeOptions(field);
  if (parentField && !E.isEmpty(runtime.values[field.id]) && ![].concat(runtime.values[field.id]).every((answer) => options.some((option) => sameText(option, answer)))) delete runtime.values[field.id];
  const value = runtime.values[field.id] ?? "";
  const error = runtime.errors[field.id];
  const key = escapeHtml(field.id);
  const visible = E.matchGroup(field.visibleWhen, runtime.values);
  const lock = field.readOnly || waiting ? "disabled" : "";
  let control;
  if (field.type === "Dropdown") control = `<select data-runtime-field="${key}" ${lock}><option value="">${escapeHtml(waiting ? `Choose “${parentField.label}” first` : field.placeholder || "Select an option")}</option>${options.map((option) => `<option value="${escapeHtml(option)}" ${String(value) === option ? "selected" : ""}>${escapeHtml(option)}</option>`).join("")}</select>`;
  else if (field.type === "Checkbox") control = `<div class="choice-list"><label class="choice-option"><input type="checkbox" data-runtime-field="${key}" ${value === true || value === "true" ? "checked" : ""} ${lock} />${escapeHtml(options[0] || field.label)}</label></div>`;
  else if (field.type === "Radio button") control = `<div class="choice-list">${options.map((option) => `<label class="choice-option"><input type="radio" name="${key}" data-runtime-field="${key}" value="${escapeHtml(option)}" ${String(value) === option ? "checked" : ""} ${lock} />${escapeHtml(option)}</label>`).join("")}</div>`;
  else if (field.type === "Pick list") { const chosen = Array.isArray(value) ? value : []; control = `<div class="choice-list">${options.map((option) => `<label class="choice-option"><input type="checkbox" data-runtime-field="${key}" value="${escapeHtml(option)}" ${chosen.includes(option) ? "checked" : ""} ${lock} />${escapeHtml(option)}</label>`).join("")}</div>`; }
  else if (E.segmentSpec(field)) control = E.segmentsHtml(field, value, { dataAttr: "data-runtime-field", disabled: Boolean(lock) });
  else if (field.type === "Text area") control = `<textarea data-runtime-field="${key}" placeholder="${escapeHtml(field.placeholder || "")}" ${field.readOnly ? "readonly" : ""} ${field.maxLength ? `maxlength="${field.maxLength}"` : ""}>${escapeHtml(value)}</textarea>`;
  else {
    const type = field.type === "Number" ? "number" : field.type === "Date" ? "date" : field.type === "Email" ? "email" : "text";
    const limits = field.type === "Number" ? `min="${field.min ?? ""}" max="${field.max ?? ""}"` : field.maxLength ? `maxlength="${field.maxLength}"` : "";
    control = `<input type="${type}" data-runtime-field="${key}" value="${escapeHtml(value)}" placeholder="${escapeHtml(field.readOnly ? "Filled automatically" : field.placeholder || "")}" ${limits} ${field.readOnly ? "readonly" : ""} />`;
  }
  return `<div class="runtime-field ${error ? "invalid" : ""} ${visible ? "" : "hidden"}" data-field-wrap="${key}" style="grid-column: span ${Math.min(field.width || 1, columns)}"><label>${escapeHtml(field.label)}${field.required ? " <em>*</em>" : ""}</label>${control}${field.helpText ? `<small class="sw-help">${escapeHtml(field.helpText)}</small>` : ""}${error ? `<span class="validation-message">${escapeHtml(error)}</span>` : ""}</div>`;
}

/** Field-level validation for visible fields: required, number range, length, pattern, email. */
function validateScreen(screen) {
  const errors = {};
  for (const field of visibleFields(screen)) {
    const value = runtime.values[field.id];
    if (field.required && E.isEmpty(value)) { errors[field.id] = field.readOnly ? `${field.label} could not be filled automatically.` : `${field.label} is required.`; continue; }
    if (E.isEmpty(value)) continue;
    const text = String(value);
    const split = E.segmentError(field, value);
    if (split) { errors[field.id] = split; continue; }
    if (field.type === "Number") {
      const number = Number(value);
      if (!Number.isFinite(number)) errors[field.id] = "Enter a valid number.";
      else if (field.min !== null && field.min !== undefined && number < Number(field.min)) errors[field.id] = `Enter a value of at least ${field.min}.`;
      else if (field.max !== null && field.max !== undefined && number > Number(field.max)) errors[field.id] = `Enter a value no greater than ${field.max}.`;
    }
    if (TEXT_TYPES.includes(field.type)) {
      if (field.minLength && text.length < field.minLength) errors[field.id] = `Enter at least ${field.minLength} characters.`;
      else if (field.maxLength && text.length > field.maxLength) errors[field.id] = `Enter no more than ${field.maxLength} characters.`;
      else if (field.pattern) { try { if (!new RegExp(field.pattern).test(text)) errors[field.id] = field.patternMessage || "This value is not in the expected format."; } catch { /* an invalid pattern is ignored at runtime */ } }
    }
    if (field.type === "Email" && !errors[field.id] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) errors[field.id] = "Enter a valid email address.";
  }
  return errors;
}

/**
 * Next button. Order of work:
 *   1. field validation (validateScreen)
 *   2. the screen's own API call, if configured, which can fill later fields
 *   3. the flow API, which runs the Rule Engine and returns the next Screen ID
 */
async function submitRuntimeStep(event) {
  event.preventDefault();
  if (runtime.busy) return;
  const screen = screenById(runtime.screenId);
  for (const field of screen.fields) if (!E.matchGroup(field.visibleWhen, runtime.values)) delete runtime.values[field.id];
  const errors = validateScreen(screen);
  runtime.formError = "";
  if (Object.keys(errors).length) { runtime.errors = errors; renderJourneyStep(); notify("Check the highlighted fields before continuing."); return; }
  runtime.busy = true;
  $("#runtimeNext").disabled = true;
  try {
    // 1. Screen API (e.g. vehicle lookup) — fills fields for the next screens.
    let apiNextScreenId = null;
    if (screen.api?.enabled && screen.api.url) {
      setApiState("loading", `CALLING ${screen.api.method} ${screen.api.url.split("?")[0]}`);
      const response = await callScreenApi(screen, runtime.values);
      runtime.apiLog.push({ screenId: screen.id, method: response.method, url: response.url, status: response.status, source: response.source });
      if (!response.ok) {
        setApiState("idle", `API ERROR · ${response.status || "NETWORK"}`);
        runtime.formError = `We could not complete the lookup (${response.status || "network error"}): ${response.body?.error || "please try again."}`;
        renderJourneyStep(); return;
      }
      Object.assign(runtime.values, applyApiMapping(screen, response));
      apiNextScreenId = response.body?.nextScreenId || null;
    }
    // 2. Flow API — runs the rule engine for this screen and decides the next screen.
    setApiState("loading", "CALLING FLOW API");
    const payload = { screenId: screen.id, values: runtime.values, rules: product.rules, screens: moduleScreens(runtime.moduleId).map((entry) => ({ id: entry.id, visibleWhen: entry.visibleWhen })), apiNextScreenId, configuredNextScreenId: screen.nextScreenId || null };
    const response = await callService("/api/flow/next", payload, E.flowNext);
    setApiState("idle", `${apiMode === "server" ? "PYTHON" : "LOCAL"} FLOW API · ${response.status || 200}`);
    const evaluation = response.evaluation;
    runtime.evaluation = evaluation;
    Object.assign(runtime.values, evaluation.setValues);
    if (evaluation.blocked) { renderBlocked(evaluation.blockMessage, evaluation.matched); return; }
    const ruleErrors = Object.entries(evaluation.errors);
    if (ruleErrors.length) {
      const onScreen = new Set(visibleFields(screen).map((field) => field.id));
      runtime.errors = Object.fromEntries(ruleErrors.filter(([key]) => onScreen.has(key)));
      runtime.formError = ruleErrors.filter(([key]) => !onScreen.has(key)).map(([, message]) => message).join(" ");
      renderJourneyStep(); notify("A business rule needs a change before continuing."); return;
    }
    runtime.history.push(screen.id);
    runtime.errors = {};
    runtime.screenId = response.nextScreenId;
    if (!runtime.screenId) runtime.complete = true;
    renderJourneyStep();
  } finally {
    runtime.busy = false;
  }
}

const displayValue = (value) => (Array.isArray(value) ? value.join(", ") : value === true ? "Yes" : value === false ? "No" : String(value));

/** Final summary: asks the rating API for the premium and shows the decision trace. */
async function renderQuote(screen) {
  runtime.complete = true;
  setProgress(screen);
  if (runtimeModule().outcome !== "quote") { renderConfirmation(screen); return; }
  const body = $("#journeyBody");
  body.innerHTML = `<p class="muted-copy">Calculating your quote…</p>`;
  setApiState("loading", "CALLING RATING API");
  const { evaluation, quote } = await callService("/api/rating/quote", { rules: product.rules, values: runtime.values, rating: product.rating }, (payload) => {
    const result = E.evaluateRules(payload.rules, payload.values, { final: true });
    return { evaluation: result, quote: E.calculatePremium(payload.rating, result.values, result) };
  });
  setApiState("idle", `${apiMode === "server" ? "PYTHON" : "LOCAL"} RATING API · 200`);
  lastQuote = quote;
  const answered = moduleScreens(runtime.moduleId).flatMap((entry) => entry.fields).filter((field) => !E.isEmpty(runtime.values[field.id]));
  body.innerHTML = `<div class="quote-success">✓ Your details are ready</div><h2>${escapeHtml(screen?.name || "Your cover estimate")}</h2><p>${escapeHtml(screen?.description || "Based on your answers.")}</p>
    <div class="quote-result"><span>ESTIMATED ANNUAL PREMIUM</span><strong>${money(quote.premium)}</strong>
      <div class="quote-breakdown"><span>Sum insured</span><strong>${money(quote.insured)}</strong></div>
      <div class="quote-breakdown"><span>Rate${quote.rateOverridden ? " (set by rule)" : ""}</span><strong>${quote.ratePercent}%</strong></div>
      <div class="quote-breakdown"><span>Base premium</span><strong>${money(quote.base)}</strong></div>
      <div class="quote-breakdown"><span>Rule factor</span><strong>${Number(quote.factors).toFixed(2)}×</strong></div>
      ${quote.fees.map((fee) => `<div class="quote-breakdown"><span>${escapeHtml(fee.label)}</span><strong>${money(fee.amount)}</strong></div>`).join("")}
      <div class="quote-breakdown"><span>Risk status</span><strong>${escapeHtml(prettyStatus(evaluation.riskStatus))}</strong></div></div>
    <div class="matched-rules"><strong>Decision trace · ${evaluation.matched.length} matched</strong>${evaluation.matched.length ? evaluation.matched.map((rule) => `<span class="matched-rule-chip">${escapeHtml(rule.id)} · ${escapeHtml(rule.name)}</span>`).join("") : `<span class="matched-rule-chip">No additional factors applied</span>`}</div>
    <details class="sw-answers"><summary>Your answers (${answered.length}) · API calls (${runtime.apiLog.length})</summary><dl>${answered.map((field) => `<dt>${escapeHtml(field.label)}</dt><dd>${escapeHtml(displayValue(runtime.values[field.id]))}</dd>`).join("")}</dl>${runtime.apiLog.map((call) => `<code>${escapeHtml(call.screenId)} · ${escapeHtml(call.method)} ${escapeHtml(call.url)} → ${call.status} (${escapeHtml(call.source)})</code>`).join("")}</details>
    <div class="runtime-actions">${runtime.history.length ? '<button class="runtime-back" id="quoteBack">← Back</button>' : '<button class="runtime-back" id="restartJourney">Start again</button>'}<button class="button button-primary runtime-next" id="finishJourney">Finish <span class="button-arrow">✓</span></button></div>`;
  $("#quoteBack")?.addEventListener("click", () => { runtime.complete = false; runtime.screenId = runtime.history.pop(); renderJourneyStep(); });
  $("#restartJourney")?.addEventListener("click", () => startModule(runtime.moduleId));
  $("#finishJourney").addEventListener("click", closeJourney);
  renderRating();
}

/** End of a module that does not produce a quote (e.g. a claim): reference number, routing and answers. */
function renderConfirmation(screen) {
  const evaluation = E.evaluateRules(product.rules, runtime.values, { final: true });
  const reference = `${runtime.moduleId}-${String(Date.now()).slice(-6)}`;
  const answered = moduleScreens(runtime.moduleId).flatMap((entry) => entry.fields).filter((field) => !E.isEmpty(runtime.values[field.id]));
  $("#journeyBody").innerHTML = `<div class="quote-success">✓ Submitted</div><h2>${escapeHtml(screen?.name || "Thank you")}</h2><p>${escapeHtml(screen?.description || "We have your details.")}</p>
    <div class="quote-result"><span>YOUR REFERENCE</span><strong>${escapeHtml(reference)}</strong>
      <div class="quote-breakdown"><span>Routing</span><strong>${escapeHtml(evaluation.riskStatus === "standard" ? "Standard handling" : evaluation.riskStatus.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))}</strong></div></div>
    <div class="matched-rules"><strong>Decision trace · ${evaluation.matched.length} matched</strong>${evaluation.matched.length ? evaluation.matched.map((rule) => `<span class="matched-rule-chip">${escapeHtml(rule.id)} · ${escapeHtml(rule.name)}</span>`).join("") : `<span class="matched-rule-chip">No rules matched</span>`}</div>
    <details class="sw-answers"><summary>Your answers (${answered.length})</summary><dl>${answered.map((field) => `<dt>${escapeHtml(field.label)}</dt><dd>${escapeHtml(displayValue(runtime.values[field.id]))}</dd>`).join("")}</dl></details>
    <div class="runtime-actions"><button class="runtime-back" id="confirmBack">← Back</button><button class="button button-primary runtime-next" id="finishJourney">Finish <span class="button-arrow">✓</span></button></div>`;
  $("#confirmBack").addEventListener("click", () => { runtime.complete = false; runtime.screenId = runtime.history.pop() || runtime.screenId; renderJourneyStep(); });
  $("#finishJourney").addEventListener("click", closeJourney);
  setApiState("idle");
}

function renderBlocked(message, matched) {
  $("#journeyBody").innerHTML = `<div class="quote-success">Decision review</div><h2>We need to review this application</h2><p>${escapeHtml(message)}</p><div class="matched-rules"><strong>Matched rules</strong>${matched.map((rule) => `<span class="matched-rule-chip">${escapeHtml(rule.id)} · ${escapeHtml(rule.name)}</span>`).join("")}</div><div class="runtime-actions"><button class="runtime-back" id="blockedBack">← Change my answers</button><button class="button button-primary runtime-next" id="finishJourney">Close</button></div>`;
  $("#blockedBack").addEventListener("click", renderJourneyStep); $("#finishJourney").addEventListener("click", closeJourney);
}

/* ---------------- Import / export, navigation, dialogs ---------------- */

function exportProduct() {
  const blob = new Blob([JSON.stringify(product, null, 2)], { type: "application/json" });
  const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `${slugify(product.productName).toLowerCase()}.json`; link.click(); URL.revokeObjectURL(link.href); notify("Product configuration exported.");
}

function importProduct(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const imported = JSON.parse(reader.result);
      if (!Array.isArray(imported.screens) || !Array.isArray(imported.rules)) throw new Error("Missing screens or rules");
      product = normalizeProduct({ ...imported, productName: product.productName, productId: currentProductId });
      selectedModuleId = product.modules[0]?.id; selectedScreenId = moduleScreens()[0]?.id; selectedFieldId = moduleScreens()[0]?.fields[0]?.id || null;
      persist(); renderAll(); notify(`Configuration imported into ${product.productName}.`);
    } catch (error) { notify(`Could not import configuration: ${error.message}`); }
  };
  reader.readAsText(file);
}

/** Open a page. In client mode, modules that were not shared are refused with an explanation. */
function navigate(view) {
  if (!VIEWS.includes(view)) return;
  if (product.activeRole === "client" && !clientCanOpen(view)) {
    notify(["products", "access"].includes(view) ? "Only the admin manages products and client access." : "This module is not shared with the client. Turn it on in Client access.");
    return;
  }
  if (view !== "screens" && inspectorOpen) { inspectorOpen = false; selectedFieldId = null; renderInspector(); }
  currentView = view; renderView();
  if (view === "screens") renderModuleBar(); // Module / Process masters may have changed
  if (view === "plans") loadApplications();
  if (view === "dashboard") loadDashboard();
  if (view === "rules") window.RR?.show();
  if (view === "rating") window.RR?.productBand();
  if (view === "data" && !masterEdit) loadMasters().then(renderReferenceLists); // other products may have changed them
}

/** Switch between Admin (full access) and Client preview (only shared modules). */
function changeRole(role) {
  product.activeRole = role;
  currentView = role === "client" ? "client" : "products";
  notify(role === "client" ? "Client preview: you now see only the modules shared in Client access." : "Back in admin mode with full access.");
  persist(); renderAll();
}

async function addDocumentTemplate() {
  const name = await askText({ title: "New document template", label: "Template name", placeholder: "e.g. Policy schedule, Welcome letter", confirmLabel: "Create template",
    validate: (text) => product.documentTemplates.some((doc) => sameText(doc.name, text)) ? "A template with this name already exists." : "" });
  if (!name) return;
  const number = product.documentTemplates.length + 1;
  product.documentTemplates.push({ id: `DOC-${pad(number)}`, name: name.trim(), type: "Product document", status: "Active", fields: ["Customer details", "Product values"] });
  persist(); renderDocuments(); notify("Document template created.");
}

function openProductDialog() {
  if (storageMode === "browser") { notify("Start python3 server.py to create more products in PostgreSQL."); return; }
  $("#productDialogOverlay").classList.remove("hidden");
  $("#newProductName").value = "";
  $("#newProductCategory").innerHTML = lobOptionsHtml("");
  setText("#newProductCategoryError", "");
  setText("#copySourceName", product.productName);
  $('input[name="startFrom"][value="blank"]').checked = true;
  $("#newProductName").focus();
}

/** "New product" dialog. Start with: an empty product, the motor example, or a copy of the open product. */
async function submitProductDialog(event) {
  event.preventDefault();
  const name = $("#newProductName").value.trim();
  if (!name) return;
  const lob = lobOf($("#newProductCategory").value);
  if (!lob) { setText("#newProductCategoryError", "Choose the line of business (what this product insures). Customers browse the storefront by it."); $("#newProductCategory").focus(); return; }
  const category = lob.description;
  const template = $('input[name="startFrom"]:checked')?.value || "blank";
  const configuration = template === "sample" ? { ...structuredClone(DEFAULT_PRODUCT), productName: name } : template === "duplicate" ? { ...structuredClone(product), productName: name } : blankProduct(name, category);
  configuration.storefront = { ...(configuration.storefront || {}), lob: lob.code, category };
  for (const mapping of configuration.screenMappings) mapping.product = name;
  try {
    if ($(".draft-pill").textContent.includes("Unsaved")) await saveCurrentProduct();
    const record = await createProduct(name, configuration);
    $("#productDialogOverlay").classList.add("hidden");
    await loadProductRecord(record.id);
    navigate("screens");
    notify(`${name} created as ${record.id}.`);
  } catch (error) { showApiError(error); }
}

/* ---------------- Edit a product's details (All products → pencil) ---------------- */

let productEditId = null;

async function openProductEdit(productId) {
  productEditId = productId;
  try {
    const record = productId === currentProductId ? { name: product.productName, configuration: product } : await apiRequest(`/api/products/${encodeURIComponent(productId)}`);
    const store = record.configuration.storefront || {};
    $("#editProductName").value = record.name;
    $("#editProductLob").innerHTML = lobOptionsHtml(store.lob || lobItems().find((item) => sameText(item.description, store.category))?.code || "");
    $("#editProductTagline").value = store.tagline || "";
    setText("#editProductId", productId);
    setText("#editProductError", "");
    $("#productEditOverlay").classList.remove("hidden");
    $("#editProductName").focus();
  } catch (error) { showApiError(error); }
}

async function submitProductEdit(event) {
  event.preventDefault();
  const id = productEditId;
  const name = $("#editProductName").value.replace(/\s+/g, " ").trim();
  const lob = lobOf($("#editProductLob").value);
  const tagline = $("#editProductTagline").value.trim();
  const fail = (text, focus) => { setText("#editProductError", text); $(focus).focus(); };
  if (!name) return fail("Give the product a name.", "#editProductName");
  if (productRecords.some((record) => record.id !== id && sameText(record.name, name))) return fail(`Another product is already called ${name}.`, "#editProductName");
  if (!lob) return fail("Choose the line of business.", "#editProductLob");
  const button = $("#productEditForm [type=submit]"); button.disabled = true;
  try {
    if (id === currentProductId) {
      product.productName = name;
      product.storefront = { ...product.storefront, lob: lob.code, category: lob.description, tagline };
      for (const mapping of product.screenMappings) mapping.product = name; // the product's own channel mappings carry its name
      await saveCurrentProduct();
      renderAll();
    } else {
      const record = await apiRequest(`/api/products/${encodeURIComponent(id)}`);
      const configuration = { ...record.configuration, references: undefined, screenMappings: (record.configuration.screenMappings || []).map((mapping) => ({ ...mapping, product: name })), storefront: { ...(record.configuration.storefront || {}), lob: lob.code, category: lob.description, tagline } };
      const saved = await apiRequest(`/api/products/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ name, configuration }) });
      const index = productRecords.findIndex((entry) => entry.id === id);
      if (index >= 0) productRecords[index] = recordSummary(saved);
      renderPortfolio();
    }
    $("#productEditOverlay").classList.add("hidden");
    notify(`${name} saved.`);
  } catch (error) { setText("#editProductError", error.message); }
  finally { button.disabled = false; }
}

/* ---------------- Wiring ---------------- */
$("#productEditForm").addEventListener("submit", submitProductEdit);
$$("[data-close-product-edit]").forEach((button) => button.addEventListener("click", () => $("#productEditOverlay").classList.add("hidden")));

$("#screenName").addEventListener("input", (event) => { selectedScreen().name = event.target.value; persist(); renderScreenList(); const title = $(".sw-canvas-heading h3"); if (title) title.textContent = event.target.value || "Untitled screen"; });
$("#addScreenButton").addEventListener("click", addScreen);
$("#addFieldButton")?.addEventListener("click", () => addField("Text"));
$("#duplicateScreenButton")?.addEventListener("click", duplicateSelectedScreen);
$("#screenSettingsButton").addEventListener("click", () => { selectedFieldId = null; inspectorTab = "screen"; inspectorOpen = true; renderScreenEditor(); });
$("#columnsStepper").addEventListener("click", (event) => { const button = event.target.closest("[data-columns-step]"); if (!button || button.disabled) return; const screen = selectedScreen(); screen.columns = clampColumns(screen.columns + Number(button.dataset.columnsStep)); persist(); renderScreenList(); renderScreenEditor(); });
$$("[data-kind]").forEach((button) => button.addEventListener("click", () => { const screen = selectedScreen(); if (screen.kind === button.dataset.kind) return; screen.kind = button.dataset.kind; if (screen.kind === "summary") selectedFieldId = null; persist(); renderScreenList(); renderScreenEditor(); }));
$("#addRuleButton").addEventListener("click", addRule);
$("#runRuleTest").addEventListener("click", runRuleTest);
$("#resetRuleTest").addEventListener("click", () => { $("#ruleTestInput").value = JSON.stringify(sampleValues(), null, 2); });
$("#ratingValueField").addEventListener("change", (event) => { product.rating.valueField = event.target.value; persist(); renderRating(); });
$("#refreshApplications").addEventListener("click", loadApplications);
function setStoreLob(code) {
  const lob = lobOf(code);
  if (!lob) return;
  product.storefront.lob = lob.code;
  product.storefront.category = lob.description;
  const record = productRecords.find((entry) => entry.id === currentProductId);
  if (record) { record.category = lob.description; record.lob = lob.code; }
  persist(); renderPlans(); renderPortfolio();
}
$("#storeCategory").addEventListener("change", (event) => setStoreLob(event.target.value));
$("#newProductCategory").addEventListener("change", () => setText("#newProductCategoryError", ""));
$$("[data-edit-lob]").forEach((button) => button.addEventListener("click", openLobEditor));
$("#storeTagline").addEventListener("change", (event) => { product.storefront.tagline = event.target.value.trim(); persist(); });
$("#addAddonButton").addEventListener("click", async () => {
  const label = await askText({ title: "New add-on", message: "An optional extra the customer can switch on at the quote step, e.g. Windscreen cover.", label: "Add-on name", placeholder: "e.g. Windscreen cover", confirmLabel: "Add add-on",
    validate: (text) => product.rating.addons.some((addon) => sameText(addon.label, text) || addon.id === slugify(text).toLowerCase()) ? "An add-on with this name already exists." : "" });
  if (!label) return;
  product.rating.addons.push({ id: slugify(label).toLowerCase(), label, description: "", amount: 0 });
  persist(); renderPlans(); renderOverview();
  $(".sw-addon-row:last-child [data-addon=amount]")?.focus();
});
$("#addPlanButton").addEventListener("click", async () => {
  const insurer = await askText({ title: "New plan", message: "A plan is one insurer's offer. Customers compare all plans on the quote page.", label: "Insurer name", placeholder: "e.g. Kestrel General", confirmLabel: "Add plan" });
  if (!insurer) return;
  const newId = nextPlanId(); openPlans.add(newId);
  product.plans.push({ id: newId, insurer, name: "Standard", badge: "", stars: 0, factor: 1, baseRate: "", minimumPremium: "", highlights: [], included: [], eligibleWhen: emptyGroup(), declineMessage: "" });
  persist(); renderPlans(); renderOverview();
  $(".sw-plan-card:last-child [data-plan=name]")?.select();
});
$("#ratingCurrency").addEventListener("change", (event) => { product.rating.currency = event.target.value; persist(); renderRating(); renderOverview(); notify(`Prices now show in ${CURRENCIES[event.target.value][1]}.`); });
$("#ratingBaseRate").addEventListener("change", (event) => { product.rating.baseRate = Number(event.target.value) || 0; persist(); renderRating(); renderOverview(); });
$("#ratingMinimum").addEventListener("change", (event) => { product.rating.minimumPremium = Number(event.target.value) || 0; persist(); renderRating(); });
$("#addFeeButton").addEventListener("click", () => { const field = allFields()[0]; if (!field) { notify("Add a field first."); return; } product.rating.fees.push({ label: "New fee", field: field.id, operator: "isNotEmpty", value: "", amount: 10 }); persist(); renderRating(); });
$("#previewButton").addEventListener("click", openJourney);
$("#saveProductButton").addEventListener("click", async () => { try { await saveCurrentProduct(); notify(storageMode === "browser" ? "Saved in this browser." : `${product.productName} saved to PostgreSQL.`); } catch (error) { showApiError(error); } });
$("#productSelect").addEventListener("change", (event) => selectProduct(event.target.value));
$("#newProductButton").addEventListener("click", openProductDialog);
$("#refreshProductsButton")?.addEventListener("click", () => refreshProducts().then(() => notify("Product list refreshed.")).catch(showApiError));
$("#productDialogForm").addEventListener("submit", submitProductDialog);
$("#cancelProductDialog").addEventListener("click", () => $("#productDialogOverlay").classList.add("hidden"));
$("#productDialogOverlay").addEventListener("click", (event) => { if (event.target === $("#productDialogOverlay")) $("#productDialogOverlay").classList.add("hidden"); });
/* Account menu (top right): view switch, client access, download / load JSON. */
const toggleAccountMenu = (open) => {
  const show = open ?? $("#accountDropdown").classList.contains("hidden");
  $("#accountDropdown").classList.toggle("hidden", !show);
  $("#accountButton").setAttribute("aria-expanded", String(show));
};
$("#accountButton").addEventListener("click", (event) => { event.stopPropagation(); toggleAccountMenu(); });
document.addEventListener("click", (event) => { if (!event.target.closest(".account-menu")) toggleAccountMenu(false); });
$$("[data-menu]").forEach((item) => item.addEventListener("click", () => {
  toggleAccountMenu(false);
  const action = item.dataset.menu;
  if (action === "admin" || action === "client") { if (product.activeRole !== action) changeRole(action); }
  else if (action === "access") { if (product.activeRole === "client") changeRole("admin"); navigate("access"); }
  else if (action === "export") exportProduct();
  else if (action === "import") $("#importFile").click();
}));
$("#swInspectorModal").addEventListener("mousedown", (event) => { if (event.target.id === "swInspectorModal") closeInspector(); });
$("#exitClientMode").addEventListener("click", () => changeRole("admin"));
$("#overviewCustomerPreview")?.addEventListener("click", openJourney);
$("#openClientBuilder").addEventListener("click", () => {
  if (!product.access.screens) { notify("Screen Wizard access has not been granted to this client."); return; }
  changeRole("client");
});
$("#addMappingButton").addEventListener("click", () => openFlowEditor(""));
$("#smapModule").addEventListener("change", (event) => { smapFilter.module = event.target.value; smapFilter.process = ""; renderScreenMappings(); });
$("#smapProcess").addEventListener("change", (event) => { smapFilter.process = event.target.value; renderScreenMappings(); });
$("#smapProduct").addEventListener("change", (event) => selectProduct(event.target.value));
$("#smapSearch").addEventListener("input", (event) => { smapFilter.search = event.target.value; const at = event.target.selectionStart; renderScreenMappings(); $("#smapSearch").focus(); $("#smapSearch").setSelectionRange(at, at); });
$("#smapClear").addEventListener("click", () => { smapFilter = { module: "", process: "", search: "" }; renderScreenMappings(); });
$("#smapModal").addEventListener("click", (event) => { if (event.target.id === "smapModal") closeFlowEditor(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && smapDraft && !$("#smapModal").classList.contains("hidden")) closeFlowEditor(); });
$("#addTemplateButton").addEventListener("click", addDocumentTemplate);
$("#closeJourneyButton").addEventListener("click", closeJourney);
$("#journeyOverlay").addEventListener("click", (event) => { if (event.target === $("#journeyOverlay")) closeJourney(); });
$("#importFile").addEventListener("change", (event) => { if (event.target.files[0]) importProduct(event.target.files[0]); event.target.value = ""; });
$("#copyLinkButton").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#journeyLink").textContent); notify("Journey link copied."); }
  catch { notify("Copy is not available in this browser context."); }
});
$("#inviteButton")?.addEventListener("click", () => {
  const email = $("#clientEmail").value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { notify("Enter a valid client email address."); return; }
  if (product.members.some((member) => member.email.toLowerCase() === email.toLowerCase())) { notify("This email already has workspace access."); return; }
  const initials = email.split("@")[0].split(/[._-]/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  product.members.push({ name: email.split("@")[0].replace(/[._-]/g, " "), email, role: "Client editor", initials, kind: "client" });
  persist(); renderAccess(); $("#clientEmail").value = ""; notify(`Client access prepared for ${email}.`);
});
$("#referenceSearch")?.addEventListener("input", applyReferenceSearch);
$$("[data-dash-scope]").forEach((button) => button.addEventListener("click", () => { dash.scope = button.dataset.dashScope; loadDashboard(); }));
$("#dashRefresh")?.addEventListener("click", loadDashboard);
$("#dashboardContent")?.addEventListener("click", (event) => { if (event.target.closest("[data-dash-retry]")) loadDashboard(); });
$$("[data-device]").forEach((button) => button.addEventListener("click", () => { previewDevice = button.dataset.device; renderCanvas(); }));
$("#productSearch")?.addEventListener("input", renderPortfolio);
$("#productLobFilter")?.addEventListener("change", renderPortfolio);
$("#addReferenceButton").addEventListener("click", () => {
  if (storageMode === "browser") { notify("Start python3 server.py to add masters."); return; }
  masterEdit = { id: "", code: "", name: "", description: "", productIds: [], parentId: "", system: "", status: "active", items: [{ code: "", description: "", parent: "" }] };
  masterNotice = null; masterFilter = "all"; masterSelected = "";
  renderReferenceLists(); $("[data-master-editor] [data-mx=code]")?.focus();
});
$("#masterStatusFilter").addEventListener("change", (event) => { masterStatus = event.target.value; masterPage = 0; renderReferenceLists(); });
$("#masterProductFilter").addEventListener("change", (event) => { masterFilter = event.target.value; masterPage = 0; renderReferenceLists(); });
$("#masterFilterReset").addEventListener("click", () => { masterStatus = "all"; masterFilter = "all"; masterPage = 0; $("#referenceSearch").value = ""; renderReferenceLists(); });
$("#referenceLists").addEventListener("click", (event) => {
  const toggle = event.target.closest("[data-master-status]");
  if (!toggle) return;
  event.stopPropagation();
  setMasterStatus(toggle.dataset.masterStatus);
}, true);
for (const [id, key] of [["screenAccessToggle", "screens"], ["ruleAccessToggle", "rules"], ["ratingAccessToggle", "rating"]]) $(`#${id}`).addEventListener("change", (event) => { product.access[key] = event.target.checked; persist(); renderClientWorkspace(); renderView(); });
$$("[data-view]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.view)));
document.addEventListener("keydown", (event) => {
  const typing = event.target.closest?.("input, textarea, select, [contenteditable]");
  if (!typing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && lastUndo) { event.preventDefault(); lastUndo(); return; }
  if (!typing && (event.key === "Delete" || event.key === "Backspace") && selectedFieldId && currentView === "screens" && $("#journeyOverlay").classList.contains("hidden")) { event.preventDefault(); deleteField(selectedFieldId); return; }
  if (event.key !== "Escape") return;
  if (!$("#masterModal").classList.contains("hidden") && !$(".app-dialog")) { if (masterEdit) closeMasterEditor(); else { masterSelected = ""; masterNotice = null; renderReferenceLists(); } return; }
  if (!$("#productEditOverlay").classList.contains("hidden")) { $("#productEditOverlay").classList.add("hidden"); return; }
  if (inspectorOpen && !$(".app-dialog")) { closeInspector(); return; }
  if (!$("#journeyOverlay").classList.contains("hidden")) closeJourney();
  toggleAccountMenu(false);
  $("#productDialogOverlay").classList.add("hidden");
});
window.addEventListener("beforeunload", (event) => { if ($(".draft-pill").textContent.includes("Unsaved")) { event.preventDefault(); event.returnValue = ""; } });

renderPalette();
renderAll();
initializeApp();
