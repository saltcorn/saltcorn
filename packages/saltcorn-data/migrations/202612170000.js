// Recreate the RLS UPDATE and DELETE policies so they use the
// min(min_role_read, min_role_write) threshold (GHSA-fvhf-xf6h-3c53).
// Only those two policies are touched (never disables RLS). Inside a
// transaction each table gets its own savepoint, so a failure on one table
// does not abort the migration for the others.
const js = async () => {
  const db = require("@saltcorn/data/db");
  if (!db.supports_row_level_security) return;
  const Table = require("@saltcorn/data/models/table");
  // db.query only runs on the transaction's client with a request context
  const inTx = !!db.getRequestContext?.()?.inTransaction;
  const tables = await Table.find({ rls_enabled: true });
  for (const table of tables) {
    if (inTx) await db.query("SAVEPOINT sc_rls_modify_policies");
    try {
      await table.refreshRlsModifyPolicies();
      if (inTx) await db.query("RELEASE SAVEPOINT sc_rls_modify_policies");
    } catch (e) {
      if (inTx) {
        await db.query("ROLLBACK TO SAVEPOINT sc_rls_modify_policies");
        await db.query("RELEASE SAVEPOINT sc_rls_modify_policies");
      }
      console.error(
        `Unable to refresh RLS policies on table ${table.name}: ${e.message}`
      );
    }
  }
};

module.exports = { js };
