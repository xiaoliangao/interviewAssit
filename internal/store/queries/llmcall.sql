-- name: MonthlyUsageByModelTask :many
SELECT task, CAST(COALESCE(SUM(cost_micro_cny), 0) AS INTEGER) AS cost_micro_cny
FROM usage
WHERE created_at >= sqlc.arg(month_start) AND created_at < sqlc.arg(month_end)
GROUP BY task;
