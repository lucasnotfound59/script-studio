import { inflateRawSync } from "node:zlib"
import {
  isSafePluginRelativePath,
  MAX_PLUGIN_ARCHIVE_BYTES,
  MAX_PLUGIN_ENTRIES,
  MAX_PLUGIN_FILE_BYTES,
  MAX_PLUGIN_TOTAL_BYTES
} from "../../shared/plugins.ts"

export class ZipSecurityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ZipSecurityError"
  }
}

export interface SafeZipArchive {
  /** Normalized forward-slash relative file paths mapped to uncompressed bytes. */
  entries: Map<string, Buffer>
  /** Sorted list of all file paths in `entries`. */
  files: string[]
}

const EOCD_SIG = 0x06054b50
const CENTRAL_DIR_SIG = 0x02014b50
const LOCAL_FILE_SIG = 0x04034b50

const METHOD_STORE = 0
const METHOD_DEFLATE = 8

const FLAG_ENCRYPTED = 0x0001
const UNIX_FILE_TYPE_MASK = 0o170000
const UNIX_SYMLINK = 0o120000
const UNIX_REG_FILE = 0o100000
const UNIX_DIR = 0o040000

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  CRC_TABLE[i] = c >>> 0
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function findEocd(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(i + 20)
      if (i + 22 + commentLen === buf.length) return i
    }
  }
  throw new ZipSecurityError("无法识别的 ZIP 压缩包格式。")
}

function validateEntryPath(rawName: string): { path: string; isDirectory: boolean } {
  if (!rawName || rawName.includes("\0")) throw new ZipSecurityError("压缩包包含非法文件名。")
  if (rawName.includes("\\")) throw new ZipSecurityError("压缩包路径不能包含反斜杠。")
  if (rawName.startsWith("/")) throw new ZipSecurityError("压缩包不能包含绝对路径。")
  if (/^[A-Za-z]:/.test(rawName)) throw new ZipSecurityError("压缩包不能包含盘符路径。")
  const isDirectory = rawName.endsWith("/")
  const trimmed = isDirectory ? rawName.slice(0, -1) : rawName
  if (isDirectory && !trimmed) throw new ZipSecurityError("压缩包包含非法目录路径。")
  if (!isSafePluginRelativePath(trimmed)) {
    throw new ZipSecurityError("压缩包包含不安全的路径：" + rawName.slice(0, 80))
  }
  return { path: trimmed, isDirectory }
}

function unwrapSingleRoot(entries: Map<string, Buffer>): Map<string, Buffer> {
  if (entries.has("manifest.json")) return entries
  const firstSegments = new Set<string>()
  for (const key of entries.keys()) {
    const slash = key.indexOf("/")
    if (slash === -1) return entries
    firstSegments.add(key.slice(0, slash))
    if (firstSegments.size > 1) return entries
  }
  const [root] = firstSegments
  if (!root || !entries.has(root + "/manifest.json")) return entries
  const prefix = root + "/"
  const stripped = new Map<string, Buffer>()
  for (const [key, value] of entries) {
    const next = key.slice(prefix.length)
    if (!isSafePluginRelativePath(next)) throw new ZipSecurityError("压缩包目录结构不安全。")
    if (stripped.has(next)) throw new ZipSecurityError("压缩包存在重复文件路径。")
    stripped.set(next, value)
  }
  return stripped
}

/**
 * Pure-Node safe ZIP archive reader (`node:zlib` only).
 * Enforces strict path safety, rejects symlinks and encrypted entries,
 * validates CRC-32 and byte counts, and bounds total/per-file expansion.
 */
