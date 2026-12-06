// @ts-nocheck
import axios from 'axios'
import {
  getOauthConfig,
  OAUTH_BETA_HEADER,
  OAUTH_NETWORK_TIMEOUT_MS,
} from 'src/constants/oauth.js'
import type { OAuthProfileResponse } from 'src/services/oauth/types.js'
import { logError } from 'src/utils/log.js'

export async function getOauthProfileFromOauthToken(
  accessToken: string,
): Promise<OAuthProfileResponse | undefined> {
  const endpoint = `${getOauthConfig().BASE_API_URL}/api/oauth/profile`
  try {
    const response = await axios.get<OAuthProfileResponse>(endpoint, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      timeout: OAUTH_NETWORK_TIMEOUT_MS,
    })
    return response.data
  } catch (error) {
    logError(error as Error)
  }
}
