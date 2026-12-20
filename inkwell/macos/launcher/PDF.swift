import Foundation
import PDFKit

@main
struct TextExtractor {
    static func main() {
        let input = FileHandle.standardInput.readDataToEndOfFile()
        guard input.count <= 32_000_000, let document = PDFDocument(data: input),
              !document.isLocked, document.allowsCopying else { exit(1) }
        var size = 0
        for index in 0..<document.pageCount {
            autoreleasepool {
                guard let page = document.page(at: index) else { exit(1) }
                let text = (page.string ?? "") + "\n\n"
                size += text.utf16.count
                guard size <= 1_000_000 else { exit(2) }
                FileHandle.standardOutput.write(Data(text.utf8))
            }
        }
    }
}
