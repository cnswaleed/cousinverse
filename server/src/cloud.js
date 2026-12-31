import { initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

const BATCH = 400;

/** Firestore and Cloud Storage. On Cloud Run the sign-in comes from the service itself, without a key file. */
export function connectCloud({ projectId, bucket }) {
  const _app = initializeApp({ projectId, storageBucket: bucket });
  const _db = getFirestore(_app);
  _db.settings({ preferRest: true, ignoreUndefinedProperties: true });
  const _bucket = getStorage(_app).bucket();

  const remote = {
    async load(table, { newest, from } = {}) {
      let _query = _db.collection(table);
      if (newest) _query = _query.orderBy('id', 'desc').limit(newest);
      if (from) _query = _query.where(from[0], '>=', from[1]);
      return (await _query.get()).docs.map((doc) => doc.data());
    },
    async commit(writes) {
      for (let _at = 0; _at < writes.length; _at += BATCH) {
        const _batch = _db.batch();
        for (const { table, id, row } of writes.slice(_at, _at + BATCH)) {
          const _doc = _db.collection(table).doc(id);
          if (row) _batch.set(_doc, row);
          else _batch.delete(_doc);
        }
        await _batch.commit();
      }
    },
    async removeWhere(table, field, value) {
      const _ids = [];
      for (;;) {
        const _found = await _db.collection(table).where(field, '==', value).orderBy(FieldPath.documentId()).limit(BATCH).get();
        if (_found.empty) return _ids;
        await remote.commit(_found.docs.map((doc) => ({ table, id: doc.id, row: null })));
        _ids.push(..._found.docs.map((doc) => doc.id));
      }
    },
  };

  const files = {
    save: (name, data, type) => _bucket.file(name).save(data, { resumable: false, contentType: type }),
    async load(name) {
      try {
        return (await _bucket.file(name).download())[0];
      } catch (error) {
        if (error.code === 404) return null;
        throw error;
      }
    },
    remove: (name) => _bucket.file(name).delete({ ignoreNotFound: true }),
  };
  return { remote, files };
}
