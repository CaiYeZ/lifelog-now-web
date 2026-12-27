import { useEffect, useState } from 'react';
import { newId } from '../domain/entries';

const legacy = 'lifelog.composerDraft.v1';
const prefix = legacy + ':';
const sessionKey = 'lifelog.currentComposerDraft';

function storedKeys() {
  return Object.keys(localStorage).filter(key => key === legacy || key.startsWith(prefix));
}

// Hold a separate lock for the mounted form, never the database write lock.
function claim(key: string): Promise<(() => void) | null> {
  if (!navigator.locks?.request) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    navigator.locks.request(key, { ifAvailable: true }, lock => {
      if (!lock) return resolve(null);
      return new Promise<void>(release => resolve(release));
    }).catch(reject);
  });
}

export function useComposerSlot() {
  const [key, setKey] = useState('');
  const [other, setOther] = useState(false);
  const [skip, setSkip] = useState('');

  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    const open = async () => {
      let preferred: string | null = null;
      try { preferred = sessionStorage.getItem(sessionKey); } catch { /* optional hint */ }
      const keys = storedKeys().sort();
      // Cycle through every remaining draft, even when there are more than two.
      if (skip && keys.includes(skip)) {
        const before = keys.splice(0, keys.indexOf(skip) + 1);
        keys.push(...before.slice(0, -1));
      } else if (!skip && preferred && keys.includes(preferred)) {
        keys.splice(keys.indexOf(preferred), 1);
        keys.unshift(preferred);
      }
      // Without Web Locks, never automatically adopt another tab's live draft.
      const candidates = navigator.locks || skip
        ? keys
        : keys.filter(item => item === preferred || item === legacy);
      for (const candidate of [...candidates, prefix + newId()]) {
        const unlock = await claim(candidate);
        if (!unlock) continue;
        if (disposed) return unlock();
        release = unlock;
        let selected = candidate;
        if (!navigator.locks && localStorage.getItem(candidate)) {
          // A duplicated tab can inherit sessionStorage. Give its writes a fresh key.
          selected = prefix + newId();
          localStorage.setItem(selected, localStorage.getItem(candidate)!);
          localStorage.removeItem(candidate);
        }
        try { sessionStorage.setItem(sessionKey, selected); } catch { /* still recoverable locally */ }
        setKey(selected);
        return;
      }
    };
    void open().catch(() => {
      if (!disposed) setKey(prefix + newId());
    });
    return () => { disposed = true; release?.(); };
  }, [skip]);

  useEffect(() => {
    if (!key) return;
    let disposed = false;
    const check = async () => {
      const keys = storedKeys().filter(item => item !== key);
      const held = keys.length && navigator.locks?.query ? (await navigator.locks.query()).held : [];
      if (!disposed) setOther(keys.some(item => !held?.some(lock => lock.name === item)));
    };
    const refresh = () => { void check().catch(() => {}); };
    refresh();
    window.addEventListener('focus', refresh);
    const changed = (event: StorageEvent) => {
      if (event.key?.startsWith(legacy) && (!event.oldValue || !event.newValue)) refresh();
    };
    window.addEventListener('storage', changed);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', changed);
    };
  }, [key]);

  return { key, resume: other ? () => { setKey(''); setSkip(key); } : undefined };
}
