import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import type { UIMessage } from "ai";

export interface ChatIslandConfig {
  mode: "portal" | "studio";
  portalToken?: string;
  workspaceId?: string;
  entityName?: string;
}

interface AdvisorSessionInfo {
  roomId: string;
  advisorTicket: string;
  audience: "client" | "reviewer" | "demo";
  portalRevision?: number;
}

interface ActionProposalOutput {
  proposalType: "action_proposal";
  proposalId: string;
  action: "client_exception" | "reviewer_waiver" | "verify_override" | "flag_deficiency";
  title: string;
  slotId: string;
  slotTitle: string;
  reason: string;
  expectedRevision: number;
  proposalToken: string;
  evidenceFilename?: string;
}

interface DraftFollowupOutput {
  proposalType: "draft_followup";
  title: string;
  emailText: string;
}

function isActionProposal(val: unknown): val is ActionProposalOutput {
  return Boolean(
    val &&
      typeof val === "object" &&
      (val as Record<string, unknown>).proposalType === "action_proposal" &&
      typeof (val as Record<string, unknown>).proposalToken === "string",
  );
}

function isDraftFollowup(val: unknown): val is DraftFollowupOutput {
  return Boolean(
    val &&
      typeof val === "object" &&
      (val as Record<string, unknown>).proposalType === "draft_followup" &&
      typeof (val as Record<string, unknown>).emailText === "string",
  );
}

function formatToolLabel(toolName: string): string {
  switch (toolName) {
    case "inspect_checklist_gaps":
      return "Checked checklist gaps";
    case "propose_log_exception":
      return "Prepared exception proposal";
    case "propose_verify_override":
      return "Prepared verification override";
    case "propose_flag_deficiency":
      return "Prepared deficiency flag";
    case "propose_client_followup":
      return "Drafted client follow-up email";
    default:
      return toolName.replace(/_/g, " ");
  }
}

