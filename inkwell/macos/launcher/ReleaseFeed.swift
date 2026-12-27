import Foundation
import CryptoKit
import CoreServices

/// The workbench and the Mac app have independent release tags in one repository.
struct AppVersion: Comparable, Sendable, CustomStringConvertible {
    private let parts: [Int]
    var description: String { parts.map(String.init).joined(separator: ".") }

    init?(_ value: String) {
        let strings = value.split(separator: ".", omittingEmptySubsequences: false)
        let numbers = strings.compactMap { Int($0) }
        guard strings.count == 3, numbers.count == 3, numbers.allSatisfy({ $0 >= 0 }),
              numbers.map(String.init).joined(separator: ".") == value else { return nil }
        parts = numbers
    }
    static func < (lhs: Self, rhs: Self) -> Bool { lhs.parts.lexicographicallyPrecedes(rhs.parts) }
}

enum UpdateIssue: LocalizedError, Equatable {
    case unavailable, limited, malformed, tooMany, unverified, incompatible
    case downloadUnavailable, downloadLimited, integrity, unsafeDownload, quarantine
    var errorDescription: String? {
        switch self {
        case .unavailable: return "暂时无法连接 GitHub 发布信息。请检查网络，稍后重新检查。"
        case .limited: return "GitHub 暂时限制了更新检查请求次数。请稍后重试。"
        case .malformed: return "没有读到有效的发布信息。请稍后重试。"
        case .tooMany: return "发布列表太长，未能确认最新版本。请前往 GitHub 查看。"
        case .unverified: return "发布页没有匹配的 M 系列安装包或有效校验值。请等待维护者补全。"
        case .incompatible: return "无法确认本机版本，请打开官方发布页核对。"
        case .downloadUnavailable: return "下载安装包时连接中断或 GitHub 下载服务暂不可用。已保留进度，可点击「继续下载 / 重试」。"
        case .downloadLimited: return "GitHub 下载服务暂时限制了请求次数。已保留进度，请稍后继续下载。"
        case .integrity: return "文件大小或 SHA-256 校验不符，已删除损坏的临时文件并阻止打开。请重新下载。"
        case .unsafeDownload: return "下载来源与预期不符，已停止更新。"
        case .quarantine: return "未能保留 macOS 下载安全标记。请从 GitHub 发布页手动下载。"
        }
    }
}

struct MacRelease: Sendable, Equatable {
    let version: AppVersion
    let notes: String
    let size: Int64
    let sha256: String
    var filename: String { "Inkwell-\(version)-macOS-arm64.dmg" }
    var tag: String { "inkwell-v\(version)" }
    var page: URL { ReleaseFeed.website.appendingPathComponent("tag/" + tag) }
    var url: URL { ReleaseFeed.website.appendingPathComponent("download/" + tag + "/" + filename) }
}

struct ReleaseFeed {
    static let repository = "lucasnotfound59/script-studio"
    static let website = URL(string: "https://github.com/\(repository)/releases")!
    static let api = "https://api.github.com/repos/\(repository)/releases"
    static let maxSize: Int64 = 256 * 1024 * 1024

    struct Entry: Decodable {
        struct Asset: Decodable {
            let name: String
            let state: String
            let size: Int64
            let browser_download_url: String
            let digest: String?
        }
        let tag_name: String
        let draft: Bool
        let prerelease: Bool
        let published_at: String?
        let body: String?
        let assets: [Asset]
        var version: AppVersion? {
            let prefix = "inkwell-v"
            guard !draft, !prerelease, let published_at, !published_at.isEmpty, tag_name.hasPrefix(prefix) else { return nil }
            return AppVersion(String(tag_name.dropFirst(prefix.count)))
        }
    }

