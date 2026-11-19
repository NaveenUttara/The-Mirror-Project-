export function getMedusaBackendUrl(): string | null {
  const value = process.env.MEDUSA_BACKEND_URL?.trim();
  if (!value) return null;

  // Railway hostnames are sometimes copied without a URL scheme. `fetch`
  // requires an absolute URL, so default hosted backends to HTTPS while
  // keeping local development on HTTP.
  const withProtocol = /^[a-z][a-z\d+.-]*:\/\//i.test(value)
    ? value
    : /^(localhost|127\.0\.0\.1)(:\d+)?(?:\/|$)/i.test(value)
      ? `http://${value}`
      : `https://${value}`;

  return withProtocol.replace(/\/+$/, "");
}

export function forwardedResponse(response: Response): Response {
  const headers = new Headers();
  for (const name of [
    "content-type",
    "content-length",
    "content-disposition",
    "cache-control",
    "x-content-type-options",
  ]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}
