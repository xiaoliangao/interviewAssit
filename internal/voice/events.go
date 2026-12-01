package voice

import (
	"encoding/base64"
	"strings"
	"time"

	"cv/internal/followup"
)

func (x *realtimeRun) control(c control) {
	switch c.kind {
	case "audio":
		if x.ready && x.closingReason == "" {
			x.write(clientEvent{Type: "input_audio_buffer.append", Audio: c.audio})
			x.frames++
		}
	case "answerDone":
		x.answerDone(c.at)
	case "speech":
		x.interrupt("speech", c.at, true)
	case "text":
		x.fallback = "manual"
	case "playback", "playbackDone":
		response := x.replies[c.utterance]
		if response == nil || response.interrupted {
			return
		}
		if c.kind == "playbackDone" {
			response.playbackDone = c.at
			x.flushSpeech(false)
			if response.done && response.kind == closing {
				x.end = x.closingReason
			}
			return
		}
		if response.playbackAt != 0 {
			return
		}
		response.playbackAt = c.at
		if r := response.round; r != nil {
			if response.kind == transition {
				r.timing.TransitionPlaybackMS = c.at
			} else if response.kind == question || response.kind == pool {
				r.timing.QuestionPlaybackMS = c.at
			} else {
				return
			}
			x.noteTiming(r, "playback", response.id)
		}
	}
}

func (x *realtimeRun) answerDone(at int64) {
	if !x.ready || x.closingReason != "" || x.frames == 0 {
		return
	}
	r := x.round
	if r == nil {
		x.interrupt("speech", at, true)
		r = x.newRound(at)
	}
	if r.superseded || r.ended != 0 || r.manualAt != 0 {
		// 麦克风帧和按键可能先于服务器的 speech_started 到达。
		x.pendingManualAt = at
		return
	}
	x.commitAnswer(r, at)
}

func (x *realtimeRun) commitAnswer(r *answerRound, at int64) {
	r.manualAt = at
	x.prompt = prompt{kind: waiting}
	x.needQuestion = false
	x.setEnd(r, at)
	r.commitID = x.write(clientEvent{Type: "input_audio_buffer.commit"})
}

func (x *realtimeRun) interrupt(reason string, at int64, send bool) {
	cancelResponse := false
	if x.request != nil && !x.request.interrupted {
		x.request.interrupted, x.request.stoppedAt = true, at
		cancelResponse = true
	}
	for _, response := range x.order {
		if response.interrupted || response.playbackDone != 0 {
			continue
		}
		response.interrupted, response.stoppedAt = true, at
		cancelResponse = true
		if response.firstAt != 0 {
			x.run.emit("stop", StopEvent{SessionEvent: x.run.SessionEvent, UtteranceID: response.id, Reason: reason})
		}
	}
	if send && x.ready && cancelResponse {
		id := x.write(clientEvent{Type: "response.cancel"})
		if id != "" {
			x.ignoredErrors[id] = true
		}
	}
	x.flushSpeech(false)
}

func (x *realtimeRun) event(e serverEvent) {
	switch e.Type {
	case "session.updated":
		if x.updates > 0 {
			x.updates--
		}
		if !x.ready {
			x.ready = true
			if !x.announced {
				x.run.emit("ready", x.run.SessionEvent)
				x.announced = true
			}
		}
	case "input_audio_buffer.speech_started":
		x.speechStart(e)
	case "input_audio_buffer.speech_stopped", "input_audio_buffer.committed":
		x.speechEnd(e)
	case "conversation.item.input_audio_transcription.delta",
		"conversation.item.input_audio_transcription.completed",
		"conversation.item.input_audio_transcription.failed":
		x.userTranscript(e)
	case "response.created":
		x.responseCreated(e.Response.ID)
	case "response.audio.delta", "response.audio_transcript.delta", "response.audio_transcript.done":
		x.responsePart(e)
	case "response.done":
		x.responseDone(e.Response)
	case "error":
		if x.ignoredErrors[e.Error.EventID] {
			delete(x.ignoredErrors, e.Error.EventID)
			return
		}
		if r := x.round; r != nil && r.commitID != "" && r.commitID == e.Error.EventID {
			r.commitID = ""
			if !r.auto && !r.transitionStarted && !r.final {
				r.ended, r.manualAt, r.timing.SaidDoneMS = 0, 0, 0
			}
			return
		}
		x.broken = true
	}
}

func (x *realtimeRun) speechStart(e serverEvent) {
	if e.Item != "" && x.rounds[e.Item] != nil {
		return
	}
	now := x.now()
	x.interrupt("speech", now, true)
	if x.closingReason != "" {
		if x.prompt.kind == closing && x.request == nil && !x.generating() {
			x.end = x.closingReason
		}
		return
	}
	r := x.round
	if r == nil || r.item != "" || r.manualAt == 0 || r.superseded {
		r = x.newRound(now)
	}
	x.bindItem(r, e.Item)
	x.needQuestion = false
	x.prompt = prompt{kind: waiting}
	x.updatePrompt()
	if pending := x.pendingManualAt; pending != 0 {
		x.pendingManualAt = 0
		if now-pending < 1000 && r.manualAt == 0 {
			r.started = min(r.started, pending)
			x.commitAnswer(r, pending)
		}
	}
}

