// The backup folder: picked once on the progress page, written to by its Export and by the
// background after every session. Shared by progress.js and background.js (importScripts),
// so nothing here may touch the DOM.
//
// chrome.storage can't hold a FileSystemDirectoryHandle, so the handle lives in this
// extension's IndexedDB. Chrome keeps the write permission only until it restarts; after
// that only a click on an extension page can grant it again (requestPermission), so the
// background records the pause in `backupStatus` and the next Export asks.

const BACKUP_DB_NAME = "backup";
const BACKUP_STORE_NAME = "handles";
const BACKUP_FOLDER_KEY = "folder";
const BACKUP_PERMISSION_ERROR = "permission";

function getExportFileName(name) {
  return `neetcode-randomizer-${name}-${new Date().toISOString().slice(0, 10)}.json`;
}

async function getBackupFolder() {
  const request = await runBackupStoreRequest("readonly", (store) => store.get(BACKUP_FOLDER_KEY));
  return request.result || null;
}

async function setBackupFolder(folder) {
  await runBackupStoreRequest("readwrite", (store) => store.put(folder, BACKUP_FOLDER_KEY));
}

// Resolves with the finished request once its transaction has committed.
async function runBackupStoreRequest(mode, makeRequest) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open(BACKUP_DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(BACKUP_STORE_NAME);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });

  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(BACKUP_STORE_NAME, mode);
      const request = makeRequest(transaction.objectStore(BACKUP_STORE_NAME));
      transaction.oncomplete = () => resolve(request);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

// One file per day: a later session the same day overwrites it, earlier days stay as they
// were. The file is the same history export that Import merges.
async function writeHistoryBackup(folder, history) {
  const fileName = getExportFileName("history");
  const file = await folder.getFileHandle(fileName, { create: true });
  const writable = await file.createWritable();
  await writable.write(JSON.stringify(history, null, 2));
  await writable.close();
  await chrome.storage.local.set({
    [BACKUP_STATUS_STORAGE_KEY]: { at: Date.now(), fileName, error: null }
  });
  return fileName;
}

// Keeps the last successful backup next to the error.
async function recordBackupError(error) {
  const stored = await chrome.storage.local.get(BACKUP_STATUS_STORAGE_KEY);
  await chrome.storage.local.set({
    [BACKUP_STATUS_STORAGE_KEY]: { ...stored[BACKUP_STATUS_STORAGE_KEY], error }
  });
}
