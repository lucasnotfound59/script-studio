import { defineConfig } from "vite"

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "editor", test: /node_modules\/@codemirror\// },
            { name: "syntax", priority: 1, test: /node_modules\/@lezer\// },
            { name: "documents", test: /node_modules\/(?:fflate|diff)\// },
            { name: "icons", test: /node_modules\/lucide-react\// },
            { name: "react", test: /node_modules\/(?:react|react-dom|scheduler)\// }
          ]
        }
      }
    }
  }
})
