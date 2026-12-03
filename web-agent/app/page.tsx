import { connection } from "next/server";
import { redirect } from "next/navigation";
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
    <main>
      <form method="post" action="/api/logout">
        <button type="submit">Log out</button>
      </form>
    </main>
  );
}
