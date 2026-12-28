import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct APIError: Error, Sendable, Equatable, LocalizedError {
    public var status: Int
    public var message: String

    public init(status: Int, message: String) {
        self.status = status
        self.message = message
    }

    public var errorDescription: String? { message }
}

public struct PresignResponse: Codable, Sendable, Equatable {
    public var key: String
    public var uploadUrl: String
}

public struct SceneAssetDTO: Codable, Sendable, Equatable {
    public var id: String
    public var type: String
    public var storageKey: String
    public var mimeType: String
    public var sizeBytes: Int
    public var position: Int
    public var createdAt: String
}

public struct ConfirmAssetResponse: Codable, Sendable, Equatable {
    public var asset: SceneAssetDTO
}

public struct GenerateResponse: Codable, Sendable, Equatable {
    public var status: String
}

public struct JobSnapshot: Codable, Sendable, Equatable {
    public var status: String
    public var attempts: Int
    public var error: String?
    public var progress: String?
    public var type: String?
    public var startedAt: String?
    public var finishedAt: String?
}

public struct OutputSnapshot: Codable, Sendable, Equatable {
    public var id: String
    public var format: String
    public var createdAt: String
}

public struct SceneStatus: Codable, Sendable, Equatable {
    public var status: String
    public var job: JobSnapshot?
    public var outputs: [OutputSnapshot]
}

public struct ShareLinkDTO: Codable, Sendable, Equatable {
    public var slug: String
    public var url: String
    public var hasPassword: Bool
    public var expiresAt: String?
    public var createdAt: String
}

public struct ShareResponse: Codable, Sendable, Equatable {
    public var share: ShareLinkDTO
}

public struct UploadedAsset: Sendable, Equatable {
    public var asset: SceneAssetDTO
    public var filename: String
}

/// Talks to object-viewer.com. Sends both `Authorization: Bearer` and the
/// `sid` session cookie so the current cookie-backed API and a future token
/// issuer share one client.
public final class ThreeDAIAPIClient: @unchecked Sendable {
    public var baseURL: URL
    public var token: String?
    public var sessionCookieName: String
    private let session: URLSession

