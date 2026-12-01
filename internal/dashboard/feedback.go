package dashboard

import (
	"math"

	"cv/internal/apply"
	"cv/internal/store/sqlitegen"
)

func buildFeedback(apps []sqlitegen.DashboardApplicationsRow) *Feedback {
	closed := 0
	interviewed, noReply := []int{}, []int{}
	for _, app := range apps {
		switch apply.Status(app.Status) {
		case apply.StatusClosed, apply.StatusRejected, apply.StatusAccepted, apply.StatusDeclined:
			closed++
		default:
			continue
		}
		if app.ResumeScore < 0 || app.ResumeScore > 100 {
			continue
		}
		if app.Interviewed != 0 {
			interviewed = append(interviewed, int(app.ResumeScore))
		} else if _, applied := appliedDate(app); applied && app.Replied == 0 && app.Offered == 0 {
			noReply = append(noReply, int(app.ResumeScore))
		}
	}
	if closed < 20 {
		return nil
	}
	result := &Feedback{Closed: closed, Interviewed: distribution(interviewed), NoReply: distribution(noReply)}
	if a, b := result.Interviewed.Average, result.NoReply.Average; a != nil && b != nil && *a > *b {
		suggestion := int(math.Round((*a + *b) / 2))
		result.SuggestedThreshold = &suggestion
	}
	return result
}

func distribution(scores []int) Distribution {
	result := Distribution{Scored: len(scores), Bins: make([]ScoreBin, 10)}
	for i := range result.Bins {
		result.Bins[i] = ScoreBin{Min: i * 10, Max: i*10 + 9}
	}
	result.Bins[9].Max = 100
	total := 0
	for _, score := range scores {
		result.Bins[min(score/10, 9)].Count++
		total += score
	}
	if len(scores) != 0 {
		average := float64(total) / float64(len(scores))
		result.Average = &average
	}
	return result
}
