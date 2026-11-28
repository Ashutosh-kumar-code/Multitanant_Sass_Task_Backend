/**
 * Writes an audit entry for the current tenant. Logs are always recorded;
 * only *viewing* them is gated by the "audit_logs" feature, so a tenant that
 * upgrades can see its history.
 *
 * Pass `db` explicitly when called inside a transaction so the log commits or
 * rolls back together with the change it describes.
 */
async function recordAudit(req, { action, entity, entityId = null, metadata = undefined }, db = req.db) {
  await db.auditLog.create({
    data: { actorId: req.user.id, action, entity, entityId, metadata },
  });
}

module.exports = { recordAudit };