export function readZipSafe(input: Buffer, limits?: {
  maxArchiveBytes?: number
  maxTotalBytes?: number
  maxFileBytes?: number
  maxEntries?: number
}): SafeZipArchive {
  const maxArchiveBytes = limits?.maxArchiveBytes ?? MAX_PLUGIN_ARCHIVE_BYTES
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_PLUGIN_TOTAL_BYTES
  const maxFileBytes = limits?.maxFileBytes ?? MAX_PLUGIN_FILE_BYTES
  const maxEntries = limits?.maxEntries ?? MAX_PLUGIN_ENTRIES

  if (!Buffer.isBuffer(input) || input.length < 22) {
    throw new ZipSecurityError("无效或损坏的 ZIP 压缩包。")
  }
  if (input.length > maxArchiveBytes) {
    throw new ZipSecurityError("插件压缩包不能超过 32 MB。")
  }

  const eocdOffset = findEocd(input)
  const diskNum = input.readUInt16LE(eocdOffset + 4)
  const cdDiskNum = input.readUInt16LE(eocdOffset + 6)
  const entryCountDisk = input.readUInt16LE(eocdOffset + 8)
  const entryCountTotal = input.readUInt16LE(eocdOffset + 10)
  const cdSize = input.readUInt32LE(eocdOffset + 12)
  const cdOffset = input.readUInt32LE(eocdOffset + 16)

  if (diskNum !== 0 || cdDiskNum !== 0 || entryCountDisk !== entryCountTotal) {
    throw new ZipSecurityError("不支持分卷 ZIP 压缩包。")
  }
  if (entryCountTotal === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new ZipSecurityError("不支持 ZIP64 压缩包。")
  }
  if (entryCountTotal > maxEntries) {
    throw new ZipSecurityError("压缩包文件数量超过上限。")
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipSecurityError("压缩包目录表已损坏。")
  }

  const entries = new Map<string, Buffer>()
  const dirs = new Set<string>()
  const seenFiles = new Set<string>()
  let cursor = cdOffset
  let totalBytes = 0

  for (let i = 0; i < entryCountTotal; i++) {
    if (cursor + 46 > eocdOffset || input.readUInt32LE(cursor) !== CENTRAL_DIR_SIG) {
      throw new ZipSecurityError("压缩包中央目录项损坏。")
    }
    const flags = input.readUInt16LE(cursor + 8)
    const method = input.readUInt16LE(cursor + 10)
    const expectedCrc = input.readUInt32LE(cursor + 16)
    const compressedSize = input.readUInt32LE(cursor + 20)
    const declaredSize = input.readUInt32LE(cursor + 24)
    const nameLen = input.readUInt16LE(cursor + 28)
    const extraLen = input.readUInt16LE(cursor + 30)
    const commentLen = input.readUInt16LE(cursor + 32)
    const externalAttr = input.readUInt32LE(cursor + 38)
    const localOffset = input.readUInt32LE(cursor + 42)

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen
    if (recordEnd > eocdOffset) {
      throw new ZipSecurityError("压缩包目录项越界。")
    }

    const rawName = input.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8")
    cursor = recordEnd

    if (flags & FLAG_ENCRYPTED) {
      throw new ZipSecurityError("不支持加密的 ZIP 压缩包。")
    }

    // Reject symlinks and non-regular POSIX special files (FIFOs, devices, sockets) across Unix/Darwin hosts.
    const posixMode = externalAttr >>> 16
    const fileType = posixMode & UNIX_FILE_TYPE_MASK
    if (fileType === UNIX_SYMLINK) {
      throw new ZipSecurityError("压缩包不允许包含符号链接。")
    }
    if (fileType !== 0 && fileType !== UNIX_REG_FILE && fileType !== UNIX_DIR) {
      throw new ZipSecurityError("压缩包包含不支持的特殊文件。")
    }

    const { path, isDirectory } = validateEntryPath(rawName)
    // Skip macOS metadata noise only after path validation passes.
    if (path === "__MACOSX" || path.startsWith("__MACOSX/")) continue

    if (isDirectory || fileType === UNIX_DIR) {
      if (seenFiles.has(path)) throw new ZipSecurityError("压缩包存在同名文件与目录冲突。")
      dirs.add(path)
      continue
    }

    if (seenFiles.has(path) || dirs.has(path)) {
      throw new ZipSecurityError("压缩包包含重复路径：" + path)
    }

    // Check every parent prefix is not already a regular file.
    const parts = path.split("/")
    let parent = ""
    for (let p = 0; p < parts.length - 1; p++) {
      parent = parent ? parent + "/" + parts[p] : parts[p]
      if (seenFiles.has(parent)) throw new ZipSecurityError("压缩包路径冲突：" + path)
      dirs.add(parent)
    }

    if (declaredSize > maxFileBytes) {
      throw new ZipSecurityError("压缩包中单个文件超过 16 MB 上限。")
    }
    if (totalBytes + declaredSize > maxTotalBytes) {
      throw new ZipSecurityError("压缩包解压后总大小超过 32 MB 上限。")
    }
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new ZipSecurityError("压缩包使用了不支持的压缩算法。")
    }

    // Validate local file header matches bounds.
    if (localOffset + 30 > cdOffset || input.readUInt32LE(localOffset) !== LOCAL_FILE_SIG) {
      throw new ZipSecurityError("压缩包本地文件头损坏。")
    }
    const localFlags = input.readUInt16LE(localOffset + 6)
    if (localFlags & FLAG_ENCRYPTED) {
      throw new ZipSecurityError("不支持加密的 ZIP 压缩包。")
    }
    const localNameLen = input.readUInt16LE(localOffset + 26)
    const localExtraLen = input.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > cdOffset) {
      throw new ZipSecurityError("压缩包数据越界。")
    }

    const compressed = input.subarray(dataStart, dataEnd)
    const remainingBudget = Math.min(maxFileBytes, maxTotalBytes - totalBytes)
    let data: Buffer
    if (method === METHOD_STORE) {
      if (compressed.length > remainingBudget) {
        throw new ZipSecurityError("压缩包解压后超过大小上限。")
      }
      data = Buffer.from(compressed)
    } else {
      try {
        // Node's inflateRawSync rejects maxOutputLength === 0; allow 1 byte and verify exact remainingBudget.
        data = inflateRawSync(compressed, { maxOutputLength: Math.max(1, remainingBudget) })
        if (data.length > remainingBudget) {
          throw new ZipSecurityError("压缩包解压后超过大小上限（疑似压缩炸弹）。")
        }
      } catch (error) {
        if (error instanceof ZipSecurityError) throw error
        const code = (error as NodeJS.ErrnoException)?.code
        if (code === "ERR_BUFFER_TOO_LARGE") {
          throw new ZipSecurityError("压缩包解压后超过大小上限（疑似压缩炸弹）。")
        }
        throw new ZipSecurityError("压缩包文件解压失败。")
      }
    }

    if (data.length !== declaredSize) {
      throw new ZipSecurityError("压缩包文件大小校验失败。")
    }
    if (crc32(data) !== expectedCrc) {
      throw new ZipSecurityError("压缩包文件校验和不匹配。")
    }

    totalBytes += data.length
    if (totalBytes > maxTotalBytes) {
      throw new ZipSecurityError("压缩包解压后总大小超过 32 MB 上限。")
    }
    seenFiles.add(path)
    entries.set(path, data)
  }

  const normalized = unwrapSingleRoot(entries)
  return {
    entries: normalized,
    files: Array.from(normalized.keys()).sort()
  }
}
