'use strict';
// T894: under lock contention Firestore can close a transaction and answer INVALID_ARGUMENT "Transaction is invalid or
// closed", which the Admin SDK does not retry. A closed transaction committed nothing, so the whole body runs again, exactly
// as the SDK already does for ABORTED. Applied once to each database handle the runtime hands out.
const WRAPPED = new WeakSet();

function isClosedTransaction(err) {
  return (err?.code === 3 || err?.code === 'invalid-argument') && /transaction is invalid or closed/i.test(String(err?.message || ''));
}

function retryClosedTransactions(db, { attempts = 4, delayMs = 100 } = {}) {
  if (!db || typeof db.runTransaction !== 'function' || WRAPPED.has(db)) return db;
  const run = db.runTransaction.bind(db);
  db.runTransaction = async (...args) => {
    for (let attempt = 1; ; attempt++) {
      try { return await run(...args); }
      catch (err) {
        if (!isClosedTransaction(err) || attempt >= attempts) throw err;
        await new Promise(resolve => setTimeout(resolve, delayMs * attempt + Math.random() * delayMs));
      }
    }
  };
  WRAPPED.add(db);
  return db;
}

module.exports = { retryClosedTransactions, isClosedTransaction };
