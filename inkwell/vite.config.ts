import { defineConfig } from "vite"

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "editor", test: /node_modules\/@codemirror\// },
            { name: "syntax", priority: 1, test: /node_modules\/@lezer\// },
            { name: "react", test: /node_modules\/(?:react|react-dom|scheduler)\// }
          ]
        }
      }
    }
  }
})
