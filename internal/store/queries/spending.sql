-- name: MonthlyUnconvertedUSD :one
SELECT CAST(coalesce(sum(cost_micro), 0) AS INTEGER) AS micro
FROM usage
WHERE created_at >= sqlc.arg(month_start) AND created_at < sqlc.arg(month_end)
  AND currency = 'USD' AND cost_micro_cny IS NULL;
