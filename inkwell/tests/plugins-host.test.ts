import test from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync } from "node:zlib"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdirSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { request as httpRequest } from "node:http"
import { makeServer } from "../server/http.ts"
import { Library } from "../server/files.ts"
import { PluginHost } from "../server/plugins/host.ts"
import { readZipSafe, ZipSecurityError } from "../server/plugins/zip.ts"
import { PLUGIN_API_VERSION, type PluginHostEvent } from "../shared/plugins.ts"

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  CRC_TABLE[i] = c >>> 0
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

type ZipInput = {
  name: string
  data: Buffer | string
  method?: 0 | 8
  flags?: number
  madeBy?: number
  externalAttr?: number
  corruptCrc?: boolean
}

function buildZip(entries: ZipInput[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8")
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8")
    const method = entry.method ?? 0
    const compressed = method === 8 ? deflateRawSync(raw) : raw
    const crc = entry.corruptCrc ? ((crc32(raw) ^ 1) >>> 0) : crc32(raw)
    const flags = entry.flags ?? 0
    const madeBy = entry.madeBy ?? (3 << 8)
    const externalAttr = entry.externalAttr ?? ((0o100644 << 16) >>> 0)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)

    localParts.push(local, nameBuf, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(madeBy, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt32LE(externalAttr, 38)
    central.writeUInt32LE(offset, 42)

    centralParts.push(central, nameBuf)
    offset += local.length + nameBuf.length + compressed.length
  }

  const cd = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cd, eocd])
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeProject(root: string, name: string, body = "# 第一章\n\n雾色渐浓。") {
  const dir = join(root, name)
  mkdirSync(join(dir, "正文"), { recursive: true })
  writeFileSync(join(dir, "正文", "第001章.md"), body, "utf8")
  return dir
}

const echoWorkerCode = `
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const received = [];
let ctxRef;

export function activate(ctx) {
  ctxRef = ctx;
  ctx.events.on((event) => {
    received.push(event);
  });
  ctx.ui.registerRpc("events.get", () => received);
  ctx.ui.registerRpc("events.clear", () => { received.length = 0; return true; });
  ctx.ui.registerRpc("meta.get", () => ({
    pluginId: ctx.pluginId,
    apiVersion: ctx.apiVersion,
    permissions: ctx.permissions.list(),
    grants: ctx.permissions.projectGrants(),
    hasHome: Boolean(process.env.HOME),
    hasCodexHome: Boolean(process.env.CODEX_HOME),
    hasSecret: Boolean(process.env.TEST_HOST_SECRET),
    storageDir: ctx.storage.dir
  }));
  ctx.ui.registerRpc("docs.projects", () => ctx.documents.listAuthorizedProjects());
  ctx.ui.registerRpc("docs.list", (p) => ctx.documents.list(p.projectId));
  ctx.ui.registerRpc("docs.read", (p) => ctx.documents.read(p.projectId, p.path));
  ctx.ui.registerRpc("revs.list", (p) => ctx.revisions.list(p.projectId, p.path));
  ctx.ui.registerRpc("revs.get", (p) => ctx.revisions.get(p.projectId, p.path, p.id));
  ctx.ui.registerRpc("storage.write", (p) => {
    const file = join(ctx.storage.dir, p.name);
    writeFileSync(file, p.content, "utf8");
    return { ok: true, file };
  });
  ctx.ui.registerRpc("storage.read", (p) => {
    const file = join(ctx.storage.dir, p.name);
    return { exists: existsSync(file), content: existsSync(file) ? readFileSync(file, "utf8") : null };
  });
  ctx.ui.registerRpc("storage.info", () => ctx.storage.info());
  ctx.ui.registerRpc("security.readOutside", (p) => readFileSync(p.path, "utf8"));
  ctx.ui.registerRpc("security.writeOutside", (p) => { writeFileSync(p.path, "pwned", "utf8"); return true; });
  ctx.ui.registerRpc("security.fetch", async () => { await fetch("http://127.0.0.1:1/"); return true; });
  ctx.ui.registerRpc("security.importHttp", async () => { await import("node:http"); return true; });
  ctx.ui.registerRpc("security.importHttpQuery", async () => { await import("node:http?x=1"); return true; });
  ctx.ui.registerRpc("security.importInternal", () => { process.getBuiltinModule("internal/modules/cjs/loader"); return true; });
  ctx.ui.registerRpc("security.bindingTcp", () => { process.binding("tcp_wrap"); return true; });
  ctx.ui.registerRpc("security.getBuiltinNet", () => { process.getBuiltinModule("net"); return true; });
  ctx.ui.registerRpc("crash.now", () => { process.exit(42); });
}

export function deactivate() {
  if (ctxRef?.storage?.dir) {
    // Graceful cleanup hook exercised on shutdown.
  }
}
`

