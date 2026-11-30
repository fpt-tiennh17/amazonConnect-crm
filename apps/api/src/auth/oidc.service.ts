import { Injectable } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { loadConfig } from '../config/config';

/** Claims of a Keycloak access token that this API relies on. */
export interface AccessTokenClaims extends JWTPayload {
  sub: string;
  azp?: string;
  typ?: string;
  email?: string;
  name?: string;
  preferred_username?: string;
  realm_access?: { roles?: string[] };
  groups?: string[];
}

@Injectable()
export class OidcService {
  private readonly config = loadConfig();
  private readonly jwks = createRemoteJWKSet(new URL(this.config.oidcJwksUrl), {
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });

  async verify(token: string): Promise<AccessTokenClaims> {
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: this.config.OIDC_ISSUER,
      algorithms: ['RS256', 'PS256', 'ES256'],
      clockTolerance: 30,
    });
    const claims = payload as AccessTokenClaims;
    if (!claims.sub) throw new Error('Token has no subject');
    if (claims.typ && claims.typ !== 'Bearer') throw new Error(`Unexpected token type ${claims.typ}`);
    if (!claims.azp || !this.config.oidcAllowedClients.includes(claims.azp)) {
      throw new Error(`Token was issued to an unexpected client (${claims.azp ?? 'none'})`);
    }
    return claims;
  }
}
