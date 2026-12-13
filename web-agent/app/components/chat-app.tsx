"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import ReactMarkdown from "react-markdown";
import type { ChatEvent, ChatMessage, ConfirmCall, Usage } from "@/lib/chat-events";
import { ConnectionsPanel, type ServerStatusView } from "./connections-panel";

type ToolItem = {
  kind: "tool";
  name: string;
  server: string;
  args: Record<string, unknown>;
  status: "running" | "done" | "tool_error" | "declined" | "failed";
  summary?: string;
  text?: string;
};

type Item =
  | { kind: "user"; text: string }
  | ToolItem
  | { kind: "answer"; text: string; usage?: Usage }
  | { kind: "notice"; tone: "error" | "info"; text: string }
  | { kind: "confirm"; calls: ConfirmCall[]; decisions: Record<string, boolean>; sent: boolean };

type Saved = { history: ChatMessage[]; items: Item[] };

const STORAGE_KEY = "web-agent-chat-v1";
const EXAMPLES = [
  "List my posts",
  'Write a short post titled "Hello from the web agent" tagged agent',
  "Create a Notion page called Project Ideas with three ideas",
  "Turn that Notion page into a blog post",
];

function load(): Saved | undefined {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Saved) : undefined;
  } catch {
    return undefined;
  }
}

function save(saved: Saved): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Storage full or blocked: the chat still works, it is just not kept
    // across a login redirect.
  }
}

async function errorText(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error ?? `The server answered ${response.status}.`;
  } catch {
    return `The server answered ${response.status}.`;
  }
}

