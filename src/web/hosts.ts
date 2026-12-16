import type { DeviceTiming } from '../protocol/timing.ts'

/**
 * The computers this browser is paired with through this relay, in IndexedDB.
 * Each has its own device key, generated non-extractable: page scripts can
 * sign with it but cannot read it out.
 */
export interface PairedHost {
  readonly hostId: string
  /** The Host's Noise static key from the pairing link. */
  readonly hostKey: Uint8Array
  /** As the Host named itself. */
  readonly name: string
  readonly device: CryptoKeyPair
  readonly pairedAt: string
  readonly timing?: DeviceTiming
}

const STORE = 'hosts'
/** One database per relay, so that relays below different paths of one domain each list only their own computers. */
const DATABASE = `clean-remote-v1 ${new URL(document.baseURI).pathname}`

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'hostId' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const request = operation(tx.objectStore(STORE))
      // A successful put can still be rolled back before the transaction commits.
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

export const pairedHosts = (): Promise<PairedHost[]> => run('readonly', store => store.getAll() as IDBRequest<PairedHost[]>)
export const pairedHost = (hostId: string): Promise<PairedHost | undefined> => run('readonly', store => store.get(hostId) as IDBRequest<PairedHost | undefined>)
export const rememberHost = async (host: PairedHost): Promise<void> => { await run('readwrite', store => store.put(host)) }
export const forgetHost = async (hostId: string): Promise<void> => { await run('readwrite', store => store.delete(hostId)) }

/** Update in one transaction. A late ready must never recreate a forgotten key or replace a new pairing. */
export async function rememberTiming(host: PairedHost, timing: DeviceTiming): Promise<void> {
  await run('readwrite', store => {
    const request = store.openCursor(host.hostId)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const current: PairedHost = cursor.value
      if (current.pairedAt !== host.pairedAt) return
      if (current.timing?.authTimeoutSec === timing.authTimeoutSec && current.timing.retrySec === timing.retrySec) return
      cursor.update({ ...current, timing })
    }
    return request
  })
}
