// What the bench measures: the library's parse path on realistic input, looped long enough
// (well over 100 ms a call) that strobe's fixed cost per run stays small.
import { ms } from "../src/index.ts"

const INPUTS = ["1d", "2h", "3m", "4s", "5ms", "6w", "7mo", "8y", "90", "1.5h"]

export function parse(): number {
  let total = 0
  for (let i = 0; i < 600_000; i++) total += ms(INPUTS[i % INPUTS.length] as never)
  return total
}
