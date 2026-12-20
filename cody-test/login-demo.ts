// Test file for trying Cody's PR scan. Not used by the app; safe to delete.
// It contains a deliberate bug (SQL built from user input) so the scan has something to find.

export async function findUser(db: { query: (sql: string) => Promise<unknown> }, email: string) {
  // Unsafe on purpose: the email goes straight into the SQL text.
  return db.query(`SELECT * FROM users WHERE email = '${email}'`);
}