func (x *realtimeRun) speechEnd(e serverEvent) {
	if x.closingReason != "" {
		return
	}
	r := x.rounds[e.Item]
	if r == nil {
		r = x.round
		if r == nil || (r.item != "" && e.Item != "" && r.item != e.Item) || r.superseded {
			if e.Type == "input_audio_buffer.committed" {
				return
			}
			r = x.newRound(x.now())
		}
		x.bindItem(r, e.Item)
	}
	firstEnd := r.ended == 0
	x.setEnd(r, x.now())
	if e.Type == "input_audio_buffer.speech_stopped" && !r.transitionStarted && !r.transitionDone {
		r.auto = true
	}
	if e.Type == "input_audio_buffer.committed" {
		if !r.auto && r.manualAt == 0 && !r.transitionStarted && !r.transitionDone {
			r.auto = true
		}
		x.forgetCommit(r)
	}
	if r == x.round && e.Type == "input_audio_buffer.committed" {
		x.frames = 0
	}
	if r == x.round && firstEnd {
		x.prompt = prompt{kind: waiting}
		x.needQuestion = false
	}
}

func (x *realtimeRun) forgetCommit(r *answerRound) {
	if r.commitID != "" {
		// 自动提交的确认可能先于手动提交失败的事件。
		x.ignoredErrors[r.commitID] = true
		r.commitID = ""
	}
}

func (x *realtimeRun) bindItem(r *answerRound, item string) {
	if item != "" {
		r.item = item
		x.rounds[item] = r
	}
}

func (x *realtimeRun) userTranscript(e serverEvent) {
	r := x.rounds[e.Item]
	if r == nil || r.final {
		return
	}
	if e.Type == "conversation.item.input_audio_transcription.delta" {
		r.preview = e.Text + e.Stash
		x.transcript(r, e.Item, "user", r.preview, false, false)
		return
	}
	if e.Type == "conversation.item.input_audio_transcription.failed" || strings.TrimSpace(e.Transcript) == "" {
		x.noTranscript(r)
		return
	}
	now := x.now()
	x.setEnd(r, now)
	r.preview = e.Transcript
	r.final = true
	r.timing.TranscriptFinalMS = now
	r.persisted = x.heard(followup.Line{Who: "you", Text: r.preview, StartMs: r.started, EndMs: r.ended})
	if !r.persisted {
		return
	}
	x.transcript(r, e.Item, "user", r.preview, true, false)
	x.listened++
	x.noteTiming(r, "transcript", "")
	x.flushSpeech(false)
	if r == x.round && !r.superseded && x.fallback == "" {
		x.startExamine(r)
	}
}

func (x *realtimeRun) responseCreated(id string) *utterance {
	if id == "" {
		return nil
	}
	if response := x.replies[id]; response != nil {
		return response
	}
	response := x.request
	if response != nil {
		x.request = nil
	} else if r := x.round; r != nil && !r.superseded && r.ended != 0 && !r.transitionStarted && !r.transitionDone && x.closingReason == "" {
		r.transitionStarted = true
		x.forgetCommit(r)
		response = &utterance{kind: transition, round: r, sentAt: x.now()}
	} else {
		// VAD 与手动提交撞上时，仍为多出来的服务端回复记账。
		response = &utterance{interrupted: true, sentAt: x.now(), round: x.round}
	}
	response.id = id
	x.replies[id] = response
	x.order = append(x.order, response)
	return response
}

func (x *realtimeRun) responsePart(e serverEvent) {
	response := x.responseCreated(e.ResponseID)
	if response == nil || response.done || response.kind == "" {
		return
	}
	switch e.Type {
	case "response.audio.delta":
		if response.interrupted || e.Delta == "" {
			return
		}
		if response.firstAt == 0 {
			response.firstAt = x.now()
		}
		padding := len(e.Delta) - len(strings.TrimRight(e.Delta, "="))
		response.pcmBytes += max(base64.StdEncoding.DecodedLen(len(e.Delta))-padding, 0)
		x.audio(response, e.Delta, false)
		if response.seq == 1 {
			x.firstPCM(response)
		}
	case "response.audio_transcript.delta":
		if !response.interrupted {
			response.text += e.Delta
			x.transcript(response.round, response.id, "assistant", response.text, false, false)
		}
	case "response.audio_transcript.done":
		if e.Transcript != "" {
			response.text = e.Transcript
			response.finalText = true
		}
	}
}

