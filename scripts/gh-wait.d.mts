// Types of scripts/gh-wait.mjs for the type check of its test (tests/gh-wait-test.ts).
export interface Response {
  status: number | null;
  headers: Record<string, string>;
  body: string;
}
export interface Run {
  status: string;
  conclusion?: string | null;
  head_sha?: string;
  html_url?: string;
}
export type Step = { done: Run } | { fatal: string } | { waitS: number; reason: string; trouble: number; etag?: string };
export const KINDS: Record<'typecheck' | 'suites' | 'mutations' | 'browser' | 'rules' | 'check' | 'gate', number>;
export const MIN_EVERY: number;
export function parseResponse(text: string | null | undefined): Response;
export function nextStep(resp: Response, ctx: { now: number; every: number; trouble?: number }): Step;
export function runId(arg: unknown): string | null;
export function repoFromRemote(url: unknown): string | null;
export function waitForRun(
  id: string,
  opts?: { repo?: string; first?: number; every?: number; timeoutMin?: number; log?: (s: string) => void },
): Promise<{ code: number; run?: Run; jobs?: { name: string; status: string; conclusion: string | null }[] }>;
