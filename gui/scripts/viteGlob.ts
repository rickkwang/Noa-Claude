import type { BunPlugin } from "bun"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"

// The E2E fixtures bundle components with Bun, which leaves Vite's import.meta.glob in place to throw at load.
// Every use in src/ is an eager `?url` glob of small images or fonts, so inline the matches as data URLs.
export const viteGlob: BunPlugin = {
  name: "vite-glob",
  setup(build) {
    build.onLoad({ filter: /\/gui\/src\/.*\.tsx?$/ }, async ({ path }) => {
      const source = await Bun.file(path).text()
      if (!source.includes("import.meta.glob")) return undefined
      const contents = source.replace(/import\.meta\.glob(?:<\w+>)?\("([^"]+)", \{[^}]*\}\)/g, (_, pattern: string) =>
        JSON.stringify(Object.fromEntries([...new Bun.Glob(join(dirname(path), pattern)).scanSync({ absolute: true })].map((file) => [
          join(dirname(pattern), file.slice(file.lastIndexOf("/") + 1)).replace(/^(?!\.)/, "./"),
          `data:${Bun.file(file).type};base64,${readFileSync(file, "base64")}`,
        ]))))
      return { contents, loader: path.endsWith("x") ? "tsx" : "ts" }
    })
  },
}
