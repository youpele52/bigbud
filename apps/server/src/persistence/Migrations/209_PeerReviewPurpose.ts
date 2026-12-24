import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

// All existing enrollments remain metadata-only. Review is a new, explicit
// purpose assigned in the transaction issuing a *new* worker grant.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE peer_inspection_enrollments ADD COLUMN purpose TEXT NOT NULL DEFAULT 'metadata' CHECK(purpose IN ('metadata','review'))`;
  yield* sql`CREATE TRIGGER peer_enrollment_immutable BEFORE UPDATE ON peer_inspection_enrollments
    WHEN NEW.purpose<>OLD.purpose OR NEW.project_id<>OLD.project_id OR NEW.grant_id<>OLD.grant_id
    BEGIN SELECT RAISE(ABORT,'Changing an inspection purpose requires a fresh grant'); END`;
  yield* sql`ALTER TABLE peer_scoped_inspections ADD COLUMN finding TEXT CHECK(finding IS NULL OR (bytes IS NULL AND length(finding) BETWEEN 1 AND 48))`;
  yield* sql`ALTER TABLE peer_inspection_dispatches ADD COLUMN finding TEXT CHECK(finding IS NULL OR (bytes IS NULL AND length(finding) BETWEEN 1 AND 48))`;
});
