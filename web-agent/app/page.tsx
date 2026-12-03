import { connection } from "next/server";
import { readSettings } from "@/lib/settings";

export default async function Home() {
  await connection();
  const result = readSettings();
  return <main>{result.ok ? result.settings.servers.map(({ name }) => name).join(", ") : result.problems.join(" ")}</main>;
}
