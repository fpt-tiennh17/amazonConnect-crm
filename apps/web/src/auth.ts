import Keycloak from 'keycloak-js';

/**
 * Keycloak is served under /auth on the same origin as the CRM (see deploy/Caddyfile),
 * so no build-time configuration is needed.
 */
export const keycloak = new Keycloak({
  url: `${window.location.origin}/auth`,
  realm: 'crm',
  clientId: 'crm-web',
});

export async function initAuth(): Promise<void> {
  await keycloak.init({
    onLoad: 'login-required',
    pkceMethod: 'S256',
    checkLoginIframe: false,
  });
}

/** Returns a token valid for at least 30 more seconds, refreshing if needed. */
export async function getAccessToken(): Promise<string> {
  try {
    await keycloak.updateToken(30);
  } catch {
    await keycloak.login();
  }
  if (!keycloak.token) throw new Error('Not authenticated');
  return keycloak.token;
}

export function logout(): Promise<void> {
  return keycloak.logout({ redirectUri: window.location.origin });
}
