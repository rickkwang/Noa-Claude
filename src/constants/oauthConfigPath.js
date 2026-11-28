export function getOauthConfigFileSuffix(_env, _allowInternalOauth) {
  return '';
}

export function getOauthGlobalConfigFilename(env, allowInternalOauth) {
  return `.config${getOauthConfigFileSuffix(env, allowInternalOauth)}.json`;
}
