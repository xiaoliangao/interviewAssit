// Package codescan 处理发给模型之前的代码：哪些文件整个不发、文件里的密钥换成占位符、上传的压缩包怎么安全解开
// （设计「连上 GitHub」的「发送前扫密钥」「没有仓库时」，验收 PRIV-14、GH-06）。
//
// 本文件是第 12 步的接口约定，由主持人维护。实现方（S）在本包其他文件里写下面三个函数，可以加字段，
// 不改已有字段和函数签名的含义；调用方（G，internal/github）只依赖这里写出来的部分。要改先在回执里提。
//
//	// Skip 判断一个文件整个不发，返回原因；空串表示可以读。rel 是相对仓库根、用 / 分隔的路径，
//	// head 是文件开头最多 8 KB（判断二进制用），size 是整个文件的字节数。
//	func Skip(rel string, size int64, head []byte) SkipReason
//
//	// Redact 用 gitleaks 的规则扫一个文件的文字，命中的密钥、令牌、密码换成「[密钥:规则名]」，
//	// 返回替换后的文字和命中列表。rel 用于按路径的放行规则。扫描只在本机做。
//	func Redact(rel, text string) (string, []Hit)
//
//	// Unzip 把不可信的压缩包解到 dest（dest 必须还不存在，由 Unzip 新建）。只读不运行：
//	// 文件不带执行权限；拒绝绝对路径、路径穿越、符号链接和设备文件；按实际写出的字节数累计，
//	// 超过 Limits 立刻停下。出错时删掉 dest，不留半截。
//	func Unzip(src, dest string, limits Limits) (Unpacked, error)
package codescan

// SkipReason 是整个文件不发的原因，空串表示可以读。界面按它汇总「跳过了几个依赖目录里的文件」这类说明。
type SkipReason string

const (
	SkipEnv    SkipReason = "env"    // .env、.env.local 等
	SkipCert   SkipReason = "cert"   // 证书和私钥文件
	SkipDeps   SkipReason = "deps"   // 依赖目录：vendor、node_modules 等
	SkipBuild  SkipReason = "build"  // 构建产物和编译输出
	SkipBinary SkipReason = "binary" // 二进制文件
	SkipLarge  SkipReason = "large"  // 大于 MaxFileBytes
	SkipVCS    SkipReason = "vcs"    // .git 等版本库内部文件
)

// MaxFileBytes 是单个文件能发的上限（设计：大于 1 MB 的文件不发）。
const MaxFileBytes = 1 << 20

// Hit 是一处命中的密钥。不带密钥原文：日志和界面只显示规则名和位置。
type Hit struct {
	Rule string `json:"rule"` // gitleaks 规则编号，如 github-pat、aws-access-token
	Line int    `json:"line"` // 从 1 开始
}

// Limits 是解压的上限。零值字段用默认值。
type Limits struct {
	MaxBytes int64 // 解压后总字节数，默认 200 MB（设计「限制解压后大小（默认 200 MB）」）
	MaxFiles int   // 文件数，默认 20000
}

// DefaultLimits 是设计里写的默认上限。
var DefaultLimits = Limits{MaxBytes: 200 << 20, MaxFiles: 20000}

// Unpacked 是解压结果。
type Unpacked struct {
	Dir   string // 等于 dest
	Root  string // 压缩包里只有一个顶层目录时是它（GitHub 的 zipball 就是这样），否则为空；调用方按它去掉前缀
	Files int
	Bytes int64
}
