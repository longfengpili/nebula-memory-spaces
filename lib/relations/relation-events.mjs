
const listeners = new WeakMap()

export function listenForArchiveChanges(connection, listener) {
  listeners.set(connection,listener)
}

export function archiveChanged(connection, id) {
  listeners.get(connection)?.(id)
}
