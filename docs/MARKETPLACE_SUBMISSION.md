# monday.com Marketplace WorkForm Submission Pack

Ready-to-paste Developer Center & Marketplace WorkForm submission answers for **ClearIntake — AI Client Document Verification Portal** (PiStack).

---

## 1. Core App Identity

- **App Name:** `ClearIntake — AI Client Document Verification Portal`
- **monday.com App ID:** `13051715`
- **Vendor / Publisher:** [PiStack](https://pistacks.com) (`hello@pistacks.com`)
- **Production Base URL:** `https://clearintake.pistacks.com`
- **Monetization Model:** Native `monday.com` Marketplace Monetization (`Free: $0/mo ≤3 users`, `Team: $19/mo ≤15 users`, `Pro: $39/mo ≤50 users`, `Enterprise: $79/mo unlimited users`)

---

## 2. Short Description (`58 / 60` characters — strictly `<= 60`)

```text
Zero-login client document portals with Tax & date checks.
```

- **Exact Character Count:** `58` characters (verified `<= 60` WorkForm limit).

---

## 3. Long Description (`1230` characters — within `600–1,600` range)

```text
Accounting, legal, lending, and procurement teams lose weeks chasing external clients for missing bank statement months, mistyped Tax IDs, wrong-subsidiary uploads, and unsigned agreements. ClearIntake turns plain-English onboarding requirements into self-verifying client portals connected directly to monday.com.

• AI Checklist Compiler + Deterministic Verifier: Describe required documents in plain English. Included Cloudflare Workers AI compiles a typed JSON slot specification (zero eval(), zero monday.com AI credits consumed) enforcing contiguous month-coverage checks (e.g., Apr–Sep 2026), mathematical Tax ID check-digit validation (PAN, Mod-36 GSTIN, IRS EIN, EU/UK VAT, ISO-7064 Mod-97 IBAN), legal entity name matching, and execution signature checks.
• Zero-Login External Client Portals: Issue HMAC-SHA256 signed links (/p/:token) requiring zero client logins and zero monday.com seats. Clients receive instant gap feedback (e.g., "Jul–Sep 2026 missing") or log audited exception notes.
• Canonical Packet & monday.com Sync: On 100% completion, ClearIntake renames files canonically and syncs verified Tax IDs, closing balances, and SHA-256 file hashes directly into your monday.com board columns and Item Updates.
```

- **Exact Character Count:** `1230` characters (verified within `600–1,600` range).

---

## 4. Mandatory 2026 AI Capability Disclosure

- **Includes AI capabilities?** `Yes`
- **Consumes monday.com AI credits?** `No (0 monday AI credits required — Cloudflare Workers AI compilation is included)`
- **Reviewer Architecture & Safety Explanation (paste into AI Disclosure notes):**

```text
Includes AI capabilities: YES (0 monday.com AI credits consumed).
ClearIntake uses Cloudflare Workers AI (@cf/meta/llama-3.3-70b-instruct-fp8-fast) to compile plain-English document collection checklists into a typed JSON verification specification and to assist external clients when logging missing-document exception explanations, guarded by a hard per-workspace monthly token cap inside an isolated SQLite Durable Object (IntakePortalDO). All compliance-critical checks—contiguous calendar month gap detection, PAN/GSTIN/EIN/VAT/IBAN mathematical check-digit verification, entity-name matching, SHA-256 packet hashing, and monday.com GraphQL column mutations—execute 100% deterministically with zero eval() and zero model training.
```

---

## 5. OAuth Scopes Requested & Per-Scope Justification

| OAuth Scope | Exact Least-Privilege Justification for monday.com Reviewers |
| :--- | :--- |
| `boards:read` | Read target monday.com board schemas, column IDs, and selected item metadata inside the ClearIntake Verification Studio Board/Item View. |
| `boards:write` | Sync deterministically verified Tax IDs, closing balances, and completion statuses back to monday.com columns via change_multiple_column_values. |
| `updates:write` | Post finalized verification packet receipts, canonical file manifests, SHA-256 digests, and audited client exception notes via create_update. |
| `me:read` | Identify the authenticated monday.com team member issuing or revoking external client verification links. |
| `account:read` | Bind each monday.com account deterministically to its isolated per-workspace SQLite Durable Object (IntakePortalDO) and native subscription tier. |

---

## 6. Required Marketplace & Compliance URLs

> **Reviewer & WorkForm Note (Native Monetization Compliance):** Always paste `https://clearintake.pistacks.com/monday-pricing` in the monday.com Marketplace WorkForm. It renders pure native monday.com Marketplace seat-tier billing (`$0 / $19 / $39 / $79`) with zero external checkout links. (`https://clearintake.pistacks.com/pricing` documents dual standalone Web/Shopify vs monday.com native billing.)

- **Pricing URL (Native monday.com Monetization):** `https://clearintake.pistacks.com/monday-pricing`
- **How to Use / Setup & Reviewer Verification Guide:** `https://clearintake.pistacks.com/how-to-use`
- **Shareable Zero-Login Reviewer Demo Video / Animated Walkthrough URL:** `https://clearintake.pistacks.com/demo-video`
- **Privacy Policy URL:** `https://clearintake.pistacks.com/privacy`
- **Terms of Service URL:** `https://clearintake.pistacks.com/terms`
- **Support URL:** `https://clearintake.pistacks.com/support`
- **Support Email:** `hello@pistacks.com`
- **LLM & Crawler Discovery Endpoints:** `https://clearintake.pistacks.com/llms.txt`, `https://clearintake.pistacks.com/sitemap.xml`, `https://clearintake.pistacks.com/robots.txt`

### Feature Deployment URLs (`Feature Details > 2. Deployment > External hosting` -> Promote to `Live`)

- **Board View:** `https://clearintake.pistacks.com/board-view` — Configure under Feature Details > 2. Deployment > External hosting and promote to Live.
- **Item View:** `https://clearintake.pistacks.com/board-view` — Configure under Feature Details > 2. Deployment > External hosting and promote to Live.

---

## 7. Exact-Dimension Marketplace Graphic Assets (`docs/marketplace-assets/`)

All assets incorporate the official PiStack mark and have been verified with `PIL` and macOS `sips`:

| WorkForm Slot | Required Dimensions | Verified File Path in Repository |
| :--- | :--- | :--- |
| **App Icon** | `192 x 192` PNG | `docs/marketplace-assets/app-icon-192x192.png` |
| **App Card** | `592 x 348` PNG | `docs/marketplace-assets/app-card-592x348.png` |
| **Gallery Image 1 (Step 1: AI Compiler)** | `1920 x 960` PNG | `docs/marketplace-assets/gallery-1-compiler-1920x960.png` |
| **Gallery Image 2 (Step 2: Deterministic Verifier)** | `1920 x 960` PNG | `docs/marketplace-assets/gallery-2-verifier-1920x960.png` |
| **Gallery Image 3 (Step 3: Zero-Token Live Run)** | `1920 x 960` PNG | `docs/marketplace-assets/gallery-3-live-1920x960.png` |
