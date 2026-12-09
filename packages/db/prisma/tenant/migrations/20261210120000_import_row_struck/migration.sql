-- Spec 0047 Q28: which of a row's cells are struck through in the file (0-based columns), so the course importer can ask
-- whether they're retired courses. Written when the row is read and never changed, as its cells are (no UPDATE grant).
-- Expand only: a row read before this has none.
ALTER TABLE "import_row" ADD COLUMN "struck" INTEGER[] NOT NULL DEFAULT '{}';
