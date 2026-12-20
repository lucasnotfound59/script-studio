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
    case unavailable, limited, malformed, tooMany, unverified, integrity, unsafeDownload, quarantine, incompatible
    var errorDescription: String? {
        switch self {
        case .unavailable: return "暂时无法连接 GitHub。请检查网络，稍后重新检查。"
        case .limited: return "GitHub 暂时限制了请求次数。请稍后重试。"
        case .malformed: return "没有读到有效的发布信息。请稍后重试。"
        case .tooMany: return "发布列表太长，未能确认最新版本。请前往 GitHub 查看。"
        case .unverified: return "发布页没有匹配的 M 系列安装包或有效校验值。请等待维护者补全。"
        case .integrity: return "文件大小或 SHA-256 校验不符，已阻止打开。请重新检查更新。"
        case .unsafeDownload: return "下载来源与预期不符，已停止更新。"
        case .quarantine: return "未能保留 macOS 下载安全标记。请从 GitHub 发布页手动下载。"
        case .incompatible: return "无法确认本机版本，请打开官方发布页核对。"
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

    static func checkStatus(_ http: HTTPURLResponse) throws {
        switch http.statusCode {
        case 200: return
        case 403, 429: throw UpdateIssue.limited
        default: throw UpdateIssue.unavailable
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

    /// Only an explicit button press starts this transfer. No downloaded code is run here.
    static func download(_ release: MacRelease, using session: URLSession, root: URL,
                         progress: @escaping @Sendable (Double) -> Void) async throws -> URL {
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
        let policy = TransferPolicy(asset: release, progress: progress)
        let (temp, response) = try await session.download(for: URLRequest(url: release.url), delegate: policy)
        defer { if fm.fileExists(atPath: temp.path) { try? fm.removeItem(at: temp) } }
        guard let http = response as? HTTPURLResponse, let final = http.url,
              allowedAssetURL(final, original: release.url) else { throw UpdateIssue.unsafeDownload }
        try checkStatus(http)
        try Task.checkCancellation()
        try await verifyBytes(temp, release: release)
        try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var origin = URLResourceValues()
        origin.quarantineProperties = [
            kLSQuarantineTypeKey as String: kLSQuarantineTypeWebDownload as String,
            kLSQuarantineOriginURLKey as String: release.page,
            kLSQuarantineDataURLKey as String: release.url,
            kLSQuarantineAgentNameKey as String: "Inkwell"
        ]
        do {
            var location = temp
            try location.setResourceValues(origin)
            try checkQuarantine(temp)
        } catch { throw UpdateIssue.quarantine }
        try Task.checkCancellation()
        try fm.moveItem(at: temp, to: file)
        try checkQuarantine(file)
        return file
    }

    static func checkQuarantine(_ url: URL) throws {
        guard try url.resourceValues(forKeys: [.quarantinePropertiesKey]).quarantineProperties != nil else {
            throw UpdateIssue.quarantine
        }
    }

    static func verify(_ file: URL, release: MacRelease) async throws {
        try await verifyBytes(file, release: release)
        try checkQuarantine(file)
    }

    static func verifyBytes(_ file: URL, release: MacRelease) async throws {
        let props = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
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

private final class TransferPolicy: NSObject, URLSessionDownloadDelegate {
    let asset: MacRelease?
    let progress: @Sendable (Double) -> Void
    init(asset: MacRelease? = nil, progress: @escaping @Sendable (Double) -> Void = { _ in }) {
        self.asset = asset
        self.progress = progress
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        guard let asset, let url = request.url, ReleaseFeed.allowedAssetURL(url, original: asset.url) else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let asset else { return }
        guard totalBytesWritten <= asset.size, totalBytesExpectedToWrite <= asset.size else { downloadTask.cancel(); return }
        let percent = totalBytesWritten * 100 / asset.size
        if percent > (totalBytesWritten - bytesWritten) * 100 / asset.size { progress(Double(percent) / 100) }
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // URLSession's async download API supplies the completed temporary URL to the caller.
    }
}
