/**
 * The five event types the spec asks for, plus two for transparency:
 * `cycle` is the heartbeat of every loop pass, `system` is startup / kill-switch / config.
 */
export const EVENT_TYPES = ["payment", "decision", "trade", "risk_block", "error", "cycle", "system"] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export interface Event {
  /** Monotonic integer, also the insertion order. */
  id: number;
  /** ISO-8601 UTC timestamp. */
  ts: string;
  type: EventType;
  payload: Record<string, unknown>;
  /** Chain transaction hash when the event produced one. */
  tx_hash: string | null;
}

export function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && (EVENT_TYPES as readonly string[]).includes(value);
}
