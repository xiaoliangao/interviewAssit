// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Webkitworld",
    platforms: [.macOS(.v13)],
    products: [.library(name: "Webkitworld", type: .dynamic, targets: ["Webkitworld"])],
    dependencies: [],
    targets: [
        .target(name: "Webkitworld"),
    ],
    swiftLanguageModes: [.v5]
)
