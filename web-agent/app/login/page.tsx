import { connection } from "next/server";
import { redirect } from "next/navigation";
import { SetupNotice } from "@/app/components/setup-notice";
import { pageSession } from "@/lib/page-session";
import { readSettings } from "@/lib/settings";

export const metadata = { title: "Log in - Web agent" };

function errorText(error: string | undefined, retry: string | undefined): string | undefined {
  if (error === "wrong") {
    return "Wrong password.";
  }
  if (error === "limited") {
    return `Too many wrong passwords. Try again in ${Number(retry) || 60} seconds.`;
  }
  return undefined;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await connection();
  const result = readSettings();
  if (!result.ok) {
    return <SetupNotice problems={result.problems} />;
  }
  if (await pageSession(result.settings)) {
    redirect("/");
  }
  const { error, retry } = await searchParams;
  const message = errorText(error, retry);
  return (
    <main className="narrow">
      <h1>Web agent</h1>
      <p>An MCP host in the browser: chat with the blog and Notion through their MCP servers.</p>
      <form method="post" action="/api/login" className="login-form">
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          aria-describedby={message ? "login-error" : undefined}
        />
        {message ? (
          <p id="login-error" className="error" role="alert">
            {message}
          </p>
        ) : null}
        <button type="submit">Log in</button>
      </form>
    </main>
  );
}
