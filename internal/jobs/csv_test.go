package jobs

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/text/encoding/simplifiedchinese"
)

func TestImportCSV(t *testing.T) {
	ctx, s, now := testService(t, nil)
	for _, test := range []struct {
		name, csv, company, title, platform, jobType string
		gbk                                          bool
		skipped                                      int
		deadline                                     bool
	}{
		{
			"bom.csv", "\ufeff地点,岗位,链接,公司,截止,类型\r\n北京,后端开发,https://careers.mokahr.com/jobs/111?utm_source=x,示例甲有限公司,2026/2/3,校招\r\n北京,未填公司\r\n,,https://example.com,示例甲\r\n",
			"示例甲", "后端开发", PlatformMoka, "campus", false, 2, true,
		},
		{
			"gbk.csv", "company,title,城市,类型\n示例乙集团,开发测试,上海,实习\n示例乙\n",
			"示例乙", "开发测试", PlatformCSV, "intern", true, 1, false,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), test.name)
			data := []byte(test.csv)
			if test.gbk {
				var err error
				data, err = simplifiedchinese.GBK.NewEncoder().Bytes(data)
				must(t, err)
			}
			must(t, os.WriteFile(path, data, 0600))
			result, err := s.ImportCSV(ctx, path)
			must(t, err)
			if result.Added != 1 || result.Updated != 0 || result.Skipped != test.skipped {
				t.Fatal(result)
			}
			groups, err := s.List(ctx, Filter{Query: test.title})
			must(t, err)
			if len(groups) != 1 {
				t.Fatal(groups)
			}
			job := groups[0].Head
			if job.Title != test.title || job.Company != test.company || job.Platform != test.platform ||
				string(job.JobType) != test.jobType || job.Source != FromCSV ||
				job.SourceRef != test.name || job.CreatedAt != now.UnixMilli() || job.Detail != Summary {
				t.Fatal(job)
			}
			if test.deadline {
				want := time.Date(2026, 2, 4, 0, 0, 0, 0, now.Location()).Add(-time.Millisecond).UnixMilli()
				if job.Deadline == nil || *job.Deadline != want {
					t.Fatalf("截止字段 = %v，期望 %d", job.Deadline, want)
				}
			}
			result, err = s.ImportCSV(ctx, path)
			must(t, err)
			if result.Added != 0 || result.Updated != 0 || result.Skipped != test.skipped+1 {
				t.Fatal(result)
			}
			if test.deadline {
				updated := strings.Replace(test.csv, "2026/2/3", "2026/2/4", 1)
				must(t, os.WriteFile(path, []byte(updated), 0600))
				result, err = s.ImportCSV(ctx, path)
				must(t, err)
				if result != (ImportResult{Updated: 1, Skipped: test.skipped}) {
					t.Fatal(result)
				}
			}
		})
	}

	path := filepath.Join(t.TempDir(), "missing-column.csv")
	must(t, os.WriteFile(path, []byte("company,city\n示例,北京\n示例,上海\n"), 0600))
	result, err := s.ImportCSV(ctx, path)
	must(t, err)
	if result != (ImportResult{Skipped: 2}) {
		t.Fatal(result)
	}
}