function makePluginZip(overrides?: {
  id?: string
  version?: string
  apiVersion?: number
  permissions?: string[]
  worker?: string
  withUi?: boolean
  uiHtml?: string
  uiCss?: string
  uiJs?: string
  wrapFolder?: string
}): Buffer {
  const id = overrides?.id ?? "test-plugin"
  const prefix = overrides?.wrapFolder ? overrides.wrapFolder + "/" : ""
  const withUi = overrides?.withUi ?? true
  const manifest = {
    id,
    name: "测试插件",
    version: overrides?.version ?? "1.0.0",
    apiVersion: overrides?.apiVersion ?? PLUGIN_API_VERSION,
    description: "通用插件宿主测试包",
    author: "Test",
    entry: withUi ? { worker: "worker.mjs", ui: "ui/index.html" } : { worker: "worker.mjs" },
    permissions: overrides?.permissions ?? [
      "documents.read",
      "revisions.read",
      "suggestions.read",
      "editing.subscribe",
      "plugin.storage"
    ],
    ui: withUi
      ? {
          panelTitle: "测试面板",
          navLabel: "测试",
          suggestionFeedback: { enabled: true, buttonLabel: "反馈", tags: ["太长", "更好"], allowNote: true }
        }
      : undefined
  }
  const files: ZipInput[] = [
    { name: prefix + "manifest.json", data: JSON.stringify(manifest), method: 8 },
    { name: prefix + "worker.mjs", data: overrides?.worker ?? echoWorkerCode, method: 8 }
  ]
  if (withUi) {
    files.push(
      {
        name: prefix + "ui/index.html",
        data:
          overrides?.uiHtml ??
          `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><link rel="stylesheet" href="https://evil.example/a.css"><link rel="stylesheet" href="./styles.css"></head><body><h1>Hello</h1><script src="https://evil.example/x.js"></script><script src="./app.js"></script><script>window.__inline = true</script></body></html>`,
        method: 8
      },
      {
        name: prefix + "ui/styles.css",
        data: overrides?.uiCss ?? "body { color: #222; } /* </style> */",
        method: 8
      },
      {
        name: prefix + "ui/app.js",
        data: overrides?.uiJs ?? "window.__marker = '$& $1 </script>';",
        method: 8
      }
    )
  }
  return buildZip(files)
}

function postJson(port: number, route: string, body: unknown): Promise<{ status: number; data: Record<string, unknown>; headers: Record<string, string | string[] | undefined> }> {
  const payload = Buffer.from(JSON.stringify(body), "utf8")
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: route,
        method: "POST",
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          "X-Inkwell": "local",
          "Content-Type": "application/json",
          "Content-Length": payload.length
        }
      },
      res => {
        const chunks: Buffer[] = []
        res.on("data", c => chunks.push(c))
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            data: JSON.parse(Buffer.concat(chunks).toString("utf8")),
            headers: res.headers
          })
        })
      }
    )
    req.on("error", reject)
    req.end(payload)
  })
}

function postBinary(
  port: number,
  route: string,
  bytes: Buffer,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: route,
        method: "POST",
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          "X-Inkwell": "local",
          "Content-Type": "application/octet-stream",
          "Content-Length": bytes.length,
          ...extraHeaders
        }
      },
      res => {
        const chunks: Buffer[] = []
        res.on("data", c => chunks.push(c))
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            data: JSON.parse(Buffer.concat(chunks).toString("utf8"))
          })
        })
      }
    )
    req.on("error", reject)
    req.end(bytes)
  })
}

