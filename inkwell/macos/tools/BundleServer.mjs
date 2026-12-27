import { rolldown } from "rolldown"
import { resolve } from "node:path"

if (!process.argv[2]) throw new Error("Supply an application resources path")
for (const [input, name] of [["server/main.ts","main"], ["server/memory/worker.ts","memory-worker"], ["server/plugins/bootstrap.ts","plugin-bootstrap"]]) {
const bundle = await rolldown({ input, platform: "node", external: [/^node:/] })
const result = await bundle.write({
  file: resolve(process.argv[2], name + ".mjs"), format: "esm", codeSplitting: false
})
for (const chunk of result.output) {
  if (chunk.type === "chunk" && chunk.imports.some(s => !s.startsWith("node:"))) {
    throw new Error("Service must be self-contained: " + chunk.imports.join(", "))
  }
}
await bundle.close()
}
