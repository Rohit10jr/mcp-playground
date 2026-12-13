// Shown instead of the chat while the app is not set up. The app never runs
// without a password: the API answers 503 until these are fixed.
export function SetupNotice({ problems }: { problems: string[] }) {
  return (
    <main className="narrow">
      <h1>Set up the web agent</h1>
      <p>The chat is switched off until these environment variables are set:</p>
      <ul>
        {problems.map((problem) => (
          <li key={problem}>{problem}</li>
        ))}
      </ul>
      <p>
        Locally, put them in <code>web-agent/.env.local</code> (see <code>.env.example</code>) and restart. On Vercel,
        add them in the project&apos;s environment variables and redeploy. Generate a session secret with{" "}
        <code>openssl rand -base64 32</code>.
      </p>
    </main>
  );
}
