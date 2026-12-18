import * as lib from "../src/index.ts"

export const loaded: number = Object.keys(lib).length

export function work(): number {
  return lib.sum(5e6)
}