    static func resolve(_ entries: [Entry]) throws -> MacRelease? {
        let candidates = entries.compactMap { item in item.version.map { ($0, item) } }
        guard let (version, row) = candidates.max(by: { $0.0 < $1.0 }) else { return nil }
        let name = "Inkwell-\(version)-macOS-arm64.dmg"
        let files = row.assets.filter { $0.name == name }
        guard files.count == 1, let file = files.first, file.state == "uploaded",
              (512...maxSize).contains(file.size), let digest = file.digest,
              digest.hasPrefix("sha256:"), digest.utf8.count == 71,
              digest.dropFirst(7).utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw UpdateIssue.unverified
        }
        let release = MacRelease(version: version, notes: String((row.body ?? "").prefix(2000)),
                                 size: file.size, sha256: String(digest.dropFirst(7)))
        guard file.browser_download_url == release.url.absoluteString else { throw UpdateIssue.unsafeDownload }
        return release
    }

    static func allowedAssetURL(_ url: URL, original: URL) -> Bool {
        if url == original { return true }
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil,
              url.fragment == nil, let host = url.host?.lowercased() else { return false }
        return ["release-assets.githubusercontent.com", "objects.githubusercontent.com",
                "github-releases.githubusercontent.com"].contains(host)
    }

    static func checkStatus(_ http: HTTPURLResponse, download: Bool = false) throws {
        switch http.statusCode {
        case 200: return
        case 403, 429: throw download ? UpdateIssue.downloadLimited : UpdateIssue.limited
        default: throw download ? UpdateIssue.downloadUnavailable : UpdateIssue.unavailable
        }
    }

    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 22
        config.timeoutIntervalForResource = 420
        config.httpAdditionalHeaders = ["User-Agent": "Inkwell-Mac-UpdateChecker"]
        return URLSession(configuration: config)
    }

    static func check(using session: URLSession) async throws -> MacRelease? {
        var entries = [Entry]()
        for page in 1...10 {
            try Task.checkCancellation()
            // Reconstruct pagination locally. Never request an arbitrary URL from a Link header.
            let url = URL(string: "\(api)?per_page=100&page=\(page)")!
            var request = URLRequest(url: url)
            request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
            request.timeoutInterval = 15
            let (data, response) = try await session.data(for: request, delegate: TransferPolicy())
            guard let http = response as? HTTPURLResponse, http.url == url else { throw UpdateIssue.unsafeDownload }
            try checkStatus(http)
            guard data.count <= 8 * 1024 * 1024,
                  let rows = try? JSONDecoder().decode([Entry].self, from: data) else { throw UpdateIssue.malformed }
            entries.append(contentsOf: rows.filter { $0.version != nil })
            let links = http.value(forHTTPHeaderField: "Link") ?? ""
            if !links.contains("rel=\"next\"") { return try resolve(entries) }
        }
        throw UpdateIssue.tooMany
    }

    private static func matchesContentRange(_ header: String?, offset: Int64, total: Int64) -> Bool {
        guard let header = header?.trimmingCharacters(in: .whitespaces), header.hasPrefix("bytes ") else { return false }
        let spec = header.dropFirst("bytes ".count)
        let pieces = spec.split(separator: "/", maxSplits: 1)
        guard pieces.count == 2 else { return false }
        let bounds = pieces[0].split(separator: "-", maxSplits: 1)
        guard bounds.count == 2, let start = Int64(bounds[0]), start == offset else { return false }
        if pieces[1] != "*" {
            guard let declaredTotal = Int64(pieces[1]), declaredTotal == total else { return false }
        }
        return true
    }

    private static func strongETag(_ http: HTTPURLResponse) -> String? {
        guard let raw = http.value(forHTTPHeaderField: "ETag")?.trimmingCharacters(in: .whitespaces),
              !raw.isEmpty, !raw.hasPrefix("W/") else { return nil }
        return raw
    }

    private static func removePartial(_ part: URL, etag: URL) {
        let fm = FileManager.default
        if fm.fileExists(atPath: part.path) { try? fm.removeItem(at: part) }
        if fm.fileExists(atPath: etag.path) { try? fm.removeItem(at: etag) }
    }

    /// Only an explicit button press starts this transfer. No downloaded code is run here.
    static func download(_ release: MacRelease, using session: URLSession, root: URL,
                         progress: @escaping @Sendable (Int64, Int64) -> Void,
                         onVerifying: (@Sendable () -> Void)? = nil) async throws -> URL {
        let fm = FileManager.default
        var folder = root.appendingPathComponent(release.sha256, isDirectory: true)
        var file = folder.appendingPathComponent(release.filename)
        if fm.fileExists(atPath: file.path) {
            do {
                try await verify(file, release: release)
                return file
            } catch is CancellationError { throw CancellationError() }
            catch {
                // A file may have changed or lost its quarantine attributes while cached.
                // Never overwrite or open it. A manual retry gets a separate destination.
                folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
                file = folder.appendingPathComponent(release.filename)
            }
        }
        try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let part = root.appendingPathComponent(release.sha256 + ".part")
        let etagFile = root.appendingPathComponent(release.sha256 + ".etag")
        var didRestart = false

        while true {
            var existingSize: Int64 = 0
            if fm.fileExists(atPath: part.path) {
                var partRef = part
                partRef.removeAllCachedResourceValues()
                let attrs = try? partRef.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                if attrs?.isRegularFile == true, attrs?.isSymbolicLink != true, let size = attrs?.fileSize {
                    existingSize = Int64(size)
                } else {
                    removePartial(part, etag: etagFile)
                }
            }
            if existingSize > release.size || existingSize < 0 {
                removePartial(part, etag: etagFile)
                existingSize = 0
            }
            if existingSize == release.size {
                onVerifying?()
                do {
                    try await verifyBytes(part, release: release)
                    return try finalize(part: part, etag: etagFile, folder: folder, file: file, release: release)
                } catch is CancellationError { throw CancellationError() }
                catch {
                    removePartial(part, etag: etagFile)
                    if didRestart { throw UpdateIssue.integrity }
                    didRestart = true
                    existingSize = 0
                }
            }

            var request = URLRequest(url: release.url)
            if existingSize > 0 {
                request.setValue("bytes=\(existingSize)-", forHTTPHeaderField: "Range")
                if let savedETag = try? String(contentsOf: etagFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
                   !savedETag.isEmpty {
                    request.setValue(savedETag, forHTTPHeaderField: "If-Range")
                }
            }

            let policy = TransferPolicy(asset: release)
            let bytes: URLSession.AsyncBytes
            let response: URLResponse
            do {
                (bytes, response) = try await session.bytes(for: request, delegate: policy)
            } catch is CancellationError {
                throw CancellationError()
            } catch let urlError as URLError {
                if urlError.code == .cancelled { throw CancellationError() }
                throw UpdateIssue.downloadUnavailable
            }

            guard let http = response as? HTTPURLResponse, let final = http.url,
                  allowedAssetURL(final, original: release.url) else { throw UpdateIssue.unsafeDownload }
            if (300...399).contains(http.statusCode) {
                throw UpdateIssue.unsafeDownload
            }
            if http.statusCode == 416 && existingSize > 0 && !didRestart {
                removePartial(part, etag: etagFile)
                didRestart = true
                continue
            }

            let resumed: Bool
            if http.statusCode == 206 && existingSize > 0 {
                guard matchesContentRange(http.value(forHTTPHeaderField: "Content-Range"), offset: existingSize, total: release.size) else {
                    removePartial(part, etag: etagFile)
                    if didRestart { throw UpdateIssue.integrity }
                    didRestart = true
                    continue
                }
                if http.expectedContentLength > 0 && existingSize + http.expectedContentLength > release.size {
                    removePartial(part, etag: etagFile)
                    throw UpdateIssue.integrity
                }
                resumed = true
            } else if http.statusCode == 200 {
                if http.expectedContentLength > 0 && http.expectedContentLength > release.size {
                    removePartial(part, etag: etagFile)
                    throw UpdateIssue.integrity
                }
                resumed = false
                if let tag = strongETag(http) {
                    try? Data(tag.utf8).write(to: etagFile, options: .atomic)
                } else if fm.fileExists(atPath: etagFile.path) {
                    try? fm.removeItem(at: etagFile)
                }
            } else {
                try checkStatus(http, download: true)
                throw UpdateIssue.downloadUnavailable
            }

            let handle: FileHandle
            if resumed {
                handle = try FileHandle(forUpdating: part)
                try handle.seekToEnd()
            } else {
                fm.createFile(atPath: part.path, contents: nil, attributes: [.posixPermissions: 0o600])
                handle = try FileHandle(forWritingTo: part)
            }
            defer { try? handle.close() }

            var received: Int64 = resumed ? existingSize : 0
            let expected: Int64 = release.size
            let reportStep = max(Int64(1), min(Int64(65_536), release.size / 16))
            var lastReported = received
            var buffer = Data()
            buffer.reserveCapacity(65_536)
            if received > 0 { progress(received, expected) }

            do {
                for try await byte in bytes {
                    buffer.append(byte)
                    received += 1
                    if received > release.size {
                        try? handle.close()
                        removePartial(part, etag: etagFile)
                        throw UpdateIssue.integrity
                    }
                    if buffer.count >= 65_536 {
                        try Task.checkCancellation()
                        try handle.write(contentsOf: buffer)
                        buffer.removeAll(keepingCapacity: true)
                    }
                    if received - lastReported >= reportStep {
                        lastReported = received
                        progress(received, expected)
                    }
                }
                if !buffer.isEmpty {
                    try Task.checkCancellation()
                    try handle.write(contentsOf: buffer)
                    buffer.removeAll(keepingCapacity: true)
                }
                try handle.synchronize()
            } catch let issue as UpdateIssue {
                throw issue
            } catch is CancellationError {
                if !buffer.isEmpty { try? handle.write(contentsOf: buffer); try? handle.synchronize() }
                throw CancellationError()
            } catch let urlError as URLError {
                if !buffer.isEmpty { try? handle.write(contentsOf: buffer); try? handle.synchronize() }
                if urlError.code == .cancelled { throw CancellationError() }
                throw UpdateIssue.downloadUnavailable
            } catch {
                if !buffer.isEmpty { try? handle.write(contentsOf: buffer); try? handle.synchronize() }
                throw error
            }
            try? handle.close()
            progress(received, expected)
            try Task.checkCancellation()
            onVerifying?()
            do {
                try await verifyBytes(part, release: release)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                removePartial(part, etag: etagFile)
                throw error
            }
            return try finalize(part: part, etag: etagFile, folder: folder, file: file, release: release)
        }
    }

    private static func finalize(part: URL, etag: URL, folder: URL, file: URL, release: MacRelease) throws -> URL {
        let fm = FileManager.default
        try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var origin = URLResourceValues()
        origin.quarantineProperties = [
            kLSQuarantineTypeKey as String: kLSQuarantineTypeWebDownload as String,
            kLSQuarantineOriginURLKey as String: release.page,
            kLSQuarantineDataURLKey as String: release.url,
            kLSQuarantineAgentNameKey as String: "Inkwell"
        ]
        do {
            var location = part
            try location.setResourceValues(origin)
            try checkQuarantine(part)
        } catch { throw UpdateIssue.quarantine }
        try Task.checkCancellation()
        try fm.moveItem(at: part, to: file)
        if fm.fileExists(atPath: etag.path) { try? fm.removeItem(at: etag) }
        try checkQuarantine(file)
        return file
    }

    static func checkQuarantine(_ url: URL) throws {
        var fresh = url
        fresh.removeAllCachedResourceValues()
        guard try fresh.resourceValues(forKeys: [.quarantinePropertiesKey]).quarantineProperties != nil else {
            throw UpdateIssue.quarantine
        }
    }

    static func verify(_ file: URL, release: MacRelease) async throws {
        try await verifyBytes(file, release: release)
        try checkQuarantine(file)
    }

    static func verifyBytes(_ file: URL, release: MacRelease) async throws {
        var fresh = file
        fresh.removeAllCachedResourceValues()
        let props = try fresh.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard props.isRegularFile == true, props.isSymbolicLink != true,
              props.fileSize == Int(release.size), release.size >= 512 else { throw UpdateIssue.integrity }
        let stream = try FileHandle(forReadingFrom: file)
        defer { try? stream.close() }
        var digest = SHA256()
        var length = 0
        while let chunk = try stream.read(upToCount: 1024 * 1024), !chunk.isEmpty {
            try Task.checkCancellation()
            length += chunk.count
            guard length <= release.size else { throw UpdateIssue.integrity }
            digest.update(data: chunk)
        }
        let result = digest.finalize().map { String(format: "%02x", $0) }.joined()
        guard length == release.size, result == release.sha256 else { throw UpdateIssue.integrity }
        // A compressed UDIF disk image has a 512-byte trailer beginning with "koly".
        try stream.seek(toOffset: UInt64(length - 512))
        guard try stream.read(upToCount: 4) == Data("koly".utf8) else { throw UpdateIssue.integrity }
    }
}

private final class TransferPolicy: NSObject, URLSessionTaskDelegate {
    let asset: MacRelease?
    init(asset: MacRelease? = nil) {
        self.asset = asset
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        guard let asset, let url = request.url, ReleaseFeed.allowedAssetURL(url, original: asset.url) else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
}