    public init(
        baseURL: URL = URL(string: "https://object-viewer.com")!,
        token: String? = nil,
        sessionCookieName: String = "sid",
        session: URLSession? = nil
    ) {
        self.baseURL = baseURL
        self.token = token
        self.sessionCookieName = sessionCookieName
        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.ephemeral
            config.httpShouldSetCookies = false
            config.httpCookieAcceptPolicy = .never
            self.session = URLSession(
                configuration: config,
                delegate: RedirectBlocker.shared,
                delegateQueue: nil
            )
        }
    }

    public func requestMagicLink(email: String) async throws {
        var request = URLRequest(url: url("/api/auth/request"))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = formBody(["email": email])
        applyAuth(&request)
        let (_, response) = try await session.data(for: request)
        let status = httpStatus(response)
        // The website answers with a 303 to /login?sent=1.
        guard (200..<400).contains(status) else {
            throw APIError(status: status, message: "Could not send magic link")
        }
    }

    public func createScene(title: String, kind: SceneKind, description: String? = nil) async throws -> String {
        var request = URLRequest(url: url("/api/scenes"))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        var fields = ["title": title, "kind": kind.rawValue]
        if let description, !description.isEmpty {
            fields["description"] = description
        }
        request.httpBody = formBody(fields)
        applyAuth(&request)

        let (data, response) = try await session.data(for: request)
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 0

        if let id = sceneId(fromJSON: data) {
            return id
        }
        if let location = http?.value(forHTTPHeaderField: "Location"), let id = sceneId(fromLocation: location) {
            return id
        }
        if let final = http?.url?.absoluteString, let id = sceneId(fromLocation: final) {
            return id
        }
        if status == 401 {
            throw APIError(status: 401, message: "Not signed in")
        }
        throw APIError(status: status, message: "Scene create did not return an id")
    }

    public func presign(sceneId: String, filename: String, contentType: String, sizeBytes: Int) async throws -> PresignResponse {
        try await postJSON(
            path: "/api/scenes/\(sceneId)/assets/presign",
            body: [
                "filename": filename,
                "contentType": contentType,
                "sizeBytes": sizeBytes,
            ]
        )
    }

    public func putUpload(url uploadURL: URL, data: Data, contentType: String) async throws {
        var request = URLRequest(url: uploadURL)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        let (_, response) = try await session.data(for: request)
        let status = httpStatus(response)
        guard (200..<300).contains(status) else {
            throw APIError(status: status, message: "Storage rejected the upload")
        }
    }

    public func confirmAsset(
        sceneId: String,
        key: String,
        filename: String,
        contentType: String,
        sizeBytes: Int
    ) async throws -> SceneAssetDTO {
        let response: ConfirmAssetResponse = try await postJSON(
            path: "/api/scenes/\(sceneId)/assets",
            body: [
                "key": key,
                "filename": filename,
                "contentType": contentType,
                "sizeBytes": sizeBytes,
            ]
        )
        return response.asset
    }

    public func uploadAsset(sceneId: String, filename: String, contentType: String, data: Data) async throws -> SceneAssetDTO {
        let signed = try await presign(
            sceneId: sceneId,
            filename: filename,
            contentType: contentType,
            sizeBytes: data.count
        )
        guard let putURL = URL(string: signed.uploadUrl) else {
            throw APIError(status: 0, message: "Invalid upload URL")
        }
        try await putUpload(url: putURL, data: data, contentType: contentType)
        return try await confirmAsset(
            sceneId: sceneId,
            key: signed.key,
            filename: filename,
            contentType: contentType,
            sizeBytes: data.count
        )
    }

    /// Uploads the RGB video (required) and, if the API accepts it, the capture zip.
    public func uploadCapture(
        sceneId: String,
        videoFilename: String,
        videoMIME: String,
        videoData: Data,
        bundleFilename: String,
        bundleData: Data
    ) async throws -> (video: SceneAssetDTO, bundle: SceneAssetDTO?) {
        let video = try await uploadAsset(
            sceneId: sceneId,
            filename: videoFilename,
            contentType: videoMIME,
            data: videoData
        )
        do {
            let bundle = try await uploadAsset(
                sceneId: sceneId,
                filename: bundleFilename,
                contentType: "application/zip",
                data: bundleData
            )
            return (video, bundle)
        } catch let error as APIError where error.status == 415 {
            return (video, nil)
        }
    }

    public func generate(sceneId: String, engine: String = "splat") async throws -> GenerateResponse {
        try await postJSON(
            path: "/api/scenes/\(sceneId)/generate",
            body: ["engine": engine]
        )
    }

    public func status(sceneId: String) async throws -> SceneStatus {
        try await getJSON(path: "/api/scenes/\(sceneId)/status")
    }

    public func pollUntilTerminal(
        sceneId: String,
        intervalNanoseconds: UInt64 = 2_000_000_000,
        timeoutSeconds: TimeInterval = 60 * 30
    ) async throws -> SceneStatus {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            let snapshot = try await status(sceneId: sceneId)
            if ["READY", "FAILED"].contains(snapshot.status) {
                return snapshot
            }
            try await Task.sleep(nanoseconds: intervalNanoseconds)
        }
        throw APIError(status: 0, message: "Timed out waiting for reconstruction")
    }

    public func share(sceneId: String, expiresInDays: Int? = 30, password: String? = nil) async throws -> ShareLinkDTO {
        var body: [String: Any] = ["expiresInDays": expiresInDays as Any]
        if expiresInDays == nil {
            body["expiresInDays"] = NSNull()
        }
        if let password {
            body["password"] = password
        } else {
            body["password"] = NSNull()
        }
        let response: ShareResponse = try await postJSON(path: "/api/scenes/\(sceneId)/share", body: body)
        return response.share
    }

    public func refine(sceneId: String, assetIds: [String]) async throws -> GenerateResponse {
        try await postJSON(
            path: "/api/scenes/\(sceneId)/refine",
            body: ["assetIds": assetIds]
        )
    }

    // MARK: - Internals

    private func url(_ path: String) -> URL {
        URL(string: path, relativeTo: baseURL)!.absoluteURL
    }

    private func applyAuth(_ request: inout URLRequest) {
        guard let token, !token.isEmpty else { return }
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("\(sessionCookieName)=\(token)", forHTTPHeaderField: "Cookie")
    }

    private func formBody(_ fields: [String: String]) -> Data {
        let allowed = CharacterSet.urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+="))
        let encoded = fields.map { key, value in
            let k = key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key
            let v = value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
            return "\(k)=\(v)"
        }.joined(separator: "&")
        return Data(encoded.utf8)
    }

    private func httpStatus(_ response: URLResponse) -> Int {
        (response as? HTTPURLResponse)?.statusCode ?? 0
    }

    private func sceneId(fromJSON data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let id = obj["id"] as? String { return id }
        if let scene = obj["scene"] as? [String: Any], let id = scene["id"] as? String { return id }
        return nil
    }

    private func sceneId(fromLocation location: String) -> String? {
        // /dashboard/scenes/<id>
        guard let range = location.range(of: "/dashboard/scenes/") else { return nil }
        let rest = location[range.upperBound...]
        let id = rest.split(separator: "/").first.map(String.init) ?? String(rest)
        let cleaned = id.split(separator: "?").first.map(String.init) ?? id
        return cleaned.isEmpty ? nil : cleaned
    }

    private func getJSON<T: Decodable>(path: String) async throws -> T {
        var request = URLRequest(url: url(path))
        request.httpMethod = "GET"
        applyAuth(&request)
        return try await send(request)
    }

    private func postJSON<T: Decodable>(path: String, body: [String: Any]) async throws -> T {
        var request = URLRequest(url: url(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [])
        applyAuth(&request)
        return try await send(request)
    }

    private func send<T: Decodable>(_ request: URLRequest) async throws -> T {
        let (data, response) = try await session.data(for: request)
        let status = httpStatus(response)
        guard (200..<300).contains(status) else {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw APIError(status: status, message: message ?? "Request failed")
        }
        return try JSONCoding.decoder.decode(T.self, from: data)
    }
}

/// Keep 303 Location headers so scene creation can read `/dashboard/scenes/<id>`.
final class RedirectBlocker: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = RedirectBlocker()

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
