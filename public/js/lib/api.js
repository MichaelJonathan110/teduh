export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** fetch JSON dengan pesan galat yang ramah & dukungan AbortSignal. */
export async function api(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Tidak bisa menghubungi server. Periksa koneksi.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || `Permintaan gagal (${res.status})`);
  return data;
}

export const isAbort = (err) => err?.name === 'AbortError';

/** Bungkus fungsi async sehingga panggilan baru membatalkan yang lama. */
export function latestOnly(fn) {
  let ctrl;
  return (...args) => {
    ctrl?.abort();
    ctrl = new AbortController();
    return fn(ctrl.signal, ...args);
  };
}
