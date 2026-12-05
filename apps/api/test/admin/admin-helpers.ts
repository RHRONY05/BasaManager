import { q } from '../helpers/pg';
import { insertUser, loginAs, newAgent, type TestAgent, type TestCtx } from '../helpers/auth';

/** A platform admin (users.is_platform_admin = true, no membership anywhere) signed in; no X-Org-Id header. */
export async function makeAdmin(ctx: TestCtx): Promise<{ agent: TestAgent; userId: string; email: string }> {
  const u = await insertUser({ fullName: 'Platform Admin' });
  await q(`update users set is_platform_admin = true where id = $1`, [u.id]);
  const agent = await loginAs(newAgent(ctx), u.email, u.password);
  return { agent, userId: u.id, email: u.email };
}
