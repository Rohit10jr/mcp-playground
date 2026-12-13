import { connection } from "next/server";
import { redirect } from "next/navigation";
import { ChatApp } from "@/app/components/chat-app";
import { SetupNotice } from "@/app/components/setup-notice";
import { pageSession } from "@/lib/page-session";
import { readSettings } from "@/lib/settings";

export default async function Home() {
  await connection();
  const result = readSettings();
  if (!result.ok) {
    return <SetupNotice problems={result.problems} />;
  }
  if (!(await pageSession(result.settings))) {
    redirect("/login");
  }
  return (
    <>
      <header className="site-header">
        <h1>Web agent</h1>
        <form method="post" action="/api/logout">
          <button type="submit" className="secondary small">
            Log out
          </button>
        </form>
      </header>
      {result.settings.groqApiKey ? null : (
        <p className="notice error banner" role="alert">
          GROQ_API_KEY is not set on the server, so the agent cannot answer. See web-agent/README.md.
        </p>
      )}
      <ChatApp model={result.settings.model} />
    </>
  );
}
