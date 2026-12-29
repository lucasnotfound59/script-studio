import assert from "node:assert/strict"
import test from "node:test"
import { readerMatches, readerSource } from "../shared/reader.ts"

const path = "正文/第一章.md"
function open(id: string, dirty: boolean, file = path) {
  return { book: { id }, path: file, file: { dirty } }
}

test("only the requested project and relative path can supply a live manuscript", () => {
  const otherBook = open("other", true)
  const otherPath = open("book", true, "资料/第一章.md")
  const background = [otherBook, otherPath]
  assert.equal(readerSource("book", path, otherBook, background), undefined)
  const parked = open("book", false)
  assert.equal(readerSource("book", path, undefined, [...background, parked]), parked)
})

test("prefer unsaved text to a clean copy, breaking ties in favor of the current editor", () => {
  const current = open("book", false)
  const parked = open("book", false)
  assert.equal(readerSource("book", path, current, [parked]), current)
  parked.file.dirty = true
  assert.equal(readerSource("book", path, current, [parked]), parked)
  current.file.dirty = true
  assert.equal(readerSource("book", path, current, [parked]), current)
})

test("search uses literal text and returns offsets in the original manuscript", () => {
  const punctuation = ".*+?^$()|[]{}\\"
  assert.deepEqual(readerMatches("开头" + punctuation + punctuation, punctuation), [2, 2 + punctuation.length])
  assert.deepEqual(readerMatches("İ🌙Aa\nAa", "aa"), [3, 6])
  assert.deepEqual(readerMatches("重重重", "重重"), [0])
  assert.deepEqual(readerMatches("重重重", "重重", true), [0, 1])
  assert.deepEqual(readerMatches("İ🌙Aa\nAa", "aa", true), [])
  assert.deepEqual(readerMatches("第一句\n第二句", "第"), [0, 4])
  assert.deepEqual(readerMatches("雨", ""), [])
  assert.deepEqual(readerMatches("", "雨"), [])
})
