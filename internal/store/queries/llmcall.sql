-- name: MonthlyUsageByModelTask :many
SELECT task, count(*) AS calls
FROM usage
WHERE created_at >= sqlc.arg(month_start) AND created_at < sqlc.arg(month_end)
  AND kind = 'llm' AND provider <> 'typesafe'
GROUP BY task;
