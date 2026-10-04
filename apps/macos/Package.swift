// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ChapterVerse",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(
            name: "ChapterVerse",
            path: "Sources/ChapterVerse",
            linkerSettings: [
                // 把 Info.plist 塞进可执行文件自己的 __TEXT,__info_plist 段。
                //
                // 开发期跑的是裸二进制，没有 .app 外壳也就没有 Info.plist，
                // 而麦克风和语音识别的用途说明必须在**发起请求的那个可执行文件**里 ——
                // 少了它，开发期开麦的行为和双击 .app 对不上（见 Info.plist 里的注释）。
                //
                // 路径相对**这个包目录**（`swift build` 就是在这儿跑的），
                // 不是相对仓库根 —— 写错了链接会当场失败并把解析出的绝对路径
                // 打出来，所以这条不会悄悄坏掉
                .unsafeFlags([
                    "-Xlinker", "-sectcreate",
                    "-Xlinker", "__TEXT",
                    "-Xlinker", "__info_plist",
                    "-Xlinker", "Info.plist",
                ])
            ]
        ),
        // 本机转写（DESIGN §8.5）。core 像调 whisper-cli 一样起它，CLI 和外壳都能用；
        // 打包时放在 .app 里外壳的旁边。它自己也要一份用途说明：老接口
        // SFSpeechRecognizer 要语音识别权限，没有说明的可执行文件一请求就被系统杀掉
        .executableTarget(
            name: "cv-transcribe",
            path: "Sources/cv-transcribe",
            linkerSettings: [
                .unsafeFlags([
                    "-Xlinker", "-sectcreate",
                    "-Xlinker", "__TEXT",
                    "-Xlinker", "__info_plist",
                    "-Xlinker", "Transcribe-Info.plist",
                ])
            ]
        ),
    ]
)
