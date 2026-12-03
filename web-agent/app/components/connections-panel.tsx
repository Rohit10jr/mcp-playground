"use client";

import { useState } from "react";
import type { ServerStatus } from "@/lib/connections";

export type ServerStatusView = ServerStatus;

const STATE_TEXT: Record<ServerStatusView["state"], string> = {
  connected: "connected",
  needs_login: "needs login",
  unreachable: "unreachable",
  not_configured: "not configured",
};

// Each MCP server and what this browser can do with it. "Connect" starts the
// OAuth login: the server answers with the authorization URL and the page
// goes there; the authorization server sends the browser back to
// /api/oauth/callback, which returns to this page.
export function ConnectionsPanel({
  servers,
  error,
  onRefresh,
}: {
  servers: ServerStatusView[] | undefined;
  error: string | undefined;
  onRefresh: () => Promise<void>;
}) {
  const [working, setWorking] = useState<string | undefined>(undefined);
  const [message, setMessage] = useState<string | undefined>(undefined);

  async function post(path: string, server: string): Promise<Response | undefined> {
    setWorking(server);
    setMessage(undefined);
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ server }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setMessage(body.error ?? `The server answered ${response.status}.`);
        return undefined;
      }
      return response;
    } catch {
      setMessage("Could not reach the web agent.");
      return undefined;
    } finally {
      setWorking(undefined);
    }
  }

  async function connect(server: string) {
    const response = await post("/api/oauth/start", server);
    const body = (await response?.json()) as { url?: string; connected?: boolean } | undefined;
    if (body?.url) {
      window.location.assign(body.url);
    } else if (body?.connected) {
      await onRefresh();
    }
  }

  async function disconnect(server: string) {
    if (await post("/api/oauth/disconnect", server)) {
      await onRefresh();
    }
  }

  return (
    <aside className="connections" aria-labelledby="connections-heading">
      <div className="connections-head">
        <h2 id="connections-heading">Connections</h2>
        <button type="button" className="secondary small" onClick={() => void onRefresh()}>
          Refresh
        </button>
      </div>
      {error ? (
        <p className="notice error" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="notice error" role="alert">
          {message}
        </p>
      ) : null}
      {!servers && !error ? <p className="muted">Checking the MCP servers...</p> : null}
      <ul className="server-list">
        {servers?.map((server) => (
          <li key={server.name} className="server">
            <div className="server-head">
              <strong>{server.name}</strong>
              <span className={`badge ${server.state}`}>{STATE_TEXT[server.state]}</span>
            </div>
            {"url" in server ? <p className="url">{server.url}</p> : null}
            {server.state === "connected" ? (
              <>
                <p className="muted">
                  {server.tools.length} {server.tools.length === 1 ? "tool" : "tools"}
                  {server.loggedIn ? ", logged in with OAuth" : ""}
                </p>
                <details>
                  <summary>Tools</summary>
                  <ul className="tools">
                    {server.tools.map((tool) => (
                      <li key={tool.name}>
                        <code>{tool.name}</code> {tool.confirm ? <span className="muted">(asks first)</span> : null}
                      </li>
                    ))}
                  </ul>
                </details>
                {server.warnings.map((warning) => (
                  <p key={warning} className="notice info">
                    {warning}
                  </p>
                ))}
                {server.loggedIn ? (
                  <button type="button" className="secondary small" onClick={() => void disconnect(server.name)} disabled={working !== undefined}>
                    Disconnect
                  </button>
                ) : null}
              </>
            ) : null}
            {server.state === "needs_login" ? (
              <button type="button" className="small" onClick={() => void connect(server.name)} disabled={working !== undefined}>
                {working === server.name ? "Connecting..." : "Connect"}
              </button>
            ) : null}
            {server.state === "unreachable" ? <p className="muted">{server.message}</p> : null}
            {server.state === "not_configured" ? (
              <p className="muted">
                Set <code>{server.variable}</code> on the server to use it.
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </aside>
  );
}