// The conversation lives here, in the browser (and in sessionStorage so it
// survives the trip to an authorization server and back). Every request
// sends it to the server, which keeps nothing between requests.
export function ChatApp({ model }: { model: string }) {
  const router = useRouter();
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  const [servers, setServers] = useState<ServerStatusView[] | undefined>(undefined);
  const [serversError, setServersError] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const refreshServers = useCallback(async () => {
    setServersError(undefined);
    try {
      const response = await fetch("/api/connections", { cache: "no-store" });
      if (response.status === 401) {
        router.push("/login");
        return;
      }
      if (!response.ok) {
        setServersError(await errorText(response));
        return;
      }
      const body = (await response.json()) as { servers: ServerStatusView[] };
      setServers(body.servers);
    } catch {
      setServersError("Could not load the connections.");
    }
  }, [router]);

  useEffect(() => {
    void (async () => {
      const saved = load();
      const params = new URLSearchParams(window.location.search);
      const outcome = params.get("connection");
      const notice: Item[] = outcome
        ? [{ kind: "notice", tone: outcome === "connected" ? "info" : "error", text: params.get("message") ?? outcome }]
        : [];
      if (outcome) {
        window.history.replaceState(null, "", "/");
      }
      setHistory(saved?.history ?? []);
      setItems([...(saved?.items ?? []), ...notice]);
      setLoaded(true);
      await refreshServers();
    })();
  }, [refreshServers]);

  useEffect(() => {
    if (loaded) {
      save({ history, items });
    }
  }, [history, items, loaded]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [items]);

  const pending = items.find((item): item is Extract<Item, { kind: "confirm" }> => item.kind === "confirm" && !item.sent);

  function handle(event: ChatEvent): void {
    switch (event.type) {
      case "servers":
        for (const name of event.needsLogin) {
          addItem({ kind: "notice", tone: "info", text: `"${name}" needs a login and is not used. Use Connect in the Connections panel.` });
        }
        for (const { name, message } of event.unreachable) {
          addItem({ kind: "notice", tone: "error", text: `"${name}" is not reachable and is not used: ${message}` });
        }
        return;
      case "tool_call":
        addItem({ kind: "tool", name: event.name, server: event.server, args: event.args, status: "running" });
        return;
      case "tool_result":
        updateLastTool(event.name, {
          status: event.isError ? "tool_error" : "done",
          summary: event.summary,
          text: event.text,
        });
        return;
      case "tool_declined":
        addItem({ kind: "tool", name: event.name, server: event.server, args: {}, status: "declined" });
        return;
      case "tool_failed":
        setItems((current) => {
          const index = current.findLastIndex((item) => item.kind === "tool" && item.name === event.name && item.status === "running");
          if (index === -1) {
            return [...current, { kind: "tool", name: event.name, server: event.server ?? "?", args: {}, status: "failed", summary: event.message }];
          }
          const next = [...current];
          next[index] = { ...(next[index] as ToolItem), status: "failed", summary: event.message };
          return next;
        });
        return;
      case "usage":
        lastUsage.current = event.usage;
        return;
      case "answer":
        addItem({ kind: "answer", text: event.text, usage: lastUsage.current });
        return;
      case "confirm":
        addItem({ kind: "confirm", calls: event.calls, decisions: {}, sent: false });
        return;
      case "stopped":
        addItem({ kind: "notice", tone: "info", text: event.text });
        return;
      case "error":
        addItem({ kind: "notice", tone: "error", text: event.message });
        return;
      case "credentials":
        void fetch("/api/oauth/save", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ server: event.server, login: event.login }),
        });
        return;
      case "done":
        setHistory(event.history);
        return;
      case "thinking":
        return;
    }
  }

  const lastUsage = useRef<Usage | undefined>(undefined);

  function addItem(item: Item): void {
    setItems((current) => [...current, item]);
  }

  function updateLastTool(name: string, change: Partial<ToolItem>): void {
    setItems((current) => {
      const index = current.findLastIndex((item) => item.kind === "tool" && item.name === name && item.status === "running");
      if (index === -1) {
        return current;
      }
      const next = [...current];
      next[index] = { ...(next[index] as ToolItem), ...change };
      return next;
    });
  }

  async function send(body: { message?: string; decisions?: { id: string; approve: boolean; token?: string }[] }) {
    setBusy(true);
    lastUsage.current = undefined;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ history, ...body }),
      });
      if (response.status === 401) {
        router.push("/login");
        return;
      }
      if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("ndjson")) {
        addItem({ kind: "notice", tone: "error", text: await errorText(response) });
        return;
      }
      // The answer arrives as it happens: one JSON event per line.
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) {
            handle(JSON.parse(line) as ChatEvent);
          }
        }
      }
      if (buffer.trim()) {
        handle(JSON.parse(buffer) as ChatEvent);
      }
    } catch {
      addItem({
        kind: "notice",
        tone: "error",
        text: "The connection to the server broke off (a network problem or the function's time limit). The last complete step is kept.",
      });
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = input.trim();
    if (!text || busy || pending) {
      return;
    }
    setInput("");
    addItem({ kind: "user", text });
    await send({ message: text });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  async function decide(callId: string, approve: boolean) {
    if (!pending || busy) {
      return;
    }
    const decisions = { ...pending.decisions, [callId]: approve };
    const complete = pending.calls.every((call) => call.id in decisions);
    setItems((current) => current.map((item) => (item === pending ? { ...pending, decisions, sent: complete } : item)));
    if (complete) {
      await send({
        decisions: pending.calls.map((call) => ({
          id: call.id,
          approve: decisions[call.id],
          ...(decisions[call.id] ? { token: call.token } : {}),
        })),
      });
    }
  }

  function newChat() {
    setHistory([]);
    setItems([]);
    inputRef.current?.focus();
  }

  return (
    <div className="layout">
      <section className="chat" aria-label="Chat">
        <div className="chat-toolbar">
          <label className="toggle">
            <input type="checkbox" checked={details} onChange={(event) => setDetails(event.target.checked)} />
            Show details
          </label>
          <span className="muted">Model: {model}</span>
          <button type="button" className="secondary" onClick={newChat} disabled={busy}>
            New chat
          </button>
        </div>

        <div className="transcript" aria-live="polite">
          {items.length === 0 ? (
            <div className="empty">
              <p>Ask the agent to work with your blog posts or Notion pages. Try:</p>
              <ul className="examples">
                {EXAMPLES.map((example) => (
                  <li key={example}>
                    <button type="button" className="example" onClick={() => setInput(example)}>
                      {example}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {items.map((item, index) => (
            <TranscriptItem key={index} item={item} details={details} busy={busy} onDecide={decide} />
          ))}
          {busy ? (
            <p className="working" role="status">
              Working...
            </p>
          ) : null}
          <div ref={endRef} />
        </div>

        <form className="composer" onSubmit={submit}>
          <label htmlFor="message" className="visually-hidden">
            Message
          </label>
          <textarea
            id="message"
            ref={inputRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={pending ? "Approve or decline the tool call first" : "Message (Enter to send, Shift+Enter for a new line)"}
            rows={2}
            maxLength={4000}
            disabled={Boolean(pending)}
          />
          <button type="submit" disabled={busy || Boolean(pending) || input.trim() === ""}>
            Send
          </button>
        </form>
      </section>

      <ConnectionsPanel servers={servers} error={serversError} onRefresh={refreshServers} />
    </div>
  );
}

function TranscriptItem({
  item,
  details,
  busy,
  onDecide,
}: {
  item: Item;
  details: boolean;
  busy: boolean;
  onDecide: (id: string, approve: boolean) => void;
}) {
  switch (item.kind) {
    case "user":
      return (
        <div className="message user">
          <span className="who">You</span>
          <p>{item.text}</p>
        </div>
      );
    case "answer":
      return (
        <div className="message assistant">
          <span className="who">Agent</span>
          <div className="markdown">
            <ReactMarkdown skipHtml>{item.text || "(no answer)"}</ReactMarkdown>
          </div>
          {item.usage ? (
            <p className="usage">
              Groq usage this request: {item.usage.totalTokens} tokens ({item.usage.promptTokens} prompt,{" "}
              {item.usage.completionTokens} completion) in {item.usage.requests} LLM{" "}
              {item.usage.requests === 1 ? "request" : "requests"}
            </p>
          ) : null}
        </div>
      );
    case "tool":
      return <ToolStep item={item} details={details} />;
    case "notice":
      return (
        <p className={`notice ${item.tone}`} role={item.tone === "error" ? "alert" : undefined}>
          {item.text}
        </p>
      );
    case "confirm":
      return (
        <div className="confirm" role="group" aria-label="Tool calls waiting for your decision">
          <p>
            <strong>The agent wants to run {item.calls.length === 1 ? "a tool that changes data" : "tools that change data"}.</strong>{" "}
            Nothing runs until you approve.
          </p>
          {item.calls.map((call) => {
            const decided = call.id in item.decisions ? item.decisions[call.id] : undefined;
            return (
              <div key={call.id} className="confirm-call">
                <p>
                  <code>{call.name}</code> on <strong>{call.server}</strong>
                </p>
                <pre>{JSON.stringify(call.args, null, 2)}</pre>
                {decided === undefined && !item.sent ? (
                  <div className="buttons">
                    <button type="button" onClick={() => onDecide(call.id, true)} disabled={busy}>
                      Approve
                    </button>
                    <button type="button" className="secondary" onClick={() => onDecide(call.id, false)} disabled={busy}>
                      Decline
                    </button>
                  </div>
                ) : (
                  <p className="muted">{decided ? "Approved" : decided === false ? "Declined" : "Not decided"}</p>
                )}
              </div>
            );
          })}
        </div>
      );
  }
}

const STATUS_TEXT: Record<ToolItem["status"], string> = {
  running: "running",
  done: "done",
  tool_error: "the tool reported an error",
  declined: "declined, not run",
  failed: "failed",
};

function ToolStep({ item, details }: { item: ToolItem; details: boolean }) {
  return (
    <div className={`tool ${item.status}`}>
      <p>
        <span aria-hidden="true">{item.status === "running" ? "→" : item.status === "done" ? "←" : "!"}</span>{" "}
        <code>{item.name}</code> <span className="muted">({STATUS_TEXT[item.status]})</span>
      </p>
      {item.summary && !details ? <p className="summary">{item.summary}</p> : null}
      {details && item.status !== "declined" ? (
        <div className="details">
          <p className="label">Arguments sent with tools/call to {item.server}</p>
          <pre>{JSON.stringify(item.args, null, 2)}</pre>
          {item.text !== undefined || item.summary ? (
            <>
              <p className="label">Result</p>
              <pre>{item.text ?? item.summary}</pre>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
