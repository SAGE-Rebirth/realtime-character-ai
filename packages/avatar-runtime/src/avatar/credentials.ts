/** Addresses whose avatar files need the viewer's sign-in cookie (see sendCredentialsTo). */
const credentialed: string[] = [];

/**
 * Avatar files under this address are fetched with the page's cookies. Studio calls this with the
 * platform API's address, whose avatar files need a sign-in. Other hosts are fetched without
 * cookies, as before: sending them would make hosts that allow any origin refuse the request.
 */
export function sendCredentialsTo(prefix: string): void {
  if (prefix && !credentialed.includes(prefix)) credentialed.push(prefix);
}

export function needsCredentials(url: string): boolean {
  return credentialed.some((prefix) => url.startsWith(prefix));
}
