import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";

// A legacy review remains top-level error handling only. Nested files require
// an exact path chosen at issuance, never a project-wide recursive grant.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE peer_inspection_enrollments ADD COLUMN review_focus TEXT NOT NULL DEFAULT 'error-handling' CHECK(review_focus IN ('error-handling','correctness','test-coverage'))`;
  yield* sql`ALTER TABLE peer_inspection_enrollments ADD COLUMN review_file TEXT CHECK(review_file IS NULL OR (purpose='review' AND length(review_file) BETWEEN 1 AND 2048))`;
  yield* sql`CREATE TRIGGER peer_profile_immutable BEFORE UPDATE OF review_focus,review_file ON peer_inspection_enrollments
   WHEN NEW.review_focus IS NOT OLD.review_focus OR NEW.review_file IS NOT OLD.review_file
   BEGIN SELECT RAISE(ABORT,'Changing a peer review profile requires a fresh grant'); END`;
});
