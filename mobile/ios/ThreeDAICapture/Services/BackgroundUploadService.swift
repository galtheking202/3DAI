import Foundation
import ThreeDAICore

/// Background-capable uploads for the RGB video and capture zip.
/// Uses a background `URLSession` for the storage PUT, then confirms through
/// the API client on the default session.
final class BackgroundUploadService: NSObject, URLSessionTaskDelegate, URLSessionDataDelegate, @unchecked Sendable {
    static let shared = BackgroundUploadService()

    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: "com.objectviewer.threedai.capture.upload")
        config.isDiscretionary = false
        config.sessionSendsLaunchEvents = true
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    private var continuations: [Int: CheckedContinuation<Void, Error>] = [:]
    private var progressHandlers: [Int: (Double) -> Void] = [:]
    private let lock = NSLock()

    func putFile(url: URL, fileURL: URL, contentType: String, onProgress: @escaping (Double) -> Void) async throws {
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        let task = session.uploadTask(with: request, fromFile: fileURL)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            lock.lock()
            continuations[task.taskIdentifier] = continuation
            progressHandlers[task.taskIdentifier] = onProgress
            lock.unlock()
            task.resume()
        }
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        guard totalBytesExpectedToSend > 0 else { return }
        lock.lock()
        let handler = progressHandlers[task.taskIdentifier]
        lock.unlock()
        handler?(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let continuation = continuations.removeValue(forKey: task.taskIdentifier)
        progressHandlers.removeValue(forKey: task.taskIdentifier)
        lock.unlock()
        if let error {
            continuation?.resume(throwing: error)
            return
        }
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        if (200..<300).contains(status) {
            continuation?.resume()
        } else {
            continuation?.resume(throwing: APIError(status: status, message: "Storage rejected the upload"))
        }
    }
}

enum CaptureUploader {
    static func upload(
        capture: FinishedCapture,
        title: String,
        client: ThreeDAIAPIClient,
        progress: @escaping @MainActor (String, Double) -> Void
    ) async throws -> (sceneId: String, assetIds: [String]) {
        let sceneId: String
        if capture.mode == .sharpen, let parent = capture.parentSceneId {
            sceneId = parent
        } else {
            await progress("Creating scene", 0.02)
            sceneId = try await client.createScene(title: title, kind: capture.sceneKind)
        }

        let videoData = try Data(contentsOf: capture.videoURL)
        let bundleData = try Data(contentsOf: capture.bundleURL)
        let videoMIME = capture.videoURL.pathExtension.lowercased() == "mp4" ? "video/mp4" : "video/quicktime"

        await progress("Uploading video", 0.1)
        let video = try await uploadFile(
            client: client,
            sceneId: sceneId,
            filename: capture.videoURL.lastPathComponent,
            contentType: videoMIME,
            fileURL: capture.videoURL,
            data: videoData
        ) { fraction in
            Task { @MainActor in progress("Uploading video", 0.1 + fraction * 0.55) }
        }

        var assetIds = [video.id]
        await progress("Uploading capture bundle", 0.7)
        do {
            let bundle = try await uploadFile(
                client: client,
                sceneId: sceneId,
                filename: capture.bundleURL.lastPathComponent,
                contentType: "application/zip",
                fileURL: capture.bundleURL,
                data: bundleData
            ) { fraction in
                Task { @MainActor in progress("Uploading capture bundle", 0.7 + fraction * 0.2) }
            }
            assetIds.append(bundle.id)
        } catch let error as APIError where error.status == 415 {
            await progress("Bundle upload skipped (API does not accept zip yet)", 0.9)
        }

        return (sceneId, assetIds)
    }

    private static func uploadFile(
        client: ThreeDAIAPIClient,
        sceneId: String,
        filename: String,
        contentType: String,
        fileURL: URL,
        data: Data,
        onProgress: @escaping (Double) -> Void
    ) async throws -> SceneAssetDTO {
        let signed = try await client.presign(
            sceneId: sceneId,
            filename: filename,
            contentType: contentType,
            sizeBytes: data.count
        )
        guard let putURL = URL(string: signed.uploadUrl) else {
            throw APIError(status: 0, message: "Invalid upload URL")
        }
        do {
            try await BackgroundUploadService.shared.putFile(
                url: putURL,
                fileURL: fileURL,
                contentType: contentType,
                onProgress: onProgress
            )
        } catch {
            // Background sessions can fail in the foreground debugger; fall back.
            try await client.putUpload(url: putURL, data: data, contentType: contentType)
        }
        return try await client.confirmAsset(
            sceneId: sceneId,
            key: signed.key,
            filename: filename,
            contentType: contentType,
            sizeBytes: data.count
        )
    }
}
