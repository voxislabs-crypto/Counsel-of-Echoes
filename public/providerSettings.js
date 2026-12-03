export function providerSaveRequest({
  provider,
  endpoint,
  apiKey,
  enabled,
  confirmEndpointReuse,
}) {
  const nextEndpoint = endpoint.trim();
  const nextApiKey = apiKey.trim();
  const endpointChanged = nextEndpoint !== provider.endpoint;
  const reusesSavedCredential =
    endpointChanged && provider.credentialSource !== "none" && !nextApiKey;

  if (reusesSavedCredential && !confirmEndpointReuse()) return undefined;

  return {
    ...(nextApiKey ? { apiKey: nextApiKey } : {}),
    ...(nextEndpoint ? { endpoint: nextEndpoint } : {}),
    ...(reusesSavedCredential ? { confirmEndpointChange: true } : {}),
    enabled,
  };
}
