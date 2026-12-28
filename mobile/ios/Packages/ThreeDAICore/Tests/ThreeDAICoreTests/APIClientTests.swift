import XCTest
@testable import ThreeDAICore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class MockURLProtocol: URLProtocol {
    static var handler: ((URLRequest) throws -> (Int, [String: String], Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = MockURLProtocol.handler else {
            client?.urlProtocol(self, didFailWithError: APIError(status: 0, message: "no handler"))
            return
        }
        do {
            let (status, headers, data) = try handler(request)
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: headers
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

final class APIClientTests: XCTestCase {
    var client: ThreeDAIAPIClient!

    override func setUp() {
        super.setUp()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        let session = URLSession(configuration: config)
        client = ThreeDAIAPIClient(
            baseURL: URL(string: "https://object-viewer.com")!,
            token: "session-token",
            session: session
        )
    }

    override func tearDown() {
        MockURLProtocol.handler = nil
        super.tearDown()
    }

    func testCreateSceneReadsRedirectLocationAndSendsAuth() async throws {
        MockURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/api/scenes")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer session-token")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), "sid=session-token")
            let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
            XCTAssertTrue(body.contains("title=Chair"))
            XCTAssertTrue(body.contains("kind=OBJECT"))
            return (303, ["Location": "https://object-viewer.com/dashboard/scenes/scene_123"], Data())
        }
        let id = try await client.createScene(title: "Chair", kind: .object)
        XCTAssertEqual(id, "scene_123")
    }

    func testPresignPutConfirmGenerateStatusShareRefine() async throws {
        var seen: [String] = []
        MockURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            seen.append("\(request.httpMethod ?? "") \(path)")
            switch (request.httpMethod, path) {
            case ("POST", "/api/scenes/scene_123/assets/presign"):
                let json = #"{"key":"scenes/scene_123/a.mov","uploadUrl":"https://storage.test/put"}"#
                return (200, ["Content-Type": "application/json"], Data(json.utf8))
            case ("PUT", "/put"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "video/quicktime")
                return (200, [:], Data())
            case ("POST", "/api/scenes/scene_123/assets"):
                let json = """
                {"asset":{"id":"asset_1","type":"VIDEO","storageKey":"scenes/scene_123/a.mov","mimeType":"video/quicktime","sizeBytes":4,"position":0,"createdAt":"2026-12-28T18:00:00.000Z"}}
                """
                return (201, ["Content-Type": "application/json"], Data(json.utf8))
            case ("POST", "/api/scenes/scene_123/generate"):
                let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
                XCTAssertTrue(body.contains("splat"))
                return (202, ["Content-Type": "application/json"], Data(#"{"status":"QUEUED"}"#.utf8))
            case ("GET", "/api/scenes/scene_123/status"):
                let json = #"{"status":"READY","job":{"status":"SUCCEEDED","attempts":1,"error":null,"progress":"done","type":"GENERATE_3D","startedAt":null,"finishedAt":null},"outputs":[{"id":"out_1","format":"SPZ","createdAt":"2026-12-28T18:01:00.000Z"}]}"#
                return (200, ["Content-Type": "application/json"], Data(json.utf8))
            case ("POST", "/api/scenes/scene_123/share"):
                let json = #"{"share":{"slug":"abc123xyz","url":"https://object-viewer.com/s/abc123xyz","hasPassword":false,"expiresAt":null,"createdAt":"2026-12-28T18:02:00.000Z"}}"#
                return (200, ["Content-Type": "application/json"], Data(json.utf8))
            case ("POST", "/api/scenes/scene_123/refine"):
                let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
                XCTAssertTrue(body.contains("asset_2"))
                return (202, ["Content-Type": "application/json"], Data(#"{"status":"QUEUED"}"#.utf8))
            default:
                return (404, [:], Data(#"{"error":"missing"}"#.utf8))
            }
        }

        let asset = try await client.uploadAsset(
            sceneId: "scene_123",
            filename: "a.mov",
            contentType: "video/quicktime",
            data: Data([1, 2, 3, 4])
        )
        XCTAssertEqual(asset.id, "asset_1")

        let generated = try await client.generate(sceneId: "scene_123")
        XCTAssertEqual(generated.status, "QUEUED")

        let status = try await client.status(sceneId: "scene_123")
        XCTAssertEqual(status.status, "READY")
        XCTAssertEqual(status.outputs.first?.format, "SPZ")

        let share = try await client.share(sceneId: "scene_123")
        XCTAssertEqual(share.slug, "abc123xyz")
        XCTAssertTrue(share.url.hasSuffix("/s/abc123xyz"))

        let refined = try await client.refine(sceneId: "scene_123", assetIds: ["asset_2"])
        XCTAssertEqual(refined.status, "QUEUED")
        XCTAssertTrue(seen.contains("POST /api/scenes/scene_123/refine"))
    }

    func testZipUpload415IsOptional() async throws {
        MockURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            if path.hasSuffix("/presign") {
                let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
                if body.contains("3dai.zip") {
                    return (415, ["Content-Type": "application/json"], Data(#"{"error":"Unsupported file type"}"#.utf8))
                }
                return (200, ["Content-Type": "application/json"], Data(#"{"key":"k","uploadUrl":"https://storage.test/put"}"#.utf8))
            }
            if request.httpMethod == "PUT" {
                return (200, [:], Data())
            }
            if path.hasSuffix("/assets") {
                let json = """
                {"asset":{"id":"asset_v","type":"VIDEO","storageKey":"k","mimeType":"video/quicktime","sizeBytes":1,"position":0,"createdAt":"2026-12-28T18:00:00.000Z"}}
                """
                return (201, ["Content-Type": "application/json"], Data(json.utf8))
            }
            return (500, [:], Data())
        }

        let result = try await client.uploadCapture(
            sceneId: "scene_123",
            videoFilename: "capture.mov",
            videoMIME: "video/quicktime",
            videoData: Data([0]),
            bundleFilename: "capture-11111111-2222-3333-4444-555555555555.3dai.zip",
            bundleData: Data([1, 2])
        )
        XCTAssertEqual(result.video.id, "asset_v")
        XCTAssertNil(result.bundle)
    }

    func testUnauthorizedStatus() async {
        MockURLProtocol.handler = { _ in
            (401, ["Content-Type": "application/json"], Data(#"{"error":"Not signed in"}"#.utf8))
        }
        do {
            _ = try await client.status(sceneId: "scene_123")
            XCTFail("expected throw")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 401)
            XCTAssertEqual(error.message, "Not signed in")
        } catch {
            XCTFail("unexpected \(error)")
        }
    }
}
