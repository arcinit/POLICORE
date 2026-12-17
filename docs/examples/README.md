# Example products

Three ready-made products. Each file is a complete product configuration, the same JSON the studio stores in PostgreSQL.

**To load one:**
1. **All products → New product → Empty product**, and give it a name.
2. Your name (top right) → **Load from JSON**, then pick the file.

All prices are in Indian rupees (₹). Premium = max(cover × base rate % × rule factors + fees, minimum premium).

| File | Product | Modules | Screens | Rules | Base rate | Minimum |
|---|---|---|---|---|---|---|
| [health-shield.json](health-shield.json) | Health Shield: health insurance | 1 | 4 | 9 | 1% of sum insured | ₹3,500 |
| [travel-guard.json](travel-guard.json) | Travel Guard: travel insurance, plus a claims journey | 2 | 6 | 11 | 0.02% of medical cover | ₹499 |
| [term-life-secure.json](term-life-secure.json) | Term Life Secure: term life insurance | 1 | 3 | 10 | 0.08% of life cover | ₹3,000 |

Health Shield is built step by step in [../BUILD_A_PRODUCT.md](../BUILD_A_PRODUCT.md), with its test customers in section 9.

---

## Travel Guard: test customers

**Journey: Buy travel insurance.** Any departure date, name `Arjun Mehta`, passport `K1234567`. **Which country?** only lists the countries of the chosen destination (for example Asia → Thailand, Japan…): pick any of them.

Travel Guard also shows a **linked list**: in Auxiliary masters, *Country* is linked to *Destination*.

| # | Trip type | Destination | Days | Travellers | Eldest age | Adventure | Medical cover | Cancellation | Expected |
|---|---|---|---|---|---|---|---|---|---|
| T-A | Single trip | Asia | 10 | 2 | 35 | No | 4000000 | No | **₹800** |
| T-B | Single trip | USA & Canada | 20 | 4 | 65 | Yes | 10000000 | Yes | **₹8,738** (2,000 × 1.8 × 1.75 × 1.4 × 0.9 group discount + ₹800) |
| T-C | Annual multi-trip | Europe | 30 | 1 | 40 | No | 2500000 | No | **₹1,625** (500 × 1.3 × 2.5) |
| T-D | Annual multi-trip | Europe | **60** | 1 | | | | | **Red error** on Trip length: "Annual multi-trip covers trips of up to 45 days each." |
| T-E | Single trip | Asia | 10 | 2 | **85** | No | | | **Stopped**: "Travellers above 80 need a medical declaration…" |
| T-F | Single trip | Asia | 5 | 1 | 30 | No | 1000000 | No | **₹499**: the base is ₹200, so the minimum applies |

Passport `12345` shows "Enter a passport number like K1234567."

**Journey: Report a travel claim.** Policy number `TG-104233`, *What happened?* **Medical emergency** (the **Hospital name** field appears), amount `250000`, any description of 10+ characters. Expected: **Claim received**, with a reference number and Routing **Assessor review** (rule R-11, claims of ₹2 lakh or more).

---

## Term Life Secure: test customers

Name `Kavya Iyer`. Annual income only appears for **Salaried** and **Self-employed**.

| # | Age | Smoker | Occupation | Income | Life cover | Years | Payout | Accidental death | Expected |
|---|---|---|---|---|---|---|---|---|---|
| L-A | 30 | No | Salaried | 1200000 | 10000000 | 30 | Lump sum | No | **₹8,000** |
| L-B | 35 | Yes | Salaried | 2000000 | 10000000 | 35 | Monthly income | Yes | **₹25,543.20** (8,000 × 1.4 × 1.8 × 1.15 × 1.05 + ₹1,200) |
| L-C | 22 | No | **Student** | | | | | | **Stopped** on screen 1: "Students can't buy term cover on their own yet…" |
| L-D | 30 | No | Self-employed | **400000** | **15000000** | 20 | Lump sum | No | **Red error** on Life cover: "With an income below ₹5 lakh, cover is limited to ₹1 crore." |
| L-E | **55** | No | Salaried | 9000000 | **50000000** | 10 | Lump sum | No | **Stopped**: "Cover of ₹5 crore or more above age 50 needs a medical exam…" (R-10 runs only after R-09) |
| L-F | 45 | No | Self-employed | 5000000 | 50000000 | 20 | Lump sum | No | **₹88,000**, risk status **Medical check** |
| L-G | 25 | No | Homemaker | (hidden) | 2500000 | 20 | Lump sum | No | **₹3,000**: the base is ₹2,000, so the minimum applies |
