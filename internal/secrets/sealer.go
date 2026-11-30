package secrets

import (
	"crypto/aes"
	"crypto/cipher"
	"errors"

	"cv/internal/llm/redact"
)

type Sealer struct {
	gcm cipher.AEAD
}

var _ redact.Sealer = (*Sealer)(nil)

func NewSealer(key []byte) (*Sealer, error) {
	if len(key) != 32 {
		return nil, errors.New("主密钥必须为 32 字节")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	return &Sealer{gcm: gcm}, nil
}

func (s *Sealer) Seal(plain []byte) ([]byte, error) {
	return s.gcm.Seal(nil, nil, plain, nil), nil
}

func (s *Sealer) Open(sealed []byte) ([]byte, error) {
	return s.gcm.Open(nil, nil, sealed, nil)
}
