self.addEventListener("install", event => { event.waitUntil(self.skipWaiting()); });
self.addEventListener("activate", event => { event.waitUntil(self.clients.claim()); });

const BADGE_DB = "support-notification-badge";

function updateUnread(change) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(BADGE_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("state");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("state", "readwrite");
      const store = tx.objectStore("state");
      const request = store.get("unread");
      let remaining;
      request.onsuccess = () => {
        const previous = Array.isArray(request.result) ? request.result : [];
        remaining = change(previous).slice(-1000);
        store.put(remaining, "unread");
      };
      tx.oncomplete = () => { db.close(); resolve(remaining.length); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

async function applyBadge(count) {
  try {
    if (count && typeof self.navigator.setAppBadge === "function") {
      await self.navigator.setAppBadge(count);
    } else if (!count && typeof self.navigator.clearAppBadge === "function") {
      await self.navigator.clearAppBadge();
    }
  } catch {}
}

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch {}
    const receivedAt = Date.now();
    let count = 0;
    try { count = await updateUnread(items => [...items, receivedAt]); } catch {}
    await self.registration.showNotification(data.title || "지원금 신청 알림", {
      body: data.body || "새 지원금 신청이 접수됐어요. 관리자 탭에서 확인해 주세요.",
      icon: "/icon.svg?v=1",
      badge: "/icon.svg?v=1",
      tag: "support-claim",
      data: { url: "/?tab=admin", receivedAt }
    });
    await applyBadge(count);
  })());
});

self.addEventListener("message", event => {
  if (event.data?.type !== "SUPPORT_ADMIN_READ") return;
  const cutoff = Number(event.data.cutoff);
  if (!Number.isFinite(cutoff)) return;
  event.waitUntil((async () => {
    let count;
    try { count = await updateUnread(items => items.filter(time => time > cutoff)); }
    catch { return; }
    const notifications = await self.registration.getNotifications({ tag: "support-claim" });
    for (const notification of notifications) {
      if (!notification.data?.receivedAt || notification.data.receivedAt <= cutoff) notification.close();
    }
    await applyBadge(count);
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL("/?tab=admin", self.location.origin).href;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(self.location.origin));
    if (existing) {
      await existing.focus();
      await existing.navigate(target);
      return;
    }
    await self.clients.openWindow(target);
  })());
});

