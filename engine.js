/*
 * Policy engine for the browser (window.PolicyEngine). server.py runs the Python port in rule_engine.py; keep both in step.
 * Pure functions only: no DOM, no storage. Everything is driven by the product configuration.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PolicyEngine = api;
})(typeof self !== "undefined" ? self : this, function () {
  const OPERATORS = [
    { value: "equals", label: "equals", symbol: "=" },
    { value: "notEquals", label: "does not equal", symbol: "≠" },
    { value: "greater", label: "greater than", symbol: ">" },
    { value: "greaterEqual", label: "at least", symbol: "≥" },
    { value: "less", label: "less than", symbol: "<" },
    { value: "lessEqual", label: "at most", symbol: "≤" },
    { value: "contains", label: "contains", symbol: "contains" },
    { value: "in", label: "is one of (a,b,c)", symbol: "in" },
    { value: "isEmpty", label: "is empty", symbol: "is empty" },
    { value: "isNotEmpty", label: "has a value", symbol: "has a value" },
  ];

  const ACTIONS = [
    { value: "multiply", label: "Multiply premium by", needsTarget: false },
    { value: "setRate", label: "Set base rate (%) to", needsTarget: false },
    { value: "setValue", label: "Set field value", needsTarget: true },
    { value: "validate", label: "Show validation error", needsTarget: true },
    { value: "set", label: "Set risk status to", needsTarget: false },
    { value: "route", label: "Route to screen", needsTarget: false },
    { value: "block", label: "Stop journey with message", needsTarget: false },
  ];

  const isEmpty = (value) => value === undefined || value === null || value === "" || value === false || (Array.isArray(value) && value.length === 0);

  function compare(actual, operator, expected) {
    if (operator === "isEmpty") return isEmpty(actual);
    if (operator === "isNotEmpty") return !isEmpty(actual);
    if (Array.isArray(actual)) {
      const list = actual.map((item) => String(item).trim().toLowerCase());
      const wanted = String(expected ?? "").trim().toLowerCase();
      if (operator === "notEquals") return !list.includes(wanted);
      if (operator === "in") return wanted.split(",").map((item) => item.trim()).some((item) => list.includes(item));
      return list.includes(wanted);
    }
    if (["greater", "greaterEqual", "less", "lessEqual"].includes(operator)) {
      if (isEmpty(actual)) return false;
      const left = Number(actual);
      const right = Number(expected);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
      if (operator === "greater") return left > right;
      if (operator === "greaterEqual") return left >= right;
      if (operator === "less") return left < right;
      return left <= right;
    }
    const left = String(actual ?? "").trim().toLowerCase();
    const right = String(expected ?? "").trim().toLowerCase();
    if (operator === "notEquals") return left !== right;
    if (operator === "contains") return left.includes(right);
    if (operator === "in") return right.split(",").map((item) => item.trim()).includes(left);
    return left === right;
  }

  /** A condition group is { logic: "all" | "any", conditions: [{ field, operator, value }] }. Empty = always true. */
  function matchGroup(group, values) {
    const conditions = (group?.conditions || []).filter((condition) => condition && condition.field);
    if (!conditions.length) return true;
    const results = conditions.map((condition) => compare(values?.[condition.field], condition.operator, condition.value));
    return group.logic === "any" ? results.some(Boolean) : results.every(Boolean);
  }

  /**
   * Run rules top to bottom. A rule with a dependency only runs after its parent matched.
   * options.screenId: when set, rules scoped to a different screen are skipped.
   * options.final: ignore scope (used for the final quote, when every answer is known).
   */
  function evaluateRules(rules, values, options = {}) {
    const working = { ...(values || {}) };
    const result = { matched: [], trace: [], factors: 1, rate: null, riskStatus: "standard", blocked: false, blockMessage: "", route: "", setValues: {}, errors: {} };
    for (const rule of rules || []) {
      const entry = { id: rule.id, name: rule.name };
      if (!rule.enabled) { result.trace.push({ ...entry, status: "off" }); continue; }
      if (!options.final && options.screenId && rule.scope && rule.scope !== "any" && rule.scope !== options.screenId) { result.trace.push({ ...entry, status: "out_of_scope" }); continue; }
      if (rule.dependency && !result.matched.some((match) => match.id === rule.dependency)) { result.trace.push({ ...entry, status: "waiting", detail: `Needs ${rule.dependency}` }); continue; }
      if (!matchGroup(rule, working)) { result.trace.push({ ...entry, status: "no_match" }); continue; }
      result.matched.push(entry);
      result.trace.push({ ...entry, status: "matched" });
      const value = rule.actionValue;
      switch (rule.action) {
        case "multiply": result.factors *= Number(value) || 1; break;
        case "setRate": if (Number.isFinite(Number(value))) result.rate = Number(value); break;
        case "setValue": if (rule.target) { working[rule.target] = value; result.setValues[rule.target] = value; } break;
        case "validate": if (!options.final) result.errors[rule.target || rule.conditions?.[0]?.field || "_form"] = String(value || `${rule.name} failed`); break;
        case "set": result.riskStatus = String(value || "standard"); break;
        case "route": if (!options.final) result.route = String(value || ""); break;
        case "block": if (!options.final) { result.blocked = true; result.blockMessage = String(value || "This application needs a manual review."); } break;
        default: break;
      }
    }
    result.values = working;
    return result;
  }

  /** rating: { valueField, baseRate (percent), minimumPremium, fees: [{ label, field, operator, value, amount }] } */
  function calculatePremium(rating, values, evaluation) {
    const config = rating || {};
    const insured = Number(values?.[config.valueField] || 0) || 0;
    const ratePercent = evaluation?.rate ?? Number(config.baseRate || 0);
    const factors = evaluation?.factors ?? 1;
    const base = insured * (ratePercent / 100);
    const fees = (config.fees || []).filter((fee) => fee.field && compare(values?.[fee.field], fee.operator || "equals", fee.value)).map((fee) => ({ label: fee.label || fee.field, amount: Number(fee.amount) || 0 }));
    const feeTotal = fees.reduce((sum, fee) => sum + fee.amount, 0);
    const premium = Math.max(base * factors + feeTotal, Number(config.minimumPremium || 0));
    return { insured, ratePercent, rateOverridden: evaluation?.rate !== null && evaluation?.rate !== undefined, base, factors, fees, feeTotal, premium };
  }

  /**
   * Quote every plan of a product (the comparison page of the storefront).
   * payload: { rules, rating, plans, values, addons: [chosen add-on ids], productName }
   *   rating.addons: [{ id, label, description, amount }]   optional extras, priced per year
   *   plans: [{ id, insurer, name, badge, stars, factor, baseRate, minimumPremium, highlights[], included[], eligibleWhen, declineMessage }]
   * Per plan: premium = max(value × (rule rate or plan rate or product rate)% × rule factors × plan factor + fees, minimum)
   *                     + chosen add-ons that the plan does not already include.
   * A plan whose "eligibleWhen" conditions do not match is returned with eligible: false and its reason.
   * With no plans configured, one standard plan priced from the Rating Engine alone is returned.
   */
  function quotePlans(payload) {
    const rating = payload?.rating || {};
    const evaluation = evaluateRules(payload?.rules, payload?.values, { final: true });
    const values = evaluation.values;
    const chosen = new Set(payload?.addons || []);
    const addons = (rating.addons || []).filter((addon) => addon && addon.id);
    const configured = (payload?.plans || []).filter((plan) => plan && plan.id);
    const plans = configured.length ? configured : [{ id: "STANDARD", insurer: payload?.productName || "Standard cover", name: "Standard plan", factor: 1, highlights: [], included: [] }];
    const blank = (value) => value === "" || value === null || value === undefined;
    const results = plans.map((plan) => {
      const eligible = matchGroup(plan.eligibleWhen, values);
      const planRating = { ...rating, baseRate: blank(plan.baseRate) ? rating.baseRate : plan.baseRate, minimumPremium: blank(plan.minimumPremium) ? rating.minimumPremium : plan.minimumPremium };
      const factor = Number(plan.factor) || 1;
      const quote = calculatePremium(planRating, values, { ...evaluation, factors: evaluation.factors * factor });
      const included = new Set(plan.included || []);
      const extras = addons.filter((addon) => chosen.has(addon.id)).map((addon) => ({ id: addon.id, label: addon.label || addon.id, amount: included.has(addon.id) ? 0 : Number(addon.amount) || 0, included: included.has(addon.id) }));
      const addonTotal = extras.reduce((sum, extra) => sum + extra.amount, 0);
      const premium = quote.premium + addonTotal;
      return {
        id: plan.id, insurer: plan.insurer || "", name: plan.name || "", badge: plan.badge || "", stars: Number(plan.stars) || 0,
        highlights: plan.highlights || [], included: [...included], planFactor: factor,
        eligible, reason: eligible ? "" : String(plan.declineMessage || "Not available for these answers."),
        quote, addons: extras, addonTotal, premium, monthly: premium / 12, covered: extras.filter((extra) => extra.included).length,
      };
    });
    const open = results.filter((plan) => plan.eligible);
    const lowest = open.reduce((best, plan) => (!best || plan.premium < best.premium ? plan : best), null);
    const bestMatch = open.reduce((best, plan) => (!best || plan.covered > best.covered || (plan.covered === best.covered && plan.premium < best.premium) ? plan : best), null);
    return { evaluation, plans: results, lowestId: lowest ? lowest.id : null, bestMatchId: bestMatch ? bestMatch.id : null };
  }

  /** Replace {{fieldKey}} tokens. encode=true URL-encodes each value. */
  function fillTemplate(template, values, encode) {
    return String(template || "").replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => {
      const value = values?.[key];
      const text = Array.isArray(value) ? value.join(",") : value ?? "";
      return encode ? encodeURIComponent(text) : String(text);
    });
  }

  const readPath = (object, path) => String(path || "").split(".").filter(Boolean).reduce((current, key) => (current == null ? undefined : current[key]), object);

  /** Decide the next screen: rule route > API response > configured next > next visible screen in order. */
  function resolveNextScreen(screens, currentId, values, preferred) {
    const list = screens || [];
    const visible = (screen) => matchGroup(screen.visibleWhen, values);
    for (const candidate of preferred || []) {
      if (!candidate || candidate === currentId) continue;
      const screen = list.find((entry) => entry.id === candidate);
      if (screen) return screen.id;
    }
    const index = list.findIndex((entry) => entry.id === currentId);
    for (let next = index + 1; next < list.length; next += 1) if (visible(list[next])) return list[next].id;
    return null;
  }

  /** Mock back-office services. Used by server.js, and by the browser when the server is not running. */
  function mockApi(path, params) {
    const hash = (text) => [...String(text)].reduce((sum, character) => (sum * 31 + character.charCodeAt(0)) >>> 0, 7);
    if (/\/mock\/vehicle$/.test(path)) {
      const registration = String(params?.registration || "").trim().toUpperCase();
      if (!registration) return { status: 400, body: { error: "registration is required" } };
      const catalogue = [["Toyota", "Corolla", "Sedan"], ["Honda", "Civic", "Hatchback"], ["Ford", "Ranger", "Utility"], ["Hyundai", "i30", "Hatchback"], ["Mazda", "CX-5", "SUV"], ["Tesla", "Model 3", "Sedan"]];
      const code = hash(registration);
      const [make, model, bodyType] = catalogue[code % catalogue.length];
      return { status: 200, body: { registration, found: true, make, model, bodyType, year: 2008 + (code % 17) } };
    }
    if (/\/mock\/postcode$/.test(path)) {
      const postcode = String(params?.postcode || "").trim();
      if (!/^\d{4}$/.test(postcode)) return { status: 400, body: { error: "postcode must be 4 digits" } };
      const known = { 2148: ["Blacktown", "NSW", "High"], 2000: ["Sydney", "NSW", "Medium"], 3000: ["Melbourne", "VIC", "Medium"], 4000: ["Brisbane", "QLD", "Low"] };
      const [suburb, state, riskZone] = known[postcode] || ["Regional area", "NSW", "Low"];
      return { status: 200, body: { postcode, suburb, state, riskZone } };
    }
    if (/\/mock\/pincode$/.test(path)) {
      const pincode = String(params?.pincode || "").trim();
      if (!/^\d{6}$/.test(pincode)) return { status: 400, body: { error: "pincode must be 6 digits" } };
      const known = { 400001: ["Mumbai", "Maharashtra", "Tier 1"], 110001: ["New Delhi", "Delhi", "Tier 1"], 560001: ["Bengaluru", "Karnataka", "Tier 1"], 600001: ["Chennai", "Tamil Nadu", "Tier 1"], 411001: ["Pune", "Maharashtra", "Tier 2"], 302001: ["Jaipur", "Rajasthan", "Tier 2"] };
      const [city, state, cityTier] = known[pincode] || ["Other city", "India", "Tier 3"];
      return { status: 200, body: { pincode, city, state, cityTier } };
    }
    return { status: 404, body: { error: `No mock service for ${path}` } };
  }

  /** The flow API: validate with rules for this screen, then say where to go next. */
  function flowNext(payload) {
    const evaluation = evaluateRules(payload.rules, payload.values, { screenId: payload.screenId });
    const values = evaluation.values;
    const nextScreenId = evaluation.blocked || Object.keys(evaluation.errors).length
      ? payload.screenId
      : resolveNextScreen(payload.screens, payload.screenId, values, [evaluation.route, payload.apiNextScreenId, payload.configuredNextScreenId]);
    return { status: 200, screenId: payload.screenId, nextScreenId, evaluation };
  }

  /* ---------- Split-box text inputs (Aadhaar 4-4-4, PAN 5-4-1, card 4-4-4-4) ----------
   * field.segments = [4, 4, 4]       one box per number, each takes that many characters
   * field.segmentChars = "digits" | "letters" | "any" (letters and digits)
   * field.segmentJoin = "" | " " | "-"  how the boxes are joined in the saved answer
   */
  const SEGMENT_STRIP = { digits: /[^0-9]/g, letters: /[^A-Za-z]/g, any: /[^A-Za-z0-9]/g };
  function segmentSpec(field) {
    if (!field || field.type !== "Text" || !field.segments) return null;
    const sizes = (Array.isArray(field.segments) ? field.segments : String(field.segments).split(/[^0-9]+/)).map(Number).filter((size) => size > 0 && size <= 20).slice(0, 8);
    if (sizes.length < 2) return null;
    const chars = SEGMENT_STRIP[field.segmentChars] ? field.segmentChars : "digits";
    return { sizes, chars, join: [" ", "-"].includes(field.segmentJoin) ? field.segmentJoin : "", total: sizes.reduce((sum, size) => sum + size, 0) };
  }
  const cleanSegment = (spec, text) => { const clean = String(text ?? "").replace(SEGMENT_STRIP[spec.chars], ""); return spec.chars === "digits" ? clean : clean.toUpperCase(); };
  /** The saved answer cut back into its boxes. */
  function segmentParts(field, value) {
    const spec = segmentSpec(field);
    if (!spec) return [];
    let rest = cleanSegment(spec, value);
    return spec.sizes.map((size) => { const part = rest.slice(0, size); rest = rest.slice(size); return part; });
  }
  function segmentError(field, value) {
    const spec = segmentSpec(field);
    if (!spec || isEmpty(value)) return "";
    const kind = spec.chars === "digits" ? "digits" : spec.chars === "letters" ? "letters" : "characters";
    const raw = String(value).split(spec.join || /(?!)/).join("");
    if (cleanSegment(spec, raw).length !== raw.replace(/\s|-/g, "").length) return `Use ${spec.chars === "digits" ? "numbers" : spec.chars === "letters" ? "letters" : "letters and numbers"} only.`;
    const parts = segmentParts(field, value);
    if (parts.some((part, index) => part.length !== spec.sizes[index])) return `Enter all ${spec.total} ${kind} (${spec.sizes.join("-")}).`;
    return "";
  }
  const escapeText = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  /** Boxes plus a hidden input that holds the joined answer (it carries the page's usual data attribute). */
  function segmentsHtml(field, value, { dataAttr, idPrefix = "", disabled = false, label = "" }) {
    const spec = segmentSpec(field);
    const parts = segmentParts(field, value);
    const key = escapeText(field.id);
    const mode = spec.chars === "digits" ? 'inputmode="numeric"' : 'autocapitalize="characters"';
    return `<div class="seg-input" data-seg-wrap="${key}" data-seg-chars="${spec.chars}" data-seg-join="${escapeText(spec.join)}" role="group" aria-label="${escapeText(label || field.label)}">${spec.sizes.map((size, index) => `${index ? `<span class="seg-sep" aria-hidden="true">${spec.join === "-" ? "–" : ""}</span>` : ""}<input type="text" ${index === 0 && idPrefix ? `id="${idPrefix}${key}"` : ""} class="seg-box" data-seg-index="${index}" maxlength="${size}" size="${size}" style="--seg:${size}" value="${escapeText(parts[index] || "")}" ${mode} autocomplete="off" aria-label="${escapeText(field.label)}, box ${index + 1} of ${spec.sizes.length} (${size})" ${disabled ? "disabled" : ""} />`).join("")}<input type="hidden" ${dataAttr}="${key}" value="${escapeText(isEmpty(value) ? "" : value)}" /></div>`;
  }
  /** Typing fills a box and jumps to the next, Backspace on an empty box goes back, paste spreads over the boxes. */
  function bindSegments(root) {
    for (const wrap of root.querySelectorAll("[data-seg-wrap]")) {
      const boxes = [...wrap.querySelectorAll(".seg-box")];
      const hidden = wrap.querySelector('input[type="hidden"]');
      const spec = { chars: wrap.dataset.segChars, join: wrap.dataset.segJoin || "" };
      const sync = () => {
        const parts = boxes.map((box) => box.value);
        hidden.value = parts.some(Boolean) ? parts.join(spec.join) : "";
        hidden.dispatchEvent(new Event("input", { bubbles: true }));
      };
      boxes.forEach((box, index) => {
        box.addEventListener("input", () => {
          const clean = cleanSegment(spec, box.value);
          if (clean !== box.value) box.value = clean.slice(0, box.maxLength);
          if (box.value.length >= box.maxLength && boxes[index + 1]) { boxes[index + 1].focus(); boxes[index + 1].select(); }
          sync();
        });
        box.addEventListener("keydown", (event) => {
          if (event.key === "Backspace" && !box.value && boxes[index - 1]) { event.preventDefault(); const previous = boxes[index - 1]; previous.focus(); previous.value = previous.value.slice(0, -1); sync(); }
          else if (event.key === "ArrowLeft" && box.selectionStart === 0 && boxes[index - 1]) boxes[index - 1].focus();
          else if (event.key === "ArrowRight" && box.selectionStart === box.value.length && boxes[index + 1]) boxes[index + 1].focus();
        });
        box.addEventListener("paste", (event) => {
          event.preventDefault();
          let rest = cleanSegment(spec, (event.clipboardData || window.clipboardData).getData("text"));
          for (let next = index; next < boxes.length && rest; next += 1) { boxes[next].value = rest.slice(0, boxes[next].maxLength); rest = rest.slice(boxes[next].maxLength); boxes[next].focus(); }
          sync();
        });
      });
    }
  }

  return { OPERATORS, ACTIONS, isEmpty, compare, matchGroup, evaluateRules, calculatePremium, quotePlans, fillTemplate, readPath, resolveNextScreen, mockApi, flowNext, segmentSpec, segmentParts, segmentError, segmentsHtml, bindSegments };
});
