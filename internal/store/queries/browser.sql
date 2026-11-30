-- name: ListBrowserPDFs :many
SELECT id, title, size
FROM attachments
WHERE kind = 'resume' AND lower(substr(path, -4)) = '.pdf'
ORDER BY created_at DESC, id DESC;

-- name: GetBrowserPDF :one
SELECT path
FROM attachments
WHERE id = ? AND kind = 'resume' AND lower(substr(path, -4)) = '.pdf';
