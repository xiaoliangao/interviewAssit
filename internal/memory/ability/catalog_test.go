package ability

import (
	"slices"
	"testing"
)

func TestNormalizeSkillTerms(t *testing.T) {
	catalog := CatalogMatcher()
	custom := NewMatcher([]Alias{
		{Key: "queue", Terms: []string{"消息队列", "MQ"}},
		{Key: "distributed", Terms: []string{"分布式消息队列"}},
		{Key: "pending", Terms: []string{"mq"}},
		{Key: "c", Terms: []string{"C"}},
		{Key: "cpp", Terms: []string{"C++"}},
	})
	for _, test := range []struct {
		name, text string
		matcher    Matcher
		keys       []string
		choices    []string
	}{
		{"消息队列别名", "Ｋａｆｋａ、RocketMQ、熟悉消息中间件、MQ", catalog,
			[]string{"message-queue", "message-queue", "message-queue", "message-queue"}, nil},
		{"保留符号", "熟悉Ｃ＋＋、C# 与 .NET", catalog, []string{"cpp", "csharp", "dotnet"}, nil},
		{"完整词与大小写", "appMQ RocketMQTest fake.NET Ｒｅａｃｔ", catalog, []string{"react"}, nil},
		{"整理空白", "消息队列、MESSAGE　 \t  QUEUE", catalog, []string{"message-queue", "message-queue"}, nil},
		{"重叠取最长", "掌握分布式消息队列后复习C++", custom, []string{"distributed", "cpp"}, nil},
		{"两种归属", "  ＭＱ  ", custom, []string{""}, []string{"pending", "queue"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			var keys, choices []string
			for _, match := range test.matcher.Match(test.text) {
				keys = append(keys, match.Key)
				choices = append(choices, match.Choices...)
			}
			if !slices.Equal(keys, test.keys) || !slices.Equal(choices, test.choices) {
				t.Fatalf("键 = %v，待确认归属 = %v", keys, choices)
			}
		})
	}
}
