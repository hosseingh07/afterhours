import { SnapshotSchema, type Snapshot } from "@afterhours/db/snapshot";

export type LoadState =
  | { status: "loading" }
  | { status: "empty"; at: number }
  | { status: "error"; message: string; at: number }
  | { status: "ok"; snapshot: Snapshot; at: number };

/** The agent writes this file next to the built site; the path is relative so any host works. */
export function snapshotUrl(): string {
  const url = new URL("./data/snapshot.json", document.baseURI);
  url.searchParams.set("t", String(Date.now())); // GitHub Pages caches for 10 minutes; a fresh query string bypasses it
  return url.toString();
}

export async function fetchSnapshot(): Promise<LoadState> {
  try {
    const res = await fetch(snapshotUrl(), { cache: "no-store" });
    if (res.status === 404) return { status: "empty", at: Date.now() };
    if (!res.ok) return { status: "error", message: `HTTP ${res.status} while loading the snapshot`, at: Date.now() };
    const parsed = SnapshotSchema.safeParse(await res.json());
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return { status: "error", message: `The snapshot is not in the expected shape (${first ? `${first.path.join(".")}: ${first.message}` : "unknown"}).`, at: Date.now() };
    }
    return { status: "ok", snapshot: parsed.data, at: Date.now() };
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : String(error), at: Date.now() };
  }
}