test("ZIP safety rejects traversal, absolute paths, symlinks, encryption, CRC errors, and bombs", () => {
  const valid = makePluginZip({ wrapFolder: "my-plugin-1.0.0" })
  const parsed = readZipSafe(valid)
  assert.ok(parsed.entries.has("manifest.json"))
  assert.ok(parsed.entries.has("worker.mjs"))

  assert.throws(() => readZipSafe(buildZip([{ name: "../escape.js", data: "x" }])), ZipSecurityError)
  assert.throws(() => readZipSafe(buildZip([{ name: "a/../../escape.js", data: "x" }])), ZipSecurityError)
  assert.throws(() => readZipSafe(buildZip([{ name: "/etc/passwd", data: "x" }])), ZipSecurityError)
  assert.throws(() => readZipSafe(buildZip([{ name: "a\\b.js", data: "x" }])), ZipSecurityError)
  assert.throws(
    () => readZipSafe(buildZip([{ name: "link", data: "/etc/passwd", externalAttr: (0o120777 << 16) >>> 0 }])),
    ZipSecurityError
  )
  assert.throws(() => readZipSafe(buildZip([{ name: "secret.txt", data: "x", flags: 1 }])), ZipSecurityError)
  assert.throws(() => readZipSafe(buildZip([{ name: "bad.txt", data: "hello", corruptCrc: true }])), ZipSecurityError)

  const bomb = buildZip([{ name: "big.txt", data: Buffer.alloc(17 * 1024 * 1024, 65), method: 8 }])
  assert.throws(() => readZipSafe(bomb), ZipSecurityError)

  const many: ZipInput[] = []
  for (let i = 0; i < 501; i++) many.push({ name: `f${i}.txt`, data: "a" })
  assert.throws(() => readZipSafe(buildZip(many)), ZipSecurityError)
})

test("Fresh startup creates zero plugin directories and rejects incompatible manifests", async () => {
  const storage = makeTempDir("inkwell-ph-fresh-")
  try {
    const library = new Library(storage)
    const host = new PluginHost(storage, library)
    host.boot()
    assert.deepEqual(host.list(), [])
    assert.equal(existsSync(join(storage, "plugins")), false)
    assert.equal(existsSync(join(storage, "plugin-data")), false)

    const incompat = makePluginZip({ apiVersion: 99 })
    const inspected = host.inspectArchive(incompat)
    assert.equal(inspected.compatible, false)
    assert.ok(inspected.compatibilityReason)
    await assert.rejects(() => host.installArchive(incompat, { confirmed: true }))
    assert.equal(existsSync(join(storage, "plugins")), false)
    await host.shutdown()
  } finally {
    rmSync(storage, { recursive: true, force: true })
  }
})

