package gates

import (
	"regexp"
	"slices"
	"strings"
	"unicode"

	"cv/internal/apply"
)

type techTerm struct {
	span
	key string
}

var techAliases = map[string]string{
	"golang": "go", "k8s": "kubernetes", "pgsql": "postgresql", "postgres": "postgresql", "psql": "postgresql",
	"js": "javascript", "ts": "typescript", "node": "nodejs", "reactjs": "react", "vuejs": "vue",
	"dotnet": "net", "csharp": "c#", "cpp": "c++", "es": "elasticsearch",
	"mongo": "mongodb", "mssql": "sqlserver", "aws": "amazonwebservices",
	"容器编排": "容器编排", "服务网格": "服务网格",
	"检索增强": "rag", "检索增强生成": "rag", "大模型": "llm", "大语言模型": "llm",
	"智能体": "agent", "向量化": "embedding", "重排": "rerank", "精排": "rerank", "reranker": "rerank",
	"向量库": "向量数据库", "pgvector": "向量数据库", "milvus": "向量数据库", "faiss": "向量数据库",
	"提示词": "prompt",
}

var techWords = strings.Fields(`
	go kubernetes postgresql javascript typescript nodejs react vue net c# c++ c java scala kotlin
	python rust swift zig ruby php perl lua shell bash powershell r matlab dart flutter
	spring springboot django flask fastapi gin express nestjs nextjs nuxtjs angular svelte vite webpack rollup
	redis kafka rabbitmq rocketmq pulsar activemq mysql mariadb sqlite sql sqlserver oracle mongodb elasticsearch
	opensearch cassandra clickhouse hbase hadoop spark flink hive trino presto iceberg parquet avro
	docker containerd helm istio envoy nginx apache tomcat grpc grpcweb dubbo nacos etcd zookeeper
	graphql rest restful websocket protobuf json xml yaml html css sass tailwindcss webassembly wasm
	linux unix ubuntu debian macos ios android windows arm64 amd64 x86 git github gitlab jenkins
	terraform ansible prometheus grafana opentelemetry loki jaeger sentry pprof pytest junit selenium playwright
	pandas numpy scipy pytorch tensorflow keras scikit-learn xgboost onnx cuda cudnn triton
	amazonwebservices gcp azure ecs s3 rds oss minio supabase firebase
	oauth oauth2 oidc jwt tls http https http2 http3 tcp udp quic icmp dns ipv4 ipv6
	rag llm agent embedding rerank prompt 向量数据库 mcp ragflow langchain langgraph chroma milvus faiss vllm bert gpt deepseek
`)

// 中英文共用同义词表，中文长词优先，避免「检索增强生成」只匹配前半段。
var techName = func() *regexp.Regexp {
	chinese := make([]string, 0)
	for alias, key := range techAliases {
		for _, word := range []string{alias, key} {
			if strings.ContainsFunc(word, isHan) && !slices.Contains(chinese, word) {
				chinese = append(chinese, word)
			}
		}
	}
	slices.SortFunc(chinese, func(a, b string) int { return len(b) - len(a) })
	return regexp.MustCompile(`\.?[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*(?:\+\+|#)?|` + strings.Join(chinese, "|"))
}()
var techIntroducer = regexp.MustCompile(`(?:采用|基于|接入|使用|用|集成|引入|迁移至|迁移到|对接|部署|技术栈[：:]?)\s*$`)
var techIgnore = strings.Fields("API SDK IDE URL UI UX HTML5 HR JD KPI OKR QPS TPS RPS SLA SLO SLI P50 P90 P95 P99 P999 CPU GPU RAM I/O IO POC MVP QA PM CRM ERP JSONL CSV PDF HTTP HTTPS CI CD ACID CAP BOSS ID AI AB A A/B S M L K W MB GB ms us ns KB TB MiB GiB GBps Mbps Gbps")
var techNames = func() map[string]bool {
	names := make(map[string]bool)
	for _, word := range techWords {
		names[word] = true
	}
	return names
}()

func techKey(token string) string {
	key := strings.ReplaceAll(strings.ToLower(token), ".", "")
	if alias := techAliases[key]; alias != "" {
		return alias
	}
	return key
}

func findTech(text string, fields []contact) []techTerm {
	return scanTech(text, fields, false)
}

func scanTech(text string, fields []contact, includeUnknown bool) []techTerm {
	var terms []techTerm
	for _, pos := range techName.FindAllStringIndex(text, -1) {
		s := span{pos[0], pos[1]}
		if fieldOverlaps(fields, s) {
			continue
		}
		token := text[s.start:s.end]
		key := techKey(token)
		if includeUnknown || isTech(token, key, text[:s.start]) {
			terms = append(terms, techTerm{span: s, key: key})
		}
	}
	return terms
}

func isTech(token, key, prefix string) bool {
	if strings.HasPrefix(token, ".") && key != "net" && !strings.Contains(token[1:], ".") {
		return false
	}
	if techNames[key] || techAliases[key] != "" {
		// 单字母语言需要明确的语言或技术栈语境。
		return len(key) > 1 || token == strings.ToUpper(key) && techIntroducer.MatchString(prefix)
	}
	if len(token) < 3 || slices.ContainsFunc(techIgnore, func(word string) bool { return strings.EqualFold(word, token) }) {
		return false
	}
	hasLower, hasUpper := false, false
	for _, r := range strings.TrimLeft(token, ".") {
		hasUpper = hasUpper || unicode.IsUpper(r)
		hasLower = hasLower || unicode.IsLower(r)
	}
	return hasUpper && (techIntroducer.MatchString(prefix) || hasLower && strings.ContainsAny(token, ".+") ||
		hasLower && strings.IndexFunc(token[1:], unicode.IsUpper) >= 0)
}

func checkTech(d document, sources []source, terms []techTerm) []apply.Finding {
	allowed := make(map[string]bool)
	for _, src := range sources {
		for _, term := range scanTech(src.text, src.fields, true) {
			allowed[term.key] = true
		}
		if src.fact.Experience == "" {
			continue
		}
		experience := foldWidth(src.fact.Experience)
		for _, term := range scanTech(experience, findContacts(experience), true) {
			allowed[term.key] = true
		}
	}
	var findings []apply.Finding
	for _, term := range terms {
		if allowed[term.key] {
			continue
		}
		detail := "所引经历和原文里没有「" + d.text[term.start:term.end] + "」这项技术。"
		findings = append(findings, d.finding(term.span, apply.GateNewTech, detail))
	}
	return findings
}
