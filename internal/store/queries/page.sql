-- name: GetPageAttachmentPath :one
SELECT path FROM attachments WHERE id = ?;
