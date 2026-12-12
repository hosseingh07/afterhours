import fs from "node:fs";
import path from "node:path";

interface LockInfo {
  pid: number;
  at: string;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Makes sure only one agent loop touches the wallet and the event log.
 * A lock left behind by a dead process is reclaimed automatically.
 */
export function acquireLock(file: string): () => void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const info: LockInfo = { pid: process.pid, at: new Date().toISOString() };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(info), { flag: "wx" });
      return () => {
        try {
          if (readLock(file)?.pid === process.pid) fs.unlinkSync(file);
        } catch {
          // Nothing to clean up.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = readLock(file);
      if (existing && existing.pid !== process.pid && isAlive(existing.pid)) {
        throw new Error(`another agent loop is already running (pid ${existing.pid}, since ${existing.at})`);
      }
      try {
        fs.unlinkSync(file);
      } catch {
        // Removed by a concurrent starter; loop and retry.
      }
    }
  }
  throw new Error("could not acquire the agent lock");
}

/**
 * Ends a loop that was started elsewhere: another terminal, or detached in the background.
 * Windows terminates the process at once, so run it between cycles, when nothing is in flight.
 */
export function stopOtherLoop(file: string): { stopped: boolean; pid: number | null } {
  const existing = readLock(file);
  if (!existing || existing.pid === process.pid || !isAlive(existing.pid)) {
    try {
      fs.unlinkSync(file);
    } catch {
      // Nothing to clean up.
    }
    return { stopped: false, pid: null };
  }
  process.kill(existing.pid, "SIGTERM");
  return { stopped: true, pid: existing.pid };
}

function readLock(file: string): LockInfo | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LockInfo>;
    return typeof parsed.pid === "number" ? { pid: parsed.pid, at: String(parsed.at ?? "") } : null;
  } catch {
    return null;
  }
}
