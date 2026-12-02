package transcribe

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
)

type Upload struct {
	URL, Digest string
	Channels    int
}

const maxSize = 1 << 30

func CheckFile(path string) (os.FileInfo, error) {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".mp3", ".m4a", ".wav":
	default:
		return nil, errors.New("请选择 MP3、M4A 或 WAV 录音")
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return nil, errors.New("录音不存在、为空或无法读取，请重新选择文件")
	}
	if info.Size() > maxSize {
		return nil, errors.New("录音超过百炼临时上传的 1 GB 上限")
	}
	return info, nil
}

var macChannels = regexp.MustCompile(`<num_channels>([0-9]+)</num_channels>`)

// 百炼默认只转写第一声道。多声道应显式请求每一路，以免漏掉一方的发言。
func audioChannels(ctx context.Context, path string) (int, error) {
	var count string
	if runtime.GOOS == "darwin" {
		raw, err := exec.CommandContext(ctx, "/usr/bin/afinfo", "-x", path).Output()
		matches := macChannels.FindAllSubmatch(raw, 2)
		if err == nil && len(matches) == 1 {
			count = string(matches[0][1])
		}
	} else {
		probe, err := exec.LookPath("ffprobe")
		if err != nil {
			// 缺少系统探测器时仍可导入单声道；结果阶段核对源声道，防止部分导入。
			return 1, nil
		}
		raw, err := exec.CommandContext(ctx, probe, "-v", "error", "-select_streams", "a", "-show_entries", "stream=channels", "-of", "csv=p=0", path).Output()
		if err == nil {
			count = strings.TrimSpace(string(raw))
		}
	}
	n, err := strconv.Atoi(count)
	if err != nil || n < 1 || n > 32 {
		return 0, errors.New("无法确认录音声道，请导出为单声道音频后重试")
	}
	return n, nil
}

func (c *Client) Upload(ctx context.Context, path string, size, modifiedNS int64) (Upload, error) {
	info, err := CheckFile(path)
	if err != nil {
		return Upload{}, err
	}
	if info.Size() != size || info.ModTime().UnixNano() != modifiedNS {
		return Upload{}, errors.New("所选录音已更改，请重新选择")
	}
	f, err := os.Open(path)
	if err != nil {
		return Upload{}, errors.New("无法打开所选录音")
	}
	defer f.Close()
	channels, err := audioChannels(ctx, path)
	if err != nil {
		return Upload{}, err
	}
	var policy struct {
		Data struct {
			Dir       string      `json:"upload_dir"`
			Host      string      `json:"upload_host"`
			Policy    string      `json:"policy"`
			Signature string      `json:"signature"`
			Access    string      `json:"oss_access_key_id"`
			ACL       string      `json:"x_oss_object_acl"`
			Overwrite string      `json:"x_oss_forbid_overwrite"`
			Max       json.Number `json:"max_file_size_mb"`
		} `json:"data"`
	}
	if err := request(ctx, http.MethodGet, "https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model="+Model, nil, c.headers(), 0, &policy); err != nil {
		return Upload{}, err
	}
	p := policy.Data
	if !ossAddress(p.Host) || p.Dir == "" || p.Policy == "" || p.Signature == "" || p.Access == "" || p.ACL != "private" {
		return Upload{}, errors.New("百炼临时上传凭证无效")
	}
	if mb, err := p.Max.Int64(); err == nil && mb > 0 && size > mb<<20 {
		return Upload{}, fmt.Errorf("录音超过百炼本次上传凭证的 %d MB 上限", mb)
	}
	name := rand.Text() + strings.ToLower(filepath.Ext(path))
	key := p.Dir + "/" + name
	var form bytes.Buffer
	w := multipart.NewWriter(&form)
	fields := map[string]string{
		"key": key, "policy": p.Policy, "Signature": p.Signature, "OSSAccessKeyId": p.Access,
		"x-oss-object-acl": p.ACL, "x-oss-forbid-overwrite": p.Overwrite, "success_action_status": "200",
	}
	for k, v := range fields {
		if err := w.WriteField(k, v); err != nil {
			return Upload{}, err
		}
	}
	if _, err := w.CreateFormFile("file", name); err != nil {
		return Upload{}, err
	}
	prefix := form.Len()
	if err := w.Close(); err != nil {
		return Upload{}, err
	}
	// 只在内存拼表单头尾，录音直接从文件流入 HTTPS。
	hash := sha256.New()
	body := io.MultiReader(bytes.NewReader(form.Bytes()[:prefix]), io.TeeReader(io.LimitReader(f, size), hash), bytes.NewReader(form.Bytes()[prefix:]))
	h := make(http.Header)
	h.Set("Content-Type", w.FormDataContentType())
	if err := request(ctx, http.MethodPost, p.Host, body, h, size+int64(form.Len()), nil); err != nil {
		return Upload{}, err
	}
	final, err := f.Stat()
	if err != nil || final.Size() != size || final.ModTime().UnixNano() != modifiedNS {
		return Upload{}, errors.New("上传期间录音已更改，请重新选择")
	}
	return Upload{URL: "oss://" + key, Digest: hex.EncodeToString(hash.Sum(nil)), Channels: channels}, nil
}
