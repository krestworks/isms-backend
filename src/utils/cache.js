"use strict";

/**
 * Lightweight in-memory TTL cache — for reference data that rarely changes
 * (stations, permissions, departments, job titles).
 *
 * Usage:
 *   const stations = await cache.get(`stations:${accountId}`, 300, () => db.findMany(...));
 *
 * NOT suitable for: user-specific data, session data, or anything that must
 * be immediately consistent across processes. For multi-process use Redis instead.
 */

const store = new Map(); // key → { value, expiresAt }

/**
 * Get cached value or call `loader()` to populate it.
 * @param {string} key
 * @param {number} ttlSeconds
 * @param {() => Promise<any>} loader
 */
async function get(key, ttlSeconds, loader) {
  const now = Date.now();
  const entry = store.get(key);

  if (entry && entry.expiresAt > now) {
    return entry.value;
  }

  const value = await loader();
  store.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
  return value;
}

/** Explicitly invalidate a cache key (call after writes). */
function invalidate(key) {
  store.delete(key);
}

/** Invalidate all keys that start with a prefix. */
function invalidatePrefix(prefix) {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

/** Clear the entire cache (e.g. on config change). */
function clear() {
  store.clear();
}

// Sweep expired entries every 5 minutes to prevent memory leaks
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) store.delete(key);
  }
}, 5 * 60 * 1000).unref();

module.exports = { get, invalidate, invalidatePrefix, clear };
