// Faults around a proof, said for the plugin's callers: the `/proof` command and the `proofkit_proof` tool.
//
// A fault in the setup stops a proof before it has a result: a refused `.proofkitignore` line, a directory that
// cannot be read. There is no verdict to report then, and no card, and that has to be said in so many words, or
// the reader takes silence for a failed check. The CLI prints the same fault as its one `error:` line.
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

export type Written = { ok: true; card: string; json: string } | { ok: false; reason: string }

/** The result of writing the card, or the reason it could not be written. The proof itself has run by then, so
 * its verdict stands and is still reported; only the card is missing. */
export function written(write: () => { card: string; json: string }): Written {
  try {
    const paths = write()
    return { ok: true, card: paths.card, json: paths.json }
  } catch (error) {
    return { ok: false, reason: messageOf(error) }
  }
}
