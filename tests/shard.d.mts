// Types of tests/shard.mjs for its test.
export interface Suite {
  name: string;
  size: number;
}
export interface PartReport {
  part: number;
  parts: number;
  ms: number;
  suites: Record<string, number>;
}
export function parseShard(text: string | undefined): { part: number; parts: number } | null;
export function suiteSize(path: string): number;
export function split(suites: Suite[], parts: number): string[][];
export function checkReports(reports: PartReport[], names: string[]): string[];
