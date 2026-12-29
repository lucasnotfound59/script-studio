type OpenDocument = { book: { id: string }; path: string; file: { dirty: boolean } }

export function readerSource<T extends OpenDocument>(project: string, path: string, desk: T | undefined, background: T[]) {
  const matches = (item: T) => item.book.id === project && item.path === path
  const current = desk && matches(desk) ? desk : undefined
  if (current?.file.dirty) return current
  return background.find(item => matches(item) && item.file.dirty) ?? current ?? background.find(matches)
}

// Match in the original string. Lowercasing it first can change UTF-16 offsets.
export function readerMatches(text: string, query: string, exact = false) {
  const positions: number[] = []
  if (!query) return positions
  if (exact) {
    // A global lookup counts overlapping hits and distinguishes letter case.
    for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + 1)) positions.push(at)
    return positions
  }
  const pattern = new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "giu")
  let match
  while ((match = pattern.exec(text))) positions.push(match.index)
  return positions
}
