import { ME, record, repo, write } from "./concision-backstop-testkit.ts";
import { declareArea } from "./declare-area-testkit.ts";

export const POLICY =
	"create policy own_rows on bookings using (guest = auth.uid());\n";

export const declare = (globs: string[], tree = repo, name = "RLS") =>
	declareArea(tree, name, globs);

export const wroteSql = () => {
	write("supabase/migrations/001_rls.sql", POLICY);
	record("supabase/migrations/001_rls.sql", ME);
};
