# How Product Studio works

Read this before you give a demo. It explains what each part of the studio does, what happens behind the screen when a customer clicks **Next**, how the price is calculated, and where everything is saved. It ends with a 15-minute demo script and answers to questions a client is likely to ask.

- To **click through** the studio, see [USER_GUIDE.md](USER_GUIDE.md).
- To **build a product** step by step, see [BUILD_A_PRODUCT.md](BUILD_A_PRODUCT.md).

---

## Contents

1. [The idea in one minute](#1-the-idea-in-one-minute)
2. [The words you will use](#2-the-words-you-will-use)
3. [The big picture](#3-the-big-picture)
4. [Each part of the studio, one by one](#4-each-part-of-the-studio-one-by-one)
5. [What happens when the customer presses Next](#5-what-happens-when-the-customer-presses-next)
6. [How the premium is calculated](#6-how-the-premium-is-calculated)
7. [How the rule engine thinks](#7-how-the-rule-engine-thinks)
8. [Where everything is saved](#8-where-everything-is-saved)
9. [The demo script (15 minutes)](#9-the-demo-script-15-minutes)
10. [Questions the client may ask](#10-questions-the-client-may-ask)

---

## 1. The idea in one minute

Normally a new insurance product means developers build new screens, write the pricing in code, test and release. That takes weeks for every change.

**Product Studio turns a product into configuration instead of code.** A business user describes the product in the studio:

- the questions to ask (screens and fields);
- the checks on the answers (validations);
- the business decisions (rules);
- the price (rating).

The studio saves this description as **one JSON document** in the database. **One engine** reads that document and runs the customer journey. New products and changes to existing ones need no new code: change the configuration and the journey changes straight away.

> **Say in the demo:** "Everything you see the customer go through was set up here, without writing code. If the business wants a new loading or a new question tomorrow, they change it here and it is live."

---

## 2. The words you will use

| Word | Meaning | Example |
|---|---|---|
| **Product** | One insurance product with everything it needs | Health Shield |
| **Module** | One journey inside a product. A product can have several. | *Buy travel insurance* and *Report a travel claim* |
| **Screen** | One page of a journey, with a permanent ID | SCR-01 *About you* |
| **Field** | One question on a screen | *Your age* |
| **Data key** | The field's internal name. Rules, APIs and pricing use it. | `age`, `sumInsured` |
| **Auxiliary master** | A reusable list of values for dropdowns | Gender, Destination |
| **Rule** | IF *answers match* THEN *do something* | IF smoker = Yes THEN premium × 1.25 |
| **Factor / loading** | A multiplier on the price | 1.25 = 25% more |
| **Rating** | The price formula: base rate, minimum, fees | 1% of sum insured, minimum ₹3,500 |
| **Risk status** | A label a rule puts on the case | Manual review, Assessor review |
| **Screen ID mapping** | Which screens a sales channel uses, in order | Web quote uses SCR-01 to SCR-04 |
| **Client editor** | A user from the insurer who may change only the parts you share | The business team |

---

## 3. The big picture

```
   ┌──────────────────────── PRODUCT STUDIO (what the business user sees) ─────────────────────────┐
   │                                                                                                │
   │  1 Auxiliary   2 Screen     3 Screen ID   4 Rule      5 Rating    6 Document   Client         │
   │    masters       Wizard       mapping       Engine      Engine      Creator      access       │
   │   (lists)     (modules,     (channels)    (IF→THEN)   (price)     (templates)  (who edits)    │
   │               screens,                                                                         │
   │               fields)                                                                          │
   └───────────────────────────────────────────┬────────────────────────────────────────────────────┘
                                               │ saved automatically
                                               ▼
                          ┌─────────────────────────────────────────┐
                          │  PostgreSQL · table "products"          │
                          │  one row per product                    │
                          │  configuration = the whole product as   │
                          │  ONE JSON document                      │
                          └────────────────────┬────────────────────┘
                                               │ read by
                                               ▼
   ┌──────────────────────────── THE ENGINE (same logic in the browser and on the server) ──────────┐
   │   show screens and fields  →  check answers  →  call APIs  →  run rules  →  calculate price    │
   └───────────────────────────────────────────┬────────────────────────────────────────────────────┘
                                               ▼
                          CUSTOMER JOURNEY (Customer preview, or a website, app, agent portal…)
```

The **order in the side menu (1 to 6) is the order you build in**: lists first (fields use them), then screens and fields (rules use them), then rules (pricing uses them), then the price.

---

## 4. Each part of the studio, one by one

Each part below says **what it is**, **what you set**, **what it does in the journey**, and **what to say** in a demo.

### Top bar and menus

| Item | What it does |
|---|---|
| **Saved / Unsaved** pill (top left) | Shows whether your last change has reached the database. Changes save on their own about half a second after you stop typing. |
| **Product** dropdown | Switches between products. |
| **Customer preview** | Opens the journey exactly as a customer would see it. This is your main demo tool. |
| **Save product** | Saves now, without waiting. |
| **Your name** (top right) | A menu: see the studio as **Admin** or **Client editor**; **Client access settings**; **Download as JSON**; **Load from JSON**. |
| **Python server · /api** (bottom of the side menu) | Shows that the server and database are connected. *Browser only* means the server is not running and changes are kept in this browser only. |

### All products

**What it is:** the list of every product in the database. The studio opens here.

**What you can do:**
- **New product**, starting from an *empty product*, the *motor example*, or a *copy of the product you have open*.
- **Open** a product.
- **Active / Inactive** switch: every product starts active. Switching one off keeps its setup.
- **Delete** (red bin).

**Say:** "Each product is stored separately. A similar product is a copy and a few changes, not a new project."

### Overview

**What it is:** a summary of the open product. There is one tile for each of the seven parts with live counts (for example *4 screens · 14 fields*, *9 rules active*). Click a tile to go there.

### 1 · Auxiliary masters (reference lists)

**What it is:** reusable lists of values, such as Gender, Plan type or Destination. Each value gets a code (for example `DESTINATION-03`) that can be matched to the back-office system.

**Why it matters:** type a list once and use it in many fields. Change the list and every dropdown using it updates.

**Linked lists (dependent dropdowns).** A list can sit under another list. Example: *Country* linked to *Destination*.
1. **+ Add list** → name it `Country`.
2. In **Linked to**, choose **Destination**. You now get one box per destination: *Under "Asia"*, *Under "Europe"*…
3. Type or paste the countries into each box, one per line. You can copy a column from Excel and paste it in.
4. **Save list**.
5. In the Screen Wizard, add a **Dropdown** after the *Destination* field, with *Options source* **Aux master · Country**.

In the journey, the Country dropdown stays disabled ("Choose … first") until a destination is picked. Then it shows only that destination's countries. If the customer changes the destination, an answer that no longer fits is cleared. You can chain further, for example *City* linked to *Country*.

**Safety checks:** a list that fields use can't be deleted (the studio shows which fields, with links). Removing a value that a rule, fee or show-when condition still uses gives a warning listing them before you save.

**In the journey:** the customer sees the values in dropdowns and radio buttons.

**Say:** "Master data is managed in one place. Add a new destination here, and every screen that offers destinations shows it."

### 2 · Screen Wizard (modules, screens, fields)

The biggest part. It decides **what the customer sees and in what order**.

**Modules (the bar at the top)**
- A module is one journey. Travel Guard has two: *Buy travel insurance* and *Report a travel claim*.
- *Journey ends with*: **a quote** (the Rating Engine calculates a price), or **a confirmation and reference** (for example a claim reference number).
- When a product has several modules, Customer preview first asks *"What would you like to do?"*.

**Screens (the left column)**
- The screen order is the journey order. Each screen has a permanent **Screen ID** (SCR-01…), which channels and rules refer to.
- **Screen type**: *Form* collects answers. *End screen* shows the quote or the confirmation.
- **Fields per row**: 1, 2, 3 or 4 fields side by side.
- Use **↑ ↓** to reorder, and the red buttons at the bottom of the right panel to duplicate or delete (deletes can be undone).

**Screen settings** (right panel, when no field is selected)

| Tab | What it does |
|---|---|
| Screen | Description shown to the customer. *Next step after this screen*: send the customer to a fixed screen instead of the next one. |
| **On Next · API** | Call a service when the customer presses Next, and copy values from the reply into fields. Example: pincode → city and tier. |
| Visibility | Show this whole screen only when a condition is met. Otherwise the journey skips it. |

**Fields (the canvas in the middle)**

There are 9 field types: Text, Number, Dropdown, Pick list (several choices), Radio button, Checkbox, Date, Email and Text area.

| Tab | What you set |
|---|---|
| Basic | Label, type, width, **data key**, placeholder, options (typed in, or from an Auxiliary master), default value, help text, which screen it is on, read only |
| Validation | Required; minimum and maximum (numbers); minimum and maximum length and a **pattern** (text), with your own error message |
| Visibility | *Show this field only when…*: for example *Hospital name* appears only when *What happened?* = Medical emergency |

**In the journey:**
- Fields appear in the screen's layout.
- Errors appear under the field, in the customer's language.
- Hidden fields are not checked and their answers are not kept.
- *Read only* fields are filled in by an API or a rule.

**Say:** "The business decides the questions, the layout, the checks, and when a question appears. The pincode lookup shows we can call the insurer's own systems at any step."

### 3 · Screen ID mapping

**What it is:** a table of which screens each **sales channel** uses, in order. For example, *Web quote* uses SCR-01 to SCR-04, and *Agent portal* uses the same screens. A claims channel can use only the claim screens.

**Why it matters:** a website, mobile app, WhatsApp bot or agent portal reads this mapping to know which screens to show. The same product can be sold on many channels without redesigning it.

**Say:** "Define the screens once and reuse them on every channel."

### 4 · Rule Engine

**What it is:** the business decisions, written as **IF … THEN …** sentences. Every rule card reads like English, for example: *IF Your age at least 46 THEN multiply the premium by 1.80× (+80%)*.

**What a rule can do**

| Action | Effect | Example |
|---|---|---|
| Multiply premium by | Price loading or discount | Smoker × 1.25; group of 4+ × 0.90 |
| Set base rate (%) to | Replace the base rate | Special rate for one postcode |
| Set field value | Fill in an answer automatically | |
| Show validation error | Red message under a field; the customer can't continue | "Cover of ₹25 lakh is available up to age 55" |
| Set risk status to | Label the case | Manual review, Assessor review |
| Route to screen | Jump to another screen | Commercial vehicle → extra screen |
| Stop journey with message | Decline or refer | "Travellers above 80 need a medical declaration" |

**Settings on each rule**
- **Checked when Next is pressed on**: any screen, or one screen.
- **Match ALL (AND) or ANY (OR)** of the conditions.
- **Only run after another rule matched**: rule chaining.
- **On/Off** switch.
- **Order** (↑ ↓): rules run top to bottom.

The **Try the rules** panel lets you test rules with sample answers, without going through the journey. It shows which rules matched and why.

**Say:** "Underwriting and pricing rules are in plain language, owned by the business, and every quote shows which rules fired. That is a full audit trail of the decision."

### 5 · Rating Engine

**What it is:** the price formula.

| Setting | Meaning |
|---|---|
| Sum insured field | Which Number field the rate applies to (sum insured, medical cover, life cover…) |
| Base rate % | The starting price as a % of that amount |
| Minimum premium | The lowest price ever charged |
| Currency | ₹, $, A$, £, €, AED; prices are formatted the local way (₹5,00,000) |
| Fees and loadings | Fixed amounts added when an answer matches, for example *Critical illness cover = Yes → + ₹1,500* |

The page also shows the **current formula**, the rules that change the price, and the last quote from Customer preview. See [section 6](#6-how-the-premium-is-calculated).

### 6 · Plans & add-ons

**What it is:** what customers compare on the storefront. A comparison site shows several insurers for one need; here each **plan** is one insurer's offer for this product.

**How a plan is priced:** the same answers and the same rules as the Rating Engine, then × the plan's **price factor**, using the plan's own base rate and minimum when set, + the add-ons the customer chose that the plan doesn't include free.

**Eligibility:** *Only offer this plan when* uses the same conditions as rules. Example: Bluepeak only covers vehicles under 15 years. A plan that doesn't match is listed under "not available" with its message, so the customer knows why.

**Say:** "One set of questions, many insurers. Each insurer's pricing and acceptance rules are configuration, not code."

### 7 · Document Creator

**What it is:** the list of documents the product needs, such as *Policy schedule* or *Claim acknowledgement*. Templates will be filled from the customer's answers, the rule results and the quote.

**Today:** this is a placeholder. Producing the actual PDF or Word files is the **next phase** (planned for 27 Dec). Say so openly in the demo.

### Client access

**What it is:** decides what a **client editor** (for example the insurer's business team) may change. Each part can be shared or not. Typically you share the Screen Wizard and Rule Engine, and keep the Rating Engine with the admin.

**Check it in a demo:** your name (top right) → **Client editor**. A banner appears, the side menu hides what isn't shared, and **Client view** shows the shared parts. Switch back with your name → **Admin**.

The page also has a **customer journey link** that opens the journey directly (useful for testers).

**Say:** "The insurer can manage their own wording and rules, while pricing stays controlled."

### Customer storefront (/store)

**What it is:** the customer-facing site, built entirely from the studio. Open it with **Storefront ↗** in the top bar.

1. **Home**: every *Active* product as a card, grouped by category. Switch a product off and it disappears.
2. **Journey**: the product's own screens as a stepper (*Vehicle details → Vehicle & cover → Compare plans → Checkout*). The same validations, APIs, linked lists, show/hide and rules run as in Customer preview. The left card keeps the answers with **Edit** links.
3. **Compare plans**: best match banner, sort by *Best match / Lowest price / Top rated*, add-on switches with live prices, price details per plan, up to 3 plans side by side, and plans that are not available with the reason.
4. **Checkout**: plan, add-ons, total, answers and a required consent box, then **Confirm**. The server checks everything again before it saves the policy (next section).
5. **Done**: a policy reference such as `POL-8BBEAF3B`. It appears under **Plans & add-ons → Recent applications**.

A module that is not a quote (for example *Report a travel claim*) ends with a reference number instead of plans.

**Never trust the browser:** on Confirm the server loads the saved product and:
- checks that the product is still active and the required answers are there;
- re-runs every rule (blocks and validations);
- checks that the plan is still offered for these answers;
- works out the price itself.

A tampered price or a plan the customer can't have is refused with a clear message.

### Customer preview

**What it is:** the real customer journey, running live on the current configuration.

**What it shows:**
- a progress bar ("STEP 2 OF 3");
- the API calls made;
- on the quote, the price breakdown, the **decision trace** (every rule that matched) and all answers;
- for a confirmation journey, a reference number and the routing.

---

## 5. What happens when the customer presses Next

This is the heart of the system. In this order:

```
 Customer presses NEXT on a screen
        │
        ▼
 ① FIELD CHECKS ── hidden fields are cleared and skipped
        │          required? number limits? text length? pattern?
        │          ✗ errors → shown under the fields, customer stays on the screen
        ▼
 ② SCREEN API (only if "On Next · API" is switched on)
        │          calls the URL with the answers, e.g. /api/mock/pincode?pincode=400001
        │          copies the reply into fields, e.g. city = Mumbai, cityTier = Tier 1
        │          ✗ service error → message shown, customer stays on the screen
        ▼
 ③ RULE ENGINE (the "flow API")
        │          runs every rule that is On and is checked on this screen (or any screen)
        │          ✗ "Stop journey" matched     → decision screen with your message
        │          ✗ "Validation error" matched → red message under the field
        ▼
 ④ CHOOSE THE NEXT SCREEN, in this priority:
        1. a "Route to screen" rule that matched
        2. a nextScreenId sent back by the screen's API
        3. "Next step after this screen" in Screen settings
        4. otherwise the next screen in the list that is visible
        │
        ▼
 ⑤ END SCREEN?  → quote module:        calculate the premium (section 6)
                → confirmation module: show a reference and the routing (risk status)
```

**Worked example (Health Shield).** Priya, 30, pincode 400001, presses Next on *About you*:
1. Field checks: mobile `9876543210` matches the pattern, age 30 is between 18 and 99. OK.
2. API: the pincode service replies *Mumbai, Tier 1*, and those go into *City* and *City tier* on the next screen.
3. Rules: R-01 (over 65) does not match. Nothing stops her.
4. Next screen: no routing rule, so she goes to SCR-02 *Your health*, where the city is already filled in.

---

## 6. How the premium is calculated

When the customer reaches the end screen of a quote journey:

```
premium = maximum of ( amount × base rate %  ×  all rule factors  +  fees ,  minimum premium )
```

1. **Amount**: the *Sum insured field*, for example ₹10,00,000.
2. **Base rate**: from the Rating Engine (1%), unless a *Set base rate* rule matched.
3. **Rule factors**: every *Multiply premium* rule that matched, **multiplied together**.
4. **Fees**: every fee whose condition matches, **added**.
5. **Minimum premium**: if the result is lower, the minimum is charged.

**Example (Health Shield, family floater, age 40, smoker, Pune, ₹10 lakh, critical illness Yes):**

| Step | | |
|---|---|---|
| Base premium | 10,00,000 × 1% | ₹10,000 |
| Factors | age 36–45 **1.3** × smoker **1.25** × family **1.6** = **2.60** | ₹26,000 |
| Fees | critical illness | + ₹1,500 |
| Minimum | ₹27,500 is above ₹3,500 | **₹27,500** |

When the price is calculated, **all** rules are checked once more with every answer known. At that point only price and status actions count: blocks, validation errors and routing have already done their job during the journey.

---

## 7. How the rule engine thinks

Know these for questions on rules:

| Question | Answer |
|---|---|
| In what order do rules run? | Top to bottom, every time Next is pressed. |
| Which rules run on a screen? | Rules that are **On** and set to *Any screen* or to this screen. |
| What if two Multiply rules match? | They multiply together: 1.3 × 1.25 = 1.625. |
| What if two rules set the rate or the status? | The **lower** one in the list wins, because it runs last. |
| Upper and lower case? | Ignored: "metro" = "Metro". |
| Numbers? | *greater than*, *at least* and so on compare as numbers. An empty answer never matches a number comparison. |
| "is one of"? | A comma list: `Salaried,Self-employed`. |
| Rule chaining? | A rule with *Only run after R-07* runs only if R-07 matched **earlier in the same run**, so the parent must sit **above** the child. |
| Hidden fields? | Their answers are removed, so rules about them don't match. |
| A rule switched Off? | Skipped completely; the trace shows it as *off*. |

The **decision trace** (on the quote, and in *Try the rules*) shows every rule as *matched*, *no match*, *off*, *other screen* or *waiting for parent*. This is how you explain any price.

---

## 8. Where everything is saved

| What | Where |
|---|---|
| Every product | PostgreSQL, table `products`: one row per product. The whole product is in the `configuration` column as **JSON**. |
| When it is saved | Automatically, about half a second after each change. **Save product** forces it. |
| A file copy | Your name → **Download as JSON**. **Load from JSON** reads it back into the open product. |
| Without the server | The studio still works in *browser only* mode (changes kept in this browser); the engine then runs in the browser. |

**The engine services** (for other channels such as a website, app or WhatsApp bot):

| Service | What it does |
|---|---|
| `POST /api/flow/next` | Run the rules for one screen and return the next Screen ID |
| `POST /api/rules/evaluate` | Run the rules and return the full decision trace |
| `POST /api/rating/quote` | Run all rules and calculate the premium |
| `GET/POST/PUT/DELETE /api/products` | Read, create, change and delete products |

The engine services are **stateless**: the caller sends the configuration with the request. Any channel can use the same rules and pricing, so the price on the website and the agent portal is always the same.

The same engine logic exists twice, in the browser (`engine.js`) and on the server (`rule_engine.py`), and the two are tested to give identical answers.

---

## 9. The demo script (15 minutes)

**Before the demo:**
1. Restart the server: `python3 server.py`.
2. Open http://127.0.0.1:8000 and refresh.
3. Check that all four products are under **All products** and say *Active*.

| Min | Do | Say |
|---|---|---|
| 0–1 | **All products**: point at the four products | "Four different insurance products, motor, health, travel and life, all built in this studio without code. All active." |
| 1–2 | Open **Health Shield** → **Overview** | "Every product has seven parts. You build them in this order." |
| 2–3 | **Auxiliary masters** | "Master lists in one place, each value with a code for the core system." |
| 3–6 | **Screen Wizard**: show the screens, click a field, show *Validation* (mobile pattern) and the *On Next · API* tab (pincode) | "The business designs the questions, the checks, and calls to their own systems." |
| 6–9 | **Customer preview**: run customer **A** (Priya, 30, 400001, ₹5 lakh) | Point out the city appearing on screen 2. Show the **₹5,750** quote and the decision trace: "Tier 1 city, 15% loading. Every price is explained." |
| 9–10 | Run customer **C** (age 70) | "A business rule stopped it and handed it to an advisor." |
| 10–12 | **Rule Engine**: switch R-04 *Smoker loading* off, re-run a smoker quote, switch it back on | "A rule changed and the price changed straight away, with no release." |
| 12–13 | **Rating Engine** | "Base rate, minimum, fees, currency. This is the whole formula." |
| 13–14 | Switch product to **Travel Guard** → **Customer preview** → *Report a travel claim* | "One product, two journeys: buy, and claim. The claim gets a reference and is routed to an assessor." |
| 14–15 | Your name → **Client editor** | "The insurer's team sees only what we share. Pricing stays with us." Switch back to **Admin**. |
| 15–20 | **Storefront ↗** → *Core Motor Protection* → Get quote (vehicle age 4, Metro, 60000, Comprehensive, Personal). Switch on *Windscreen cover*, compare two plans, select one, tick the consent box, Confirm | "This is what the customer sees, built from the same configuration. Three insurers, priced from one set of answers. Watch the best match change when I add windscreen cover: Bluepeak includes it free." Then run it again with *Rideshare* or vehicle age 18: "Two insurers decline, and the customer is told why." |

**Ready-made test customers** for every product are in [examples/README.md](examples/README.md) (Travel and Life) and [BUILD_A_PRODUCT.md, section 9](BUILD_A_PRODUCT.md#9-test-it-six-customers-to-try) (Health).

---

## 10. Questions the client may ask

Answer honestly. This is a proof of concept (POC).

| Question | Answer |
|---|---|
| Can business users really change things without IT? | Yes: screens, fields, checks, rules, prices and lists are all configuration, and changes apply immediately. |
| Can we connect our own systems? | Yes, per screen with *On Next · API*. The pincode and vehicle lookups here are demo services; you put in your own URL and map the reply to fields. |
| Is the price explainable? | Yes. Every quote shows the decision trace: each rule that matched and its effect. |
| Can the same product run on web, app and agent portal? | Yes. Screen ID mapping defines the screens per channel, and the engine services give every channel the same rules and price. |
| Can we have claims, renewals and endorsements? | Yes, as modules. Travel Guard shows a claim module ending in a reference number. |
| Do you generate policy documents? | Not yet. Document Creator records the templates; producing the files is the next phase. |
| Who can change what? | Client access decides what a client editor may change. In this POC the switch between admin and client is a menu; **real login and passwords are not built yet.** |
| Is there versioning or approval before changes go live? | Not in the POC. Changes save straight away. Use Download as JSON to keep a copy. Version history and approval steps would come in the full build. |
| Is it secure for production? | Not yet. The POC has no login, permissions or audit log, and the server is for local use. These are planned for the production build. |
| What happens if our API is down? | The customer sees a clear message and stays on the screen. Nothing is lost. |
| Can we have other currencies or languages? | Currency yes (₹, $, £, €, A$, AED). Other screen languages are not in the POC. |