test("Plugin isolation, permissions, project grants, lifecycle, upgrade, uninstall, and UI bundle", async () => {
  const storage = makeTempDir("inkwell-ph-main-")
  const projectsRoot = makeTempDir("inkwell-ph-proj-")
  const outsideFile = join(projectsRoot, "outside-secret.txt")
  writeFileSync(outsideFile, "TOP_SECRET_VALUE", "utf8")
  process.env.TEST_HOST_SECRET = "should-never-leak"

  try {
    const library = new Library(storage)
    const projA = library.open(makeProject(projectsRoot, "ProjectA", "# 第一章\n\n甲方内容。"))
    const projB = library.open(makeProject(projectsRoot, "ProjectB", "# 第一章\n\n乙方内容。"))
    const host = new PluginHost(storage, library)

    const zipV1 = makePluginZip({ version: "1.0.0" })
    const inspect1 = host.inspectArchive(zipV1)
    assert.equal(inspect1.compatible, true)
    assert.equal(inspect1.existingVersion, undefined)

    await assert.rejects(() => host.installArchive(zipV1, { confirmed: false }))

    // Fresh install defaults to disabled + zero project grants.
    const installed = await host.installArchive(zipV1, { confirmed: true })
    assert.equal(installed.enabled, false)
    assert.equal(installed.status, "stopped")
    assert.deepEqual(installed.projectGrants, {})
    assert.equal(existsSync(join(storage, "plugin-data", "test-plugin")), false)

    // Enable plugin -> worker starts and plugin-data dir is created.
    const enabled = await host.toggle("test-plugin", true)
    assert.equal(enabled.enabled, true)
    assert.equal(enabled.status, "running")
    assert.equal(existsSync(join(storage, "plugin-data", "test-plugin")), true)

    // Environment is stripped.
    const meta = (await host.callRpc("test-plugin", "meta.get", {})) as Record<string, unknown>
    assert.equal(meta.hasHome, false)
    assert.equal(meta.hasCodexHome, false)
    assert.equal(meta.hasSecret, false)
    assert.equal(meta.pluginId, "test-plugin")

    // OS-level --permission & network module blocks.
    await assert.rejects(() => host.callRpc("test-plugin", "security.readOutside", { path: outsideFile }))
    await assert.rejects(() => host.callRpc("test-plugin", "security.writeOutside", { path: join(projectsRoot, "x.txt") }))
    await assert.rejects(() => host.callRpc("test-plugin", "security.fetch", {}))
    await assert.rejects(() => host.callRpc("test-plugin", "security.importHttp", {}))
    await assert.rejects(() => host.callRpc("test-plugin", "security.importHttpQuery", {}))
    await assert.rejects(() => host.callRpc("test-plugin", "security.importInternal", {}))
    await assert.rejects(() => host.callRpc("test-plugin", "security.bindingTcp", {}))
    await assert.rejects(() => host.callRpc("test-plugin", "security.getBuiltinNet", {}))

    // Storage inside dataDir works.
    await host.callRpc("test-plugin", "storage.write", { name: "state.json", content: JSON.stringify({ saved: 1 }) })
    const readBack = (await host.callRpc("test-plugin", "storage.read", { name: "state.json" })) as { exists: boolean; content: string }
    assert.equal(readBack.exists, true)
    assert.equal(JSON.parse(readBack.content).saved, 1)

    // Host enforces per-project read grant.
    assert.deepEqual(await host.callRpc("test-plugin", "docs.projects", {}), [])
    await assert.rejects(() => host.callRpc("test-plugin", "docs.list", { projectId: projA.id }))

    host.grant("test-plugin", projA.id, true, false)
    const filesA = (await host.callRpc("test-plugin", "docs.list", { projectId: projA.id })) as string[]
    assert.ok(filesA.includes("正文/第001章.md"))
    const docA = (await host.callRpc("test-plugin", "docs.read", { projectId: projA.id, path: "正文/第001章.md" })) as { text: string }
    assert.ok(docA.text.includes("甲方内容"))
    await assert.rejects(() => host.callRpc("test-plugin", "docs.read", { projectId: projB.id, path: "正文/第001章.md" }))

    // Cold-restart regression: fresh Library + PluginHost with unhydrated library.books still resolves last.json grant.
    const coldLibrary = new Library(storage)
    assert.equal(coldLibrary.books.size, 0)
    // Point last.json to projA (projB was opened last above).
    writeFileSync(join(storage, "last.json"), JSON.stringify({ root: projA.directory }), "utf8")
    const coldHost = new PluginHost(storage, coldLibrary)
    const coldProjects = (await coldHost.callRpc("test-plugin", "docs.projects", {})) as Array<{ id: string }>
    assert.equal(coldProjects.length, 1)
    assert.equal(coldProjects[0].id, projA.id)
    await coldHost.shutdown()

    // Without subscribe grant, events are NOT delivered.
    const bookA = library.get(projA.id)
    const sampleEvent: PluginHostEvent = {
      type: "document.switched",
      at: Date.now(),
      projectId: projA.id,
      toPath: "正文/第001章.md"
    }
    assert.equal(host.emitHostEvent(bookA, sampleEvent), 0)

    // Grant subscribe on project A -> events delivered.
    host.grant("test-plugin", projA.id, true, true)
    assert.equal(host.emitHostEvent(bookA, sampleEvent), 1)
    await new Promise(r => setTimeout(r, 80))
    const events = (await host.callRpc("test-plugin", "events.get", {})) as PluginHostEvent[]
    assert.equal(events.length, 1)
    assert.equal(events[0].type, "document.switched")

    // UI bundle inlines CSS & JS with nonce, strips external refs, preserves `$` literals & escapes `</script>`.
    const bundle = host.buildUiBundle("test-plugin")
    assert.ok(bundle.html.includes(`script-src 'nonce-${host.scriptNonce}'`))
    assert.ok(bundle.html.includes(`nonce="${host.scriptNonce}"`))
    assert.ok(bundle.html.includes("<style>body { color: #222; }"))
    assert.ok(bundle.html.includes("$& $1 <\\/script>"))
    assert.ok(!bundle.html.includes("evil.example"))
    assert.ok(!bundle.html.includes("default-src *"))

    // UI bundle handles quoted `>` in CSP meta, `<head>` inside comments, and `</script >` whitespace.
    const trickyZip = makePluginZip({
      id: "tricky-ui",
      uiHtml: `<!doctype html><!-- <head> fake --><meta http-equiv="Content-Security-Policy" content="default-src *; note='a>b'"><html><head><link rel="stylesheet" href="./styles.css"></head><body><script src="./app.js"></script ><script>window.ok=1</script ></body></html>`
    })
    await host.installArchive(trickyZip, { confirmed: true })
    await host.toggle("tricky-ui", true)
    const trickyBundle = host.buildUiBundle("tricky-ui")
    assert.ok(!trickyBundle.html.includes("default-src *"))
    assert.equal(trickyBundle.html.indexOf("<!-- <head> fake -->") < trickyBundle.html.indexOf(`script-src 'nonce-${host.scriptNonce}'`), true)
    assert.ok(trickyBundle.html.includes("window.ok=1"))
    await host.uninstall("tricky-ui", true)

    // Symlink inside plugin UI dir is rejected.
    symlinkSync(outsideFile, join(storage, "plugins", "test-plugin", "ui", "evil.css"))
    const badZip = makePluginZip({
      id: "sym-plugin",
      uiHtml: `<html><head><link rel="stylesheet" href="./evil.css"></head><body></body></html>`
    })
    await host.installArchive(badZip, { confirmed: true })
    await host.toggle("sym-plugin", true)
    symlinkSync(outsideFile, join(storage, "plugins", "sym-plugin", "ui", "evil.css"))
    assert.throws(() => host.buildUiBundle("sym-plugin"))
    await host.uninstall("sym-plugin", true)

    // Upgrade preserves projectGrants, enabled state, and plugin-data!
    const zipV2 = makePluginZip({ version: "1.1.0" })
    const inspect2 = host.inspectArchive(zipV2)
    assert.equal(inspect2.existingVersion, "1.0.0")
    const upgraded = await host.installArchive(zipV2, { confirmed: true })
    assert.equal(upgraded.manifest.version, "1.1.0")
    assert.equal(upgraded.enabled, true)
    assert.deepEqual(upgraded.projectGrants[projA.id], { read: true, subscribe: true })
    const stillThere = (await host.callRpc("test-plugin", "storage.read", { name: "state.json" })) as { exists: boolean }
    assert.equal(stillThere.exists, true)

    // Disabling immediately stops worker and halts event delivery.
    const disabled = await host.toggle("test-plugin", false)
    assert.equal(disabled.status, "stopped")
    assert.equal(host.emitHostEvent(bookA, sampleEvent), 0)

    // Uninstall keeping data preserves plugin-data.
    await host.uninstall("test-plugin", false)
    assert.equal(existsSync(join(storage, "plugins", "test-plugin")), false)
    assert.equal(existsSync(join(storage, "plugin-data", "test-plugin", "state.json")), true)

    // Reinstall & uninstall with removeData=true removes plugin-data.
    await host.installArchive(zipV2, { confirmed: true })
    await host.uninstall("test-plugin", true)
    assert.equal(existsSync(join(storage, "plugin-data", "test-plugin")), false)

    await host.shutdown()
  } finally {
    delete process.env.TEST_HOST_SECRET
    rmSync(storage, { recursive: true, force: true })
    rmSync(projectsRoot, { recursive: true, force: true })
  }
})

