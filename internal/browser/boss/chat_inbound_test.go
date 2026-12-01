package boss

import (
	"testing"

	"cv/internal/outward"
)

func TestContentAllowedForChatLedger(t *testing.T) {
	for _, tt := range []struct {
		kind   string
		action outward.Kind
		want   bool
	}{
		{ChatText, outward.Chat, true},
		{ChatText, outward.Greet, true},
		{ChatResume, outward.SendResume, true},
		{ChatImage, outward.SendResume, true},
		{ChatResume, outward.Chat, false},
		{ChatImage, outward.Chat, false},
		{ChatText, outward.SendResume, false},
	} {
		if got := contentAllowed(tt.kind, tt.action); got != tt.want {
			t.Errorf("contentAllowed(%q, %q) = %v, want %v", tt.kind, tt.action, got, tt.want)
		}
	}
}
