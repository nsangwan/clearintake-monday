import { feedback } from "./feedback";

/**
 * monday.com Marketplace Native Pricing (/monday-pricing), Dual Standalone vs monday Pricing (/pricing),
 * Self-Playing HTML5/CSS 3-Step Demo Walkthrough (/demo-video), and Crawler/LLM Discovery Routes
 * for ClearIntake (monday.com App ID 13051715).
 */


export const CLEARINTAKE_BASE_URL = "https://clearintake.pistacks.com";
export const CLEARINTAKE_APP_ID = "13051715";
export const CLEARINTAKE_INDEXNOW_KEY = "c1ea41a7e13051715f4c704e9a1b2c3d";
export const SUPPORT_EMAIL = "hello@pistacks.com";

export function renderMondayPricingBodyHtml(): string {
  return `
    <article class="prose-card" style="max-inline-size:1040px;">
      <span class="badge-chip">100% Native monday.com Marketplace Monetization • App ID ${CLEARINTAKE_APP_ID}</span>
      <h1 style="margin-block-top:0.55rem;">ClearIntake Pricing for monday.com Workspaces</h1>
      <p>
        For monday.com teams, ClearIntake is billed exclusively through <strong>native monday.com Marketplace monetization</strong>.
        Subscriptions, seat tiers, trials, and consolidated invoices are processed directly inside your monday.com workspace
        (<strong>Admin &rarr; Billing &rarr; Apps</strong>) with zero external checkout redirects and <strong>0 monday.com AI credits consumed</strong>.
      </p>

      <div class="banner-success" style="margin-block:1rem 1.25rem;">
        <strong>Zero Seats Required for External Clients:</strong> Your seat tier counts only internal monday.com team members authoring templates or managing portals — external clients uploading KYC, tax, and bank statements via signed links never consume monday.com seats.
      </div>

      <div tabindex="0" role="region" aria-labelledby="ci-monday-pricing-caption" class="table-wrapper" style="margin-block-end:14px;">
        <table style="--label-2:'Internal Team Seats';--label-3:'Monthly Price';--label-4:'Included Workers AI';--label-5:'What Happens on Use & Why It Matters';">
          <caption id="ci-monday-pricing-caption">Native monday.com Marketplace seat-tier pricing plans for ClearIntake</caption>
          <thead>
            <tr>
              <th scope="col">monday.com Plan Tier</th>
              <th scope="col">Seat Allowance</th>
              <th scope="col">Monthly Price (USD)</th>
              <th scope="col">Included Workers AI</th>
              <th scope="col">What Is Included &amp; Why It Matters</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Free</th>
              <td>Up to 3 users</td>
              <td><strong>$0/mo</strong></td>
              <td>150,000 tokens/mo (0 monday credits)</td>
              <td>Compile plain-English checklists, issue HMAC-SHA256 signed zero-login client portals, run contiguous month &amp; PAN/GSTIN/EIN/VAT/IBAN checksum checks, and sync verified fields to monday.com.</td>
            </tr>
            <tr>
              <th scope="row">Team</th>
              <td>Up to 15 users</td>
              <td><strong>$19/mo</strong></td>
              <td>500,000 tokens/mo (0 monday credits)</td>
              <td>Unlimited active client verification portals, conversational missing-document exception waivers, canonical packet file renaming, and automated monday.com Item Update receipts.</td>
            </tr>
            <tr>
              <th scope="row">Pro</th>
              <td>Up to 50 users</td>
              <td><strong>$39/mo</strong></td>
              <td>1,500,000 tokens/mo (0 monday credits)</td>
              <td>Multi-board KYC/tax/onboarding templates, automated Durable Object portal expiry alarms, SHA-256 packet manifests, and priority 4-business-hour engineering support.</td>
            </tr>
            <tr>
              <th scope="row">Enterprise</th>
              <td>Unlimited users</td>
              <td><strong>$79/mo</strong></td>
              <td>5,000,000 tokens/mo (0 monday credits)</td>
              <td>Unlimited internal monday.com seats across all firm boards, isolated per-workspace SQLite Durable Object compliance ledgers, and dedicated onboarding SLA.</td>
            </tr>
          </tbody>
        </table>
      </div>

      ${feedback}
      <h2>How Native monday.com Billing Works</h2>
      <ul>
        <li><strong>Manage Plans Inside monday.com:</strong> Upgrade, downgrade, or inspect active seat tiers directly inside monday.com's native app subscription manager.</li>
        <li><strong>Deterministic Continuity Guarantee:</strong> Even if your workspace reaches its monthly Workers AI assistant token cap, deterministic Tax ID checksums, contiguous month-coverage verification, and monday.com GraphQL column sync continue running uninterrupted at zero extra charge.</li>
        <li><strong>Support &amp; Enterprise Questions:</strong> Contact PiStack engineering at <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</li>
      </ul>

      <div style="display:flex;flex-wrap:wrap;gap:0.75rem;margin-block-start:1.35rem;">
        <a class="btn-secondary" style="background:var(--primary);color:#fff;border-color:var(--primary);" href="/demo-video">Watch 3-Step Animated Product Walkthrough (Zero Login)</a>
        <a class="btn-secondary" href="/how-to-use">Read Reviewer Setup &amp; Verification Guide</a>
      </div>
    </article>
  `;
}

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderDualPricingBodyHtml(polarCheckoutUrl?: string | null): string {
  const polarCtaHtml = polarCheckoutUrl
    ? `<a class="btn-primary" href="${escapeAttr(polarCheckoutUrl)}" target="_blank" rel="noopener noreferrer" data-intent-source="pricing-page" data-intent-tier="pro">Upgrade to Standalone Firm Pro ($49/mo via Polar.sh)</a>`
    : "";

  return `
    <article class="prose-card" style="max-inline-size:1040px;">
      <span class="badge-chip">Dual Deployment Pricing • monday.com Native Billing vs Standalone Web Studio</span>
      <h1 style="margin-block-top:0.55rem;">ClearIntake Pricing — monday.com Workspaces &amp; Standalone Web</h1>
      <p>
        ClearIntake runs both as an embedded <strong>monday.com Marketplace app</strong> and as a <strong>standalone Web Firm Verification Studio</strong>.
        Choose the billing path that matches where your onboarding team operates:
      </p>

      <h2>Option A — monday.com Workspaces (100% Native monday.com Marketplace Billing)</h2>
      <p>
        Teams using ClearIntake inside monday.com Board Views and Item Views subscribe natively through monday.com Marketplace monetization
        (<strong>Free: up to 3 users &middot; $0/mo</strong>, <strong>Team: up to 15 users &middot; $19/mo</strong>,
        <strong>Pro: up to 50 users &middot; $39/mo</strong>, <strong>Enterprise: unlimited users &middot; $79/mo</strong>),
        consolidated onto your existing monday.com invoice with 0 monday.com AI credits required.
      </p>
      <div class="upgrade-bar-actions">
        <a class="btn-secondary" href="/monday-pricing">Open Pure Native monday.com Seat-Tier Pricing Table (/monday-pricing)</a>
        ${feedback}
      </div>

      <h2>Option B — Standalone Web Firm Studio (Polar.sh Checkout or Wise B2B Invoice)</h2>
      <p>
        Accounting, legal, and KYB firms running ClearIntake standalone at <code>/</code> without a monday.com workspace subscribe via <strong>Polar.sh</strong> (Merchant of Record handling global VAT/GST compliance and JSON webhook delivery) or request a multi-currency <strong>Wise B2B invoice</strong> (USD, EUR, GBP, or CAD):
      </p>
      <ul>
        <li><strong>Standalone Free Starter ($0/mo):</strong> 150,000 monthly Workers AI tokens, 3 built-in KYC/tax/bank templates, and unlimited deterministic checksum &amp; contiguous-month checks.</li>
        <li><strong>Standalone Firm Pro ($49/mo via Polar.sh):</strong> 1,500,000 monthly Workers AI tokens, custom JSON packet delivery webhooks, and 4-business-hour engineering support (<a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>).</li>
      </ul>
      <div class="upgrade-bar-actions" style="margin-block-start:1.1rem;">
        ${polarCtaHtml}
        ${polarCtaHtml ? feedback : ""}
        <a class="btn-secondary" href="/?wise=1" data-intent-source="pricing-wise-cta" data-intent-tier="pro">Request Wise B2B Invoice (USD / EUR / GBP / CAD)</a>
        ${polarCtaHtml ? "" : feedback}
      </div>
    </article>
  `;
}