test("Permission subset filtering restricts host calls and suggestion events", async () => {
  const storage = makeTempDir("inkwell-ph-perm-")
  const projectsRoot = makeTempDir("inkwell-ph-perm-proj-")
  try {
    const library = new Library(storage)
    const proj = library.open(makeProject(projectsRoot, "PermBook", "# 第一章\n\n内容。"))
    const book = library.get(proj.id)
    const host = new PluginHost(storage, library)

    const zip = makePluginZip({ id: "limited-plugin" })
    // Approve ONLY documents.read and editing.subscribe (no revisions.read, suggestions.read, or plugin.storage).
    const installed = await host.installArchive(zip, {
      confirmed: true,
      approvedPermissions: ["documents.read", "editing.subscribe"]
    })
    assert.deepEqual(installed.grantedPermissions.sort(), ["documents.read", "editing.subscribe"])
    await host.toggle("limited-plugin", true)
    host.grant("limited-plugin", proj.id, true, true)

    // Without plugin.storage, data dir is not created and storage.info is denied.
    assert.equal(existsSync(join(storage, "plugin-data", "limited-plugin")), false)
    await assert.rejects(() => host.callRpc("limited-plugin", "storage.info", {}))
    // Without revisions.read, revisions.list is denied even with read grant.
    await assert.rejects(() => host.callRpc("limited-plugin", "revs.list", { projectId: proj.id, path: "正文/第001章.md" }))

    // Editing event is delivered, suggestion event is blocked!
    assert.equal(
      host.emitHostEvent(book, {
        type: "document.checkpoint",
        at: Date.now(),
        projectId: proj.id,
        path: "正文/第001章.md",
        hash: "a".repeat(64),
        text: "内容",
        reason: "manual"
      }),
      1
    )
    assert.equal(
      host.emitHostEvent(book, {
        type: "suggestion.feedback",
        at: Date.now(),
        projectId: proj.id,
        path: "正文/第001章.md",
        suggestionId: "s-1",
        tags: ["更好"],
        note: "ok"
      }),
      0
    )

    await host.shutdown()
  } finally {
    rmSync(storage, { recursive: true, force: true })
    rmSync(projectsRoot, { recursive: true, force: true })
  }
})

