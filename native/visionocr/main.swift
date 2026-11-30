import Foundation
import Vision

struct Result: Encodable {
    let lines: [String]
}

do {
    guard CommandLine.arguments.count == 2 else {
        throw NSError(domain: "CVVision", code: 1, userInfo: [NSLocalizedDescriptionKey: "需要一个截图路径"])
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    let url = URL(fileURLWithPath: CommandLine.arguments[1])
    try VNImageRequestHandler(url: url).perform([request])
    let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    let json = try JSONEncoder().encode(Result(lines: lines))
    FileHandle.standardOutput.write(json)
} catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(1)
}