export function renderDemoVideoBodyHtml(): string {
  return `
    <style>
      .ci-radio { position: absolute; opacity: 0; pointer-events: none; }
      .ci-controls { display: flex; flex-wrap: wrap; gap: 0.55rem; margin-block: 1rem 1.25rem; }
      .ci-tab-lbl {
        display: inline-flex; align-items: center; padding: 0.55rem 0.95rem;
        border-radius: 999px; border: 1.5px solid var(--border-strong);
        background: var(--surface); color: var(--text); font-size: 0.86rem; font-weight: 700; cursor: pointer;
      }
      #ci-auto:checked ~ .ci-controls label[for="ci-auto"],
      #ci-s1:checked ~ .ci-controls label[for="ci-s1"],
      #ci-s2:checked ~ .ci-controls label[for="ci-s2"],
      #ci-s3:checked ~ .ci-controls label[for="ci-s3"] {
        background: var(--primary); border-color: var(--primary); color: #fff;
      }
      .ci-stage {
        position: relative; background: #0f172a; color: #f8fafc;
        border-radius: 14px; border: 1px solid #334155; overflow: hidden; min-block-size: 475px;
      }
      .ci-bar-top {
        display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem;
        padding: 0.85rem 1.25rem; background: #020617; border-block-end: 1px solid #1e293b; font-size: 0.83rem;
      }
      .ci-prog-wrap { block-size: 4px; background: #1e293b; overflow: hidden; }
      .ci-prog-fill {
        block-size: 100%; background: linear-gradient(90deg, #1d4ed8, #10b981);
        transform-origin: left center; animation: ciProg 18s linear infinite;
      }
      .ci-frame { padding: 1.45rem; display: none; }
      #ci-s1:checked ~ .ci-stage .ci-frame--1,
      #ci-s2:checked ~ .ci-stage .ci-frame--2,
      #ci-s3:checked ~ .ci-stage .ci-frame--3 { display: block; }
      #ci-s1:checked ~ .ci-stage .ci-prog-fill,
      #ci-s2:checked ~ .ci-stage .ci-prog-fill,
      #ci-s3:checked ~ .ci-stage .ci-prog-fill { animation: none; }
      #ci-auto:checked ~ .ci-stage .ci-frame {
        display: block; position: absolute; inset: 54px 0 0 0; opacity: 0; pointer-events: none;
      }
      #ci-auto:checked ~ .ci-stage .ci-frame--1 { animation: ciF1 18s ease-in-out infinite; }
      #ci-auto:checked ~ .ci-stage .ci-frame--2 { animation: ciF2 18s ease-in-out infinite; }
      #ci-auto:checked ~ .ci-stage .ci-frame--3 { animation: ciF3 18s ease-in-out infinite; }
      @keyframes ciProg { 0% { transform: scaleX(0); } 100% { transform: scaleX(1); } }
      @keyframes ciF1 { 0%, 30% { opacity: 1; pointer-events: auto; } 33%, 100% { opacity: 0; } }
      @keyframes ciF2 { 0%, 31% { opacity: 0; } 34%, 63% { opacity: 1; pointer-events: auto; } 66%, 100% { opacity: 0; } }
      @keyframes ciF3 { 0%, 64% { opacity: 0; } 67%, 97% { opacity: 1; pointer-events: auto; } 100% { opacity: 0; } }
      @media (prefers-reduced-motion: reduce) {
        #ci-auto:checked ~ .ci-stage .ci-frame { position: static; opacity: 1; pointer-events: auto; animation: none !important; }
        .ci-prog-fill { animation: none !important; }
      }
      .ci-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 1.1rem; margin-block-start: 0.85rem; }
      .ci-panel { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 1rem; }
      .ci-panel h3 { margin: 0 0 0.45rem; font-size: 0.96rem; color: #38bdf8; }
      .ci-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8rem; background: #020617; color: #a7f3d0; padding: 0.8rem; border-radius: 8px; overflow-x: auto; line-height: 1.45; }
    </style>

    <article class="prose-card" style="max-inline-size:1080px;">
      <span class="badge-chip">Zero-Login Shareable Reviewer Walkthrough • Self-Playing HTML5 / CSS Keyframe Playback</span>
      <h1 style="margin-block-top:0.55rem;">ClearIntake for monday.com — 3-Step Animated Product Walkthrough</h1>
      <p>
        Watch the self-playing 18-second loop below—or select any step to inspect how ClearIntake compiles plain-English onboarding checklists into deterministic checksum &amp; date-range slots, verifies external client uploads without monday.com logins, and syncs canonically renamed packets back to monday.com.
      </p>

      <input class="ci-radio" type="radio" name="ci-demo" id="ci-auto" checked />
      <input class="ci-radio" type="radio" name="ci-demo" id="ci-s1" />
      <input class="ci-radio" type="radio" name="ci-demo" id="ci-s2" />
      <input class="ci-radio" type="radio" name="ci-demo" id="ci-s3" />

      <div class="ci-controls" role="group" aria-label="ClearIntake walkthrough step selector">
        <label class="ci-tab-lbl" for="ci-auto">Auto-Play 3-Step Loop (18s)</label>
        <label class="ci-tab-lbl" for="ci-s1">Step 1: Plain-English Checklist Input</label>
        <label class="ci-tab-lbl" for="ci-s2">Step 2: Checksum &amp; Contiguous Month Verifier</label>
        <label class="ci-tab-lbl" for="ci-s3">Step 3: Zero-Login Portal &amp; monday.com Sync</label>
      </div>

      <div class="ci-stage" role="region" aria-label="Animated 3-step ClearIntake product walkthrough">
        <div class="ci-bar-top">
          <span><strong>ClearIntake Verification Studio</strong> &bull; monday.com App ID ${CLEARINTAKE_APP_ID} &bull; <code>clearintake.pistacks.com</code></span>
          <span style="color:#34d399;font-weight:700;">0 monday AI Credits &bull; 0 Client Seats Required</span>
        </div>
        <div class="ci-prog-wrap"><div class="ci-prog-fill"></div></div>

        <div class="ci-frame ci-frame--1">
          <span class="badge-chip">STEP 1 OF 3 • PLAIN-ENGLISH CHECKLIST &amp; CLIENT PORTAL CREATION</span>
          <h2 style="color:#fff;margin:0.55rem 0 0.25rem;">Describe Required KYC, Tax &amp; Banking Documents in Plain English</h2>
          <div class="ci-cols">
            <div class="ci-panel">
              <h3>Natural-Language Checklist Input (Board View)</h3>
              <div class="ci-code">"Collect 6 months of bank statements (Apr 2026–Sep 2026), PAN or GSTIN tax certificate, and signed engagement letter; verify entity matches Acme Logistics Pvt Ltd and sync Tax ID + Closing Balance to monday."</div>
            </div>
            <div class="ci-panel">
              <h3>Issued HMAC-SHA256 Zero-Login Portal Link</h3>
              <div class="ci-code">Client Entity : Acme Logistics Pvt Ltd
Bound Board   : #78420190 / Item #99201455
Signed Link   : /p/ci1.ws-clearintake.8f91c2...
Client Login  : NONE REQUIRED (0 monday.com seats)</div>
            </div>
          </div>
        </div>

        <div class="ci-frame ci-frame--2">
          <span class="badge-chip" style="background:#fef3c7;color:#92400e;">STEP 2 OF 3 • WORKERS AI COMPILER &amp; DETERMINISTIC BEFORE &rarr; AFTER VERIFIER</span>
          <h2 style="color:#fff;margin:0.55rem 0 0.25rem;">Catches Missing Statement Months &amp; Bad Tax ID Check Digits Instantly</h2>
          <div class="ci-cols">
            <div class="ci-panel">
              <h3>Compiled Deterministic Slot Rules (Zero eval())</h3>
              <div class="ci-code">Slot 1 (bank_statements): Apr 2026..Sep 2026 (6 contiguous mos)
Slot 2 (tax_certificate): PAN / Mod-36 GSTIN / EIN / VAT / IBAN
Slot 3 (engagement_ltr) : Entity match + execution signature</div>
            </div>
            <div class="ci-panel">
              <h3>Before &rarr; After Live Client Upload Proof</h3>
              <div class="ci-code">Upload 1 (Apr-Jun PDF) : Flagged -&gt; "Jul–Sep 2026 missing"
Upload 2 (Jul-Sep PDF) : Verified -&gt; 6/6 Contiguous Months OK
GSTIN 27AABCU9603R1ZM  : Verified -&gt; Mod-36 Check Digit Valid
Signed MSA Upload      : Verified -&gt; 100% Ready to Finalize</div>
            </div>
          </div>
        </div>

        <div class="ci-frame ci-frame--3">
          <span class="badge-chip" style="background:#dcfce7;color:#14532d;">STEP 3 OF 3 • CANONICAL PACKET RENAMING &amp; ZERO-TOKEN MONDAY.COM SYNC</span>
          <h2 style="color:#fff;margin:0.55rem 0 0.25rem;">Renames Files Canonically &amp; Syncs Extracted Fields to monday.com</h2>
          <div class="ci-cols">
            <div class="ci-panel">
              <h3>Canonical File Renaming &amp; SHA-256 Digest</h3>
              <div class="ci-code">scan_q1.pdf -&gt; Acme_Logistics_bank_statements_01.pdf
cert_final.pdf -&gt; Acme_Logistics_tax_certificate_01.pdf
Packet Digest : sha256:8e31a9c04b12... (IntakePortalDO SQLite)</div>
            </div>
            <div class="ci-panel">
              <h3>Automated monday.com GraphQL v2 Sync (0 LLM Tokens)</h3>
              <div class="ci-code">1. change_multiple_column_values (Item #99201455):
   { "tax_id": "27AABCU9603R1ZM", "closing_balance": 2052450 }
2. create_update:
   "Verified Packet pkt_99201455 finalized (100% complete)"</div>
            </div>
          </div>
        </div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:0.75rem;margin-block-start:1.35rem;">
        <a class="btn-secondary" style="background:var(--primary);color:#fff;border-color:var(--primary);" href="/board-view">Launch ClearIntake Studio &amp; Issue a Live Test Portal</a>
        <a class="btn-secondary" href="/monday-pricing">View Native monday.com Seat Pricing</a>
      </div>
    </article>
  `;
}

