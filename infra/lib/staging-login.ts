/**
 * Staging login: a CloudFront
 * Function on viewer request that only lets a request through with one of the tester logins
 * (HTTP Basic auth). Logins come from the STAGING_LOGINS GitHub secret.
 *
 * This guards the staging WEBSITE. The staging game server (ws.staging...) is API Gateway,
 * not CloudFront, so it is not covered; its stage throttle (2/s) limits what an outsider
 * could do there.
 */
export interface StagingLogin { user: string; password: string }

/**
 * Tester logins from the STAGING_LOGINS secret: one "name:password" per line (commas also
 * work). Names can't contain ":" or ","; passwords can't contain ","; passwords need 12+
 * characters.
 */
export function parseLogins(text: string | undefined): StagingLogin[] {
  const logins = (text ?? '')
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(':');
      if (at < 1) throw new Error('Each staging login must look like name:password.');
      return { user: line.slice(0, at), password: line.slice(at + 1) };
    });
  for (const l of logins) {
    if (l.password.length < 12) throw new Error(`The staging password for "${l.user}" needs at least 12 characters.`);
  }
  return logins;
}

/** CloudFront Function code: let the request through only with one of the tester logins. */
export function loginFunction(logins: StagingLogin[]): string {
  const accepted = logins.map((l) => 'Basic ' + Buffer.from(`${l.user}:${l.password}`).toString('base64'));
  return `var ACCEPTED = ${JSON.stringify(accepted)};
function handler(event) {
  var auth = event.request.headers.authorization;
  if (auth && ACCEPTED.indexOf(auth.value) !== -1) return event.request;
  return {
    statusCode: 401,
    statusDescription: 'Unauthorized',
    headers: {
      'www-authenticate': { value: 'Basic realm="Market Master staging", charset="UTF-8"' },
      'cache-control': { value: 'no-store' }
    }
  };
}`;
}
