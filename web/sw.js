// 두레 휴대폰 화면의 서비스 워커: 잠금 화면 알림만 다룬다. 화면 파일을 저장해 두지 않는다
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) {}
  e.waitUntil(self.registration.showNotification(String(d.title || "Dure"), { body: String(d.body || ""), icon: "/apple-touch-icon.png", tag: "dure-waiting" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((list) => (list[0] ? list[0].focus() : self.clients.openWindow("/"))));
});