test("HTTP plugin routes work end-to-end and plugin crashes never break /api/save", async () => {
  const storage = makeTempDir("inkwell-ph-http-")
  const { server, memory, plugins } = makeServer(storage)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const port = address.port

  try {
    // 1. Fresh list is empty, creates zero plugin dirs, and exposes nonce + frame-src in CSP.
    const empty = await postJson(port, "/api/plugins/list", {})
    assert.equal(empty.status, 200)
    assert.equal(empty.data.apiVersion, PLUGIN_API_VERSION)
    assert.deepEqual(empty.data.plugins, [])
    assert.equal(existsSync(join(storage, "plugins")), false)
    const csp = String(empty.headers["content-security-policy"] ?? "")
    assert.ok(csp.includes(`'nonce-${plugins.scriptNonce}'`))
    assert.ok(csp.includes("frame-src 'self' about:"))
    assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp))

    // 2. Open sample project.
    const initial = await postJson(port, "/api/initial", {})
    assert.equal(initial.status, 200)
    const projectId = String(initial.data.id)
    const sampleFiles = initial.data.files as string[]
    const docPath = sampleFiles[0]

    // 3. Inspect + install (require permissions header, confirm header, and matching token).
    const zip = makePluginZip({ id: "http-plugin" })
    const inspect = await postBinary(port, "/api/plugins/inspect-archive", zip)
    assert.equal(inspect.status, 200)
    assert.equal(inspect.data.compatible, true)
    const token = String(inspect.data.token)

    // Missing permissions header fails closed (400).
    const missingPerms = await postBinary(port, "/api/plugins/install-archive", zip, {
      "X-Inkwell-Plugin-Confirm": "confirmed",
      "X-Inkwell-Plugin-Token": token
    })
    assert.equal(missingPerms.status, 400)

    // Missing confirm header fails closed (403).
    const denied = await postBinary(port, "/api/plugins/install-archive", zip, {
      "X-Inkwell-Plugin-Permissions": "documents.read",
      "X-Inkwell-Plugin-Token": token
    })
    assert.equal(denied.status, 403)

    // Mismatched token is rejected (409).
    const badToken = await postBinary(port, "/api/plugins/install-archive", zip, {
      "X-Inkwell-Plugin-Confirm": "confirmed",
      "X-Inkwell-Plugin-Permissions": "documents.read",
      "X-Inkwell-Plugin-Token": "0".repeat(64)
    })
    assert.equal(badToken.status, 409)

    // Empty permissions header grants ZERO permissions (does NOT silently grant all).
    const emptyPermsInstall = await postBinary(port, "/api/plugins/install-archive", zip, {
      "X-Inkwell-Plugin-Confirm": "confirmed",
      "X-Inkwell-Plugin-Permissions": "",
      "X-Inkwell-Plugin-Token": token
    })
    assert.equal(emptyPermsInstall.status, 200)
    assert.deepEqual((emptyPermsInstall.data.plugin as Record<string, unknown>).grantedPermissions, [])

    // Now install with full approved permissions and matching token.
    const install = await postBinary(port, "/api/plugins/install-archive", zip, {
      "X-Inkwell-Plugin-Confirm": "confirmed",
      "X-Inkwell-Plugin-Permissions": "documents.read,revisions.read,suggestions.read,editing.subscribe,plugin.storage",
      "X-Inkwell-Plugin-Token": token
    })
    assert.equal(install.status, 200)
    assert.equal(((install.data.plugin as Record<string, unknown>).grantedPermissions as string[]).length, 5)

    await postJson(port, "/api/plugins/toggle", { id: "http-plugin", enabled: true })
    await postJson(port, "/api/plugins/grant", { id: "http-plugin", projectId, read: true, subscribe: true })

    // 4. UI bundle returns matching CSP nonce.
    const uiRes = await postJson(port, "/api/plugins/ui-bundle", { id: "http-plugin" })
    assert.equal(uiRes.status, 200)
    assert.ok(String(uiRes.data.html).includes(`script-src 'nonce-${plugins.scriptNonce}'`))

    // 5. Save triggers document.saved event with revisionIds.
    const gate = await postJson(port, "/api/gate", { project: projectId, path: docPath })
    assert.equal(gate.status, 200)
    if (!gate.data.open && typeof gate.data.identity === "string") {
      const ack = await postJson(port, "/api/ack", { project: projectId, path: docPath, signature: gate.data.identity })
      assert.equal(ack.status, 200)
    }
    const read1 = await postJson(port, "/api/read", { project: projectId, path: docPath })
    const save1 = await postJson(port, "/api/save", {
      project: projectId,
      path: docPath,
      hash: read1.data.hash,
      text: String(read1.data.text) + "\n\n新增一句。"
    })
    assert.equal(save1.status, 200)
    await new Promise(r => setTimeout(r, 80))
    const rpcEvents = await postJson(port, "/api/plugins/rpc", {
      id: "http-plugin",
      method: "events.get",
      params: {}
    })
    assert.equal(rpcEvents.status, 200)
    const evList = rpcEvents.data.result as Array<Record<string, unknown>>
    const savedEv = evList.find(e => e.type === "document.saved")
    assert.ok(savedEv)
    assert.ok(Array.isArray(savedEv.revisionIds) && (savedEv.revisionIds as string[]).length > 0)

    // 6. Crash plugin worker -> /api/save still succeeds cleanly!
    const crash = await postJson(port, "/api/plugins/rpc", {
      id: "http-plugin",
      method: "crash.now",
      params: {}
    })
    assert.equal(crash.status, 500)

    const save2 = await postJson(port, "/api/save", {
      project: projectId,
      path: docPath,
      hash: save1.data.hash,
      text: String(save1.data.text) + "\n\n崩溃后依然保存成功。"
    })
    assert.equal(save2.status, 200)

    const afterList = await postJson(port, "/api/plugins/list", {})
    const pSummary = (afterList.data.plugins as Array<Record<string, unknown>>)[0]
    assert.equal(pSummary.status, "error")

    // Verify saved text on disk matches.
    const read2 = await postJson(port, "/api/read", { project: projectId, path: docPath })
    assert.ok(String(read2.data.text).includes("崩溃后依然保存成功"))
    assert.ok(readFileSync(join(storage, "雾港来信", docPath), "utf8").includes("崩溃后依然保存成功"))
  } finally {
    await new Promise<void>(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    await memory.shutdown()
    await plugins.shutdown()
    rmSync(storage, { recursive: true, force: true })
  }
})
