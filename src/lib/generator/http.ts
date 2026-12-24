/** Shared abort / poll helpers for generators that call an external API. */

/** The worker maps an error message of exactly "aborted" to a clean requeue. */
export function abortError(): Error {
  return new Error("aborted");
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function fetchBuffer(
  url: string,
  signal: AbortSignal,
  label: string,
): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (signal.aborted) throw abortError();
    throw err;
  }
  if (!res.ok) throw new Error(`${label} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function fetchJson<T>(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  label: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (err) {
    if (signal.aborted) throw abortError();
    throw err;
  }
  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      `${label} ${init.method ?? "GET"} ${url} -> ${res.status}: ${text.slice(0, 300)}`,
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${label} ${url} returned non-JSON: ${text.slice(0, 200)}`);
  }
}
