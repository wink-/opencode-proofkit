// Faults around a proof, said for the plugin's callers: the `/proof` command and the `proofkit_proof` tool.
//
// A fault in the setup stops a proof before it has a result: a refused `.proofkitignore` line, a directory that
// cannot be read. There is no verdict to report then, and no card, and that has to be said in so many words, or
// the reader takes silence for a failed check. The CLI prints the same fault as its one `error:` line.
import { readFileSync, statSync } from "node:fs"
import { proofPaths, renderCard, type ProofReport } from "./proof"

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Why a proof could not run, for the agent that asked for it: what stopped it, that nothing was checked, and
 * that this is not a failing check to fix in the code. One string, used as it is by both callers. */
export function noVerdict(error: unknown): string {
  return (
    `The proof could not run: ${messageOf(error)}. ` +
    "No verdict was reached, no proof card was written and nothing was checked. " +
    "This is a fault in the setup, not a failing check: fix what the message names, then run the proof again."
  )
}

export type Written = { ok: true; card: string; json: string } | { ok: false; reason: string; onDisk: string }

/** The result of writing the card and the report under `directory`, or the reason they could not be written
 * and, in `onDisk`, what the failed attempt left there. The proof itself has run by then, so its verdict
 * stands and is still reported; only the files are missing. */
export function written(write: () => { card: string; json: string }, directory: string, report: ProofReport): Written {
  try {
    const paths = write()
    return { ok: true, card: paths.card, json: paths.json }
  } catch (error) {
    return { ok: false, reason: messageOf(error), onDisk: leftOnDisk(report, proofPaths(directory)) }
  }
}

// What is on disk after a write failed, as the second half of the caller's sentence. The card is written
// before the report, so a card that is this run's means the report's write failed; anything else there was
// left by an earlier run.
export function leftOnDisk(report: ProofReport, paths: { card: string; json: string }): string {
  const isThisRun = (path: string): boolean => {
    try {
      return readFileSync(path, "utf8") === renderCard(report)
    } catch {
      return false
    }
  }
  const file = (path: string): boolean => {
    try {
      return statSync(path).isFile()
    } catch {
      return false
    }
  }
  const card = file(paths.card)
  const json = file(paths.json)
  if (card && isThisRun(paths.card)) {
    return `PROOF.md is on disk with this run's card; proof.json could not be written${json ? ", and the one on disk is from an earlier run" : ""}.`
  }
  if (!card && !json) return "PROOF.md and proof.json are not on disk."
  const there = [card ? "PROOF.md" : "", json ? "proof.json" : ""].filter(Boolean).join(" and ")
  const gone = [card ? "" : "PROOF.md", json ? "" : "proof.json"].filter(Boolean).join(" and ")
  return `nothing of this run was written: the ${there} on disk ${card && json ? "are" : "is"} from an earlier run${gone ? `, and there is no ${gone}` : ""}.`
}
