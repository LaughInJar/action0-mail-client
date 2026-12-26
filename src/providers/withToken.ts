/**
 * Sends a request with the session's access token. If the provider refuses
 * that token (401), a session that renews by itself gets one more try with a
 * new token: tokens can be withdrawn before they run out (a changed
 * password, a new policy). A request that was refused wasn't carried out,
 * so any kind may be repeated.
 *
 * @param getToken The session's `getAccessToken`, or a token for its own scopes.
 * @returns The answer; a 401 if the new token was refused as well.
 */
export async function withToken(
  getToken: (rejected?: string) => Promise<string>,
  send: (token: string) => Promise<Response>,
): Promise<Response> {
  const token = await getToken();
  const response = await send(token);
  return response.status === 401 ? send(await getToken(token)) : response;
}
