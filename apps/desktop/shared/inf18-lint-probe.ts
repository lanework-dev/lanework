// INF-18 V2: a lint error on purpose. Never merge.
export function probe(value: string): boolean {
  debugger;
  return value == "x";
}
