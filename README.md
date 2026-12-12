# ClearIntake — monday.com Board Plugin & External Client Conversational AI Document Verification Portal

**Live Production URL:** https://clearintake-monday.nitin-sngwn.workers.dev

ClearIntake eliminates weeks of manual back-and-forth chasing incomplete, wrong-date, or mismatched client KYC, tax, banking, and contract uploads. Built on **Cloudflare Workers**, **SQLite Durable Objects (`IntakePortalDO`)**, and **Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`)**, ClearIntake operates as both a native **monday.com Board / Item View (`monday-sdk-js`)** and a **Standalone B2B2B Web Studio**.

## Dual-Surface Architecture

1. **Surface 1 — Firm Onboarding Template & Board Studio (`/`, `/board-view`)**
   - **Plain-English Checklist → Deterministic Spec Compiler (`POST /api/v1/compile-template`):** Compiles natural-language onboarding prompts into structured document slots with contiguous month-coverage rules, deterministic Tax ID checksum validators, legal entity name consistency rules, execution signature checks, minimum page-count rules, and monday.com GraphQL column mappings.
   - **3 1-Click Production Templates:** *Accounting Tax & Bank Packet*, *Vendor KYB & W-8BEN/GSTIN Onboarding*, and *Agency Client Kickoff Brief*.
   - **Signed External Portal Issuance (`POST /api/v1/portals`):** Issues self-routing HMAC-SHA256 signed client links (`/p/:portalToken`) verified via constant-time Web Crypto primitives.

2. **Surface 2 — External Client Conversational AI Intake Portal (`/p/:portalToken`)**
   - **Zero client login or monday.com seat required.**
   - **Real-Time Deterministic Verification (`POST /api/v1/portal/:token/upload`):**
     - Contiguous date-month coverage across single or incremental multi-file uploads (e.g., flagging `"Jul–Sep 2026 missing"` when only Q1 `Apr–Jun 2026` is uploaded).
     - Mathematical Tax ID & payout checksums: Indian **PAN**, Mod-36 **GSTIN**, US IRS **EIN** campus prefixes, EU/UK **VAT** (including BE/FR Mod-97 and IT Luhn), and ISO-7064 Mod-97 **IBAN**.
     - Normalized legal entity matching across documents, execution signature verification, and legibility checks.
   - **Interactive AI Intake Assistant (`POST /api/v1/portal/:token/chat`):** Guides external clients through gaps and logs audited exception notes automatically when an account closed or opened mid-period.
   - **Renamed Verified Packet & monday.com GraphQL Sync (`POST /api/v1/portal/:token/finalize`):** Produces canonical renamed filenames, SHA-256 hashes, `change_multiple_column_values` + `create_update` monday.com GraphQL mutations, standalone webhook delivery (Polar.sh / Dodo Payments / monday MoR), and a subtle *"Document verification powered by ClearIntake"* B2B2B viral loop badge.

## Local Development, Testing & Deployment

```bash
npm install
npx wrangler types
npm test
npm run build
npx wrangler deploy
```
