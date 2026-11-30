import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "CV",
  identifier: "com.example.cv",
  version: "0.1.0",
  main: "./cmd/app",
  // `mygo dev` runs devCommand and loads devUrl; `mygo build` runs
  // buildCommand and embeds frontendDist into the app.
  devUrl: "http://localhost:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "web/dist",
  bindings: "web/src/mygo.ts",
  out: "build",
  macos: {
    minimumSystemVersion: "14.0",
    // 模拟面试要用麦克风；没有这条说明，macOS 会直接结束 App。
    infoPlist: { NSMicrophoneUsageDescription: "模拟面试时录下你的回答，转成文字。" },
  },
  // .res/ 由 scripts/prepare-res.sh 生成：bin/（Typst、文字识别小工具）和 hidden/（隐藏页面）。
  resources: [".res/bin", ".res/hidden"],
  // Phones: `mygo dev -platform ios` and `-platform android` run the app on a
  // simulator, an emulator or a device (`mygo devices` lists them, and
  // `mygo doctor` tells what is missing). What devices and stores need:
  // ios: { team: "ABCDE12345", infoPlist: { NSCameraUsageDescription: "Scan receipts." } },
  // android: { keystore: "upload.jks", keyAlias: "upload", permissions: ["CAMERA"] },
});
