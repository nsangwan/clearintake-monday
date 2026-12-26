export const APP_CSS = `
:root {
  color-scheme: light;
  --studio-navy: #181c32;
  --studio-navy-elev: #232946;
  --studio-indigo: #4338ca;
  --studio-indigo-hover: #3730a3;
  --studio-indigo-soft: #eef2ff;
  --studio-indigo-border: #c7d2fe;
  --bg: #f4f5f9;
  --surface: #ffffff;
  --surface-subtle: #f8fafc;
  --border: #d5dce6;
  --border-strong: #64748b;
  --text: #0f172a;
  --text-muted: #475569;
  --primary: #4338ca;
  --primary-hover: #3730a3;
  --primary-soft: #eef2ff;
  --success: #15803d;
  --success-soft: #f0fdf4;
  --warn: #b45309;
  --warn-soft: #fffbeb;
  --danger: #b42318;
  --danger-soft: #fef2f2;
  --radius: 0.75rem;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --shadow: 0 1px 3px rgba(15, 23, 42, 0.06), 0 1px 2px rgba(15, 23, 42, 0.04);
  --shadow-specimen: 0 14px 32px rgba(24, 28, 50, 0.12), 0 2px 6px rgba(24, 28, 50, 0.06);
}

*, *::before, *::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: var(--font-sans);
  background: var(--bg);
  color: var(--text);
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  font-variant-numeric: tabular-nums;
}

.visually-hidden:where(:not(:focus-within, :active)) {
  position: absolute !important;
  clip-path: inset(50%) !important;
  overflow: hidden !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  white-space: nowrap !important;
}

:focus-visible {
  outline: 3px solid var(--primary);
  outline-offset: 2px;
}

.top-header {
  background: var(--studio-navy);
  color: #f8fafc;
  border-block-end: 1px solid rgba(199, 210, 254, 0.18);
  padding: 0.78rem 1.5rem;
}

.top-header-inner {
  max-inline-size: 1240px;
  margin-inline: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.85rem 1.25rem;
}

.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  color: #ffffff;
  text-decoration: none;
}

.brand-mark {
  display: inline-grid;
  place-items: center;
  inline-size: 2.05rem;
  block-size: 2.05rem;
  border-radius: 0.5rem;
  background: linear-gradient(135deg, #6366f1 0%, #4338ca 100%);
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: #fff;
  font-weight: 800;
  font-size: 0.88rem;
  letter-spacing: 0.03em;
}

.brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.18;
}

.brand-text strong {
  font-size: 1.02rem;
  letter-spacing: -0.01em;
}

.brand-text small {
  font-size: 0.74rem;
  color: #cbd5e1;
  font-weight: 500;
}

.nav-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  list-style: none;
  margin: 0;
  padding: 0;
}

.nav-links a {
  color: #cbd5e1;
  text-decoration: none;
  font-size: 0.84rem;
  font-weight: 500;
  padding: 0.38rem 0.65rem;
  border-radius: 0.45rem;
  border: 1px solid transparent;
}

.nav-links a:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.08);
}

.nav-links a[aria-current="page"] {
  color: #ffffff;
  background: rgba(99, 102, 241, 0.28);
  border-color: rgba(165, 180, 252, 0.4);
  font-weight: 600;
}

.page-shell {
  max-inline-size: 1240px;
  margin-inline: auto;
  padding: 1.35rem 1.5rem 2.5rem;
}

.context-strip {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  background: var(--primary-soft);
  border: 1px solid var(--studio-indigo-border);
  border-radius: 0.6rem;
  padding: 0.6rem 0.95rem;
  margin-block-end: 1.25rem;
  font-size: 0.82rem;
  color: #312e81;
}

.hero-studio {
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
  gap: 1.5rem;
  align-items: stretch;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 1rem;
  padding: 1.6rem;
  margin-block-end: 1.35rem;
  box-shadow: var(--shadow);
}

@media (max-width: 960px) {
  .hero-studio {
    grid-template-columns: minmax(0, 1fr);
    padding: 1.25rem;
  }
}

.hero-copy {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 1rem;
}

.eyebrow-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  inline-size: fit-content;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--studio-indigo);
  background: var(--studio-indigo-soft);
  border: 1px solid var(--studio-indigo-border);
  padding: 0.25rem 0.6rem;
  border-radius: 999px;
  margin-block-end: 0.55rem;
}

.hero-copy h1 {
  font-size: clamp(1.55rem, 2.5vw, 2.15rem);
  line-height: 1.18;
  letter-spacing: -0.025em;
  margin: 0 0 0.65rem;
  color: var(--studio-navy);
}

.hero-copy p {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.96rem;
  max-inline-size: 58ch;
}

.preset-pill-bar {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-block-start: 0.85rem;
  border-block-start: 1px solid #e2e8f0;
}

.preset-bar-label {
  font-size: 0.76rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
}

.preset-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.preset-chip {
  min-block-size: 40px;
  padding: 0.45rem 0.8rem;
  font-size: 0.83rem;
  font-weight: 600;
  border-radius: 0.5rem;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  color: var(--studio-navy);
  cursor: pointer;
}

.preset-chip:hover {
  background: var(--studio-indigo-soft);
  border-color: var(--studio-indigo);
  color: var(--studio-indigo);
}

/* System V Caught Client Packet Gap & monday.com Sync Specimen */
.intake-specimen {
  background: var(--studio-navy);
  color: #f8fafc;
  border-radius: 0.85rem;
  border: 1px solid #2e365a;
  box-shadow: var(--shadow-specimen);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.specimen-topbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  padding: 0.7rem 1rem;
  background: var(--studio-navy-elev);
  border-block-end: 1px solid rgba(199, 210, 254, 0.16);
  font-family: var(--font-mono);
  font-size: 0.73rem;
}

.specimen-entity {
  font-weight: 700;
  color: #e0e7ff;
}

.specimen-board-tag {
  color: #a5b4fc;
  background: rgba(99, 102, 241, 0.18);
  border: 1px solid rgba(165, 180, 252, 0.28);
  padding: 0.15rem 0.48rem;
  border-radius: 0.35rem;
}

.specimen-body {
  padding: 0.9rem 1rem;
  display: grid;
  gap: 0.65rem;
  font-size: 0.81rem;
}

.specimen-slot {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-inline-start: 3px solid #f59e0b;
  border-radius: 0.5rem;
  padding: 0.62rem 0.75rem;
}

.specimen-slot.is-danger {
  border-inline-start-color: #f87171;
}

.specimen-slot.is-synced {
  background: rgba(16, 185, 129, 0.1);
  border-color: rgba(52, 211, 153, 0.28);
  border-inline-start-color: #34d399;
}

.specimen-slot-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem;
  margin-block-end: 0.28rem;
}

.specimen-slot-title {
  font-weight: 700;
  color: #ffffff;
  font-size: 0.8rem;
}

.specimen-flag {
  font-family: var(--font-mono);
  font-size: 0.69rem;
  font-weight: 700;
  padding: 0.12rem 0.45rem;
  border-radius: 0.3rem;
  background: rgba(245, 158, 11, 0.2);
  color: #fde68a;
}

.specimen-flag.is-red {
  background: rgba(239, 68, 68, 0.22);
  color: #fecaca;
}

.specimen-flag.is-green {
  background: rgba(16, 185, 129, 0.22);
  color: #a7f3d0;
}

.specimen-detail {
  margin: 0;
  color: #cbd5e1;
  font-size: 0.77rem;
  line-height: 1.42;
}

.specimen-detail code {
  background: rgba(15, 23, 42, 0.55);
  color: #e2e8f0;
  border: 1px solid rgba(255, 255, 255, 0.12);
  padding: 0.08rem 0.32rem;
  font-size: 0.73rem;
}

.specimen-cols {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.4rem;
  margin-block-start: 0.38rem;
  font-family: var(--font-mono);
  font-size: 0.71rem;
}

@media (max-width: 520px) {
  .specimen-cols {
    grid-template-columns: 1fr;
  }
}

.specimen-col-cell {
  background: rgba(15, 23, 42, 0.48);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 0.35rem;
  padding: 0.32rem 0.45rem;
}

.specimen-col-cell span {
  display: block;
  font-size: 0.65rem;
  color: #94a3b8;
  text-transform: uppercase;
}

.specimen-col-cell strong {
  color: #ecfdf5;
}

.studio-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr));
  gap: 1.25rem;
  margin-block-end: 1.5rem;
}

.portal-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr);
  gap: 1.5rem;
  align-items: start;
}

@media (max-width: 920px) {
  .portal-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.panel-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.25rem;
  box-shadow: var(--shadow);
  min-inline-size: 0;
  max-inline-size: 100%;
}

.panel-card h2 {
  margin-block: 0 0.5rem;
  font-size: 1.12rem;
}

fieldset {
  min-inline-size: 0;
  border: 0;
  margin: 0;
  padding: 0;
}

legend {
  font-weight: 700;
  font-size: 1.04rem;
  color: var(--studio-navy);
  margin-block-end: 0.75rem;
}

.field {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.24rem;
  margin-block-end: 1rem;
}

.field label {
  font-weight: 600;
  font-size: 0.88rem;
  color: var(--text);
}

.hint {
  display: block;
  color: var(--text-muted);
  font-size: 0.81rem;
  margin-block-end: 0.12rem;
}

#license-panel { margin-block-end: 0.9rem; }
#license-panel summary { cursor: pointer; font-weight: 600; font-size: 0.88rem; color: var(--primary); }
#license-form { margin-block-start: 0.85rem; }

input[type="text"],
input[type="password"],
input[type="email"],
input[type="url"],
input[type="file"],
select,
textarea {
  font: inherit;
  font-size: max(1rem, 0.95rem);
  padding: 0.6rem 0.75rem;
  min-block-size: 46px;
  border-radius: 0.5rem;
  border: 1.5px solid var(--border-strong);
  background: #fff;
  color: var(--text);
}

textarea {
  min-block-size: 98px;
  resize: vertical;
}

:is(:user-invalid, .user-invalid-fallback) {
  border-color: var(--danger);
  background-color: var(--danger-soft);
}

.error-msg {
  display: none;
  color: var(--danger);
  font-size: 0.83rem;
  margin-block-start: 0.2rem;
}

:is(:user-invalid, .user-invalid-fallback) + .error-msg {
  display: block !important;
}

details:not([open]) > :not(summary) {
  display: none;
}

button,
.btn-primary,
.btn-secondary {
  font: inherit;
  font-weight: 600;
  font-size: 0.9rem;
  min-block-size: 46px;
  padding: 0.6rem 0.95rem;
  border-radius: 0.5rem;
  cursor: pointer;
  border: 1.5px solid transparent;
  text-align: left;
  line-height: 1.35;
  max-inline-size: 100%;
  overflow-wrap: anywhere;
  transition: background-color 140ms ease, border-color 140ms ease;
}

button[type="submit"],
.btn-primary {
  background: var(--primary);
  color: #ffffff;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}

button[type="submit"]:hover:not(:disabled),
.btn-primary:hover:not(:disabled) {
  background: var(--primary-hover);
}

button[type="button"],
.btn-secondary {
  background: var(--surface-subtle);
  color: var(--text);
  border-color: var(--border);
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}

button[type="button"]:hover:not(:disabled),
.btn-secondary:hover {
  background: #e2e8f0;
}

button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.spec-card {
  margin-block-start: 1rem;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 0.6rem;
  padding: 1rem;
}

.spec-card-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  margin-block-end: 0.75rem;
}

.spec-card-header h3 {
  margin: 0;
  font-size: 0.98rem;
}

.badge-chip,
.rule-pill {
  display: inline-block;
  font-size: 0.76rem;
  font-weight: 600;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  background: #e0e7ff;
  color: #312e81;
}

.compiled-slot-list {
  margin: 0 0 0.75rem;
  padding-inline-start: 1.25rem;
}

.compiled-slot-item {
  margin-block-end: 0.75rem;
}

.compiled-slot-item p {
  margin: 0.2rem 0 0.35rem;
  font-size: 0.85rem;
  color: var(--text-muted);
}

.pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.mapping-strip {
  font-size: 0.81rem;
  border-block-start: 1px solid var(--border);
  padding-block-start: 0.6rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}

code {
  font-family: var(--font-mono);
  font-size: 0.83em;
  background: #eef2f6;
  padding: 0.14rem 0.34rem;
  border-radius: 0.3rem;
}

.code-block {
  background: var(--studio-navy);
  color: #e2e8f0;
  padding: 0.85rem;
  border-radius: 0.5rem;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 0.81rem;
  line-height: 1.45;
}

.banner-success {
  margin-block-start: 1rem;
  padding: 0.9rem 1rem;
  border-radius: 0.6rem;
  background: var(--success-soft);
  border: 1px solid #86efac;
  color: #14532d;
}

.banner-error {
  margin-block-start: 1rem;
  padding: 0.9rem 1rem;
  border-radius: 0.6rem;
  background: var(--danger-soft);
  border: 1px solid #fca5a5;
  color: var(--danger);
}

.portal-link-box {
  margin-block-start: 0.45rem;
  word-break: break-all;
  font-weight: 600;
}

.table-wrapper {
  overflow: auto;
  max-inline-size: 100%;
  max-block-size: min(520px, 80vh);
  container-type: inline-size;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
}

table {
  inline-size: 100%;
  border-collapse: separate;
  border-spacing: 0;
  --label-2: "Checklist";
  --label-3: "monday.com Item";
  --label-4: "Progress";
  --label-5: "Client Link";
}

caption {
  text-align: left;
  padding: 0.8rem 1rem;
  font-weight: 700;
  background: var(--surface-subtle);
  border-block-end: 1px solid var(--border);
  color: var(--studio-navy);
}

thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  background: var(--surface-subtle);
}

th, td {
  text-align: left;
  padding: 0.72rem 1rem;
  border-block-end: 1px solid var(--border);
  vertical-align: top;
  font-size: 0.88rem;
}

tbody th {
  position: sticky;
  inset-inline-start: 0;
  background: var(--surface);
  font-weight: 600;
}

@container (width < 640px) {
  table, thead, tbody, tr, th, td {
    display: block;
  }
  thead {
    display: none;
  }
  tr {
    margin-block-end: 1rem;
    border: 1px solid var(--border);
  }
  tbody th {
    position: sticky;
    inset-block-start: 0;
    z-index: 2;
    background: var(--surface-subtle);
  }
  td:nth-child(2)::before { content: var(--label-2) ": "; font-weight: 600; }
  td:nth-child(3)::before { content: var(--label-3) ": "; font-weight: 600; }
  td:nth-child(4)::before { content: var(--label-4) ": "; font-weight: 600; }
  td:nth-child(5)::before { content: var(--label-5) ": "; font-weight: 600; }
}

.status-pill {
  display: inline-block;
  padding: 0.22rem 0.6rem;
  border-radius: 999px;
  font-size: 0.79rem;
  font-weight: 700;
}

.status-verified,
.status-ready_to_finalize,
.status-finalized {
  background: var(--success-soft);
  color: var(--success);
  border: 1px solid #86efac;
}

.status-needs_attention,
.status-in_progress {
  background: var(--warn-soft);
  color: var(--warn);
  border: 1px solid #fcd34d;
}

.status-exception_logged {
  background: #f3e8ff;
  color: #6b21a8;
  border: 1px solid #d8b4fe;
}

.status-pending,
.status-open {
  background: var(--surface-subtle);
  color: var(--text-muted);
  border: 1px solid var(--border);
}

.slot-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.25rem;
  margin-block-end: 1.25rem;
  box-shadow: var(--shadow);
}

.slot-card-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
  margin-block-end: 0.75rem;
}

.slot-card-header h3 {
  margin: 0;
  font-size: 1.04rem;
}

.sample-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-block: 0.75rem;
}

.gap-callout {
  background: var(--warn-soft);
  border: 1px solid #fcd34d;
  color: #92400e;
  padding: 0.75rem;
  border-radius: 0.5rem;
  margin-block: 0.65rem;
  font-size: 0.88rem;
}

.exception-callout {
  background: #faf5ff;
  border: 1px solid #d8b4fe;
  color: #581c87;
  padding: 0.75rem;
  border-radius: 0.5rem;
  margin-block: 0.65rem;
  font-size: 0.88rem;
}

.upload-audit-card, .chat-body { overflow-wrap: anywhere; }

.upload-audit-card {
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0.75rem;
  margin-block-start: 0.65rem;
  font-size: 0.86rem;
}

.checks-list {
  list-style: none;
  padding: 0;
  margin: 0.5rem 0 0;
}

.checks-list li {
  margin-block-end: 0.3rem;
}

.check-pass {
  color: var(--success);
}

.check-fail {
  color: var(--danger);
}

.chat-panel {
  position: sticky;
  inset-block-start: 1rem;
}

.chat-log {
  max-block-size: 380px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.75rem;
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 0.6rem;
  margin-block-end: 1rem;
}

.chat-bubble {
  padding: 0.7rem 0.85rem;
  border-radius: 0.6rem;
  font-size: 0.88rem;
}

.chat-assistant {
  background: #ffffff;
  border: 1px solid var(--border);
}

.chat-client {
  background: var(--primary-soft);
  border: 1px solid var(--studio-indigo-border);
  align-self: flex-end;
}

.chat-role {
  font-weight: 700;
  font-size: 0.76rem;
  color: var(--text-muted);
  margin-block-end: 0.2rem;
}

progress {
  inline-size: 100%;
  block-size: 0.9rem;
  accent-color: var(--primary);
}

.viral-footer {
  margin-block-start: 2.5rem;
  padding-block: 1.25rem;
  border-block-start: 1px solid var(--border);
  text-align: center;
  font-size: 0.88rem;
  color: var(--text-muted);
}

.viral-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.95rem;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  text-decoration: none;
  font-weight: 600;
  box-shadow: var(--shadow);
}

.viral-badge:hover {
  border-color: var(--primary);
  color: var(--primary);
}

dialog[open] {
  max-inline-size: min(680px, 92vw);
  inline-size: 100%;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.25rem;
  box-shadow: 0 20px 40px rgba(15, 23, 42, 0.22);
}

dialog:modal {
  overscroll-behavior: contain;
}

dialog::backdrop {
  background-color: rgba(15, 23, 42, 0.48);
  backdrop-filter: blur(2px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.prose-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.75rem;
  max-inline-size: 860px;
}

.prose-card h1 {
  margin-block-start: 0;
}

.prose-card h2 {
  margin-block-start: 1.5rem;
  font-size: 1.15rem;
}

.pro-deliverable-card {
  container-type: inline-size;
  margin-block-start: 0.85rem;
  padding: 1rem 1.1rem;
  border-radius: 0.65rem;
  background: linear-gradient(180deg, #f8faff 0%, var(--primary-soft) 100%);
  border: 1.5px solid var(--studio-indigo-border);
  border-inline-start: 4px solid var(--primary);
  display: grid;
  gap: 0.65rem;
  min-inline-size: 0;
  max-inline-size: 100%;
  overflow: hidden;
}

.pro-deliverable-card[data-pro-trigger="month_coverage_gap"] {
  background: linear-gradient(180deg, #fffdf5 0%, var(--warn-soft) 100%);
  border-color: #fcd34d;
  border-inline-start-color: var(--warn);
}

.pro-deliverable-card[data-pro-trigger="checksum_error"] {
  background: linear-gradient(180deg, #fff9f9 0%, var(--danger-soft) 100%);
  border-color: #fca5a5;
  border-inline-start-color: var(--danger);
}

.pro-card-header {
  display: grid;
  gap: 0.35rem;
}

.pro-card-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

.pro-badge {
  display: inline-block;
  font-size: 0.74rem;
  font-weight: 800;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  background: var(--primary);
  color: #ffffff;
}

.pro-trigger-chip {
  display: inline-block;
  font-size: 0.76rem;
  font-weight: 700;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
  color: var(--text);
}

.pro-card-title {
  margin: 0;
  font-size: 0.98rem;
  line-height: 1.35;
  color: var(--text);
}

.pro-card-body {
  display: grid;
  gap: 0.45rem;
}

.pro-card-summary {
  margin: 0;
  font-size: 0.87rem;
  color: var(--text);
}

.pro-deliverables-list {
  margin: 0;
  padding-inline-start: 1.2rem;
  font-size: 0.86rem;
  color: var(--text);
  display: grid;
  gap: 0.3rem;
}

.pro-upgrade-cta {
  inline-size: fit-content;
}

@container (width < 460px) {
  .pro-upgrade-cta,
  .pro-wise-cta {
    inline-size: 100%;
    justify-content: center;
    text-align: center;
  }
}

.checkout-success-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.85rem;
  margin-block-end: 1.25rem;
  padding: 1rem 1.15rem;
  border-radius: var(--radius);
  background: var(--success-soft);
  border: 1.5px solid #86efac;
  color: #14532d;
}

.checkout-success-body {
  flex: 1 1 320px;
}

.checkout-success-body p {
  margin: 0.3rem 0 0;
  font-size: 0.9rem;
}

.checkout-dismiss-btn {
  min-block-size: 40px;
  padding: 0.45rem 0.85rem;
  background: #ffffff;
  border-color: #86efac;
  color: #14532d;
}

.upgrade-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 0.95rem 1.2rem;
  margin-block-end: 1.35rem;
  box-shadow: var(--shadow);
  min-inline-size: 0;
  max-inline-size: 100%;
}

.upgrade-bar h2 {
  margin: 0 0 0.2rem;
  font-size: 1rem;
}

.pro-card-footer, .upgrade-bar-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}
.pro-card-footer > *, .upgrade-bar-actions > * {
  max-inline-size: 100%;
}
.upgrade-bar-actions [hidden] { display: none; }
.price-feedback { max-width: 100%; font-size: 0.9rem; }
.price-feedback summary { color: var(--primary); cursor: pointer; font-weight: 600; }
.price-feedback summary:hover { text-decoration: underline; }
.price-feedback form {
  display: grid;
  gap: 0.75rem;
  width: min(24rem, 100%);
  margin-top: 0.75rem;
}
.price-feedback label { display: grid; gap: 0.25rem; min-width: 0; }
.price-feedback button { justify-self: start; }
#wise-invoice-form + details { margin-top: 14px; }
.ci-dropzone {
  border: 2px dashed var(--studio-indigo-border);
  background: var(--surface-subtle);
  border-radius: 0.75rem;
  padding: 1.1rem;
  text-align: center;
  transition: border-color 0.15s ease, background 0.15s ease;
  margin-block-end: 0.65rem;
}
.ci-dropzone:hover, .ci-dropzone.is-dragover {
  border-color: var(--studio-indigo);
  background: var(--studio-indigo-soft);
}
.ci-dropzone-label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  cursor: pointer;
}
.ci-dropzone-label strong { color: var(--studio-navy); font-size: 0.92rem; }
.ci-dropzone-label span { color: var(--text-muted); font-size: 0.82rem; }
.ci-paste-disclosure {
  margin-block-start: 0.5rem;
  font-size: 0.85rem;
}
.ci-paste-disclosure summary {
  cursor: pointer;
  color: var(--studio-indigo);
  font-weight: 600;
}
.ci-batch-status { display: flex; flex-direction: column; gap: 0.25rem; margin-block-end: 0.4rem; }
.ci-batch-item { font-size: 0.82rem; padding: 0.3rem 0.55rem; border-radius: 0.4rem; }
.ci-batch-item.is-ok { background: var(--success-soft); color: var(--success); }
.ci-batch-item.is-warn { background: var(--warn-soft); color: var(--warn); }
.ci-batch-item.is-err { background: var(--danger-soft); color: var(--danger); }

.ci-export-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-block-start: 0.85rem;
  padding-block-start: 0.75rem;
  border-block-start: 1px solid var(--border);
}
.ci-export-label { font-size: 0.82rem; font-weight: 700; color: var(--text-muted); }
.ci-export-link { font-size: 0.8rem; padding: 0.35rem 0.65rem; text-decoration: none; }

.ci-advisor-dialog { width: min(92vw, 38rem); border-radius: 0.9rem; border: 1px solid var(--border); padding: 1.1rem; }
.ci-chat-shell { display: flex; flex-direction: column; gap: 0.65rem; }
.ci-chat-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
.ci-chat-role-badge { font-size: 0.76rem; font-weight: 700; color: var(--studio-indigo); background: var(--studio-indigo-soft); padding: 0.2rem 0.55rem; border-radius: 999px; }
.ci-chat-toolbar-actions { display: flex; gap: 0.4rem; }
.ci-chat-mini-btn { font-size: 0.78rem; padding: 0.3rem 0.6rem; }
.ci-chat-log { max-block-size: 24rem; overflow-y: auto; display: flex; flex-direction: column; gap: 0.65rem; padding: 0.5rem; background: var(--surface-subtle); border: 1px solid var(--border); border-radius: 0.65rem; }
.ci-chat-empty { font-size: 0.86rem; color: var(--text-muted); }
.ci-chat-chips { display: flex; flex-direction: column; gap: 0.4rem; margin-block-start: 0.5rem; }
.ci-chat-chip { text-align: left; font-size: 0.8rem; padding: 0.45rem 0.65rem; border-radius: 0.5rem; border: 1px solid var(--studio-indigo-border); background: #fff; color: var(--studio-navy); cursor: pointer; }
.ci-chat-chip:hover { background: var(--studio-indigo-soft); }
.ci-chat-text-part { margin: 0 0 0.35rem; white-space: pre-wrap; }
.ci-tool-progress { font-size: 0.78rem; color: var(--text-muted); background: #f1f5f9; border-radius: 0.4rem; padding: 0.25rem 0.5rem; margin-block: 0.25rem; display: inline-flex; gap: 0.35rem; }
.ci-proposal-card { border: 1px solid var(--studio-indigo-border); background: #fff; border-radius: 0.6rem; padding: 0.65rem; margin-block: 0.4rem; }
.ci-proposal-head { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; font-size: 0.86rem; }
.ci-proposal-tag { font-family: var(--font-mono); font-size: 0.72rem; color: var(--text-muted); }
.ci-proposal-reason { font-size: 0.84rem; margin: 0.35rem 0 0.55rem; color: var(--text); }
.ci-proposal-actions { display: flex; gap: 0.45rem; flex-wrap: wrap; }
.ci-proposal-status { font-size: 0.8rem; font-weight: 600; margin: 0; }
.ci-proposal-status.is-applied { color: var(--success); }
.ci-proposal-status.is-error { color: var(--danger); }
.ci-followup-pre { font-family: var(--font-mono); font-size: 0.76rem; background: var(--surface-subtle); padding: 0.5rem; border-radius: 0.4rem; white-space: pre-wrap; max-block-size: 12rem; overflow-y: auto; }
.ci-typing-indicator { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.8rem; color: var(--text-muted); }
.ci-dot { inline-size: 0.38rem; block-size: 0.38rem; border-radius: 50%; background: var(--studio-indigo); animation: ci-pulse 1.2s infinite ease-in-out; }
.ci-dot:nth-child(2) { animation-delay: 0.2s; }
.ci-dot:nth-child(3) { animation-delay: 0.4s; }
@keyframes ci-pulse { 0%, 80%, 100% { opacity: 0.25; } 40% { opacity: 1; } }
.ci-chat-form { display: flex; gap: 0.5rem; align-items: flex-end; }
.ci-chat-form textarea { flex: 1; min-block-size: 2.6rem; resize: vertical; }
.status-exception_pending_review { background: var(--warn-soft); color: var(--warn); border: 1px solid #fcd34d; }
`;