export function buildRobotsTxt(): string {
  return [
    "User-agent: *",
    "Allow: /",
    `Sitemap: ${CLEARINTAKE_BASE_URL}/sitemap.xml`,
    "",
  ].join("\n");
}

export function buildSitemapXml(): string {
  const paths = [
    "/",
    "/board-view",
    "/monday-pricing",
    "/pricing",
    "/how-to-use",
    "/demo-video",
    "/privacy",
    "/terms",
    "/support",
    "/llms.txt",
    "/.well-known/mcp.json",
  ];
  const urls = paths
    .map(
      (p) =>
        `  <url>\n    <loc>${CLEARINTAKE_BASE_URL}${p}</loc>\n    <changefreq>weekly</changefreq>\n  </url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function buildLlmsTxt(): string {
  const checkoutUrl = `${CLEARINTAKE_BASE_URL}/checkout/pro`;

  return `# ClearIntake — AI Client Document Verification Portal (PiStack)

> Dual-surface monday.com Board/Item View and zero-login external client document verification portal. Compiles plain-English KYC, tax, and onboarding checklists into deterministic contiguous-month coverage checks, mathematical Tax ID checksums (PAN, Mod-36 GSTIN, IRS EIN, EU/UK VAT, ISO-7064 Mod-97 IBAN), and entity-name matching before syncing verified fields to monday.com.

- **monday.com App ID:** ${CLEARINTAKE_APP_ID}
- **Publisher:** https://pistacks.com
- **Firm Verification Studio:** ${CLEARINTAKE_BASE_URL}/
- **Embedded monday.com View:** ${CLEARINTAKE_BASE_URL}/board-view
- **Native monday.com Marketplace Pricing:** ${CLEARINTAKE_BASE_URL}/monday-pricing (Free $0/mo <=3 users, Team $19/mo <=15 users, Pro $39/mo <=50 users, Enterprise $79/mo unlimited users)
- **Dual Standalone vs monday Pricing Overview:** ${CLEARINTAKE_BASE_URL}/pricing
- **Animated 3-Step Demo Walkthrough:** ${CLEARINTAKE_BASE_URL}/demo-video
- **How to Use & Reviewer Guide:** ${CLEARINTAKE_BASE_URL}/how-to-use
- **Privacy Policy:** ${CLEARINTAKE_BASE_URL}/privacy
- **Terms of Service:** ${CLEARINTAKE_BASE_URL}/terms
- **Support Contact:** ${SUPPORT_EMAIL}

## Streamable HTTP MCP Server (Claude Desktop, Cursor, Windsurf, AI Agents)
- **MCP Endpoint:** ${CLEARINTAKE_BASE_URL}/mcp (\`POST\` JSON-RPC 2.0 \`initialize\`, \`tools/list\`, \`tools/call\`; \`GET\` discovery; CORS \`*\`)
- **MCP Server Card:** ${CLEARINTAKE_BASE_URL}/.well-known/mcp/server-card.json
- **MCP Registry Manifest:** ${CLEARINTAKE_BASE_URL}/.well-known/mcp.json (Official MCP Registry: \`io.github.nsangwan/clearintake\`)
- **Tools Exposed:**
  1. \`verify_business_identifiers\` — Deterministically validates Indian \`GSTIN\` (Mod-36 check digit + state code), Indian \`PAN\`, US \`EIN\`, EU/UK \`VAT\` country syntax & checksums, and international \`IBAN\` (ISO-7064 Mod-97 checksum).
  2. \`verify_statement_month_coverage\` — Deterministically checks whether an array of bank/financial statement date ranges covers a required contiguous N-month window with zero missing gaps.

## Pricing & Upgrade (Polar.sh Checkout & Wise B2B Invoice)
- **Standalone Free Starter ($0/mo):** Unlimited deterministic Tax ID checksum & contiguous-month MCP calls + 150,000 monthly Workers AI tokens.
- **Standalone Firm Pro ($49/mo via Polar.sh):** 1,500,000 monthly Workers AI tokens, hosted client portals (\`/p/:token\`), custom JSON packet webhooks, and 4-business-hour engineering support.
- **Live Polar Checkout (Standalone Firm Pro $49/mo):** ${checkoutUrl}
- **Wise B2B Invoice Request (USD, EUR, GBP, CAD):** ${CLEARINTAKE_BASE_URL}/?wise=1
- **Wise B2B Invoice API:** \`POST ${CLEARINTAKE_BASE_URL}/api/v1/lead\`
- **Live Pricing Config API:** \`GET ${CLEARINTAKE_BASE_URL}/api/v1/config\`
- **monday.com Native Marketplace Plans:** ${CLEARINTAKE_BASE_URL}/monday-pricing (Free $0/mo, Team $19/mo, Pro $39/mo, Enterprise $79/mo)

## Architecture & Security Highlights
- **AI Compiler + Deterministic Verifier:** Uses Cloudflare Workers AI (\`@cf/meta/llama-3.3-70b-instruct-fp8-fast\`) within a hard per-workspace monthly token cap (0 monday.com AI credits consumed) to compile typed JSON slot specs (zero \`eval()\`).
- **Per-Workspace SQLite Durable Objects:** Every workspace is isolated in its own \`IntakePortalDO\` with HMAC-SHA256 signed external client portal tokens (\`/p/:portalToken\`) and automated expiry alarms.
`;
}
