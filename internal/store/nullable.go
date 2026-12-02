package store

import "database/sql"

func NullString(s string) sql.NullString {
	return sql.NullString{String: s, Valid: s != ""}
}

// NullID 只接受正的记录编号。
func NullID(id int64) sql.NullInt64 {
	return sql.NullInt64{Int64: id, Valid: id > 0}
}

// Int64Value 连同零值一起保存。
func Int64Value(n int64) sql.NullInt64 { return sql.NullInt64{Int64: n, Valid: true} }

func NullInt64(n *int64) sql.NullInt64 {
	if n == nil {
		return sql.NullInt64{}
	}
	return Int64Value(*n)
}

func Int64Ptr(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	return &n.Int64
}
