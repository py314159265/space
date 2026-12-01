/* Which new shots should make a sound. Log windows slide; the id does not. */
(function (root) {
  function pending(cursor, log) {
    const entries = Array.isArray(log) ? log : [];
    if (!cursor.primed) {
      cursor.primed = true;
      cursor.seen = entries.reduce((max, entry) => Math.max(max, Number(entry && entry.n) || 0), cursor.seen || 0);
      return [];
    }
    const fresh = [];
    for (const entry of entries) {
      const n = Number(entry && entry.n) || 0;
      if (n > cursor.seen) fresh.push(entry);
    }
    return fresh;
  }

  function markPlayed(cursor, entry) {
    const n = Number(entry && entry.n) || 0;
    if (n > cursor.seen) cursor.seen = n;
  }

  root.BattleCues = { pending, markPlayed };
})(typeof globalThis !== "undefined" ? globalThis : window);
