package interview

import _ "embed"

var (
	//go:embed prompt/brief-v1.txt
	briefPrompt string
	//go:embed prompt/brief-v1.schema.json
	briefSchema []byte
	//go:embed prompt/question-pool-v1.txt
	poolPrompt string
	//go:embed prompt/question-pool-v1.schema.json
	poolSchema []byte
	//go:embed prompt/interviewer-v1.txt
	interviewerPrompt string
	//go:embed prompt/debrief-v1.txt
	debriefPrompt string
	//go:embed prompt/debrief-v1.schema.json
	debriefSchema []byte
	//go:embed prompt/turn-evidence-v1.txt
	evidencePrompt string
	//go:embed prompt/turn-evidence-v1.schema.json
	evidenceSchema []byte
	//go:embed prompt/examiner-v1.txt
	examinerPrompt string
	//go:embed prompt/examiner-v1.schema.json
	examinerSchema []byte
)
