import { ApiException, requireUser } from '../api';

/** The session authenticates the request. This additional page identity only
 * detects stale tabs after an account switch, before using either user's quota. */
export async function requireInspirationUser(request:Request, mode:'read'|'write') {
  const user=await requireUser();
  const pageUser=request.headers.get('X-Novart-User');
  if (mode==='read' && pageUser===null) return user; // Legacy readers still use authenticated, scoped queries.
  if (pageUser!==user.id) throw new ApiException(409,'登录账号已变化或页面已过期，请刷新页面后再操作。');
  return user;
}