function ConnectedChat({
  config,
  session,
}: {
  config: ChatIslandConfig;
  session: AdvisorSessionInfo;
}) {
  const [input, setInput] = useState("");
  const [proposalStates, setProposalStates] = useState<
    Record<string, { status: "idle" | "applying" | "applied" | "dismissed" | "error"; note?: string }>
  >({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  const agent = useAgent({
    agent: "intake-advisor",
    name: session.roomId,
    query: { ticket: session.advisorTicket },
  });

  const { messages, sendMessage, clearHistory, status, stop, error } = useAgentChat({
    agent,
    headers: {
      "X-Advisor-Ticket": session.advisorTicket,
    },
    body: {
      advisorTicket: session.advisorTicket,
      requestHost: window.location.hostname,
    },
  });

  const isBusy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [messages, isBusy]);

  const handleSubmit = useCallback(
    async (textToSend?: string) => {
      const value = (textToSend ?? input).trim();
      if (!value || isBusy) return;
      if (!textToSend) setInput("");
      await sendMessage({
        role: "user",
        parts: [{ type: "text", text: value }],
      });
    },
    [input, isBusy, sendMessage],
  );

  const handleApplyProposal = useCallback(
    async (proposal: ActionProposalOutput) => {
      if (!config.portalToken) return;
      setProposalStates((prev) => ({
        ...prev,
        [proposal.proposalId]: { status: "applying" },
      }));
      try {
        const res = await fetch(
          `/api/v1/portal/${encodeURIComponent(config.portalToken)}/apply-proposal`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              proposalToken: proposal.proposalToken,
              expectedRevision: proposal.expectedRevision,
              idempotencyKey: `apply_${proposal.proposalId}`,
            }),
          },
        );
        const data = (await res.json()) as { ok?: boolean; error?: string; portal?: unknown };
        if (!res.ok || !data.ok) {
          setProposalStates((prev) => ({
            ...prev,
            [proposal.proposalId]: {
              status: "error",
              note: data.error || "Could not apply proposal.",
            },
          }));
          if (data.portal) {
            window.dispatchEvent(
              new CustomEvent("clearintake:portal-updated", { detail: data.portal }),
            );
          }
          return;
        }
        setProposalStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "applied", note: "Applied to checklist." },
        }));
        if (data.portal) {
          window.dispatchEvent(
            new CustomEvent("clearintake:portal-updated", { detail: data.portal }),
          );
        }
      } catch {
        setProposalStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "error", note: "Network error while applying." },
        }));
      }
    },
    [config.portalToken],
  );

  const quickPrompts = useMemo(() => {
    if (config.mode === "portal") {
      return [
        "What documents or months are still missing?",
        "Draft a polite follow-up email for the remaining items",
        "My operating account closed in June — help me log an exception",
      ];
    }
    return [
      "What should I require for a Vendor COI & W-9 checklist?",
      "How does ClearIntake catch missing bank statement months?",
    ];
  }, [config.mode]);

  return (
    <div className="ci-chat-shell" data-chat-audience={session.audience}>
      <div className="ci-chat-toolbar">
        <span className="ci-chat-role-badge">
          {session.audience === "reviewer"
            ? "Reviewer Mode"
            : session.audience === "client"
              ? "Client Verification Assistant"
              : "Intake Studio Assistant"}
        </span>
        <div className="ci-chat-toolbar-actions">
          {isBusy ? (
            <button type="button" className="btn-secondary ci-chat-mini-btn" onClick={() => stop()}>
              Stop
            </button>
          ) : null}
          <button
            type="button"
            className="btn-secondary ci-chat-mini-btn"
            onClick={() => clearHistory()}
            disabled={isBusy || messages.length === 0}
          >
            Clear chat
          </button>
        </div>
      </div>

      <div ref={logRef} className="ci-chat-log" role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="ci-chat-empty">
            <p>
              {config.mode === "portal"
                ? `Ask about missing months, failed Tax ID check digits, COI expiration dates, or log an exception for ${config.entityName || "this packet"}.`
                : "Ask how to structure onboarding checklists, verify ACORD 25 COIs and W-9s, or sync columns to monday.com."}
            </p>
            <div className="ci-chat-chips">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="ci-chat-chip"
                  onClick={() => void handleSubmit(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m: UIMessage) => (
            <div key={m.id} className={`chat-bubble chat-${m.role === "user" ? "client" : "assistant"}`}>
              <div className="chat-role">
                {m.role === "user" ? "You" : "ClearIntake Assistant"}
              </div>
              <div className="chat-body">
                {m.parts.map((part, idx) => {
                  if (part.type === "text") {
                    return (
                      <p key={idx} className="ci-chat-text-part">
                        {part.text}
                      </p>
                    );
                  }
                  if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
                    const toolPart = part as unknown as {
                      type: string;
                      toolName?: string;
                      state?: string;
                      output?: unknown;
                    };
                    const tName =
                      toolPart.toolName ||
                      (part.type.startsWith("tool-") ? part.type.slice(5) : "tool");
                    const isDone = toolPart.state === "output-available";
                    const out = toolPart.output;

                    if (isDone && isActionProposal(out)) {
                      const pState = proposalStates[out.proposalId] ?? { status: "idle" };
                      return (
                        <div key={idx} className="ci-proposal-card" data-proposal-action={out.action}>
                          <div className="ci-proposal-head">
                            <strong>{out.title}</strong>
                            <span className="ci-proposal-tag">Rev #{out.expectedRevision}</span>
                          </div>
                          <p className="ci-proposal-reason">{out.reason}</p>
                          {pState.status === "idle" ? (
                            <div className="ci-proposal-actions">
                              <button
                                type="button"
                                className="btn-primary ci-chat-mini-btn"
                                onClick={() => void handleApplyProposal(out)}
                              >
                                Confirm &amp; Apply
                              </button>
                              <button
                                type="button"
                                className="btn-secondary ci-chat-mini-btn"
                                onClick={() =>
                                  setProposalStates((prev) => ({
                                    ...prev,
                                    [out.proposalId]: { status: "dismissed" },
                                  }))
                                }
                              >
                                Dismiss
                              </button>
                            </div>
                          ) : (
                            <p className={`ci-proposal-status is-${pState.status}`}>
                              {pState.status === "applying"
                                ? "Applying to checklist..."
                                : pState.status === "applied"
                                  ? `✓ ${pState.note || "Applied"}`
                                  : pState.status === "dismissed"
                                    ? "Dismissed"
                                    : `✕ ${pState.note || "Failed"}`}
                            </p>
                          )}
                        </div>
                      );
                    }

                    if (isDone && isDraftFollowup(out)) {
                      return (
                        <div key={idx} className="ci-proposal-card">
                          <div className="ci-proposal-head">
                            <strong>{out.title}</strong>
                          </div>
                          <pre className="ci-followup-pre">{out.emailText}</pre>
                          <div className="ci-proposal-actions">
                            <button
                              type="button"
                              className="btn-secondary ci-chat-mini-btn"
                              onClick={() => {
                                void navigator.clipboard?.writeText(out.emailText);
                                setCopiedId(`${m.id}-${idx}`);
                                setTimeout(() => setCopiedId(null), 2000);
                              }}
                            >
                              {copiedId === `${m.id}-${idx}` ? "Copied!" : "Copy email"}
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={idx} className="ci-tool-progress">
                        <span>{isDone ? "✓" : "⋯"}</span>{" "}
                        <span>{formatToolLabel(tName)}</span>
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            </div>
          ))
        )}

        {isBusy ? (
          <div className="ci-typing-indicator" role="status" aria-live="polite">
            <span className="ci-dot" />
            <span className="ci-dot" />
            <span className="ci-dot" />
            <span>Verifying checklist details...</span>
          </div>
        ) : null}

        {error ? (
          <p className="banner-error" role="alert">
            Assistant connection interrupted. Send your message again to reconnect.
          </p>
        ) : null}
      </div>

      <form
        className="ci-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <label className="visually-hidden" htmlFor="ci-advisor-input">
          Message ClearIntake Assistant
        </label>
        <textarea
          id="ci-advisor-input"
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="Ask about a missing month, COI date, or exception..."
          disabled={isBusy}
        />
        <button type="submit" className="btn-primary" disabled={isBusy || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}

function ChatIslandApp({ config }: { config: ChatIslandConfig }) {
  const [session, setSession] = useState<AdvisorSessionInfo | null>(null);
  const [initError, setInitError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadSession = async () => {
      try {
        const res = await fetch("/api/v1/advisor/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: config.mode,
            portalToken: config.portalToken,
            workspaceId: config.workspaceId,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string } & Partial<AdvisorSessionInfo>;
        if (!active) return;
        if (!res.ok || !data.ok || !data.roomId || !data.advisorTicket || !data.audience) {
          setInitError(data.error || "Could not start assistant session.");
          return;
        }
        setSession({
          roomId: data.roomId,
          advisorTicket: data.advisorTicket,
          audience: data.audience,
          portalRevision: data.portalRevision,
        });
      } catch {
        if (active) setInitError("Could not connect to ClearIntake Assistant.");
      }
    };
    void loadSession();
    return () => {
      active = false;
    };
  }, [config.mode, config.portalToken, config.workspaceId]);

  if (initError) {
    return (
      <div className="ci-chat-shell">
        <p className="banner-error" role="alert">
          {initError}
        </p>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="ci-chat-shell">
        <p className="hint" role="status">
          Connecting verification assistant...
        </p>
      </div>
    );
  }
  return <ConnectedChat config={config} session={session} />;
}

const mountedRoots = new WeakMap<HTMLElement, Root>();

export function mountChatIsland(container: HTMLElement, config: ChatIslandConfig): void {
  let root = mountedRoots.get(container);
  if (!root) {
    root = createRoot(container);
    mountedRoots.set(container, root);
  }
  root.render(<ChatIslandApp config={config} />);
}

export function unmountChatIsland(container: HTMLElement): void {
  const root = mountedRoots.get(container);
  if (root) {
    root.unmount();
    mountedRoots.delete(container);
  }
}

declare global {
  interface Window {
    ClearIntakeChatIsland?: {
      mount: typeof mountChatIsland;
      unmount: typeof unmountChatIsland;
    };
  }
}

window.ClearIntakeChatIsland = {
  mount: mountChatIsland,
  unmount: unmountChatIsland,
};
