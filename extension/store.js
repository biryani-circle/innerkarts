// One atomic replacement. The previous run survives a failed write.
export function session(operation, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('kart-scope', 1);
    open.onerror = () => reject(open.error);
    open.onupgradeneeded = () => open.result.createObjectStore('runs');
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('runs', operation === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('runs');
      const request = operation === 'put' ? store.put(run, 'latest') : store[operation]('latest');
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}
