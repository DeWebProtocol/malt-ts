export function fail(code, message) {
  throw Object.assign(new Error(message), { code })
}

export function identifier(s) {
  if (typeof s !== 'string' || !s || s.length > 512 || s !== s.trim() ||
      s === '.' || s === '..' || /[\x00-\x1f\x7f/\\?#%\uD800-\uDFFF]/u.test(s)) {
    fail('INVALID_REQUEST', 'Invalid scope identifier')
  }
  return s
}

export function canonicalGateway(url) {
  const u = new URL(url)
  if ((u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))) ||
      u.username || u.password || u.search || u.hash) fail('INVALID_REQUEST', 'A secure Gateway URL is required')
  return u.origin + u.pathname.replace(/\/+$/, '')
}
