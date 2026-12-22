self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch {}
    await self.registration.showNotification(data.title || "지원금 신청 알림", {
      body: data.body || "새 지원금 신청이 접수됐어요. 관리자 탭에서 확인해 주세요.",
      icon: "/icon.svg?v=1",
      badge: "/icon.svg?v=1",
      tag: "support-claim",
      data: { url: "/?tab=admin" }
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(self.location.origin));
    if (existing) {
      await existing.focus();
      existing.navigate(target);
      return;
    }
    await self.clients.openWindow(target);
  })());
});
