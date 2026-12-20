import Foundation
import CryptoKit

private func require(_ condition: Bool, _ why: String) {
    if !condition { print("FAIL", why); exit(1) }
}
private func sha(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

final class LocalFeed: URLProtocol {
    static var pages = [Data]()
    static var package = Data()
    static var lookups = 0
    static var transfers = 0
    static var failure = 0
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url else { fatalError("No endpoint") }
        require(request.httpMethod == "GET" && request.httpBody == nil, "no writing data")
        require(request.value(forHTTPHeaderField: "Authorization") == nil, "no GitHub credential")
        var headers = [String: String]()
        let bytes: Data
        if url.host == "api.github.com" {
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
            let index = Int(query?.first(where: { $0.name == "page" })?.value ?? "0")! - 1
            require(index >= 0 && index < Self.pages.count, "requested expected page")
            require(url.absoluteString == "\(ReleaseFeed.api)?per_page=100&page=\(index+1)", "public releases endpoint")
            Self.lookups += 1
            bytes = Self.pages[index]
            if index + 1 < Self.pages.count {
                headers["Link"] = "<https://example.invalid/other>; rel=\"next\""
            }
        } else {
            require(url.host == "github.com" && url.path.hasSuffix("-macOS-arm64.dmg"), "only a fixed Apple silicon DMG")
            Self.transfers += 1
            bytes = Self.package
        }
        headers["Content-Length"] = String(bytes.count)
        let response = HTTPURLResponse(url: url, statusCode: Self.failure == 0 ? 200 : Self.failure,
                                       httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: bytes)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main
struct MacUpdateChecks {
    @MainActor static func settled(_ updater: Updates, timeout: Int = 10) async throws {
        var reported = -1
        for _ in 0..<(timeout * 100) {
            if !updater.busy { return }
            if updater.phase == .downloading && timeout > 60 {
                let progress = Int(100 * updater.progress)
                if progress > reported && (progress <= 5 || progress >= reported + 5) {
                    reported = progress
                    FileHandle.standardError.write(Data("Download progress \(progress)%\n".utf8))
                }
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        require(false, "operation completed in time")
    }

    static func main() async {
        setbuf(stdout, nil)
        do { try await run() }
        catch { print("FAIL", error); exit(1) }
    }

    @MainActor static func run() async throws {
        let args = CommandLine.arguments
        let root = URL(fileURLWithPath: args[1], isDirectory: true)
        let mode = args.count > 2 ? args[2] : ""
        if mode == "live" || mode == "published" {
            let session = ReleaseFeed.session()
            defer { session.invalidateAndCancel() }
            let result = try await ReleaseFeed.check(using: session)
            if let result {
                print("PASS public release", result.tag, result.filename, result.size)
                if mode == "published" {
                    let reference = try Data(contentsOf: URL(fileURLWithPath: args[3]))
                    require(result.filename == URL(fileURLWithPath: args[3]).lastPathComponent, "published filename")
                    require(result.sha256 == sha(reference), "published digest")
                    // Only the installed version and Finder action are substituted. The
                    // production updater queries the actual feed and downloads the real DMG.
                    let domain = "inkwell.published-test." + UUID().uuidString
                    let preferences = UserDefaults(suiteName: domain)!
                    defer { preferences.removePersistentDomain(forName: domain) }
                    var opened = 0
                    let versions = args.count > 4 ? Array(args.dropFirst(4)) : ["0.5.0"]
                    for version in versions {
                        guard let prior = AppVersion(version), prior < result.version else {
                            throw UpdateIssue.incompatible
                        }
                    }
                    for version in versions.dropFirst() {
                        let secondary = Updates(installed: version, preferences: preferences, cache: root)
                        defer { secondary.stop() }
                        var secondaryBadge = ""
                        secondary.onVersion = { secondaryBadge = $0 }
                        secondary.start(offline: false)
                        secondary.check()
                        try await settled(secondary, timeout: 30)
                        require(secondary.available && secondary.latest == result && secondaryBadge == result.version.description,
                                "check from " + version + ": " + secondary.failure)
                        require(secondary.file == nil, "no implicit download for " + version)
                        print("PASS production updater detected", secondaryBadge, "from version", version, "without downloading")
                    }
                    let previous = Updates(installed: versions[0], preferences: preferences, cache: root, showDisk: { _ in
                        opened += 1
                        return true
                    })
                    defer { previous.stop() }
                    var badge = ""
                    previous.onVersion = { badge = $0 }
                    previous.start(offline: false)
                    previous.check()
                    try await settled(previous, timeout: 30)
                    require(previous.available && previous.latest == result && badge == result.version.description,
                            "detect new version from " + versions[0] + ": " + previous.failure)
                    require(previous.file == nil && opened == 0, "checking must not download or open")
                    print("PASS production updater detected", badge, "from version", versions[0], "no automatic download")
                    let current = Updates(installed: result.version.description, preferences: preferences, cache: root)
                    defer { current.stop() }
                    current.onVersion = { badge = $0 }
                    current.check()
                    try await settled(current, timeout: 30)
                    require(current.latest == result && !current.available && current.failure.isEmpty && badge.isEmpty,
                            "equal published version suppresses update")
                    print("PASS no update on current version", result.version.description)
                    previous.download()
                    try await settled(previous, timeout: 425)
                    require(previous.phase == .verified && previous.file != nil && opened == 0,
                            "live download and verification: " + previous.failure)
                    let file = previous.file!
                    try await ReleaseFeed.verify(file, release: result)
                    require(try Data(contentsOf: file) == reference, "public DMG byte for byte")
                    print("PASS anonymous GitHub CDN download, hash, quarantine and byte comparison")
                    previous.openImage()
                    try await settled(previous, timeout: 30)
                    require(opened == 1 && previous.failure.isEmpty, "handoff after second verification")
                    print("PASS second verification, isolated Finder callback")
                }
            } else {
                require(mode == "live", "Mac release has been published")
                print("PASS repository is reachable, no Mac release yet")
            }
            return
        }
        for bad in ["", "1.0", "1.00.0", "-1.2.0", "1.0.0-beta", "2.3.0/other", "1.0.0\n", "v1.0.1", "0.0.0.1"] {
            require(AppVersion(bad) == nil, "invalid release rejected")
        }
        require(AppVersion("0.10.0")! > AppVersion("0.9.99")!, "numeric version comparison")
        let valid: Data
        if mode == "fixture" { valid = try Data(contentsOf: URL(fileURLWithPath: args[3])) }
        else { valid = Data("koly".utf8) + Data(repeating: 40, count: 508) }
        let digest = sha(valid)
        let url = URL(string: "https://github.com/\(ReleaseFeed.repository)/releases/download/inkwell-v0.10.0/Inkwell-0.10.0-macOS-arm64.dmg")!
        func entry(_ tag: String, draft: Bool = false, prerelease: Bool = false,
                   filename: String? = nil, download: String? = nil, checksum: String? = nil, size: Int? = nil) -> [String: Any] {
            let name = filename ?? "Inkwell-" + String(tag.dropFirst("inkwell-v".count)) + "-macOS-arm64.dmg"
            let url = download ?? ReleaseFeed.website.absoluteString + "/download/" + tag + "/" + name
            return ["tag_name": tag, "draft": draft, "prerelease": prerelease, "published_at": "2026-12-17T00:00:00Z",
                    "body": "新版说明", "assets": [["name": name, "state": "uploaded", "browser_download_url": url,
                    "size": size ?? valid.count, "digest": checksum ?? "sha256:" + digest]]]
        }
        func rows(_ items: [[String: Any]]) throws -> Data { try JSONSerialization.data(withJSONObject: items) }
        func resolve(_ items: [[String: Any]]) throws -> MacRelease? {
            try ReleaseFeed.resolve(JSONDecoder().decode([ReleaseFeed.Entry].self, from: rows(items)))
        }
        let unrelated = [entry("v12.0.2"), entry("inkwell-v6.0.0", draft: true), entry("inkwell-v8.0.0", prerelease: true),
                         entry("inkwell-v0.11.0-beta.1"), entry("evil-inkwell-v4.0.0")]
        require(try resolve(unrelated) == nil, "workbench, draft and prerelease tags ignored")
        let good = entry("inkwell-v0.10.0")
        let release = try resolve([good, entry("inkwell-v0.9.99")] + unrelated)!
        require(release.url == url && release.sha256 == digest, "newest stable, fixed upstream URL")
        for row in [entry("inkwell-v1.1.0", filename: "other-universal.dmg"), entry("inkwell-v1.1.0", checksum: "none"),
                    entry("inkwell-v1.1.0", download: "https://github.com/elsewhere/file"),
                    entry("inkwell-v1.1.0", size: 0), entry("inkwell-v1.1.0", size: Int(ReleaseFeed.maxSize) + 1)] {
            do { _ = try resolve([good, row]); require(false, "invalid latest release refused") }
            catch let issue as UpdateIssue { require([.unverified,.unsafeDownload].contains(issue), "refused malformed asset") }
        }
        var withUser = URLComponents(string: "https://objects.githubusercontent.com/file")!
        withUser.user = "untrusted"
        require(!ReleaseFeed.allowedAssetURL(withUser.url!, original: url), "reject embedded user information")
        for bad in ["https://release-assets.githubusercontent.com.example.org/file",
                    "http://objects.githubusercontent.com/file", "https://release-assets.githubusercontent.com:123/file",
                    "https://github.com/other/release"] {
            require(!ReleaseFeed.allowedAssetURL(URL(string: bad)!, original: url), "reject untrusted redirect")
        }
        require(ReleaseFeed.allowedAssetURL(URL(string: "https://release-assets.githubusercontent.com/file?sig=temporary")!, original: url), "GitHub CDN")
        print("PASS tag isolation, version order, digest, size, architecture and redirect policy")

        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.protocolClasses = [LocalFeed.self]
        let session = URLSession(configuration: sessionConfig)
        let domain = "inkwell.tests." + UUID().uuidString
        let defaults = UserDefaults(suiteName: domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        var opened = 0
        let manager = Updates(installed: "0.5.0", preferences: defaults, network: session, cache: root, showDisk: { location in
            opened += 1
            return location.lastPathComponent == release.filename
        })
        defer { manager.stop() }
        var badge = ""
        manager.onVersion = { badge = $0 }
        LocalFeed.pages = [try rows(unrelated), try rows([good])]
        manager.start(offline: false)
        require(!manager.busy && LocalFeed.lookups == 0 && !manager.automatic, "default manual checks")
        manager.setOffline(true)
        manager.setAutomatic(true)
        require(!manager.busy && LocalFeed.lookups == 0, "offline pauses automatic updates")
        manager.setOffline(false)
        try await settled(manager)
        require(manager.available && manager.latest == release && badge == "0.10.0", "next page and notification")
        require(LocalFeed.lookups == 2 && LocalFeed.transfers == 0, "no automatic downloads")
        manager.checkIfDue()
        require(!manager.busy && LocalFeed.lookups == 2, "daily limit")
        manager.checkIfDue(now: Date().addingTimeInterval(86405))
        try await settled(manager)
        require(LocalFeed.lookups == 4 && LocalFeed.transfers == 0, "second day check")
        manager.setAutomatic(false)
        LocalFeed.failure = 429
        manager.check()
        try await settled(manager)
        require(manager.failure == UpdateIssue.limited.localizedDescription, "rate limit visible")
        LocalFeed.failure = 0
        LocalFeed.pages = [try rows([entry("inkwell-v0.5.0")])]
        manager.check()
        try await settled(manager)
        manager.download()
        require(!manager.available && badge.isEmpty && !manager.busy && LocalFeed.transfers == 0, "equal version never installs")
        LocalFeed.pages = [try rows([entry("inkwell-v0.4.9")])]
        manager.check()
        try await settled(manager)
        require(!manager.available, "no downgrade")
        LocalFeed.pages = [try rows([good])]
        manager.check()
        try await settled(manager)
        print("PASS manual and daily checks, offline, paging, no automatic transfer, rate limiting and no downgrade")
        LocalFeed.package = Data(repeating: 0, count: valid.count)
        manager.download()
        try await settled(manager)
        require(manager.failure == UpdateIssue.integrity.localizedDescription && manager.file == nil && opened == 0,
                "refused damaged package: " + manager.failure)
        LocalFeed.package = valid
        manager.download()
        try await settled(manager)
        require(manager.file != nil && manager.failure.isEmpty && opened == 0, "validated and waiting for user: " + manager.failure)
        manager.openImage()
        try await settled(manager)
        require(opened == 1, "only explicit open, stubbed Finder")
        let file = manager.file!
        try Data(repeating: 0, count: valid.count).write(to: file)
        manager.openImage()
        try await settled(manager)
        require(manager.failure == UpdateIssue.integrity.localizedDescription && opened == 1, "second check catches replacement")
        manager.download()
        try await settled(manager)
        require(manager.file != nil && manager.file != file && manager.failure.isEmpty, "fresh retry after a corrupt cache")
        require(try Data(contentsOf: file) != valid, "bad local cache was not overwritten")
        print("PASS download verification, quarantine, explicit handoff, tamper detection and safe retry")
    }
}
