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
    static var downloadFailure = 0
    static var etag: String? = "\"v0.10.0-dmg\""
    static var dropAfterBytes: Int?
    static var ignoreRange = false
    static var lastRangeHeader: String?
    static var lastIfRangeHeader: String?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url else { fatalError("No endpoint") }
        require(request.httpMethod == "GET" && request.httpBody == nil, "no writing data")
        require(request.value(forHTTPHeaderField: "Authorization") == nil, "no GitHub credential")
        var headers = [String: String]()
        let bytes: Data
        var status = 200
        if url.host == "api.github.com" {
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
            let index = Int(query?.first(where: { $0.name == "page" })?.value ?? "0")! - 1
            require(index >= 0 && index < Self.pages.count, "requested expected page")
            require(url.absoluteString == "\(ReleaseFeed.api)?per_page=100&page=\(index+1)", "public releases endpoint")
            Self.lookups += 1
            bytes = Self.pages[index]
            if Self.failure != 0 { status = Self.failure }
            if index + 1 < Self.pages.count {
                headers["Link"] = "<https://example.invalid/other>; rel=\"next\""
            }
        } else {
            require(url.host == "github.com" && url.path.hasSuffix("-macOS-arm64.dmg"), "only a fixed Apple silicon DMG")
            Self.transfers += 1
            Self.lastRangeHeader = request.value(forHTTPHeaderField: "Range")
            Self.lastIfRangeHeader = request.value(forHTTPHeaderField: "If-Range")
            if Self.downloadFailure != 0 {
                status = Self.downloadFailure
                bytes = Data()
            } else if !Self.ignoreRange, let range = Self.lastRangeHeader, range.hasPrefix("bytes="), range.hasSuffix("-") {
                let startText = range.dropFirst("bytes=".count).dropLast()
                let offset = Int(startText) ?? 0
                if offset > 0 && offset < Self.package.count {
                    status = 206
                    headers["Content-Range"] = "bytes \(offset)-\(Self.package.count - 1)/\(Self.package.count)"
                    bytes = Self.package.subdata(in: offset..<Self.package.count)
                } else {
                    bytes = Self.package
                }
            } else {
                bytes = Self.package
            }
            if let etag = Self.etag { headers["ETag"] = etag }
        }
        headers["Content-Length"] = String(bytes.count)
        let response = HTTPURLResponse(url: url, statusCode: status,
                                       httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if url.host != "api.github.com", status == 200, let cutoff = Self.dropAfterBytes, cutoff > 0, cutoff < bytes.count {
            let chunk = bytes.subdata(in: 0..<cutoff)
            client?.urlProtocol(self, didLoad: chunk)
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        }
        if !bytes.isEmpty {
            // Deliver in multiple chunks to verify incremental streaming progress.
            let chunkSize = max(1, bytes.count / 5)
            var offset = 0
            while offset < bytes.count {
                let end = min(bytes.count, offset + chunkSize)
                client?.urlProtocol(self, didLoad: bytes.subdata(in: offset..<end))
                offset = end
            }
        }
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

    @MainActor static func checkPreferences(_ config: URLSessionConfiguration, root: URL, release: MacRelease) async throws {
        let domain = "inkwell.preference-test." + UUID().uuidString
        let defaults = UserDefaults(suiteName: domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        defaults.set(false, forKey: "AutomaticallyCheckMacUpdates")
        defaults.set("0.10.0", forKey: "MacAvailableVersion")
        let previousLookups = LocalFeed.lookups
        let previousTransfers = LocalFeed.transfers
        let manager = Updates(installed: "0.5.0", preferences: defaults, network: URLSession(configuration: config), cache: root)
        defer { manager.stop() }
        var notices = [String]()
        manager.onVersion = { notices.append($0) }
        manager.start(offline: false)
        manager.checkIfDue()
        require(!manager.automatic && !manager.busy && notices.isEmpty && LocalFeed.lookups == previousLookups,
                "stored opt-out blocks both startup requests and cached notices")
        manager.check()
        try await settled(manager)
        require(manager.latest == release && notices == ["0.10.0"], "manual checks still display the release")
        manager.setAutomatic(true)
        manager.setAutomatic(false)
        manager.setAutomatic(true)
        require(notices == ["0.10.0", "", "0.10.0"] && !manager.busy, "toggling restores the cache without an extra check")

        let reopened = Updates(installed: "0.5.0", preferences: defaults, network: URLSession(configuration: config), cache: root)
        defer { reopened.stop() }
        var restored = [String]()
        reopened.onVersion = { restored.append($0) }
        reopened.start(offline: false)
        require(restored == ["0.10.0"] && !reopened.busy, "recent cached notice is available immediately on restart")
        reopened.setOffline(false)
        reopened.checkIfDue()
        require(restored == ["0.10.0"] && !reopened.busy, "repeated online and activation signals do not repeat the notice")
        let upgraded = Updates(installed: "0.10.0", preferences: defaults, network: URLSession(configuration: config), cache: root)
        defer { upgraded.stop() }
        upgraded.onVersion = { require($0.isEmpty, "cached version is hidden after upgrading") }
        upgraded.start(offline: false)
        LocalFeed.pages = [Data("[]".utf8)]
        reopened.check()
        try await settled(reopened)
        require(restored == ["0.10.0", ""] && defaults.string(forKey: "MacAvailableVersion") == "",
                "a successful empty feed clears a withdrawn version")
        require(LocalFeed.lookups == previousLookups + 2 && LocalFeed.transfers == previousTransfers,
                "preference changes never download an update")
        print("PASS stored opt-out, manual override, cached notice restoration and removal")
    }

    @MainActor static func checkScheduling(_ config: URLSessionConfiguration, root: URL, feed: Data) async throws {
        let domain = "inkwell.schedule-test." + UUID().uuidString
        let defaults = UserDefaults(suiteName: domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        let manager = Updates(installed: "0.5.0", preferences: defaults, network: URLSession(configuration: config), cache: root)
        defer { manager.stop() }
        let lookups = LocalFeed.lookups
        let transfers = LocalFeed.transfers
        LocalFeed.pages = [feed]
        manager.start(offline: true)
        manager.checkIfDue()
        require(manager.automatic && !manager.busy && LocalFeed.lookups == lookups, "local-only launch makes no automatic request")
        manager.setOffline(false)
        require(manager.busy, "returning online checks immediately when due")
        manager.setOffline(true)
        try await settled(manager)
        require(manager.latest == nil && manager.failure.isEmpty, "switching offline cancels pending background work")
        manager.setOffline(false)
        require(manager.busy, "interrupted check catches up without a 15-minute wait")
        manager.setOffline(true)
        manager.setOffline(false)
        try await settled(manager)
        require(manager.available && LocalFeed.lookups == lookups + 1, "rapid offline/online switch resumes exactly once")
        defaults.set(Date().addingTimeInterval(-901), forKey: "MacUpdateAttempt")
        LocalFeed.pages = [Data("[]".utf8)]
        manager.checkIfDue()
        require(manager.busy, "another automatic check is in progress")
        manager.setAutomatic(false)
        try await settled(manager)
        require(manager.available && !manager.automatic && LocalFeed.lookups == lookups + 1,
                "opting out cancels the check, preserving the last valid result")
        manager.setOffline(true)
        manager.check()
        try await settled(manager)
        require(!manager.available && LocalFeed.lookups == lookups + 2, "explicit checks work even in local-only mode")

        // Start within one second of the persisted deadline. No foreground events follow.
        LocalFeed.pages = [feed]
        defaults.set(Date().addingTimeInterval(-899), forKey: "MacUpdateAttempt")
        manager.setAutomatic(true)
        manager.setOffline(false)
        require(!manager.busy && !manager.available, "resuming just before the deadline waits the remaining interval")
        for _ in 0..<250 {
            if manager.available { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        require(manager.available && LocalFeed.lookups == lookups + 3 && LocalFeed.transfers == transfers,
                "background timer discovers the release automatically at the original deadline")
        print("PASS local-only mode, cancellation, catch-up and long-session deadline without activation")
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
        var notices = [String]()
        manager.onVersion = { notices.append($0) }
        LocalFeed.pages = [try rows([entry("inkwell-v0.5.0")] + unrelated)]
        manager.start(offline: false)
        require(manager.automatic && manager.busy, "fresh installs check on first online launch")
        manager.checkIfDue()
        manager.check()
        try await settled(manager)
        require(LocalFeed.lookups == 1 && !manager.available, "concurrent requests coalesce while checking")
        let firstAttempt = defaults.object(forKey: "MacUpdateAttempt") as! Date
        LocalFeed.pages = [try rows(unrelated), try rows([good])]
        manager.checkIfDue(now: firstAttempt.addingTimeInterval(899))
        require(!manager.busy && LocalFeed.lookups == 1, "foreground checks wait for the full interval")
        manager.checkIfDue(now: firstAttempt.addingTimeInterval(900))
        try await settled(manager)
        require(manager.available && manager.latest == release && notices.last == "0.10.0",
                "discover a new stable version at 15 minutes without relaunching")
        require(LocalFeed.lookups == 3 && LocalFeed.transfers == 0, "paged feed with no automatic downloads")
        let foundNotices = notices
        manager.checkIfDue(now: firstAttempt.addingTimeInterval(901))
        require(!manager.busy, "reactivation after a check does not create a burst")
        manager.checkIfDue(now: firstAttempt.addingTimeInterval(1800))
        try await settled(manager)
        require(LocalFeed.lookups == 5 && notices == foundNotices, "same release does not repeat the notice")
        LocalFeed.failure = 502
        manager.checkIfDue(now: firstAttempt.addingTimeInterval(2700))
        try await settled(manager)
        require(manager.latest == release && notices == foundNotices &&
                defaults.string(forKey: "MacAvailableVersion") == "0.10.0", "transient errors preserve a known update")
        manager.checkIfDue(now: firstAttempt.addingTimeInterval(2701))
        require(!manager.busy && LocalFeed.lookups == 6, "failed checks also throttle repeated activation")
        manager.setAutomatic(false)
        require(notices.last == "", "turning off automatic checks hides the automatic notice")
        LocalFeed.failure = 429
        manager.check()
        try await settled(manager)
        require(manager.failure == UpdateIssue.limited.localizedDescription && manager.failureKind == .check, "API rate limit visible")
        require(manager.latest == release, "failed manual re-check preserves latest release")
        LocalFeed.failure = 0
        LocalFeed.downloadFailure = 429
        manager.download()
        try await settled(manager)
        require(manager.failure == UpdateIssue.downloadLimited.localizedDescription && manager.failureKind == .download, "CDN download rate limit distinct from API error")
        LocalFeed.downloadFailure = 502
        manager.download()
        try await settled(manager)
        require(manager.failure == UpdateIssue.downloadUnavailable.localizedDescription && manager.failureKind == .download, "CDN download failure distinct from API error")
        LocalFeed.downloadFailure = 0
        LocalFeed.pages = [try rows([entry("inkwell-v0.5.0")])]
        manager.check()
        try await settled(manager)
        manager.download()
        require(!manager.available && notices.last == "" && !manager.busy && LocalFeed.transfers == 2, "equal version never installs")
        LocalFeed.pages = [try rows([entry("inkwell-v0.4.9")])]
        manager.check()
        try await settled(manager)
        require(!manager.available, "no downgrade")
        LocalFeed.pages = [try rows([good])]
        manager.check()
        try await settled(manager)
        print("PASS manual and 15-minute checks, paging, no automatic transfer, distinct API/CDN errors, preserved latest and no downgrade")

        try await checkPreferences(sessionConfig, root: root, release: release)
        try await checkScheduling(sessionConfig, root: root, feed: rows([good]))

        // Incremental streaming progress callback test
        let progressRoot = root.appendingPathComponent("progress-test", isDirectory: true)
        final class ProgressBox: @unchecked Sendable {
            private let lock = NSLock()
            var samples: [(Int64, Int64)] = []
            func append(_ received: Int64, _ expected: Int64) {
                lock.lock(); defer { lock.unlock() }
                samples.append((received, expected))
            }
        }
        let box = ProgressBox()
        LocalFeed.package = valid
        LocalFeed.dropAfterBytes = nil
        LocalFeed.ignoreRange = false
        let streamed = try await ReleaseFeed.download(release, using: session, root: progressRoot, progress: { r, e in
            box.append(r, e)
        })
        require(box.samples.count >= 2, "multiple incremental progress callbacks fired: \(box.samples.count)")
        require(box.samples.last?.0 == Int64(valid.count) && box.samples.last?.1 == Int64(valid.count), "final progress equals asset size")
        for pair in zip(box.samples, box.samples.dropFirst()) {
            require(pair.1.0 >= pair.0.0, "progress is monotonically non-decreasing")
        }
        try FileManager.default.removeItem(at: streamed)
        print("PASS real incremental streaming progress callbacks")

        // HTTP Range resume (206) test.
        // Note: Apple's URLProtocol buffers response headers & data until didFinishLoading
        // (dropping them on didFailWithError), so seed the partial file directly to exercise
        // the exact production resume, retry-failure preservation, Content-Range and ETag path.
        let fm = FileManager.default
        let resumeRoot = root.appendingPathComponent("resume-206", isDirectory: true)
        try fm.createDirectory(at: resumeRoot, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let cutoff = valid.count / 2
        let partFile = resumeRoot.appendingPathComponent(release.sha256 + ".part")
        let etagFile = resumeRoot.appendingPathComponent(release.sha256 + ".etag")
        try valid.subdata(in: 0..<cutoff).write(to: partFile)
        try Data("\"v0.10.0-dmg\"".utf8).write(to: etagFile)
        LocalFeed.package = valid
        LocalFeed.dropAfterBytes = nil
        LocalFeed.ignoreRange = false
        LocalFeed.downloadFailure = 503
        LocalFeed.lastRangeHeader = nil
        LocalFeed.lastIfRangeHeader = nil
        do {
            _ = try await ReleaseFeed.download(release, using: session, root: resumeRoot, progress: { _, _ in })
            require(false, "temporary CDN failure should throw")
        } catch let issue as UpdateIssue {
            require(issue == .downloadUnavailable, "CDN failure throws downloadUnavailable")
        }
        require(fm.fileExists(atPath: partFile.path), "partial download preserved after transient CDN failure")
        require((try? Data(contentsOf: partFile)) == valid.subdata(in: 0..<cutoff), "partial bytes intact")
        LocalFeed.downloadFailure = 0
        let resumedFile = try await ReleaseFeed.download(release, using: session, root: resumeRoot, progress: { _, _ in })
        require(LocalFeed.lastRangeHeader == "bytes=\(cutoff)-", "Range header requested exact resume offset")
        require(LocalFeed.lastIfRangeHeader == "\"v0.10.0-dmg\"", "If-Range header forwarded saved strong ETag")
        require(try Data(contentsOf: resumedFile) == valid, "resumed DMG matches expected bytes")
        require(!fm.fileExists(atPath: partFile.path), "part file removed after finalization")
        require(!fm.fileExists(atPath: etagFile.path), "etag file removed after finalization")
        print("PASS HTTP Range 206 resume with ETag If-Range")

        // Full restart fallback when server responds 200 ignoring Range
        let fallbackRoot = root.appendingPathComponent("fallback-200", isDirectory: true)
        try fm.createDirectory(at: fallbackRoot, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let fallbackPart = fallbackRoot.appendingPathComponent(release.sha256 + ".part")
        let fallbackEtag = fallbackRoot.appendingPathComponent(release.sha256 + ".etag")
        try Data(repeating: 0xAA, count: cutoff).write(to: fallbackPart)
        try Data("\"stale-etag\"".utf8).write(to: fallbackEtag)
        LocalFeed.dropAfterBytes = nil
        LocalFeed.ignoreRange = true
        LocalFeed.lastRangeHeader = nil
        let restartedFile = try await ReleaseFeed.download(release, using: session, root: fallbackRoot, progress: { _, _ in })
        require(LocalFeed.lastRangeHeader == "bytes=\(cutoff)-", "Range header sent before 200 fallback")
        require(try Data(contentsOf: restartedFile) == valid, "HTTP 200 fallback restarts cleanly from offset 0")
        require(!fm.fileExists(atPath: fallbackPart.path), "fallback part file removed after finalization")
        LocalFeed.ignoreRange = false
        print("PASS HTTP 200 full restart fallback when Range is ignored")

        LocalFeed.package = Data(repeating: 0, count: valid.count)
        manager.download()
        try await settled(manager)
        require(manager.failure == UpdateIssue.integrity.localizedDescription && manager.file == nil && opened == 0,
                "refused damaged package: " + manager.failure)
        require(!FileManager.default.fileExists(atPath: root.appendingPathComponent(release.sha256 + ".part").path),
                "corrupted .part deleted on SHA-256 failure")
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
        let beforeRetry = LocalFeed.lookups
        LocalFeed.pages = [try rows([good])]
        defaults.set(Date().addingTimeInterval(-901), forKey: "MacUpdateAttempt")
        manager.download()
        manager.setAutomatic(true)
        manager.check()
        require(manager.phase == .downloading && LocalFeed.lookups == beforeRetry,
                "enabling overdue checks and a menu request never interrupt a download")
        try await settled(manager)
        require(manager.file != nil && manager.file != file && manager.failure.isEmpty, "fresh retry after a corrupt cache")
        require(try Data(contentsOf: file) != valid, "bad local cache was not overwritten")
        print("PASS download verification, quarantine, explicit handoff, tamper detection and safe retry")

        require(LocalFeed.lookups == beforeRetry + 1 && manager.phase == .verified,
                "an overdue check enabled mid-download catches up after verification")
        let verified = manager.file!
        let transfers = LocalFeed.transfers
        let priorNotices = notices
        var edited = good
        edited["body"] = "修正后的版本说明"
        LocalFeed.pages = [try rows([edited])]
        manager.check()
        try await settled(manager)
        require(manager.file == verified && manager.phase == .verified && manager.latest?.notes == "修正后的版本说明",
                "a notes-only edit keeps the same verified installer")
        LocalFeed.failure = 503
        defaults.set(Date().addingTimeInterval(-901), forKey: "MacUpdateAttempt")
        manager.checkIfDue()
        try await settled(manager)
        require(manager.failureKind == .check && manager.file == verified && manager.phase == .verified &&
                notices == priorNotices, "a transient feed failure keeps the verified installer and notice")
        LocalFeed.failure = 0
        LocalFeed.pages = [try rows([entry("inkwell-v0.11.0"), good])]
        defaults.set(Date().addingTimeInterval(-901), forKey: "MacUpdateAttempt")
        manager.openImage()
        manager.checkIfDue()
        manager.check()
        require(manager.phase == .opening && manager.file == verified, "checking cannot interrupt the final integrity check")
        try await settled(manager)
        require(opened == 2, "the selected installer opens only after its final integrity check")
        manager.checkIfDue()
        try await settled(manager)
        require(manager.latest?.version == AppVersion("0.11.0") && notices == priorNotices + ["0.11.0"] &&
                manager.file == nil && manager.phase == .checked, "a newer version is announced after deferring installation")
        require(LocalFeed.transfers == transfers && opened == 2, "the new release is not downloaded or opened implicitly")
        require(try Data(contentsOf: verified) == valid, "the old verified file remains on disk")
        print("PASS subsequent releases after download, preserved installer, safe verification and no automatic transfer")
    }
}
