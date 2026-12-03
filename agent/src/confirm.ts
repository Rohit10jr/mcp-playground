import type { ToolAnnotations } from "@modelcontextprotocol/client";

// Asks the user a yes/no question; injected so tests can script the answer.
export type AskUser = (question: string) => Promise<boolean>;

// Annotations are hints a server attaches to each tool in tools/list. The host
// (us), not the model, decides what to do with them; here they decide whether
// a person must approve a call first. The defaults come from the spec's
// ToolAnnotations (schema.ts, revision 2026-07-28): readOnlyHint defaults to
// false, and destructiveHint "Default: true", meaningful only when
// readOnlyHint is false. So a tool that says nothing is treated as possibly
// destructive and we ask. The SDK types (ToolAnnotationsSchema) mark every
// hint optional and apply no defaults, so the defaults are applied here.
// Hints come from the server and are only as trustworthy as that server.
export function needsConfirmation(annotations: ToolAnnotations | undefined): boolean {
  if (annotations?.readOnlyHint === true) {
    return false;
  }
  return annotations?.destructiveHint !== false;
}

// `name` is the prefixed name (`blog__delete_post`), so the question shows
// which server the call goes to.
export function confirmationQuestion(name: string, args: unknown): string {
  return `Allow ${name} ${JSON.stringify(args)}? [y/N] `;
}

export function isYes(answer: string): boolean {
  return /^\s*y(es)?\s*$/i.test(answer);
}