func (x *realtimeRun) responseDone(report responseEvent) {
	r := x.responseCreated(report.ID)
	if r == nil || r.done {
		return
	}
	r.done = true
	if !r.interrupted && (report.Status == "cancelled" || report.Status == "canceled") {
		if r.firstAt != 0 && r.playbackDone == 0 {
			x.run.emit("stop", StopEvent{SessionEvent: x.run.SessionEvent, UtteranceID: r.id, Reason: "cancelled"})
		}
		r.interrupted, r.stoppedAt = true, x.now()
	}
	if !r.finalText {
		for _, item := range report.Output {
			for _, content := range item.Content {
				if content.Transcript != "" {
					r.text = content.Transcript
					r.finalText = true
				}
			}
		}
	}
	x.recordUsage(r, report)
	if r.firstAt != 0 && !r.interrupted {
		x.audio(r, "", true)
	}
	switch r.kind {
	case transition:
		r.round.transitionDone = true
		if r.firstAt == 0 && !r.interrupted {
			x.broken = true
		}
	case opening, question, pool:
		if r.firstAt != 0 && !r.interrupted {
			x.noteAsked(r.prompt)
		}
		if r.firstAt == 0 && !r.interrupted {
			x.broken = true
		}
		if x.closingReason == "" && r.prompt.kind == x.prompt.kind && r.prompt.outline.Ask == x.prompt.outline.Ask {
			x.prompt = prompt{kind: waiting}
		}
	case closing:
		x.closeAt = x.now() + 10000
		if r.playbackDone != 0 || r.interrupted || r.firstAt == 0 {
			x.end = x.closingReason
		}
	}
	x.flushSpeech(false)
	x.checkInterviewLimit()
}

func (x *realtimeRun) audio(r *utterance, pcm string, final bool) {
	x.run.emit("audio", AudioEvent{
		SessionEvent: x.run.SessionEvent, RoundID: roundID(r.round), UtteranceID: r.id,
		Seq: r.seq, PCMBase64: pcm, SampleRate: SpeechSampleRate, Final: final, Turn: r.prompt.outline.Turn,
	})
	r.seq++
}

func (x *realtimeRun) firstPCM(r *utterance) {
	round := r.round
	if round == nil || round.ended == 0 {
		return
	}
	delay := max(r.firstAt-round.ended, 0)
	if r.kind == transition {
		round.timing.TransitionFirstMS = r.firstAt
		round.timing.TransitionFirstPCMDelayMS = &delay
		x.noteTiming(round, "transition", r.id)
	} else if r.kind == question || r.kind == pool {
		round.timing.QuestionFirstMS = r.firstAt
		round.timing.QuestionFirstPCMDelayMS = &delay
		x.noteTiming(round, r.kind, r.id)
	}
}

func (x *realtimeRun) transcript(r *answerRound, item, who, text string, final, interrupted bool) {
	x.run.emit("transcript", TranscriptEvent{
		SessionEvent: x.run.SessionEvent, RoundID: roundID(r), ItemID: item,
		Who: who, Text: text, Final: final, Interrupted: interrupted,
	})
}

func (x *realtimeRun) flushSpeech(force bool) {
	for _, r := range x.order {
		if r.stored || !r.done {
			continue
		}
		if r.kind == transition && !r.round.final && !force {
			continue
		}
		if !force && r.firstAt != 0 && r.playbackDone == 0 && !r.interrupted {
			continue
		}
		r.stored = true
		if strings.TrimSpace(r.text) == "" || r.firstAt == 0 {
			continue
		}
		start := r.firstAt
		if r.playbackAt != 0 {
			start = r.playbackAt
		}
		stop := r.playbackDone
		if r.interrupted {
			stop = r.stoppedAt
		}
		if stop == 0 {
			stop = x.now()
		}
		x.heard(followup.Line{
			Who: "interviewer", Text: r.text, StartMs: start, EndMs: max(stop, start), Interrupted: r.interrupted,
		})
		x.transcript(r.round, r.id, "assistant", r.text, true, r.interrupted)
	}
}

func (x *realtimeRun) drainUsage() {
	cancelResponse := x.generating() || x.request != nil
	pendingTranscript := x.round != nil && x.round.ended != 0 && !x.round.final
	x.interrupt("ended", x.now(), cancelResponse)
	if !cancelResponse && !pendingTranscript {
		return
	}
	timeout := time.NewTimer(900 * time.Millisecond)
	defer timeout.Stop()
	for x.generating() || x.request != nil || pendingTranscript {
		select {
		case <-timeout.C:
			return
		case event, ok := <-x.conn.events:
			if !ok {
				return
			}
			switch event.Type {
			case "response.created", "response.audio_transcript.done":
				x.event(event)
			case "response.done":
				if response := x.responseCreated(event.Response.ID); response != nil && !response.done {
					response.done = true
					x.recordUsage(response, event.Response)
				}
			case "conversation.item.input_audio_transcription.completed":
				// 确认最后一段回答，但结束流程不会再请求慢脑。
				x.closingReason = "stopped"
				x.userTranscript(event)
				pendingTranscript = x.round != nil && !x.round.final
			}
		}
	}
}
