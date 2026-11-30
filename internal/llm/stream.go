package llm

import "context"

type Request struct {
	Instructions string
	Input        string
	Model        string
}

type Usage struct {
	Input     int64 `json:"input"`
	Output    int64 `json:"output"`
	Cached    int64 `json:"cached"`
	Reasoning int64 `json:"reasoning"`
	Total     int64 `json:"total"`
	Reported  bool  `json:"reported"`
}

type Callbacks struct {
	Delta func(string)
	Usage func(Usage)
}

type Model interface {
	Stream(context.Context, Request, Callbacks) error
}
