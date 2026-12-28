import SwiftUI
import ThreeDAICore
import UIKit

struct UploadAndShareView: View {
    @EnvironmentObject private var model: AppModel
    @State private var title = "Captured object"
    @State private var progressText = "Idle"
    @State private var progress = 0.0
    @State private var sceneStatus = ""
    @State private var shareURL: URL?
    @State private var busy = false
    @State private var errorText: String?
    @State private var copied = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Capture") {
                    if let capture = model.lastCapture {
                        Text(capture.bundleURL.lastPathComponent)
                        Text(capture.videoURL.lastPathComponent)
                        Text("Mode: \(capture.mode.rawValue)")
                    } else {
                        Text("Record a walk-around first.")
                    }
                    TextField("Scene title", text: $title)
                    Picker("Kind", selection: $model.sceneKind) {
                        Text("Object").tag(SceneKind.object)
                        Text("Vehicle").tag(SceneKind.vehicle)
                    }
                }

                Section("Upload") {
                    ProgressView(value: progress)
                    Text(progressText)
                    if !sceneStatus.isEmpty {
                        Text("Scene status: \(sceneStatus)")
                    }
                    if let errorText {
                        Text(errorText).foregroundStyle(.red)
                    }
                    Button(model.lastCapture?.mode == .sharpen ? "Upload and sharpen" : "Upload and generate") {
                        Task { await runUpload() }
                    }
                    .disabled(busy || model.lastCapture == nil || model.token.isEmpty)
                }

                if let shareURL {
                    Section("Share") {
                        Text(shareURL.absoluteString)
                            .font(.footnote)
                            .textSelection(.enabled)
                        Button(copied ? "Copied" : "Copy /s link") {
                            UIPasteboard.general.string = shareURL.absoluteString
                            copied = true
                        }
                        ShareLink(item: shareURL) {
                            Text("Share link")
                        }
                    }
                }

                if sceneStatus == "READY", let sceneId = model.lastSceneId {
                    Section("Sharpen") {
                        Text("Capture closer photos of a weak area, then upload in Sharpen mode.")
                        Text("Scene \(sceneId)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("Upload")
        }
    }

    @MainActor
    private func runUpload() async {
        guard let capture = model.lastCapture else { return }
        busy = true
        errorText = nil
        copied = false
        defer { busy = false }
        let client = model.apiClient()
        do {
            let uploaded = try await CaptureUploader.upload(
                capture: capture,
                title: title,
                client: client
            ) { text, value in
                progressText = text
                progress = value
            }
            model.lastSceneId = uploaded.sceneId
            if capture.mode == .sharpen {
                progressText = "Queueing sharpen"
                _ = try await client.refine(sceneId: uploaded.sceneId, assetIds: uploaded.assetIds)
            } else {
                progressText = "Starting splat reconstruction"
                _ = try await client.generate(sceneId: uploaded.sceneId, engine: "splat")
            }
            progressText = "Waiting for reconstruction"
            let terminal = try await client.pollUntilTerminal(sceneId: uploaded.sceneId)
            sceneStatus = terminal.status
            progress = 1
            if terminal.status == "READY" {
                let share = try await client.share(sceneId: uploaded.sceneId)
                shareURL = URL(string: share.url)
                model.lastShareURL = shareURL
                progressText = "Ready"
            } else {
                errorText = terminal.job?.error ?? "Reconstruction failed"
            }
        } catch {
            errorText = error.localizedDescription
            progressText = "Failed"
        }
    }
}
